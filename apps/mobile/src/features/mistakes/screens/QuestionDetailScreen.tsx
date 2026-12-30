import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { Question } from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getQuestionApi } from "../api/collectionsApi.js";
import {
  applyAnswerAnalysisApi,
  discardAnswerAnalysisApi,
  generateAnswerAnalysisApi,
  type GeneratedAnswerAnalysis,
} from "../api/aiApi.js";
import { QuestionCropImage } from "../components/QuestionCropImage.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesQuestionDetail">;

/**
 * 题目详情 + AI 答案解析（阶段 5）：
 * - 「生成答案解析」：调用后端 AI 服务（Mock 或真实模型），结果进入可编辑草稿区
 * - 结果展示：参考答案 / 详细解析 / 知识点 / 易错点 / 解题步骤；mock 结果顶部明确标注「模拟结果」
 * - 「采纳」：把草稿写回题目（可先人工编辑）；「放弃」：不修改题目，仅记录日志
 * - 「重新生成」：忽略缓存重新请求
 */
export function QuestionDetailScreen({ route, navigation }: Props) {
  const { questionId } = route.params;
  const [question, setQuestion] = useState<Question | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // AI 结果草稿
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [result, setResult] = useState<GeneratedAnswerAnalysis | null>(null);
  const [draftAnswer, setDraftAnswer] = useState("");
  const [draftAnalysis, setDraftAnalysis] = useState("");
  const [draftSteps, setDraftSteps] = useState("");
  const [draftKnowledge, setDraftKnowledge] = useState("");
  const [draftErrorReason, setDraftErrorReason] = useState("");
  const [applying, setApplying] = useState(false);
  const [appliedMsg, setAppliedMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = await getQuestionApi(questionId);
      setQuestion(q);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "加载失败，请重试");
    } finally {
      setLoading(false);
    }
  }, [questionId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 生成答案解析（regenerate=true 忽略缓存） */
  const generate = useCallback(
    async (regenerate = false) => {
      setGenerating(true);
      setGenError(null);
      setAppliedMsg(null);
      try {
        const res = await generateAnswerAnalysisApi(questionId, regenerate);
        setResult(res);
        // 填入可编辑草稿（用户可改后再采纳）
        setDraftAnswer(res.analysis.answer);
        setDraftAnalysis(res.analysis.analysis);
        setDraftSteps(res.analysis.solutionSteps.join("\n"));
        setDraftKnowledge(res.analysis.knowledgePoints.join(", "));
        setDraftErrorReason(res.analysis.errorReason);
      } catch (e) {
        setGenError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "生成失败，请重试");
      } finally {
        setGenerating(false);
      }
    },
    [questionId],
  );

  const adopt = useCallback(async () => {
    setApplying(true);
    setGenError(null);
    try {
      const patch = {
        answer: draftAnswer.trim(),
        analysis: draftAnalysis.trim(),
        knowledgePoints: draftKnowledge.split(/[,，、]/).map((s) => s.trim()).filter(Boolean),
        errorReason: draftErrorReason.trim(),
        solutionSteps: draftSteps.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      };
      const res = await applyAnswerAnalysisApi(questionId, patch);
      setQuestion(res.question);
      setAppliedMsg("已采纳并保存到题目");
      setResult(null);
    } catch (e) {
      setGenError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "采纳失败，请重试");
    } finally {
      setApplying(false);
    }
  }, [draftAnswer, draftAnalysis, draftKnowledge, draftErrorReason, draftSteps, questionId]);

  const discard = useCallback(() => {
    Alert.alert("放弃这次结果", "放弃后不会修改题目内容，确定吗？", [
      { text: "取消", style: "cancel" },
      {
        text: "放弃",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await discardAnswerAnalysisApi(questionId);
            } catch {
              // 日志记录失败不阻断
            }
            setResult(null);
            setAppliedMsg("已放弃本次结果");
          })();
        },
      },
    ]);
  }, [questionId]);

  if (loading) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </SafeAreaView>
    );
  }
  if (error || !question) {
    return (
      <SafeAreaView style={styles.center}>
        <ErrorBanner message={error ?? "题目不存在"} onRetry={() => void load()} />
      </SafeAreaView>
    );
  }

  const isMock = result?.mode === "mock";

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {/* 题目图片：扫描增强图按题目框裁剪（含图形/公式等材料的原题面，以图为准） */}
        {question.sourceImageId && question.cropBox ? (
          <View style={styles.card}>
            <AppText variant="caption" style={{ marginBottom: spacing.xs }}>题目图片（扫描增强图按题目框裁剪）</AppText>
            <QuestionCropImage
              sourceImageId={question.sourceImageId}
              cropBox={question.cropBox}
              maxHeight={260}
              placeholderHeight={140}
              borderRadius={radius.md}
            />
          </View>
        ) : null}

        {/* 题目信息 */}
        <View style={styles.card}>
          <AppText variant="caption">{`${question.subject ?? "未分类"} · ${question.questionNumber || "未编号"}`}</AppText>
          {question.stem ? (
            <AppText variant="body" style={{ marginTop: spacing.xs }}>{question.stem}</AppText>
          ) : question.sourceImageId && question.cropBox ? (
            <AppText variant="caption" style={{ marginTop: spacing.xs }}>（无 OCR 文字题干，以上方题目图片为准）</AppText>
          ) : (
            <AppText variant="body" style={{ marginTop: spacing.xs }}>（无题干）</AppText>
          )}
          {question.options.length > 0 ? (
            <View style={{ marginTop: spacing.sm }}>
              {question.options.map((o, i) => (
                <AppText key={i} variant="body" style={{ marginTop: 2 }}>
                  {typeof o === "string" ? o : `${o.label}. ${o.text}`}
                </AppText>
              ))}
            </View>
          ) : null}
          {question.answer ? (
            <View style={styles.savedBox}>
              <AppText variant="caption">已保存的答案</AppText>
              <AppText variant="body">{question.answer}</AppText>
            </View>
          ) : null}
          {question.analysis ? (
            <View style={styles.savedBox}>
              <AppText variant="caption">已保存的解析{question.aiGenerated ? "（AI）" : ""}</AppText>
              <AppText variant="body">{question.analysis}</AppText>
            </View>
          ) : null}
          {question.knowledgePoints.length > 0 ? (
            <AppText variant="caption" style={{ marginTop: spacing.xs }}>
              {`知识点：${question.knowledgePoints.join("、")}`}
            </AppText>
          ) : null}
        </View>

        {appliedMsg ? (
          <View style={styles.toast}>
            <AppText variant="caption" color={colors.success}>{appliedMsg}</AppText>
          </View>
        ) : null}

        {/* 生成按钮 */}
        <PrimaryButton
          title={generating ? "AI 生成中..." : question.analysis ? "重新生成答案解析" : "生成答案解析（AI）"}
          onPress={() => void generate(Boolean(question.analysis))}
          loading={generating}
        />
        {genError ? <ErrorBanner message={genError} onRetry={() => void generate(true)} /> : null}

        {/* 生成结果草稿区（用户确认后才采纳） */}
        {result ? (
          <View style={styles.resultCard}>
            <View style={[styles.modeBanner, isMock ? styles.modeMock : styles.modeReal]}>
              <AppText variant="caption" color={isMock ? "#92400E" : "#065F46"}>
                {isMock
                  ? `模拟结果 · ${result.provider}（未配置真实 AI 模型，内容不代表真实解答）`
                  : `真实结果 · ${result.provider}（${result.model}，${result.durationMs}ms${result.cached ? "，缓存" : ""}）`}
              </AppText>
              {result.warnings.length > 0 ? (
                <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }}>
                  {result.warnings[0]}
                </AppText>
              ) : null}
            </View>

            <AppText variant="caption">参考答案（可编辑）</AppText>
            <TextInput style={styles.input} value={draftAnswer} onChangeText={setDraftAnswer} multiline />

            <AppText variant="caption">详细解析（可编辑）</AppText>
            <TextInput style={[styles.input, styles.multiline]} value={draftAnalysis} onChangeText={setDraftAnalysis} multiline />

            <AppText variant="caption">解题步骤（每行一步）</AppText>
            <TextInput style={[styles.input, styles.multiline]} value={draftSteps} onChangeText={setDraftSteps} multiline />

            <AppText variant="caption">知识点（逗号分隔）</AppText>
            <TextInput style={styles.input} value={draftKnowledge} onChangeText={setDraftKnowledge} />

            <AppText variant="caption">易错点（可编辑）</AppText>
            <TextInput style={styles.input} value={draftErrorReason} onChangeText={setDraftErrorReason} />

            <View style={styles.row}>
              <PrimaryButton title={applying ? "采纳中..." : "采纳"} onPress={() => void adopt()} loading={applying} style={styles.halfBtn} />
              <PrimaryButton title="放弃" variant="ghost" onPress={discard} style={styles.halfBtn} />
            </View>
            <PrimaryButton
              title="重新生成"
              variant="ghost"
              onPress={() => void generate(true)}
              loading={generating}
              style={{ marginTop: spacing.sm }}
            />
          </View>
        ) : null}

        <PrimaryButton title="返回" variant="ghost" onPress={() => navigation.goBack()} style={{ marginTop: spacing.md }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg, padding: spacing.lg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  savedBox: { marginTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm },
  toast: { backgroundColor: "#D1FAE5", borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm },
  resultCard: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginTop: spacing.md },
  modeBanner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  modeMock: { backgroundColor: "#FEF3C7" },
  modeReal: { backgroundColor: "#D1FAE5" },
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
  row: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.xs },
  halfBtn: { flex: 1 },
});
