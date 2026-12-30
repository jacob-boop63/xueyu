import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  MASTERY_LABELS,
  MASTERY_STATUSES,
  QUESTION_TYPES,
  QUESTION_TYPE_LABELS,
  SUBJECTS,
  type MasteryStatus,
  type QuestionOption,
  type QuestionType,
} from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import {
  createCollectionApi,
  listCollectionsApi,
  mergeQuestionApi,
  saveQuestionApi,
  type SaveQuestionPayload,
} from "../api/collectionsApi.js";
import { QuestionCropImage } from "../components/QuestionCropImage.js";
import { markBatchSaved } from "../state/photoStore.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesConfirm">;

/** 收集某道题对应的 OCR 文本块（由框选校正传入的 blockIds 决定；没有则退回整页原文） */
function blocksTextFor(question: { blockIds: string[] }, rawBlocks?: Record<string, string>): string {
  if (!rawBlocks) return "";
  const picked = question.blockIds.map((id) => rawBlocks[id]).filter((t): t is string => Boolean(t));
  return picked.join("\n");
}

/** 把 OCR 原文拆成题目/选项的简化草稿（用户必须确认，不做不可逆的自动整理） */
function draftFromOcr(rawText: string, questionNumber: string): { stem: string; options: QuestionOption[] } {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const norm = questionNumber.replace(/[第题()（）.、]/g, "");
  const startIdx = lines.findIndex((l) => norm && l.includes(norm));
  const seg = startIdx >= 0 ? lines.slice(startIdx) : lines;
  const optionLines: string[] = [];
  const stemLines: string[] = [];
  for (const l of seg) {
    if (/^[A-DＡ-Ｄ]\s*[.、．)）:：]/.test(l)) optionLines.push(l);
    else if (/^[A-D]\s*\S/.test(l) && optionLines.length === 0 && stemLines.length > 0) optionLines.push(l);
    else stemLines.push(l);
  }
  // 去题号前缀
  const stem = stemLines
    .join("\n")
    .replace(/^第?\s*[0-9０-９一二三四五六七八九十①-⑳]+\s*[题.、．)）:：]?\s*/u, "")
    .trim();
  const options = optionLines.map((l) => l.replace(/^[A-DＡ-Ｄ]\s*[.、．)）:：]?\s*/, "").trim()).filter(Boolean);
  return { stem, options };
}

export function QuestionConfirmScreen({ route, navigation }: Props) {
  const { fileId, questions, rawText, rawBlocks, mode, provider, questionMedia, subject: subjectIn } = route.params;

  const [idx, setIdx] = useState(0);
  /** 已成功保存的题目下标（多题批量保存时避免重复保存） */
  const [savedIdx, setSavedIdx] = useState<number[]>([]);
  const q0 = questions[0]!;
  /**
   * 多页合并后每道题可能来自不同页：优先用 questionMedia[当前题.id] 的图片与 fileId，
   * 单页流程没有 questionMedia 时退回顶层 fileId/localUri。
   */
  const activeMedia = questionMedia?.[questions[idx]?.id ?? ""];
  const activeFileId = activeMedia?.fileId ?? fileId;

  // ---- 表单状态（进入可编辑确认页，用户确认后才保存） ----
  // 题目以「扫描图裁剪出的图片」为准；OCR 文本只按当前题自己包含的文本块生成草稿（不再退回整页原文，避免串题）
  const scopedTextFor = (question: { blockIds: string[]; questionNumber: string }) => blocksTextFor(question, rawBlocks);
  const draft = useMemo(() => draftFromOcr(scopedTextFor(q0), q0.questionNumber), [rawBlocks, q0.questionNumber]);
  const [questionNumber, setQuestionNumber] = useState(q0.questionNumber);
  const [stem, setStem] = useState(draft.stem);
  const [optionsText, setOptionsText] = useState(draft.options.join("\n"));
  const [subject, setSubject] = useState<string>(subjectIn || "数学");
  const [questionType, setQuestionType] = useState<QuestionType>("single_choice");
  const [knowledgeText, setKnowledgeText] = useState("");
  const [errorReason, setErrorReason] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [mastery, setMastery] = useState<MasteryStatus>("NEW");

  // 切到另一道题（点题号 tab，或保存后自动跳到下一题）时，用该题自己的 OCR 草稿重置表单
  useEffect(() => {
    const q = questions[idx];
    if (!q) return;
    const d = draftFromOcr(scopedTextFor(q), q.questionNumber);
    setQuestionNumber(q.questionNumber);
    setStem(d.stem);
    setOptionsText(d.options.join("\n"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx]);

  // 目标错题集：默认「我的错题集」，可在下拉选择已有集合
  const [collections, setCollections] = useState<Array<{ id: string; title: string }>>([]);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [showCollectionPicker, setShowCollectionPicker] = useState(false);
  const [collectionTitle, setCollectionTitle] = useState("我的错题集");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<Array<{ questionId: string; questionNumber?: string; stemPreview: string; similarity: number; reason: string }>>([]);
  const [savedToast, setSavedToast] = useState<string | null>(null);

  /** 确保目标集合存在（没有则创建「我的错题集」/ 用户起的名字） */
  const ensureCollection = useCallback(async (): Promise<string> => {
    if (collectionId) return collectionId;
    const created = await createCollectionApi({ title: collectionTitle.trim() || "我的错题集", subject });
    setCollectionId(created.id);
    return created.id;
  }, [collectionId, collectionTitle, subject]);

  /** 加载已有集合列表（失败不影响保存，会新建默认集合） */
  const loadCollections = useCallback(async () => {
    try {
      const list = await listCollectionsApi();
      setCollections(list.map((c) => ({ id: c.id, title: c.title })));
    } catch {
      Alert.alert("加载失败", "暂时无法获取错题集列表，保存时会自动新建「我的错题集」。");
    }
  }, []);

  const buildPayload = useCallback(
    (force: boolean): SaveQuestionPayload => ({
      questionNumber: questionNumber.trim(),
      stem: stem.trim(),
      options: optionsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((t, i) => ({ label: String.fromCharCode(65 + i), text: t })),
      subject,
      questionType,
      knowledgePoints: knowledgeText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
      errorReason: errorReason.trim() || null,
      tags: tagsText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
      rawOcrText: rawText || null,
      cropBox: questions[idx]?.bbox ?? q0.bbox,
      sourceImageId: activeFileId,
      masteryStatus: mastery,
      status: "CONFIRMED",
      force,
    }),
    [questionNumber, stem, optionsText, subject, questionType, knowledgeText, errorReason, tagsText, rawText, questions, idx, q0.bbox, activeFileId, mastery],
  );

  /** 保存（确认后入库）：命中重复时展示「合并 / 跳过 / 仍保存」 */
  const onSave = useCallback(
    async (force = false) => {
      setError(null);
      setSavedToast(null);
      const hasPicture = Boolean(activeFileId && (questions[idx]?.bbox ?? q0.bbox));
      if (!stem.trim() && !hasPicture) {
        setError("题干不能为空（可先在上方编辑）");
        return;
      }
      setSaving(true);
      try {
        const cid = await ensureCollection();
        const result = await saveQuestionApi(cid, buildPayload(force));
        if (!result.saved) {
          setDuplicates(result.duplicates);
          return;
        }
        setDuplicates([]);
        setSavedToast("已保存到错题集");
        // 这批照片已整理成错题集：保留 日期-学科 文件夹（否则离开流程时会删除）
        void markBatchSaved();
        void logEvent("question_saved", { questionId: result.question.id, questionNumber: result.question.questionNumber, idx });
        // 多题：记录已保存的当前题；还有未保存的则提示继续下一题，否则回列表
        const nextSaved = Array.from(new Set([...savedIdx, idx]));
        setSavedIdx(nextSaved);
        const nextIdx = questions.findIndex((_q, i) => !nextSaved.includes(i));
        if (nextIdx >= 0) {
          setIdx(nextIdx);
          setSavedToast(`第 ${idx + 1} 题已保存，继续下一题`);
        } else {
          navigation.navigate("MistakesCollections");
        }
      } catch (e) {
        setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "保存失败，请重试");
      } finally {
        setSaving(false);
      }
    },
    [ensureCollection, buildPayload, navigation, savedIdx, idx, questions, activeFileId, q0.bbox],
  );

  /** 把当前题合并到已有重复题（保留已有题，补齐字段），跳过本次保存 */
  const onMergeInto = useCallback(
    async (targetId: string) => {
      setError(null);
      setSaving(true);
      try {
        const cid = await ensureCollection();
        const saved = await saveQuestionApi(cid, buildPayload(true));
        if (!saved.saved) return;
        await mergeQuestionApi(targetId, saved.question.id);
        setDuplicates([]);
        setSavedToast("已合并到已有题目");
        void markBatchSaved();
        void logEvent("question_merged", { targetId, questionId: saved.question.id });
        navigation.navigate("MistakesCollections");
      } catch (e) {
        setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "合并失败，请重试");
      } finally {
        setSaving(false);
      }
    },
    [ensureCollection, buildPayload, navigation],
  );

  /** 跳过重复题（不保存当前题） */
  const onSkipDuplicate = useCallback(() => {
    setDuplicates([]);
    setSavedToast("已跳过重复题");
    navigation.navigate("MistakesCollections");
  }, [navigation]);

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={[styles.banner, mode === "mock" ? styles.bannerMock : styles.bannerReal]}>
          <AppText variant="caption" color={mode === "mock" ? "#92400E" : "#065F46"}>
            {mode === "mock" ? "模拟结果：未配置真实 OCR Provider" : `真实识别 · ${provider}`}
          </AppText>
        </View>

        {error ? <ErrorBanner message={error} /> : null}
        {savedToast ? (
          <View style={styles.toast}>
            <AppText variant="caption" color={colors.success}>{savedToast}</AppText>
          </View>
        ) : null}

        <QuestionCropImage
          sourceImageId={activeFileId}
          cropBox={questions[idx]?.bbox ?? q0.bbox}
          maxHeight={240}
          placeholderHeight={150}
          borderRadius={radius.md}
          style={{ marginBottom: spacing.sm }}
        />

        <View style={styles.row}>
          {questions.map((item, i) => (
            <Pressable
              key={item.id}
              onPress={() => setIdx(i)}
              style={[styles.tab, i === idx ? styles.tabOn : null]}
            >
              <AppText variant="caption" color={i === idx ? "#fff" : colors.text}>
                {`${savedIdx.includes(i) ? "✓ " : ""}${item.questionNumber || `#${i + 1}`}`}
              </AppText>
            </Pressable>
          ))}
        </View>
        <AppText variant="caption" style={{ marginBottom: spacing.xs }}>
          {`上方图片是扫描增强图按题目框裁剪出的第 ${idx + 1}/${questions.length} 题（含图形/公式等材料，以图片为准）；下方文字只是 OCR 草稿，可留空或修改。`}
        </AppText>

        {/* 目标错题集 */}
        <View style={styles.card}>
          <AppText variant="caption">保存到错题集</AppText>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={collectionTitle}
              onChangeText={setCollectionTitle}
              placeholder="错题集名称（如：高二数学错题集）"
            />
            <PrimaryButton
              title={collections.length > 0 ? "选择已有" : "刷新列表"}
              variant="ghost"
              style={{ minHeight: 42, paddingHorizontal: spacing.md }}
              onPress={() => {
                if (collections.length === 0) void loadCollections();
                else setShowCollectionPicker((v) => !v);
              }}
            />
          </View>
          {collectionId ? (
            <AppText variant="caption" color={colors.primary} style={{ marginTop: spacing.xs }}>
              将保存到已有错题集：{collections.find((c) => c.id === collectionId)?.title ?? collectionId}
            </AppText>
          ) : null}
          {showCollectionPicker ? (
            <View style={{ marginTop: spacing.sm }}>
              {collections.map((c) => (
                <Pressable
                  key={c.id}
                  style={styles.optionRow}
                  onPress={() => {
                    setCollectionId(c.id);
                    setCollectionTitle(c.title);
                    setShowCollectionPicker(false);
                  }}
                >
                  <AppText variant="body">{c.title}</AppText>
                </Pressable>
              ))}
              <Pressable
                style={styles.optionRow}
                onPress={() => {
                  setCollectionId(null);
                  setShowCollectionPicker(false);
                }}
              >
                <AppText variant="caption" color={colors.primary}>＋ 新建错题集</AppText>
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* 结构化题目编辑 */}
        <View style={styles.card}>
          <AppText variant="caption">题号</AppText>
          <TextInput style={styles.input} value={questionNumber} onChangeText={setQuestionNumber} placeholder="如 1、(2)、①、第3题" />

          <AppText variant="caption">题干（OCR 草稿，可留空）</AppText>
          <TextInput style={[styles.input, styles.multiline]} multiline value={stem} onChangeText={setStem} placeholder="可不填，题目以图片为准" />

          <AppText variant="caption">选项（每行一个）</AppText>
          <TextInput style={[styles.input, styles.multiline]} multiline value={optionsText} onChangeText={setOptionsText} placeholder={"A. xxx\nB. xxx"} />

          <AppText variant="caption">科目（点选）</AppText>
          <View style={styles.chips}>
            {SUBJECTS.map((s) => (
              <Pressable key={s} onPress={() => setSubject(s)} style={[styles.chip, subject === s ? styles.chipOn : null]}>
                <AppText variant="caption" color={subject === s ? "#fff" : colors.text}>{s}</AppText>
              </Pressable>
            ))}
          </View>

          <AppText variant="caption">题型（点选）</AppText>
          <View style={styles.chips}>
            {QUESTION_TYPES.map((t) => (
              <Pressable key={t} onPress={() => setQuestionType(t)} style={[styles.chip, questionType === t ? styles.chipOn : null]}>
                <AppText variant="caption" color={questionType === t ? "#fff" : colors.text}>{QUESTION_TYPE_LABELS[t]}</AppText>
              </Pressable>
            ))}
          </View>

          <AppText variant="caption">知识点（逗号分隔）</AppText>
          <TextInput style={styles.input} value={knowledgeText} onChangeText={setKnowledgeText} placeholder="如 二次函数, 配方法" />

          <AppText variant="caption">错因（可选）</AppText>
          <TextInput style={styles.input} value={errorReason} onChangeText={setErrorReason} placeholder="如 概念不清 / 计算错误" />

          <AppText variant="caption">标签（逗号分隔）</AppText>
          <TextInput style={styles.input} value={tagsText} onChangeText={setTagsText} placeholder="如 月考, 易错" />

          <AppText variant="caption">掌握状态</AppText>
          <View style={styles.chips}>
            {MASTERY_STATUSES.filter((m) => m !== "UNKNOWN").map((m) => (
              <Pressable key={m} onPress={() => setMastery(m)} style={[styles.chip, mastery === m ? styles.chipOn : null]}>
                <AppText variant="caption" color={mastery === m ? "#fff" : colors.text}>{MASTERY_LABELS[m]}</AppText>
              </Pressable>
            ))}
          </View>
        </View>

        <View style={styles.rawBox}>
          <AppText variant="caption">OCR 原文（原始识别文本，仅作参考）</AppText>
          <AppText variant="body" style={{ marginTop: spacing.xs }}>{rawText || "（无文本）"}</AppText>
        </View>

        <PrimaryButton
          title={saving ? "保存中..." : "确认并保存到错题集"}
          onPress={() => void onSave(false)}
          loading={saving}
          style={{ marginTop: spacing.md }}
        />
        <PrimaryButton
          title="返回框选校正"
          variant="ghost"
          onPress={() => navigation.goBack()}
          style={{ marginTop: spacing.sm }}
        />

        {/* 重复题处理弹窗（内联展示，不阻塞页面状态） */}
        {duplicates.length > 0 ? (
          <View style={styles.dupBox}>
            <AppText variant="subtitle">发现疑似重复题目</AppText>
            {duplicates.map((d) => (
              <View key={d.questionId} style={styles.dupItem}>
                <AppText variant="body" numberOfLines={2}>
                  {`${d.questionNumber || "未编号"} · ${d.stemPreview}`}
                </AppText>
                <AppText variant="caption">相似度 {(d.similarity * 100).toFixed(0)}%（{d.reason}）</AppText>
                <View style={styles.row}>
                  <PrimaryButton title="合并到它" style={styles.halfBtn} onPress={() => void onMergeInto(d.questionId)} />
                  <PrimaryButton title="跳过" variant="ghost" style={styles.halfBtn} onPress={onSkipDuplicate} />
                </View>
              </View>
            ))}
            <PrimaryButton title="仍然保存为新题" variant="ghost" onPress={() => void onSave(true)} style={{ marginTop: spacing.sm }} />
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  banner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  bannerMock: { backgroundColor: "#FEF3C7" },
  bannerReal: { backgroundColor: "#D1FAE5" },
  toast: { backgroundColor: "#D1FAE5", borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  image: { width: "100%", height: 180, borderRadius: radius.md, backgroundColor: "#111827", marginBottom: spacing.sm },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  row: { flexDirection: "row", gap: spacing.sm, alignItems: "center" },
  tab: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border, marginRight: spacing.sm, marginBottom: spacing.sm },
  tabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    minHeight: 42,
    fontSize: 16,
    color: colors.text,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  multiline: { minHeight: 72, textAlignVertical: "top", paddingTop: spacing.sm },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs, marginBottom: spacing.sm },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  optionRow: { paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  rawBox: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginTop: spacing.xs },
  dupBox: { backgroundColor: "#FEF3C7", borderRadius: radius.md, padding: spacing.md, marginTop: spacing.md },
  dupItem: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.md, marginTop: spacing.sm },
  halfBtn: { flex: 1, minHeight: 42, paddingHorizontal: spacing.sm },
});
