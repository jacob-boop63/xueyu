import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  MASTERY_LABELS,
  MASTERY_STATUSES,
  QUESTION_TYPES,
  QUESTION_TYPE_LABELS,
  SUBJECTS,
  type DetectedQuestion,
  type MasteryStatus,
  type QuestionOption,
  type QuestionType,
} from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { createCollectionApi, listCollectionsApi, saveQuestionApi } from "../api/collectionsApi.js";
import { QuestionCropImage } from "../components/QuestionCropImage.js";
import { markBatchSaved } from "../state/photoStore.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesConfirm">;

interface QuestionDraft {
  questionNumber: string;
  stem: string;
  optionsText: string;
}

/** 收集某道题对应的 OCR 文本块（由框选校正传入的 blockIds 决定） */
function blocksTextFor(question: { blockIds: string[] }, rawBlocks?: Record<string, string>): string {
  if (!rawBlocks) return "";
  const picked = question.blockIds.map((id) => rawBlocks[id]).filter((t): t is string => Boolean(t));
  return picked.join("\n");
}

/** 把 OCR 原文拆成题目/选项的简化草稿（仅作预填，题目本身以图片为准，用户可改可留空） */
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
  const stem = stemLines
    .join("\n")
    .replace(/^第?\s*[0-9０-９一二三四五六七八九十①-⑳]+\s*[题.、．)）:：]?\s*/u, "")
    .trim();
  const options = optionLines.map((l) => l.replace(/^[A-DＡ-Ｄ]\s*[.、．)）:：]?\s*/, "").trim()).filter(Boolean);
  return { stem, options };
}

function makeDraft(q: DetectedQuestion, rawBlocks?: Record<string, string>): QuestionDraft {
  const d = draftFromOcr(blocksTextFor(q, rawBlocks), q.questionNumber);
  return { questionNumber: q.questionNumber, stem: d.stem, optionsText: d.options.join("\n") };
}

/**
 * 确认题目页（v0.6.0）：
 * - 上面逐题 tab 校对每道题的原题图（扫描增强图按题目框裁剪）与 OCR 草稿（可留空/可修改）
 * - 主按钮「确认这 N 道题并生成 Word 文档」一次保存全部题目（不再逐题点保存），
 *   随后进入「生成错题文档」页：DeepSeek 看原题图生成答案与解析 → 自动产出两份 Word（原题文档 + 解析文档）
 */
export function QuestionConfirmScreen({ route, navigation }: Props) {
  const { fileId, questions, rawText, rawBlocks, mode, provider, questionMedia, subject: subjectIn } = route.params;

  const [idx, setIdx] = useState(0);
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => questions.map((q) => makeDraft(q, rawBlocks)));
  /** 已保存题目的云端 id（下标 → id）；部分失败重试时用于跳过已存题 */
  const savedIdsRef = useRef<Record<number, string>>({});
  const [savedIdx, setSavedIdx] = useState<number[]>([]);

  const curQ = questions[idx] ?? questions[0]!;
  const draft = drafts[idx] ?? makeDraft(curQ, rawBlocks);
  const activeMedia = questionMedia?.[curQ.id];
  const activeFileId = activeMedia?.fileId ?? fileId;

  const updateDraft = useCallback(
    (patch: Partial<QuestionDraft>) => {
      setDrafts((prev) => prev.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
    },
    [idx],
  );

  // ---- 本批共用字段 ----
  const [subject, setSubject] = useState<string>(subjectIn || "数学");
  const [questionType, setQuestionType] = useState<QuestionType>("single_choice");
  const [knowledgeText, setKnowledgeText] = useState("");
  const [errorReason, setErrorReason] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [mastery, setMastery] = useState<MasteryStatus>("NEW");

  // ---- 目标错题集 ----
  const [collections, setCollections] = useState<Array<{ id: string; title: string }>>([]);
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [showCollectionPicker, setShowCollectionPicker] = useState(false);
  const [collectionTitle, setCollectionTitle] = useState("我的错题集");

  const [saving, setSaving] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState<string | null>(null);

  /** 确保目标集合存在（没有则创建「我的错题集」/ 用户起的名字） */
  const ensureCollection = useCallback(async (): Promise<string> => {
    if (collectionId) return collectionId;
    const created = await createCollectionApi({ title: collectionTitle.trim() || "我的错题集", subject });
    setCollectionId(created.id);
    return created.id;
  }, [collectionId, collectionTitle, subject]);

  /** 加载已有集合列表（失败不打断：仍可新建默认集合） */
  const loadCollections = useCallback(async () => {
    try {
      const list = await listCollectionsApi();
      setCollections(list.map((c) => ({ id: c.id, title: c.title })));
    } catch {
      // ignore：保存时会自动新建
    }
  }, []);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  /** 一次保存全部确认题目（force=true：不再逐题弹重复拦截，避免图片题空题干判重卡住流程） */
  const onConfirmAll = useCallback(async () => {
    setError(null);
    setSavedToast(null);
    setSaving(true);
    try {
      const cid = await ensureCollection();
      for (let i = 0; i < questions.length; i++) {
        if (savedIdsRef.current[i]) continue;
        const q = questions[i]!;
        const d = drafts[i] ?? makeDraft(q, rawBlocks);
        const media = questionMedia?.[q.id];
        const srcId = media?.fileId ?? fileId;
        const hasPicture = Boolean(srcId && q.bbox);
        if (!d.stem.trim() && !hasPicture) {
          throw new Error(`第 ${i + 1} 题既没有题目图片也没有题干，请返回调整题目框`);
        }
        setProgressText(`正在保存第 ${i + 1}/${questions.length} 题...`);
        const res = await saveQuestionApi(cid, {
          questionNumber: d.questionNumber.trim(),
          stem: d.stem.trim(),
          options: d.optionsText
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .map((t, j) => ({ label: String.fromCharCode(65 + j), text: t })),
          subject,
          questionType,
          knowledgePoints: knowledgeText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
          errorReason: errorReason.trim() || null,
          tags: tagsText.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
          rawOcrText: (blocksTextFor(q, rawBlocks) || rawText || "").slice(0, 19000) || null,
          cropBox: q.bbox,
          sourceImageId: srcId,
          masteryStatus: mastery,
          status: "CONFIRMED",
          force: true,
        });
        if (!res.saved) throw new Error(`第 ${i + 1} 题保存被拦截，请重试`);
        savedIdsRef.current[i] = res.question.id;
        setSavedIdx((prev) => (prev.includes(i) ? prev : [...prev, i]));
        void logEvent("question_saved", { questionId: res.question.id, questionNumber: res.question.questionNumber, idx: i });
      }
      // 这批照片已整理成错题集：保留「日期-学科」文件夹
      void markBatchSaved();
      const orderedIds = questions.map((_, i) => savedIdsRef.current[i]).filter((v): v is string => Boolean(v));
      void logEvent("batch_confirmed", { collectionId: cid, count: orderedIds.length, total: questions.length });
      navigation.navigate("MistakesStudyDocs", { collectionId: cid, questionIds: orderedIds });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "保存失败，请重试");
    } finally {
      setSaving(false);
      setProgressText(null);
    }
  }, [
    ensureCollection,
    questions,
    drafts,
    rawBlocks,
    rawText,
    questionMedia,
    fileId,
    subject,
    questionType,
    knowledgeText,
    errorReason,
    tagsText,
    mastery,
    navigation,
  ]);

  const remaining = useMemo(() => questions.length - savedIdx.length, [questions.length, savedIdx.length]);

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
          cropBox={curQ.bbox}
          maxHeight={240}
          placeholderHeight={150}
          borderRadius={radius.md}
          style={{ marginBottom: spacing.sm }}
        />

        <View style={styles.row}>
          {questions.map((item, i) => (
            <Pressable key={item.id} onPress={() => setIdx(i)} style={[styles.tab, i === idx ? styles.tabOn : null]}>
              <AppText variant="caption" color={i === idx ? "#fff" : colors.text}>
                {`${savedIdx.includes(i) ? "✓ " : ""}${drafts[i]?.questionNumber || `#${i + 1}`}`}
              </AppText>
            </Pressable>
          ))}
        </View>
        <AppText variant="caption" style={{ marginBottom: spacing.xs }}>
          {`上方图片是扫描增强图按题目框裁剪出的第 ${idx + 1}/${questions.length} 题原题图（Word 中直接嵌入这张图，不转文字）；下方 OCR 草稿仅作检索，可留空或修改。`}
        </AppText>

        {/* 目标错题集 */}
        <View style={styles.card}>
          <AppText variant="caption">保存到错题集</AppText>
          <View style={styles.row}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={collectionTitle}
              onChangeText={setCollectionTitle}
              placeholder="错题集名称（如：我的错题集）"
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

        {/* 结构化题目编辑（本批共用：科目/题型/知识点/错因/标签/掌握状态） */}
        <View style={styles.card}>
          <AppText variant="caption">题号</AppText>
          <TextInput
            style={styles.input}
            value={draft.questionNumber}
            onChangeText={(t) => updateDraft({ questionNumber: t })}
            placeholder="如 1、(2)、①、第3题"
          />

          <AppText variant="caption">题干（OCR 草稿，可留空；题目以图片为准）</AppText>
          <TextInput
            style={[styles.input, styles.multiline]}
            multiline
            value={draft.stem}
            onChangeText={(t) => updateDraft({ stem: t })}
            placeholder="可不填，题目以图片为准"
          />

          <AppText variant="caption">选项（每行一个，可留空）</AppText>
          <TextInput
            style={[styles.input, styles.multiline]}
            multiline
            value={draft.optionsText}
            onChangeText={(t) => updateDraft({ optionsText: t })}
            placeholder={"A. xxx\nB. xxx"}
          />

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

        <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: spacing.md, textAlign: "center" }}>
          {savedIdx.length > 0
            ? `已保存 ${savedIdx.length}/${questions.length} 题，点下方按钮保存剩余 ${remaining} 题并继续生成 Word。`
            : `点下方按钮将一次保存这 ${questions.length} 道题，并自动生成「原题文档 + 解析文档」两份 Word。`}
        </AppText>
        <PrimaryButton
          title={saving ? progressText ?? "正在保存..." : `确认这 ${questions.length} 道题并生成 Word 文档`}
          onPress={() => void onConfirmAll()}
          loading={saving}
          disabled={saving}
          style={{ marginTop: spacing.sm }}
        />
        <PrimaryButton
          title="返回调整题目框"
          variant="ghost"
          onPress={() => navigation.goBack()}
          disabled={saving}
          style={{ marginTop: spacing.sm }}
        />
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
});
