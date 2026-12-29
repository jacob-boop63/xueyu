import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Dimensions,
  Image,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import Svg, { Rect } from "react-native-svg";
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
import { recognizeApi } from "../api/ocrApi.js";
import { getFileUrl } from "../api/mistakesApi.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesCropCorrection">;

/** 框选校正页：自动检测 + 人工校正（拖拽/缩放/新增/删除/合并/改题号） */
export function CropCorrectionScreen({ route, navigation }: Props) {
  const { fileId, localUri } = route.params;

  // 图片远程签名地址（候选裁剪的坐标基于它）+ 本地压缩图地址（离线展示）
  const [remoteUri, setRemoteUri] = useState<string | null>(null);
  const [srcError, setSrcError] = useState<string | null>(null);

  const [ocr, setOcr] = useState<OcrResult | null>(null);
  const [regions, setRegions] = useState<EditableQuestionRegion[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState(0.75); // 高/宽，图片加载后修正

  const [selectedId, setSelectedId] = useState<string | null>(null);

  // 画布尺寸（宽度按屏幕定，高度由图片比例决定）
  const screenW = Dimensions.get("window").width;
  const canvasW = screenW - spacing.lg * 2;
  const canvasH = Math.min(Math.round(canvasW * aspect), Dimensions.get("window").height * 0.58);

  /** 拉取远程图地址（失败时仍可用本地图显示，OCR 走服务器不受影响） */
  const loadRemoteUri = useCallback(async () => {
    try {
      const { url } = await getFileUrl(fileId);
      setRemoteUri(url);
    } catch {
      // 本地图兜底展示
      setSrcError("无法获取原图地址，暂用本地图片显示（裁剪坐标仍以服务器图片为准）");
    }
  }, [fileId]);

  /** 调 OCR 识别 */
  const loadOcr = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await recognizeApi({ fileId });
      setOcr(res);
      setRegions(
        res.detectedQuestions.map((d) => ({
          id: d.id,
          questionNumber: d.questionNumber,
          style: d.style,
          bbox: d.bbox,
          confidence: d.confidence,
          blockIds: d.blockIds,
        })),
      );
      setSelectedId(res.detectedQuestions[0]?.id ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "识别失败，请重试");
    } finally {
      setLoading(false);
    }
  }, [fileId]);

  React.useEffect(() => {
    void loadRemoteUri();
    void loadOcr();
  }, [loadRemoteUri, loadOcr]);

  // ---- 拖拽/缩放交互 ----
  // 用 ref 保存手势开始时的快照，避免闭包读到旧 state
  const dragRef = useRef<{
    regionId: string;
    mode: "move" | "se";
    startBox: EditableQuestionRegion["bbox"];
    startX: number;
    startY: number;
  } | null>(null);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => dragRef.current !== null,
        onMoveShouldSetPanResponder: () => dragRef.current !== null,
        onPanResponderMove: (_evt, gesture) => {
          const d = dragRef.current;
          if (!d) return;
          const dx = gesture.dx / canvasW;
          const dy = gesture.dy / canvasH;
          setRegions((prev) =>
            prev.map((r) => {
              if (r.id !== d.regionId) return r;
              const bbox =
                d.mode === "move"
                  ? moveBox(d.startBox, dx, dy)
                  : resizeBoxByHandle(d.startBox, "se", dx, dy);
              return { ...r, bbox, edited: true };
            }),
          );
        },
        onPanResponderRelease: () => {
          dragRef.current = null;
        },
        onPanResponderTerminate: () => {
          dragRef.current = null;
        },
      }),
    [canvasW, canvasH],
  );

  const beginDrag = useCallback((regionId: string, mode: "move" | "se") => {
    const r = regions.find((x) => x.id === regionId);
    if (!r) return;
    dragRef.current = { regionId, mode, startBox: r.bbox, startX: 0, startY: 0 };
    setSelectedId(regionId);
  }, [regions]);

  /** 把检测结果 + 用户校正后的区域合并成「最终题目区域」交给确认页 */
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
    navigation.navigate("MistakesConfirm", {
      fileId,
      localUri,
      questions,
      rawText: ocr?.rawText ?? "",
      mode: ocr?.mode ?? "mock",
      provider: ocr?.provider ?? "mock",
    });
  }, [regions, navigation, fileId, localUri, ocr]);

  const selected = regions.find((r) => r.id === selectedId) ?? null;

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        {ocr ? <ModeBanner mode={ocr.mode} provider={ocr.provider} warnings={ocr.warnings} /> : null}
        {error ? <ErrorBanner message={error} onRetry={() => void loadOcr()} /> : null}
        {srcError ? <ErrorBanner message={srcError} /> : null}

        {/* 图片 + 裁剪框叠加层 */}
        <View style={[styles.canvas, { width: canvasW, height: canvasH }]} {...panResponder.panHandlers}>
          <Image
            source={{ uri: remoteUri ?? localUri }}
            style={StyleSheet.absoluteFill}
            resizeMode="contain"
            onLoad={(e) => {
              const { width, height } = e.nativeEvent.source ?? {};
              if (width && height) setAspect(height / width);
            }}
          />
          {/* 用 SVG 叠一层，坐标按归一化换算到画布像素 */}
          <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
            {regions.map((r) => {
              const isSel = r.id === selectedId;
              const x = r.bbox.x * canvasW;
              const y = r.bbox.y * canvasH;
              const w = r.bbox.width * canvasW;
              const h = r.bbox.height * canvasH;
              return (
                <Rect
                  key={r.id}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  stroke={isSel ? colors.primary : colors.warning}
                  strokeWidth={isSel ? 3 : 2}
                  fill={isSel ? "rgba(47,107,255,0.12)" : "rgba(245,158,11,0.08)"}
                />
              );
            })}
          </Svg>

          {/* 触摸层：选中 / 拖拽 / 缩放手柄 */}
          {regions.map((r) => {
            const x = r.bbox.x * canvasW;
            const y = r.bbox.y * canvasH;
            const w = r.bbox.width * canvasW;
            const h = r.bbox.height * canvasH;
            const isSel = r.id === selectedId;
            return (
              <React.Fragment key={r.id}>
                <Pressable
                  onPressIn={() => beginDrag(r.id, "move")}
                  onPress={() => setSelectedId(r.id)}
                  style={[styles.hit, { left: x, top: y, width: w, height: h }]}
                >
                  <View style={styles.boxLabel}>
                    <AppText variant="caption" color="#fff" numberOfLines={1}>
                      {r.questionNumber || "未编号"}
                    </AppText>
                  </View>
                </Pressable>
                {isSel ? (
                  <View
                    onStartShouldSetResponder={() => true}
                    onResponderGrant={() => beginDrag(r.id, "se")}
                    style={[styles.handle, { left: x + w - 14, top: y + h - 14 }]}
                  />
                ) : null}
              </React.Fragment>
            );
          })}

          {loading ? (
            <View style={styles.loadingMask}>
              <ActivityIndicator color={colors.primary} size="large" />
              <AppText variant="caption" style={{ marginTop: spacing.sm }}>正在识别...（约数秒）</AppText>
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
              onChangeText={(text) =>
                setRegions((prev) => prev.map((r) => (r.id === selected.id ? { ...r, questionNumber: text, edited: true } : r)))
              }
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
          <PrimaryButton title="重新识别" variant="ghost" style={styles.halfBtn} onPress={() => void loadOcr()} />
        </View>

        <PrimaryButton title="下一步：编辑题目" onPress={onSubmit} disabled={loading} style={{ marginTop: spacing.sm }} />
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
        <AppText variant="caption" color={colors.textSecondary} numberOfLines={2}>
          {warnings[0]}
        </AppText>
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
  canvas: {
    alignSelf: "center",
    backgroundColor: "#111827",
    borderRadius: radius.md,
    overflow: "hidden",
    marginBottom: spacing.md,
  },
  hit: { position: "absolute", borderWidth: 0 },
  boxLabel: {
    position: "absolute",
    left: 0,
    top: -18,
    backgroundColor: colors.primary,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    maxWidth: 140,
  },
  handle: {
    position: "absolute",
    width: 26,
    height: 26,
    borderRadius: 13,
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
  },
  row: { flexDirection: "row", gap: spacing.md, marginTop: spacing.sm },
  halfBtn: { flex: 1 },
  hint: { marginTop: spacing.md, textAlign: "center" },
});
