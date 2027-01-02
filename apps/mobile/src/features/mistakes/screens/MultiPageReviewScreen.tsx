import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  createBox,
  type AiMode,
  type DetectedQuestion,
  type MergedQuestion,
  type NormalizedBox,
} from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getFileUrl } from "../api/mistakesApi.js";
import { recognizePagesApi, scanFileApi } from "../api/ocrApi.js";
import { ScanFrameCanvas, type ScanCanvasBox } from "../components/ScanFrameCanvas.js";
import { QuestionCropImage } from "../components/QuestionCropImage.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesMultiPage">;

/** 单页的处理结果（扫描增强后） */
interface PreparedPage {
  pageIndex: number;
  /** 扫描增强后的图片 fileId（扫描失败时为原图 fileId） */
  fileId: string;
  /** 本地原图（网络不可用时兜底，不作为框选底图） */
  localUri: string;
  /** 扫描增强图的签名 URL（框选底图必须用它——与 OCR 坐标同一张图） */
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
 * 多页审核页（多张照片时进入）——「扫描增强图 + 题目框」为核心：
 * 1) 逐页「扫描」：自动裁切纸页 + 灰度锐化增强 + 去彩色手写（后端 sharp 处理，另存新图）
 * 2) 拍摄质量检测：模糊/过暗/过曝/太小 → 弹窗建议重拍（可坚持继续）
 * 3) 多页 OCR：按 1.→(1)→① 层级归组 + 跨页续接合并，得到候选题目框（仅作建议）
 * 4) 页面直接显示「锐化去手写后的扫描图」，在图上叠加题目框：
 *    - 框可拖动、选中后拖右下角圆点缩放、可新增、可删除、题号可改
 *    - 点图片空白处 / 「查看扫描大图」可放大查看增强图
 * 5) 题目卡片显示「裁剪图」而非 OCR 文本；逐题确认保存时保存 扫描图 fileId + 裁剪框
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
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  const screenW = Dimensions.get("window").width;
  const screenH = Dimensions.get("window").height;
  const canvasW = screenW - spacing.lg * 2;
  const maxCanvasH = Math.max(220, Math.round(screenH * 0.46));

  const currentPage = pages.find((p) => p.pageIndex === pageIndex) ?? pages[0] ?? null;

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
    setPreviewIndex(null);

    // 1) 逐页扫描增强
    setPhase("scanning");
    const prepared: PreparedPage[] = [];
    for (let i = 0; i < pagesIn.length; i++) {
      const p = pagesIn[i]!;
      setStageText(`正在扫描第 ${i + 1}/${pagesIn.length} 页：裁切纸页、锐化清晰度、去彩色笔迹...`);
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

    // 扫描完成立即异步取每页增强图的签名 URL（框选底图必须是扫描增强图，与 OCR 坐标同一张）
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

    // 3) 多页 OCR + 层级/跨页合并（只用来给候选题目框，题面本身以扫描图为准）
    setPhase("recognizing");
    setStageText(`正在识别 ${prepared.length} 页并合并跨页题目...`);
    try {
      const res = await recognizePagesApi({ pages: prepared.map((p) => ({ fileId: p.fileId })) });

      // rawBlocks：键 `${pageIndex}:${blockId}`，供确认页取 OCR 文本草稿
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
      void logEvent("multipage_merged", {
        pages: prepared.length,
        count: list.length,
        numbers: list.map((q) => q.questionNumber),
        crossPage: list.filter((q) => q.pages.length > 1).map((q) => q.questionNumber),
        mode: res.mode,
        provider: res.provider,
      });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "识别失败，请重试");
      setPhase("error");
    }
  }, [pagesIn, navigation, askRetake]);

  useEffect(() => {
    void run();
    // 只在进入页面时跑一次；重新识别通过「重新扫描并识别」按钮触发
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

  /** 拖动/缩放后更新当前页该题的题目框 */
  const changeBox = useCallback(
    (id: string, bbox: NormalizedBox) => {
      setMerged((prev) =>
        prev.map((q) =>
          q.id === id
            ? {
                ...q,
                pageBoxes: q.pageBoxes.map((pb) => (pb.pageIndex === pageIndex ? { ...pb, bbox } : pb)),
              }
            : q,
        ),
      );
    },
    [pageIndex],
  );

  /** 在当前页新增一个题目框（新题，用户可拖动调整位置） */
  const addBox = useCallback(() => {
    const id = `manual_${Date.now()}`;
    const bbox = createBox(0.5, 0.5, 0.6, 0.14);
    const newQ: MergedQuestion = {
      id,
      questionNumber: "",
      style: "unknown",
      level: 1,
      blocks: [],
      pageBoxes: [{ pageIndex, bbox }],
      subQuestions: [],
      pages: [pageIndex],
      continued: false,
    };
    setMerged((prev) => [...prev, newQ]);
    setSelectedId(id);
  }, [pageIndex]);

  /** 当前页的框（叠加在扫描增强图上） */
  const pageBoxesForCanvas: ScanCanvasBox[] = useMemo(() => {
    const list: ScanCanvasBox[] = [];
    for (const q of merged) {
      const pb = q.pageBoxes.find((x) => x.pageIndex === pageIndex);
      if (!pb) continue;
      list.push({
        id: q.id,
        bbox: pb.bbox,
        label: q.questionNumber || "?",
        tag: q.pages.length > 1 ? "跨页" : undefined,
      });
    }
    return list;
  }, [merged, pageIndex]);

  /** 下一步：把题目整理成确认页参数（每题带自己的扫描图 fileId / 首屏裁剪框） */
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
      rawText: merged
        .filter((q) => q.blocks.length > 0)
        .map((q) => q.blocks.map((b) => b.text).join("\n"))
        .join("\n\n"),
      rawBlocks,
      questionMedia,
      mode,
      provider,
      subject: route.params.subject,
    });
  }, [merged, pages, rawBlocks, mode, provider, navigation, route.params.subject]);

  const busy = phase === "scanning" || phase === "recognizing";
  const selected = merged.find((q) => q.id === selectedId) ?? null;
  const crossPageCount = merged.filter((q) => q.pages.length > 1).length;
  const previewPage = previewIndex != null ? pages.find((p) => p.pageIndex === previewIndex) ?? null : null;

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
            <AppText variant="caption" style={{ marginTop: 2, marginBottom: spacing.xs }}>
              下面显示的是「去阴影白底 + 笔画锐化 + 去彩色手写」后的扫描图，框只是候选：点框选中后可拖动、拖右下角圆点缩放；也可新增/删除后逐题确认。
            </AppText>

            {/* 页切换 */}
            <View style={styles.tabsRow}>
              {pagesIn.map((_, i) => (
                <Pressable key={i} onPress={() => setPageIndex(i)} style={[styles.pageTab, i === pageIndex ? styles.pageTabOn : null]}>
                  <AppText variant="caption" color={i === pageIndex ? "#fff" : colors.text}>{`第 ${i + 1} 页`}</AppText>
                </Pressable>
              ))}
            </View>

            {/* 扫描增强图 + 题目框（可拖动/缩放/点选；点空白处放大查看扫描图） */}
            {currentPage ? (
              <ScanFrameCanvas
                imageUri={currentPage.imageUrl}
                naturalWidth={currentPage.width}
                naturalHeight={currentPage.height}
                boxes={pageBoxesForCanvas}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId(id)}
                onChangeBox={changeBox}
                maxWidth={canvasW}
                maxHeight={maxCanvasH}
                busy={!currentPage.imageUrl}
                busyText={`正在加载第 ${currentPage.pageIndex + 1} 页扫描增强图...`}
                onPressImage={() => setPreviewIndex(currentPage.pageIndex)}
              />
            ) : null}

            {currentPage && !currentPage.imageUrl ? (
              <AppText variant="caption" style={{ textAlign: "center", marginBottom: spacing.sm }}>
                扫描图加载较慢或失败时，可点下方「重新扫描并识别」重试。
              </AppText>
            ) : null}

            <View style={styles.rowBtns}>
              <PrimaryButton
                title="新增题目框"
                variant="ghost"
                style={styles.halfBtn}
                onPress={addBox}
                disabled={!currentPage?.imageUrl}
              />
              <PrimaryButton
                title="查看扫描大图"
                variant="ghost"
                style={styles.halfBtn}
                onPress={() => currentPage && setPreviewIndex(currentPage.pageIndex)}
                disabled={!currentPage?.imageUrl}
              />
            </View>

            {selected ? (
              <View style={styles.selRow}>
                <AppText variant="caption" style={{ flex: 1 }}>
                  {`已选中：${selected.questionNumber || "（无题号）"} · 第 ${selected.pages.map((p) => p + 1).join("、")} 页${
                    selected.subQuestions.length > 0 ? ` · 小问：${selected.subQuestions.map((s) => s.number).join("、")}` : ""
                  }`}
                </AppText>
                <Pressable onPress={() => removeQuestion(selected.id)} style={styles.linkBtn}>
                  <AppText variant="caption" color={colors.danger}>删除该题</AppText>
                </Pressable>
              </View>
            ) : null}

            {/* 题目卡片：以裁剪图为主（不再以 OCR 文本为主） */}
            {merged.map((q) => {
              const isSel = q.id === selectedId;
              const first = q.pageBoxes[0];
              const page = first ? pages.find((p) => p.pageIndex === first.pageIndex) : undefined;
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
                  <AppText variant="caption" color={colors.textSecondary}>
                    {`第 ${q.pages.map((p) => p + 1).join("、")} 页${q.pages.length > 1 ? " · 跨页合并" : ""}${
                      q.subQuestions.length > 0 ? ` · 含 ${q.subQuestions.length} 个小问` : ""
                    }`}
                  </AppText>
                  {first ? (
                    <View style={{ marginTop: spacing.sm }}>
                      <QuestionCropImage
                        imageUri={page?.imageUrl ?? null}
                        sourceImageId={page?.fileId ?? null}
                        cropBox={first.bbox}
                        placeholderHeight={96}
                        maxHeight={132}
                        borderRadius={radius.sm}
                      />
                    </View>
                  ) : null}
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
              已按 1.→(1)→① 层级归组：子题归入大题；上一页末尾延续到下一页开头的子题/续行会自动并成一道题。题目以扫描图裁剪结果保存，OCR 文本只作草稿参考。
            </AppText>
          </>
        ) : null}
      </ScrollView>

      {/* 扫描增强图全屏预览（软件内预览，可看清楚锐化/去手写后的效果） */}
      <Modal
        visible={previewIndex != null}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewIndex(null)}
      >
        <View style={styles.previewMask}>
          {previewPage?.imageUrl ? (
            <Image source={{ uri: previewPage.imageUrl }} style={styles.previewImage} resizeMode="contain" />
          ) : (
            <ActivityIndicator color="#fff" />
          )}
          <View style={styles.previewBar}>
            <AppText variant="caption" color="#fff" style={{ flex: 1 }}>
              {`第 ${(previewIndex ?? 0) + 1} 页 · 扫描增强图（已裁切纸页、去阴影纯白底、笔画锐化、去彩色手写）`}
            </AppText>
            <Pressable onPress={() => setPreviewIndex(null)} style={styles.previewClose}>
              <AppText variant="body" color="#fff">关闭</AppText>
            </Pressable>
          </View>
        </View>
      </Modal>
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
  rowBtns: { flexDirection: "row", gap: spacing.sm },
  halfBtn: { flex: 1 },
  selRow: { flexDirection: "row", alignItems: "center", marginTop: spacing.sm, marginBottom: spacing.xs },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm, borderWidth: 1, borderColor: "transparent", marginTop: spacing.sm },
  cardSel: { borderColor: colors.primary },
  cardHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  input: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.sm, minHeight: 38, fontSize: 15, color: colors.text, backgroundColor: colors.surface },
  linkBtn: { paddingHorizontal: spacing.xs, paddingVertical: 4 },
  hint: { marginTop: spacing.md, textAlign: "center" },
  previewMask: { flex: 1, backgroundColor: "rgba(0,0,0,0.92)", justifyContent: "center" },
  previewImage: { width: "100%", height: "78%" },
  previewBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: spacing.lg, flexDirection: "row", alignItems: "center", gap: spacing.md, backgroundColor: "rgba(0,0,0,0.45)" },
  previewClose: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radius.sm, backgroundColor: "rgba(255,255,255,0.2)" },
});
