import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { AiMode, DetectedQuestion, MergedQuestion } from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getFileUrl } from "../api/mistakesApi.js";
import { recognizePagesApi, scanFileApi } from "../api/ocrApi.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesMultiPage">;

/** 单页的处理结果（扫描增强后） */
interface PreparedPage {
  pageIndex: number;
  /** 扫描增强后的图片 fileId（扫描失败时为原图 fileId） */
  fileId: string;
  /** 本地原图（远程签名图还没取到时的兜底显示） */
  localUri: string;
  /** 处理后的远程签名 URL */
  imageUrl: string | null;
  width: number | null;
  height: number | null;
  qualityOk: boolean;
  qualityReason: string | null;
  scanFailed: boolean;
}

const REASON_TEXT: Record<string, string> = {
  blurry: "画面模糊",
  too_dark: "光线太暗",
  too_bright: "画面过曝",
  too_small: "分辨率太小",
};

type Phase = "scanning" | "recognizing" | "ready" | "error" | "idle";

/**
 * 多页合并识别页（多张照片时进入）：
 * 1) 逐页「扫描」：自动裁切纸页 + 灰度锐化增强 + 去彩色手写（后端 sharp 处理）
 * 2) 拍摄质量检测：模糊/过暗/过曝/太小 → 弹窗建议重拍（可坚持继续）
 * 3) 多页连排 OCR + 后端按 1.→(1)→① 层级归组，并把跨页续接的块合并进同一道题
 * 4) 页面预览（框随题高亮）→ 可在列表里改题号 / 移除误判题 → 逐题确认保存
 */
export function MultiPageReviewScreen({ route, navigation }: Props) {
  const pagesIn = route.params.pages;

  const [phase, setPhase] = useState<Phase>("scanning");
  const [stageText, setStageText] = useState("准备中...");
  const [error, setError] = useState<string | null>(null);

  const [pages, setPages] = useState<PreparedPage[]>([]);
  const [merged, setMerged] = useState<MergedQuestion[]>([]);
  const [rawBlocks, setRawBlocks] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<AiMode>("mock");
  const [provider, setProvider] = useState("mock");
  const [qualityWarn, setQualityWarn] = useState<string | null>(null);

  const [pageIndex, setPageIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const screenW = Dimensions.get("window").width;
  const canvasW = screenW - spacing.lg * 2;

  const currentPage = pages.find((p) => p.pageIndex === pageIndex) ?? pages[0] ?? null;
  const currentAspect = useMemo(() => {
    if (currentPage?.width && currentPage?.height) {
      return Math.min(2.2, Math.max(0.5, currentPage.height / currentPage.width));
    }
    return 1.25;
  }, [currentPage]);
  const maxCanvasH = Dimensions.get("window").height * 0.42;
  const canvasH = Math.max(140, Math.min(Math.round(canvasW * currentAspect), Math.round(maxCanvasH)));

  /** 模糊/过暗等质量问题 → 弹窗让用户决定重拍还是继续 */
  const askRetake = useCallback((desc: string): Promise<"retake" | "continue"> => {
    return new Promise((resolve) => {
      Alert.alert(
        "照片不够清晰，建议重拍",
        `${desc}。\n正对纸页、光线充足、拿稳手机，识别会更准。`,
        [
          { text: "仍然继续", onPress: () => resolve("continue") },
          { text: "去重拍", style: "cancel", onPress: () => resolve("retake") },
        ],
        { cancelable: false },
      );
    });
  }, []);

  /** 主流程：逐页扫描 → 质量校验 → 多页识别合并 */
  const run = useCallback(async () => {
    setError(null);
    setQualityWarn(null);
    setMerged([]);
    setSelectedId(null);

    // 1) 逐页扫描增强
    setPhase("scanning");
    const prepared: PreparedPage[] = [];
    for (let i = 0; i < pagesIn.length; i++) {
      const p = pagesIn[i]!;
      setStageText(`正在扫描第 ${i + 1}/${pagesIn.length} 页：裁切纸页、增强清晰度、去彩色笔迹...`);
      try {
        const scan = await scanFileApi({ fileId: p.fileId, autoCrop: true, enhance: true, removeInk: true });
        prepared.push({
          pageIndex: i,
          fileId: scan.fileId,
          localUri: p.localUri,
          imageUrl: null,
          width: scan.width,
          height: scan.height,
          qualityOk: scan.quality?.ok !== false,
          qualityReason: scan.quality?.reason ?? null,
          scanFailed: false,
        });
      } catch {
        // 单页扫描失败不阻断：退回原图继续识别
        prepared.push({
          pageIndex: i,
          fileId: p.fileId,
          localUri: p.localUri,
          imageUrl: null,
          width: null,
          height: null,
          qualityOk: true,
          qualityReason: null,
          scanFailed: true,
        });
      }
    }
    setPages(prepared);

    // 2) 质量预警
    const bad = prepared.filter((p) => !p.qualityOk);
    if (bad.length > 0) {
      const desc = bad
        .map((p) => `第 ${p.pageIndex + 1} 页：${REASON_TEXT[p.qualityReason ?? ""] ?? "不够清晰"}`)
        .join("；");
      const choice = await askRetake(desc);
      if (choice === "retake") {
        setPhase("idle");
        navigation.navigate("MistakesCapture");
        return;
      }
      setQualityWarn(`以下页面清晰度不足，识别结果可能不准：${desc}`);
    }

    // 3) 多页 OCR + 层级/跨页合并
    setPhase("recognizing");
    setStageText(`正在识别 ${prepared.length} 页文字并合并跨页题目...`);
    try {
      const res = await recognizePagesApi({ pages: prepared.map((p) => ({ fileId: p.fileId })) });

      // rawBlocks：键 `${pageIndex}:${blockId}`，供确认页按题取文本
      const rb: Record<string, string> = {};
      res.pages.forEach((pg, i) => {
        for (const b of pg.blocks) rb[`${i}:${b.id}`] = b.text;
      });
      setRawBlocks(rb);
      setMode(res.mode);
      setProvider(res.provider);

      const list = res.merged.filter((q) => q.blocks.length > 0);
      setMerged(list);
      setSelectedId(list[0]?.id ?? null);
      setPageIndex(list[0]?.pages[0] ?? 0);
      setPhase("ready");

      // 异步拿每页增强图的签名 URL 用于显示（失败则继续显示本地原图）
      void (async () => {
        const urls = await Promise.all(
          prepared.map(async (p) => {
            try {
              const { url } = await getFileUrl(p.fileId);
              return { idx: p.pageIndex, url };
            } catch {
              return { idx: p.pageIndex, url: null };
            }
          }),
        );
        setPages((prev) =>
          prev.map((p) => {
            const hit = urls.find((u) => u.idx === p.pageIndex);
            return hit?.url ? { ...p, imageUrl: hit.url } : p;
          }),
        );
      })();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "识别失败，请重试");
      setPhase("error");
    }
  }, [pagesIn, navigation, askRetake]);

  useEffect(() => {
    void run();
    // 只在进入页面时跑一次；重新识别通过「重新识别」按钮触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectQuestion = useCallback((q: MergedQuestion) => {
    setSelectedId(q.id);
    if (q.pages[0] !== undefined) setPageIndex(q.pages[0]);
  }, []);

  const removeQuestion = useCallback((id: string) => {
    setMerged((prev) => prev.filter((q) => q.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  }, []);

  const renameQuestion = useCallback((id: string, text: string) => {
    setMerged((prev) => prev.map((q) => (q.id === id ? { ...q, questionNumber: text } : q)));
  }, []);

  /** 下一步：把合并后的题目整理成确认页参数（每题带自己的图片 fileId / URL） */
  const goConfirm = useCallback(() => {
    if (merged.length === 0) return;
    const questions: DetectedQuestion[] = [];
    const questionMedia: Record<string, { fileId: string; localUri: string }> = {};
    for (const q of merged) {
      const first = q.pageBoxes[0];
      if (!first) continue;
      const page = pages.find((p) => p.pageIndex === first.pageIndex);
      if (!page) continue;
      questions.push({
        id: q.id,
        questionNumber: q.questionNumber,
        style: q.style,
        bbox: first.bbox,
        confidence: 0.9,
        // blockIds 用全局键（`${pageIndex}:${blockId}`），与 rawBlocks 对应；跨页题会包含多页的块
        blockIds: q.blocks.map((b) => b.key),
      });
      questionMedia[q.id] = { fileId: page.fileId, localUri: page.imageUrl ?? page.localUri };
    }
    if (questions.length === 0) {
      setError("没有可确认的题目");
      return;
    }
    const media0 = questionMedia[questions[0]!.id]!;
    navigation.navigate("MistakesConfirm", {
      fileId: media0.fileId,
      localUri: media0.localUri,
      questions,
      rawText: merged.map((q) => q.blocks.map((b) => b.text).join("\n")).join("\n\n"),
      rawBlocks,
      questionMedia,
      mode,
      provider,
    });
  }, [merged, pages, rawBlocks, mode, provider, navigation]);

  const busy = phase === "scanning" || phase === "recognizing";
  const selected = merged.find((q) => q.id === selectedId) ?? null;
  const crossPageCount = merged.filter((q) => q.pages.length > 1).length;

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {busy || phase === "idle" ? (
          <View style={styles.busyBox}>
            <ActivityIndicator color={colors.primary} />
            <AppText variant="caption" style={{ marginTop: spacing.sm }}>
              {phase === "idle" ? "已取消，可点下方按钮重新开始" : stageText}
            </AppText>
          </View>
        ) : null}

        {error ? <ErrorBanner message={error} onRetry={() => void run()} /> : null}

        {phase === "ready" ? (
          <>
            {mode === "mock" ? (
              <View style={[styles.banner, styles.bannerMock]}>
                <AppText variant="caption" color="#92400E">
                  {`模拟结果（未配置真实 OCR Provider：${provider}）`}
                </AppText>
              </View>
            ) : (
              <View style={[styles.banner, styles.bannerReal]}>
                <AppText variant="caption" color="#065F46">{`真实识别 · ${provider}`}</AppText>
              </View>
            )}
            {qualityWarn ? (
              <View style={[styles.banner, styles.bannerWarn]}>
                <AppText variant="caption" color="#92400E">{qualityWarn}</AppText>
              </View>
            ) : null}

            <AppText variant="body">
              {`共 ${pagesIn.length} 页 · 合并后 ${merged.length} 道题${crossPageCount > 0 ? `（其中 ${crossPageCount} 道跨页合并）` : ""}`}
            </AppText>

            {/* 页切换 */}
            <View style={styles.tabsRow}>
              {pagesIn.map((_, i) => (
                <Pressable key={i} onPress={() => setPageIndex(i)} style={[styles.pageTab, i === pageIndex ? styles.pageTabOn : null]}>
                  <AppText variant="caption" color={i === pageIndex ? "#fff" : colors.text}>{`第 ${i + 1} 页`}</AppText>
                </Pressable>
              ))}
            </View>

            {/* 当前页图片 + 题目框叠加（只读预览，点框选中题目） */}
            {currentPage ? (
              <View style={[styles.canvas, { width: canvasW, height: canvasH }]}>
                <Image
                  source={{ uri: currentPage.imageUrl ?? currentPage.localUri }}
                  style={StyleSheet.absoluteFill}
                  resizeMode="contain"
                />
                {merged.map((q) => {
                  const pb = q.pageBoxes.find((x) => x.pageIndex === pageIndex);
                  if (!pb) return null;
                  const isSel = q.id === selectedId;
                  return (
                    <Pressable
                      key={q.id}
                      onPress={() => setSelectedId(q.id)}
                      style={[
                        styles.box,
                        {
                          left: pb.bbox.x * canvasW,
                          top: pb.bbox.y * canvasH,
                          width: Math.max(6, pb.bbox.width * canvasW),
                          height: Math.max(6, pb.bbox.height * canvasH),
                          borderColor: isSel ? colors.primary : colors.warning,
                          backgroundColor: isSel ? "rgba(47,107,255,0.14)" : "rgba(245,158,11,0.10)",
                        },
                      ]}
                    >
                      <View style={[styles.boxLabel, { backgroundColor: isSel ? colors.primary : colors.warning }]}>
                        <AppText variant="caption" color="#fff" numberOfLines={1}>
                          {`${q.questionNumber || "?"}${q.pages.length > 1 ? " · 跨页" : ""}`}
                        </AppText>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {selected ? (
              <AppText variant="caption" style={{ marginBottom: spacing.sm }}>
                {`已选中：${selected.questionNumber || "（无题号）"} · 涉及第 ${selected.pages.map((p) => p + 1).join("、")} 页${
                  selected.subQuestions.length > 0 ? ` · 小问：${selected.subQuestions.map((s) => s.number).join("、")}` : ""
                }`}
              </AppText>
            ) : null}

            {/* 题目列表（可改题号/移除） */}
            {merged.map((q) => {
              const isSel = q.id === selectedId;
              const preview = q.blocks
                .map((b) => b.text)
                .join(" ")
                .replace(/\s+/g, " ")
                .slice(0, 64);
              return (
                <View key={q.id} style={[styles.card, isSel ? styles.cardSel : null]}>
                  <View style={styles.cardHead}>
                    <TextInput
                      style={styles.input}
                      value={q.questionNumber}
                      placeholder="题号"
                      onChangeText={(t) => renameQuestion(q.id, t)}
                    />
                    <Pressable onPress={() => selectQuestion(q)} style={styles.linkBtn}>
                      <AppText variant="caption" color={colors.primary}>查看位置</AppText>
                    </Pressable>
                    <Pressable onPress={() => removeQuestion(q.id)} style={styles.linkBtn}>
                      <AppText variant="caption" color={colors.danger}>移除</AppText>
                    </Pressable>
                  </View>
                  <AppText variant="caption" color={colors.textSecondary} numberOfLines={2}>
                    {`第 ${q.pages.map((p) => p + 1).join("、")} 页${q.pages.length > 1 ? " · 跨页合并" : ""}${
                      q.subQuestions.length > 0 ? ` · 含 ${q.subQuestions.length} 个小问` : ""
                    }`}
                  </AppText>
                  <AppText variant="caption" style={{ marginTop: spacing.xs }} numberOfLines={2}>
                    {preview}
                  </AppText>
                </View>
              );
            })}

            <PrimaryButton
              title={`逐题确认并保存（${merged.length} 题）`}
              onPress={goConfirm}
              disabled={merged.length === 0}
              style={{ marginTop: spacing.sm }}
            />
            <PrimaryButton
              title="重新扫描并识别"
              variant="ghost"
              onPress={() => void run()}
              style={{ marginTop: spacing.sm }}
            />
            <AppText variant="caption" style={styles.hint}>
              已按 1.→(1)→① 层级归组：子题归入大题；上一页末尾延续到下一页开头的子题/续行会自动并成一道题。题号可改，误判的题可移除。
            </AppText>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  busyBox: { paddingVertical: spacing.xxl, alignItems: "center" },
  banner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  bannerMock: { backgroundColor: "#FEF3C7" },
  bannerReal: { backgroundColor: "#D1FAE5" },
  bannerWarn: { backgroundColor: "#FFEDD5" },
  tabsRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginVertical: spacing.sm },
  pageTab: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  pageTabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  canvas: { alignSelf: "center", backgroundColor: "#111827", borderRadius: radius.md, overflow: "hidden", marginBottom: spacing.md },
  box: { position: "absolute", borderWidth: 2, borderRadius: 4 },
  boxLabel: { position: "absolute", left: -2, top: -18, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, maxWidth: 150 },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm, borderWidth: 1, borderColor: "transparent" },
  cardSel: { borderColor: colors.primary },
  cardHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  input: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.sm, minHeight: 38, fontSize: 15, color: colors.text, backgroundColor: colors.surface },
  linkBtn: { paddingHorizontal: spacing.xs, paddingVertical: 4 },
  hint: { marginTop: spacing.md, textAlign: "center" },
});
