import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  PanResponder,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  createBox,
  mergeRegions,
  moveBox,
  resizeBoxByHandle,
  type DetectedQuestion,
  type EditableQuestionRegion,
  type OcrResult,
} from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { recognizePagesApi, scanFileApi } from "../api/ocrApi.js";
import { getFileUrl } from "../api/mistakesApi.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesCropCorrection">;
type DragMode = "move" | "se";

/**
 * 框选校正页（阶段 3 + 阶段 8 无第三方原生依赖实现）：
 * 自动检测 + 人工校正：拖拽移动、右下角缩放、新增、删除、合并到上一题、题号可编辑。
 * 裁剪框用 RN 原生 View 叠加（归一化坐标 → 画布像素），不依赖 react-native-svg（保持 Expo 纯托管构建）。
 */
export function CropCorrectionScreen({ route, navigation }: Props) {
  const { fileId: initFileId, localUri: initLocalUri } = route.params;
  /**
   * 当前生效的图片：一般等于路由传入的 fileId/localUri；
   * 点了「旋转 90° 重新识别」后，会换成旋转并重新上传后的新图片，保证图片、OCR 坐标、裁剪框同一坐标系。
   */
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  /** 本地原图仅作兜底显示（服务端扫描图拿到签名 URL 后显示远程图） */
  const activeLocalUri = initLocalUri;
  const [rotating, setRotating] = useState(false);
  /** 扫描预处理状态提示（是否裁切/增强成功） */
  const [scanNote, setScanNote] = useState<string | null>(null);

  const [remoteUri, setRemoteUri] = useState<string | null>(null);
  const [srcNote, setSrcNote] = useState<string | null>(null);
  const [ocr, setOcr] = useState<OcrResult | null>(null);
  const [regions, setRegions] = useState<EditableQuestionRegion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState(0.75);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [canvasH, setCanvasH] = useState(240);

  const screenW = Dimensions.get("window").width;
  const canvasW = screenW - spacing.lg * 2;

  useEffect(() => {
    const maxH = Dimensions.get("window").height * 0.58;
    setCanvasH(Math.max(120, Math.min(Math.round(canvasW * aspect), Math.round(maxH))));
  }, [aspect, canvasW]);

  /** 拉远程签名图（失败时用本地压缩图显示；OCR 走服务器不受影响） */
  const loadRemoteUri = useCallback(async (fileId: string) => {
    try {
      const { url } = await getFileUrl(fileId);
      setRemoteUri(url);
    } catch {
      setSrcNote("无法获取原图地址，暂用本地图片显示（裁剪坐标以服务器图片为准）");
    }
  }, []);

  /** 调 OCR 识别 */
  const loadOcr = useCallback(async (fileId: string) => {
    setLoading(true);
    setError(null);
    try {
      // 用「多页识别接口」的单页模式：按 1.→(1)→① 层级归组，大题框覆盖它的全部小问（(1)① 不再被拆成独立题）
      const res = await recognizePagesApi({ pages: [{ fileId }] });
      const page = res.pages[0];
      const merged = res.merged;
      const boxes = merged
        .map((q) => {
          const pb = q.pageBoxes.find((p) => p.pageIndex === 0);
          if (!pb) return null;
          return {
            id: q.id,
            questionNumber: q.questionNumber,
            style: q.style,
            bbox: pb.bbox,
            confidence: 0.9,
            blockIds: q.blocks.filter((b) => b.pageIndex === 0).map((b) => b.blockId),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      setOcr({
        fileId,
        imageWidth: null,
        imageHeight: null,
        blocks: page?.blocks ?? [],
        rawText: page?.rawText ?? "",
        detectedQuestions: boxes,
        mode: res.mode,
        provider: res.provider,
        durationMs: page?.durationMs ?? 0,
        warnings: page?.warnings ?? [],
      });
      setRegions(boxes);
      setSelectedId(boxes[0]?.id ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "识别失败，请重试");
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * 第一步：服务端「文档扫描」预处理 —— 纸页边缘检测 → 透视裁切 → 灰度/对比度/锐化增强，
   * 拿到增强图的 fileId 后再对它做 OCR（送给 DeepSeek 的是增强后的扫描件）。
   * 扫描失败不阻断：退回原图 fileId 继续 OCR，并给出提示。
   */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const scan = await scanFileApi({ fileId: initFileId, autoCrop: true, enhance: true, removeInk: true });
        if (cancelled) return;
        // 拍摄质量检测：模糊/过暗/过曝/分辨率太小 → 弹窗建议重拍（可坚持继续）
        if (scan.quality && scan.quality.ok === false) {
          const reasonMap: Record<string, string> = {
            blurry: "画面模糊",
            too_dark: "光线太暗",
            too_bright: "画面过曝",
            too_small: "分辨率太小",
          };
          const reason = reasonMap[scan.quality.reason ?? ""] ?? "不够清晰";
          const proceed = await new Promise<boolean>((resolve) => {
            Alert.alert(
              "照片不够清晰，建议重拍",
              `检测到：${reason}。\n正对纸页、光线充足、拿稳手机会更准。`,
              [
                { text: "仍然继续", onPress: () => resolve(true) },
                { text: "去重拍", style: "cancel", onPress: () => resolve(false) },
              ],
              { cancelable: false },
            );
          });
          if (cancelled) return;
          if (!proceed) {
            setLoading(false);
            setScanNote("已选择重拍，请返回拍摄页重新拍照");
            navigation.navigate("MistakesCapture");
            return;
          }
          setScanNote("照片清晰度不足，已按你的选择继续识别（结果可能不准）");
        } else {
          setScanNote(
            scan.cropped
              ? `已自动裁切纸页并增强清晰度（${scan.width}×${scan.height}）`
              : "已做清晰度增强（未检测到纸页边框，未裁切）",
          );
        }
        setActiveFileId(scan.fileId);
      } catch {
        if (cancelled) return;
        setScanNote("自动裁切/增强未成功，已使用原图识别");
        setActiveFileId(initFileId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initFileId, navigation]);

  // 当前图片变化（首次扫描图 / 旋转后的图）→ 拉显示图 + 重新 OCR
  useEffect(() => {
    if (!activeFileId) return;
    void loadRemoteUri(activeFileId);
    void loadOcr(activeFileId);
  }, [activeFileId, loadRemoteUri, loadOcr]);

  /**
   * 手动旋转 90° 并重新识别：
   * 让后端把当前图顺时针转 90°（保留已有增强效果，不再重复锐化）另存为新图；切到新图后自动重新 OCR。
   * 用于自动摆正兜不住的场景（如相册里本来就是横图）。
   */
  const rotateAndRecognize = useCallback(async () => {
    if (rotating || loading || !activeFileId) return;
    setRotating(true);
    setError(null);
    try {
      const scan = await scanFileApi({ fileId: activeFileId, rotate: 90, autoCrop: false, enhance: false });
      setRemoteUri(null);
      setSrcNote(null);
      setActiveFileId(scan.fileId);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "旋转失败，请重试");
    } finally {
      setRotating(false);
    }
  }, [activeFileId, rotating, loading]);

  // ---- 拖拽/缩放：每个框一个 PanResponder（用 ref 取最新回调，避免闭包过期） ----
  const dragRef = useRef<{ regionId: string; mode: DragMode } | null>(null);

  const handlersRef = useRef<{
    start: (regionId: string, mode: DragMode) => void;
    move: (dx: number, dy: number) => void;
    end: () => void;
  }>({ start: () => undefined, move: () => undefined, end: () => undefined });

  handlersRef.current = {
    start: (regionId, mode) => {
      dragRef.current = { regionId, mode };
      setSelectedId(regionId);
    },
    move: (dx, dy) => {
      const d = dragRef.current;
      if (!d) return;
      const ddx = dx / canvasW;
      const ddy = dy / canvasH;
      setRegions((prev) =>
        prev.map((r) => {
          if (r.id !== d.regionId) return r;
          const bbox = d.mode === "move" ? moveBox(r.bbox, ddx, ddy) : resizeBoxByHandle(r.bbox, "se", ddx, ddy);
          return { ...r, bbox, edited: true };
        }),
      );
    },
    end: () => {
      dragRef.current = null;
    },
  };

  /** 为每个框造一个 PanResponder：拖动框体（move）/ 拖动右下角手柄（se） */
  const makeResponder = useMemo(
    () => (regionId: string, mode: DragMode) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          handlersRef.current.start(regionId, mode);
        },
        onPanResponderMove: (_e, g) => {
          handlersRef.current.move(g.dx, g.dy);
        },
        onPanResponderRelease: () => handlersRef.current.end(),
        onPanResponderTerminate: () => handlersRef.current.end(),
      }),
    [],
  );

  /** 下一步：把（可能人工改过的）区域和题号交给确认页 */
  const onSubmit = useCallback(() => {
    if (regions.length === 0) {
      setError("至少保留一个裁剪框才能继续");
      return;
    }
    const questions: DetectedQuestion[] = regions.map((r) => ({
      id: r.id,
      questionNumber: r.questionNumber.trim(),
      style: "unknown",
      bbox: r.bbox,
      confidence: r.confidence,
      blockIds: r.blockIds,
    }));
    const rawBlocks: Record<string, string> = {};
    for (const b of ocr?.blocks ?? []) rawBlocks[b.id] = b.text;
    if (!activeFileId) return;
    navigation.navigate("MistakesConfirm", {
      fileId: activeFileId,
      localUri: remoteUri ?? activeLocalUri,
      questions,
      rawText: ocr?.rawText ?? "",
      rawBlocks,
      mode: ocr?.mode ?? "mock",
      provider: ocr?.provider ?? "mock",
    });
  }, [regions, navigation, activeFileId, activeLocalUri, remoteUri, ocr]);

  const selected = regions.find((r) => r.id === selectedId) ?? null;

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {ocr ? <ModeBanner mode={ocr.mode} provider={ocr.provider} warnings={ocr.warnings} /> : null}
        {scanNote ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ marginBottom: spacing.sm }}>
            {scanNote}
          </AppText>
        ) : null}
        {error ? <ErrorBanner message={error} onRetry={() => activeFileId && void loadOcr(activeFileId)} /> : null}
        {srcNote ? <ErrorBanner message={srcNote} /> : null}

        {/* 图片 + 裁剪框叠加层（纯 View，无 SVG 依赖） */}
        <View style={[styles.canvas, { width: canvasW, height: canvasH }]}>
          <Image
            source={{ uri: remoteUri ?? activeLocalUri }}
            style={StyleSheet.absoluteFill}
            resizeMode="contain"
            onLoad={(e) => {
              const { width, height } = e.nativeEvent.source ?? {};
              if (width && height) setAspect(height / width);
            }}
          />
          {regions.map((r) => {
            const isSel = r.id === selectedId;
            const x = r.bbox.x * canvasW;
            const y = r.bbox.y * canvasH;
            const w = Math.max(4, r.bbox.width * canvasW);
            const h = Math.max(4, r.bbox.height * canvasH);
            return (
              <View key={r.id} style={StyleSheet.absoluteFill} pointerEvents="box-none">
                <View
                  {...makeResponder(r.id, "move").panHandlers}
                  style={[
                    styles.box,
                    {
                      left: x,
                      top: y,
                      width: w,
                      height: h,
                      borderColor: isSel ? colors.primary : colors.warning,
                      backgroundColor: isSel ? "rgba(47,107,255,0.14)" : "rgba(245,158,11,0.10)",
                    },
                  ]}
                >
                  <View style={[styles.boxLabel, { backgroundColor: isSel ? colors.primary : colors.warning }]}>
                    <AppText variant="caption" color="#fff" numberOfLines={1}>{r.questionNumber || "未编号"}</AppText>
                  </View>
                </View>
                {isSel ? (
                  <View
                    {...makeResponder(r.id, "se").panHandlers}
                    style={[styles.handle, { left: x + w - 14, top: y + h - 14 }]}
                  />
                ) : null}
              </View>
            );
          })}

          {loading ? (
            <View style={styles.loadingMask}>
              <ActivityIndicator color={colors.primary} size="large" />
              <AppText variant="caption" style={{ marginTop: spacing.sm }}>正在扫描纸页并识别...（约数秒）</AppText>
            </View>
          ) : null}
        </View>

        {/* 选中项编辑 */}
        {selected ? (
          <View style={styles.editor}>
            <AppText variant="caption">题号（可编辑）</AppText>
            <TextInput
              style={styles.input}
              value={selected.questionNumber}
              placeholder="如 1、(2)、①、第3题"
              onChangeText={(text) => setRegions((prev) => prev.map((r) => (r.id === selected.id ? { ...r, questionNumber: text, edited: true } : r)))}
            />
            <View style={styles.row}>
              <PrimaryButton
                title="合并到上一题"
                variant="ghost"
                style={styles.halfBtn}
                onPress={() => {
                  const idx = regions.findIndex((r) => r.id === selected.id);
                  if (idx <= 0) {
                    setError("没有上一题可合并");
                    return;
                  }
                  const merged = mergeRegions(regions[idx - 1]!, selected);
                  const next = [...regions.slice(0, idx - 1), merged, ...regions.slice(idx + 1)];
                  setRegions(next);
                  setSelectedId(merged.id);
                }}
              />
              <PrimaryButton
                title="删除此框"
                variant="ghost"
                style={styles.halfBtn}
                onPress={() => {
                  setRegions((prev) => prev.filter((r) => r.id !== selected.id));
                  setSelectedId(null);
                }}
              />
            </View>
          </View>
        ) : null}

        <View style={styles.row}>
          <PrimaryButton
            title="新增裁剪框"
            variant="ghost"
            style={styles.halfBtn}
            onPress={() => {
              const newRegion: EditableQuestionRegion = {
                id: `manual_${Date.now()}`,
                questionNumber: "",
                style: "unknown",
                bbox: createBox(0.5, 0.5, 0.6, 0.15),
                confidence: 1,
                blockIds: [],
                edited: true,
              };
              setRegions((prev) => [...prev, newRegion]);
              setSelectedId(newRegion.id);
            }}
          />
          <PrimaryButton
            title="重新识别"
            variant="ghost"
            style={styles.halfBtn}
            onPress={() => activeFileId && void loadOcr(activeFileId)}
          />
        </View>

        <PrimaryButton
          title={rotating ? "正在旋转并重新识别..." : "图片横了？旋转 90° 重新识别"}
          variant="ghost"
          onPress={() => void rotateAndRecognize()}
          disabled={loading || rotating}
          style={{ marginTop: spacing.sm }}
        />

        <PrimaryButton title="下一步：编辑题目" onPress={onSubmit} disabled={loading || rotating} style={{ marginTop: spacing.sm }} />
        <AppText variant="caption" style={styles.hint}>
          拖拽框可移动，选中后拖动右下角圆点缩放；题号可手动修改。识别结果仅为候选，请校对后再保存。
        </AppText>
      </ScrollView>
    </SafeAreaView>
  );
}

function ModeBanner({ mode, provider, warnings }: { mode: string; provider: string; warnings: string[] }) {
  const isMock = mode === "mock";
  return (
    <View style={[styles.banner, isMock ? styles.bannerMock : styles.bannerReal]}>
      <AppText variant="caption" color={isMock ? "#92400E" : "#065F46"}>
        {isMock ? `模拟结果（未配置真实 OCR Provider：${provider}）` : `真实识别 · ${provider}`}
      </AppText>
      {warnings.length > 0 ? (
        <AppText variant="caption" color={colors.textSecondary} numberOfLines={2}>{warnings[0]}</AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  banner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  bannerMock: { backgroundColor: "#FEF3C7" },
  bannerReal: { backgroundColor: "#D1FAE5" },
  canvas: { alignSelf: "center", backgroundColor: "#111827", borderRadius: radius.md, overflow: "hidden", marginBottom: spacing.md },
  box: { position: "absolute", borderWidth: 2, borderRadius: 4 },
  boxLabel: {
    position: "absolute",
    left: -2,
    top: -18,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    maxWidth: 140,
  },
  handle: {
    position: "absolute",
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    borderWidth: 3,
    borderColor: "#fff",
  },
  loadingMask: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: colors.mask,
    alignItems: "center",
    justifyContent: "center",
  },
  editor: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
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
    backgroundColor: colors.surface,
  },
  row: { flexDirection: "row", gap: spacing.md, marginTop: spacing.sm },
  halfBtn: { flex: 1 },
  hint: { marginTop: spacing.md, textAlign: "center" },
});
