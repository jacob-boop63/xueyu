import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getQuestionApi } from "../api/collectionsApi.js";
import { applyAnswerAnalysisApi, generateAnswerAnalysisApi } from "../api/aiApi.js";
import { createExportApi } from "../api/exportApi.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesStudyDocs">;

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface DocSlot {
  key: "original" | "analysis";
  title: string;
  desc: string;
  uri: string | null;
  jobId: string | null;
  error: string | null;
}

interface AiSummary {
  total: number;
  generated: number;
  reused: number;
  mock: number;
  failed: number;
  messages: string[];
}

/**
 * 生成错题文档页（v0.6.0）：拍一次 → 人工确认题目框并保存 → 自动生成两份 Word：
 * 1) 原题文档：每道题以「扫描增强图按题目框裁剪出的图片」直接嵌入，不转文字（保留坐标图/仪器图/选项排版）
 * 2) 解析文档：原题图 + DeepSeek 标准答案 + 解析 + 知识点（DeepSeek 视觉模型直接看图解题，不依赖转写文本）
 */
export function StudyDocsScreen({ route, navigation }: Props) {
  const { collectionId, questionIds } = route.params;
  const [running, setRunning] = useState(true);
  const [progress, setProgress] = useState("准备生成...");
  const [error, setError] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocSlot[]>([
    {
      key: "original",
      title: "原题文档",
      desc: "每道题直接嵌入扫描裁剪图（不转文字），坐标图、仪器图与选项排版原样保留",
      uri: null,
      jobId: null,
      error: null,
    },
    {
      key: "analysis",
      title: "解析文档",
      desc: "原题图 + DeepSeek 标准答案、解析与知识点（看图生成）",
      uri: null,
      jobId: null,
      error: null,
    },
  ]);
  const [ai, setAi] = useState<AiSummary | null>(null);
  const startedRef = useRef(false);

  const patchDoc = useCallback((key: DocSlot["key"], patch: Partial<DocSlot>) => {
    setDocs((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  }, []);

  const run = useCallback(async () => {
    setRunning(true);
    setError(null);
    setAi(null);
    setDocs((prev) => prev.map((d) => ({ ...d, uri: null, error: null })));
    try {
      // ---- 1) DeepSeek 看图解析：缺答案/解析的题逐题生成并写回题目 ----
      const summary: AiSummary = { total: questionIds.length, generated: 0, reused: 0, mock: 0, failed: 0, messages: [] };
      for (let i = 0; i < questionIds.length; i++) {
        const id = questionIds[i]!;
        setProgress(`正在检查题目 ${i + 1}/${questionIds.length}...`);
        let q = null;
        try {
          q = await getQuestionApi(id);
        } catch {
          q = null;
        }
        if (q && q.answer && q.analysis) {
          summary.reused += 1;
          continue;
        }
        setProgress(`DeepSeek 正在看图解答第 ${i + 1}/${questionIds.length} 题...`);
        try {
          const gen = await generateAnswerAnalysisApi(id);
          if (gen.mode === "mock") summary.mock += 1;
          if (gen.warnings.length > 0 && summary.messages.length < 3) summary.messages.push(gen.warnings[0]!);
          if (!gen.analysis.answer && !gen.analysis.analysis) {
            summary.failed += 1;
            continue;
          }
          await applyAnswerAnalysisApi(id, {
            answer: gen.analysis.answer,
            analysis: gen.analysis.analysis,
            knowledgePoints: gen.analysis.knowledgePoints,
            ...(gen.analysis.solutionSteps.length > 0 ? { solutionSteps: gen.analysis.solutionSteps } : {}),
          });
          summary.generated += 1;
        } catch (e) {
          summary.failed += 1;
          const msg = e instanceof ApiError ? e.message : e instanceof Error ? e.message : "生成失败";
          if (summary.messages.length < 3) summary.messages.push(`第 ${i + 1} 题解析失败：${msg}`);
        }
      }
      setAi(summary);

      // ---- 2) 生成两份 Word：原题文档（仅原题图）+ 解析文档（原题图 + 答案 + 解析） ----
      setProgress("正在生成原题文档（原题图版）...");
      const original = await createExportApi(collectionId, { template: "STEM_ONLY", options: { includeOriginalImage: false } });
      const originalUri = original.downloadUrl ? await downloadDoc(original.downloadUrl, `xueyu-original-${Date.now()}.docx`) : null;
      patchDoc("original", {
        uri: originalUri,
        jobId: original.job.id,
        error: originalUri ? null : original.job.errorMessage ?? "导出未返回下载链接",
      });

      setProgress("正在生成解析文档（原题图 + 答案 + 解析）...");
      const analysis = await createExportApi(collectionId, {
        template: "FULL",
        options: { includeAnswer: true, includeAnalysis: true, includeKnowledgePoints: true, includeOriginalImage: false },
      });
      const analysisUri = analysis.downloadUrl ? await downloadDoc(analysis.downloadUrl, `xueyu-analysis-${Date.now()}.docx`) : null;
      patchDoc("analysis", {
        uri: analysisUri,
        jobId: analysis.job.id,
        error: analysisUri ? null : analysis.job.errorMessage ?? "导出未返回下载链接",
      });

      void logEvent("study_docs_ready", {
        collectionId,
        count: questionIds.length,
        generated: summary.generated,
        mock: summary.mock,
        failed: summary.failed,
      });
      if (!originalUri && !analysisUri) throw new Error("文档生成失败，请稍后重试");
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : e instanceof Error ? e.message : "生成失败，请重试";
      setError(msg);
      void logEvent("study_docs_failed", { collectionId, message: msg });
    } finally {
      setRunning(false);
    }
  }, [collectionId, questionIds, patchDoc]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const anyReady = docs.some((d) => Boolean(d.uri));

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        <AppText variant="title">生成错题文档</AppText>
        <AppText variant="caption" style={{ marginTop: 2, marginBottom: spacing.md }}>
          {`本批 ${questionIds.length} 道题 → 原题文档 + 解析文档（Word）。题目以扫描裁剪图嵌入，不转文字。`}
        </AppText>

        {running ? (
          <View style={styles.runningCard}>
            <ActivityIndicator color={colors.primary} size="large" />
            <AppText variant="body" style={{ marginTop: spacing.md, textAlign: "center" }}>{progress}</AppText>
            <AppText variant="caption" style={{ marginTop: spacing.sm, textAlign: "center" }}>
              DeepSeek 看图解析约每题 2~5 秒；随后生成两份 Word 并下载到本机。
            </AppText>
          </View>
        ) : null}

        {error ? <ErrorBanner message={error} onRetry={() => void run()} /> : null}

        {!running && ai ? (
          <View style={styles.card}>
            <AppText variant="subtitle">DeepSeek 解析结果</AppText>
            <AppText variant="body" style={{ marginTop: spacing.xs }}>
              {`共 ${ai.total} 题：本次生成 ${ai.generated} 题${ai.reused > 0 ? `，沿用已有解析 ${ai.reused} 题` : ""}${
                ai.failed > 0 ? `，失败 ${ai.failed} 题` : ""
              }${ai.mock > 0 ? `（其中 ${ai.mock} 题为模拟结果，未配置真实 AI）` : ""}`}
            </AppText>
            {ai.messages.length > 0 ? (
              <View style={{ marginTop: spacing.sm }}>
                {ai.messages.map((m, i) => (
                  <AppText key={i} variant="caption" color={ai.mock > 0 ? "#92400E" : colors.textSecondary} style={{ marginTop: 2 }}>
                    {m}
                  </AppText>
                ))}
              </View>
            ) : null}
            <AppText variant="caption" color={colors.textTertiary} style={{ marginTop: spacing.sm }}>
              解析由 DeepSeek 视觉模型直接看裁剪图生成（含图形/仪器/选项），不依赖 OCR 转写文字。
            </AppText>
          </View>
        ) : null}

        {docs.map((d) => (
          <View key={d.key} style={styles.docCard}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <AppText variant="subtitle">{d.title}</AppText>
              {d.uri ? (
                <AppText variant="caption" color={colors.success}>已生成</AppText>
              ) : running ? (
                <AppText variant="caption" color={colors.textSecondary}>等待中...</AppText>
              ) : d.error ? (
                <AppText variant="caption" color={colors.danger}>生成失败</AppText>
              ) : null}
            </View>
            <AppText variant="caption" style={{ marginTop: spacing.xs }}>{d.desc}</AppText>
            {d.error ? (
              <AppText variant="caption" color={colors.danger} style={{ marginTop: spacing.xs }}>{d.error}</AppText>
            ) : null}
            <PrimaryButton
              title={`打开 / 分享 · ${d.title}`}
              variant="ghost"
              onPress={() => d.uri && void shareDoc(d.uri, d.title)}
              disabled={!d.uri}
              style={{ marginTop: spacing.md }}
            />
          </View>
        ))}

        {anyReady ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ marginBottom: spacing.md }}>
            点上方按钮后可在系统面板里「保存到文件」或发送到微信等；两份文档也已记入错题集的导出记录，可随时重新下载。
          </AppText>
        ) : null}

        <PrimaryButton
          title={running ? "正在生成..." : "返回错题集"}
          onPress={() => navigation.navigate("MistakesCollections")}
          disabled={running}
          style={{ marginTop: spacing.sm }}
        />
        {!running ? (
          <PrimaryButton
            title="重新生成（重新调用 AI 并导出）"
            variant="ghost"
            onPress={() => void run()}
            style={{ marginTop: spacing.sm }}
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/** 下载 docx 到缓存目录（原生下载，支持含签名参数的 URL） */
async function downloadDoc(url: string, filename: string): Promise<string> {
  try {
    const dest = new File(Paths.cache, filename);
    const downloaded = await File.downloadFileAsync(url, dest, { idempotent: true });
    return (downloaded as unknown as { uri?: string }).uri ?? dest.uri;
  } catch {
    throw new Error("文档下载失败，请检查网络后重试");
  }
}

async function shareDoc(uri: string, title: string): Promise<void> {
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(uri, {
        mimeType: DOCX_MIME,
        dialogTitle: `分享 / 保存${title}`,
        UTI: "org.openxmlformats.wordprocessingml.document",
      });
    } else {
      Alert.alert("已保存", `文件已保存到：${uri}`);
    }
  } catch {
    Alert.alert("已保存", `文件已保存，但无法打开分享面板：${uri}`);
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  runningCard: { backgroundColor: colors.surface, borderRadius: radius.md, paddingVertical: spacing.xxl, paddingHorizontal: spacing.lg, alignItems: "center", marginBottom: spacing.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  docCard: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
});
