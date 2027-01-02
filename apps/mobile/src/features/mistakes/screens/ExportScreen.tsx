import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  EXPORT_TEMPLATES,
  EXPORT_TEMPLATE_LABELS,
  type ExportTemplate,
} from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getCollectionApi, type CollectionDetail } from "../api/collectionsApi.js";
import { createExportApi, getExportDownloadUrlApi, listExportsApi, type ExportJobDTO } from "../api/exportApi.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesExport">;

interface ExportOptionsState {
  includeAnswer: boolean;
  includeAnalysis: boolean;
  includeOriginalImage: boolean;
  includeKnowledgePoints: boolean;
  includeErrorReason: boolean;
  includeTags: boolean;
}

const OPTION_LABELS: Array<{ key: keyof ExportOptionsState; label: string }> = [
  { key: "includeAnswer", label: "答案" },
  { key: "includeAnalysis", label: "解析" },
  { key: "includeKnowledgePoints", label: "知识点" },
  { key: "includeErrorReason", label: "错因" },
  { key: "includeTags", label: "标签" },
];

/**
 * Word 导出页（阶段 7）：
 * 1. 模板选择：题目+答案+解析 / 仅题目 / 题目+解析 / 按知识点分组
 * 2. 选项：答案/解析/知识点/原图/错因/标签
 * 3. **导出前预览**（按当前模板+选项生成内容摘要，非最终排版）
 * 4. 导出 → 后端生成 .docx 存对象存储 → 下载到本地 → 分享/保存（系统分享面板）
 * 5. 导出记录列表（含下载、重新导出）
 */
export function ExportScreen({ route }: Props) {
  const { collectionId } = route.params;
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [template, setTemplate] = useState<ExportTemplate>("FULL");
  const [options, setOptions] = useState<ExportOptionsState>({
    includeAnswer: true,
    includeAnalysis: true,
    includeOriginalImage: false,
    includeKnowledgePoints: true,
    includeErrorReason: false,
    includeTags: false,
  });

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [latestFile, setLatestFile] = useState<string | null>(null);
  const [jobs, setJobs] = useState<ExportJobDTO[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const d = await getCollectionApi(collectionId);
      setDetail(d);
      try {
        setJobs(await listExportsApi(collectionId));
      } catch {
        // 记录列表失败不阻断
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "加载失败，请重试");
    } finally {
      setLoading(false);
    }
  }, [collectionId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 预览：按模板 + 选项拼出导出内容摘要（与后端 docx 规则一致） */
  const preview = useMemo(() => {
    if (!detail) return { title: "", blocks: [] as Array<{ label: string; text: string }> };
    const questions = detail.questions;
    const fields = resolvePreviewFields(template, options);
    const blocks: Array<{ label: string; text: string }> = [
      { label: "文档标题", text: detail.title },
      { label: "生成时间", text: "（导出时刻）" },
    ];

    const renderOne = (q: (typeof questions)[number], prefix: string) => {
      const hasCrop = Boolean(q.sourceImageId && q.cropBox);
      if (hasCrop) {
        blocks.push({ label: `${prefix}题目`, text: "原题图（扫描裁剪图直接嵌入 Word，不转文字，保留图形与排版）" });
      } else {
        blocks.push({ label: `${prefix}题干`, text: q.stem || "（无题干）" });
        if (q.options.length > 0) {
          blocks.push({ label: "选项", text: q.options.map((o) => (typeof o === "string" ? o : `${o.label}. ${o.text}`)).join("\n") });
        }
      }
      if (fields.answer && q.answer) blocks.push({ label: "答案", text: q.answer });
      if (fields.analysis && q.analysis) blocks.push({ label: "解析", text: q.analysis });
      if (fields.knowledge && q.knowledgePoints.length > 0) blocks.push({ label: "知识点", text: q.knowledgePoints.join("、") });
      if (fields.errorReason && q.errorReason) blocks.push({ label: "错因", text: q.errorReason });
      if (fields.tags && q.tags.length > 0) blocks.push({ label: "标签", text: q.tags.join("、") });
    };

    if (template === "BY_KNOWLEDGE") {
      const groups = new Map<string, typeof questions>();
      for (const q of questions) {
        const kps = q.knowledgePoints.length > 0 ? q.knowledgePoints : ["未分类"];
        for (const kp of kps) {
          const arr = groups.get(kp) ?? [];
          arr.push(q);
          groups.set(kp, arr);
        }
      }
      for (const [kp, qs] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh"))) {
        blocks.push({ label: `分组 · ${kp}`, text: `${qs.length} 题` });
        qs.forEach((q, i) => renderOne(q, `${q.questionNumber || i + 1}. `));
      }
    } else {
      questions.forEach((q, i) => renderOne(q, `${q.questionNumber || i + 1}. `));
    }
    return { title: detail.title, blocks };
  }, [detail, template, options]);

  /** 导出：后端生成 → 下载 → 系统分享/保存 */
  const onExport = useCallback(async () => {
    setExporting(true);
    setExportError(null);
    setLatestFile(null);
    try {
      const res = await createExportApi(collectionId, { template, options });
      if (!res.downloadUrl) {
        setExportError("导出未返回下载链接，请查看导出记录或重试");
        setJobs(await listExportsApi(collectionId).catch(() => jobs));
        return;
      }
      await downloadAndShare(res.downloadUrl, `xueyu-${detail?.title ?? "错题集"}-${Date.now()}.docx`, setLatestFile);
      setJobs(await listExportsApi(collectionId).catch(() => jobs));
    } catch (e) {
      const msg =
        e instanceof ApiError
          ? e.code === "EXPORT_FAILED"
            ? e.message
            : `导出失败：${e.message}`
          : e instanceof Error
            ? e.message
            : "导出失败，请重试";
      setExportError(msg);
    } finally {
      setExporting(false);
    }
  }, [collectionId, template, options, detail, jobs]);

  /** 重新下载某个历史导出的文件并分享 */
  const onRedownload = useCallback(async (job: ExportJobDTO) => {
    setExportError(null);
    try {
      const { url } = await getExportDownloadUrlApi(job.id);
      await downloadAndShare(url, `xueyu-export-${job.id}.docx`, setLatestFile);
    } catch (e) {
      setExportError(e instanceof ApiError ? e.message : "下载失败，请重试");
    }
  }, []);

  if (loading) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}

        <AppText variant="title">{detail?.title ?? "错题集"}</AppText>
        <AppText variant="caption" style={{ marginBottom: spacing.md }}>
          共 {detail?.questions.length ?? 0} 道题 · 导出为 Word（.docx）
        </AppText>

        {/* 模板 */}
        <View style={styles.card}>
          <AppText variant="caption">导出模板</AppText>
          <View style={styles.chips}>
            {EXPORT_TEMPLATES.map((t) => (
              <Pressable key={t} style={[styles.chip, template === t ? styles.chipOn : null]} onPress={() => setTemplate(t)}>
                <AppText variant="caption" color={template === t ? "#fff" : colors.text}>{EXPORT_TEMPLATE_LABELS[t]}</AppText>
              </Pressable>
            ))}
          </View>

          <AppText variant="caption" style={{ marginTop: spacing.sm }}>导出选项</AppText>
          <View style={styles.chips}>
            {OPTION_LABELS.map(({ key, label }) => {
              // 某些模板下选项无意义（如「仅题目」强制不含答案/解析）
              const fixedOff = template === "STEM_ONLY" && key !== "includeOriginalImage";
              const on = options[key] && !fixedOff;
              return (
                <Pressable
                  key={key}
                  style={[styles.chip, on ? styles.chipOn : null, fixedOff ? { opacity: 0.35 } : null]}
                  disabled={fixedOff}
                  onPress={() => setOptions((o) => ({ ...o, [key]: !o[key] }))}
                >
                  <AppText variant="caption" color={on && !fixedOff ? "#fff" : colors.text}>{`${on && !fixedOff ? "✓ " : ""}${label}`}</AppText>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* 预览 */}
        <View style={styles.card}>
          <AppText variant="subtitle" style={{ marginBottom: spacing.sm }}>导出预览（内容摘要）</AppText>
          {preview.blocks.map((b, i) => (
            <View key={`${b.label}_${i}`} style={styles.previewRow}>
              <AppText variant="caption" color={colors.textSecondary} style={styles.previewLabel}>{b.label}</AppText>
              <AppText variant="body" style={{ flex: 1 }}>{b.text}</AppText>
            </View>
          ))}
          <AppText variant="caption" color={colors.textTertiary} style={{ marginTop: spacing.sm }}>
            预览仅展示摘要，最终排版以导出的 .docx 为准。
          </AppText>
        </View>

        {exportError ? <ErrorBanner message={exportError} onRetry={() => void onExport()} /> : null}
        {latestFile ? (
          <View style={styles.toast}>
            <AppText variant="caption" color={colors.success}>{`已导出并保存到：${latestFile}`}</AppText>
            <AppText variant="caption" color={colors.textSecondary}>可在系统分享面板中选择「保存到文件」或发送给其他应用</AppText>
          </View>
        ) : null}

        <PrimaryButton title={exporting ? "正在生成 Word..." : "导出 Word 并分享"} onPress={() => void onExport()} loading={exporting} />
        <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: spacing.sm }}>
          导出失败会给出明确提示；文件保存在对象存储，下载链接 5 分钟内有效。
        </AppText>

        {/* 导出记录 */}
        <AppText variant="subtitle" style={{ marginTop: spacing.xl, marginBottom: spacing.sm }}>导出记录</AppText>
        {jobs.length === 0 ? (
          <AppText variant="caption">还没有导出记录</AppText>
        ) : (
          jobs.map((j) => (
            <View key={j.id} style={styles.jobCard}>
              <AppText variant="body">{`${EXPORT_TEMPLATE_LABELS[j.template as ExportTemplate] ?? j.template} · ${j.status}`}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{`${new Date(j.createdAt).toLocaleString()}${j.errorMessage ? ` · ${j.errorMessage}` : ""}`}</AppText>
              {j.status === "SUCCEEDED" ? (
                <PrimaryButton title="重新下载 / 分享" variant="ghost" onPress={() => void onRedownload(j)} style={{ marginTop: spacing.xs, minHeight: 40 }} />
              ) : null}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** 预览用的字段开关（与后端 resolveFields 一致） */
interface PreviewFields {
  answer: boolean;
  analysis: boolean;
  knowledge: boolean;
  errorReason: boolean;
  tags: boolean;
  image: boolean;
}

function resolvePreviewFields(template: ExportTemplate, opt: ExportOptionsState): PreviewFields {
  const base: PreviewFields = {
    answer: opt.includeAnswer,
    analysis: opt.includeAnalysis,
    knowledge: opt.includeKnowledgePoints,
    errorReason: opt.includeErrorReason,
    tags: opt.includeTags,
    image: opt.includeOriginalImage,
  };
  if (template === "STEM_ONLY") {
    return { ...base, answer: false, analysis: false, knowledge: false, errorReason: false, tags: false };
  }
  if (template === "Q_AND_ANALYSIS") {
    return { ...base, answer: false };
  }
  return base;
}

/** 下载 docx 到本地并尝试调起系统分享（expo-file-system 58 的 File API） */
async function downloadAndShare(
  url: string,
  filename: string,
  setLatestFile: (p: string | null) => void,
): Promise<void> {
  let localUri: string;
  try {
    const dest = new File(Paths.cache, filename);
    const downloaded = await File.downloadFileAsync(url, dest, { idempotent: true });
    localUri = (downloaded as unknown as { uri?: string }).uri ?? dest.uri;
    setLatestFile(localUri);
  } catch {
    throw new Error("文件下载失败，请检查网络后重试");
  }
  try {
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(localUri, {
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        dialogTitle: "分享 / 保存 Word 文档",
        UTI: "org.openxmlformats.wordprocessingml.document",
      });
    } else {
      Alert.alert("已保存", `文件已保存到：${localUri}`);
    }
  } catch {
    Alert.alert("已保存", `文件已保存，但无法打开分享面板：${localUri}`);
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  previewRow: { flexDirection: "row", gap: spacing.sm, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.border },
  previewLabel: { width: 72 },
  toast: { backgroundColor: "#D1FAE5", borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm },
  jobCard: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm },
});
