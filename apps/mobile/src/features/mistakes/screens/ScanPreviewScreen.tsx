import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import { getFileUrl } from "../api/mistakesApi.js";
import { scanFileApi, type ScanQuality } from "../api/ocrApi.js";
import { setRetakeRequest } from "../state/captureBridge.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesScanPreview">;

type ScanMode = "enhance" | "crop" | "raw";

interface ModeResult {
  fileId: string;
  url: string | null;
  width: number;
  height: number;
  cropped: boolean;
  quality?: ScanQuality;
  inkRemoved?: number;
}

const MODES: Array<{ key: ScanMode; label: string; sub: string }> = [
  { key: "enhance", label: "智能增强", sub: "裁边+白底+锐化+去手写" },
  { key: "crop", label: "仅裁边", sub: "保留原色" },
  { key: "raw", label: "原图", sub: "不处理" },
];

/**
 * 扫描预览页（单张照片，类扫描全能王拍后处理界面）：
 * - 拍完一张后自动进入：默认展示「智能增强」结果（自动裁切纸页 + 灰度锐化 + 去彩色手写）
 * - 可切换 原图 / 仅裁边 / 智能增强 对比效果；可「左转」90°、「重拍这张」回到相机
 * - 底部「下一步：标出题目框」→ 框选校正页（直接复用本次增强图，不重复扫描）
 * - 清晰度不足时顶部提示，可一键重拍
 */
export function ScanPreviewScreen({ navigation, route }: Props) {
  const { fileId, localUri, localId, subject } = route.params;

  const [rawFileId, setRawFileId] = useState(fileId);
  const [rawUrl, setRawUrl] = useState<string | null>(null);
  const [mode, setMode] = useState<ScanMode>("enhance");
  const [results, setResults] = useState<Partial<Record<Exclude<ScanMode, "raw">, ModeResult>>>({});
  const [scanning, setScanning] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runIdRef = useRef(0);

  /** 取原图签名 URL（用于「原图」对比与旋转后显示） */
  const loadRawUrl = useCallback(async (id: string) => {
    try {
      const { url } = await getFileUrl(id);
      setRawUrl(url);
    } catch {
      setRawUrl(null);
    }
  }, []);

  /** 对指定原始文件做扫描（enhance / crop） */
  const runScan = useCallback(async (target: Exclude<ScanMode, "raw">, sourceFileId: string, force = false) => {
    const runId = ++runIdRef.current;
    setError(null);
    setScanning(true);
    try {
      const opts =
        target === "enhance"
          ? { fileId: sourceFileId, autoCrop: true, enhance: true, removeInk: true }
          : { fileId: sourceFileId, autoCrop: true, enhance: false, removeInk: false };
      const scan = await scanFileApi(opts);
      const url = await getFileUrl(scan.fileId)
        .then((r) => r.url)
        .catch(() => null);
      if (runId !== runIdRef.current) return; // 已被更新一次操作取代
      setResults((prev) => ({
        ...prev,
        [target]: {
          fileId: scan.fileId,
          url,
          width: scan.width,
          height: scan.height,
          cropped: scan.cropped,
          quality: scan.quality,
          inkRemoved: scan.inkRemoved,
        },
      }));
      if (target === "enhance") {
        void logEvent("preview_scan", {
          cropped: scan.cropped,
          width: scan.width,
          height: scan.height,
          quality: scan.quality,
          inkRemoved: scan.inkRemoved,
          durationMs: scan.durationMs,
        });
      }
    } catch (e) {
      if (runId !== runIdRef.current) return;
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "扫描处理失败，请重试");
    } finally {
      if (runId === runIdRef.current) setScanning(false);
    }
  }, []);

  // 进入页面：取原图 URL + 立刻跑一次「智能增强」
  useEffect(() => {
    void logEvent("preview_open", { subject: subject ?? "", localId: localId ?? "" });
    void loadRawUrl(rawFileId);
    void runScan("enhance", rawFileId);
    // 只在进入页面时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 切换处理模式：未处理过的模式按需调用 scan，并缓存结果 */
  const selectMode = useCallback(
    (next: ScanMode) => {
      setMode(next);
      void logEvent("preview_mode", { mode: next });
      if (next === "raw") {
        if (!rawUrl) void loadRawUrl(rawFileId);
        return;
      }
      if (!results[next]) void runScan(next, rawFileId);
    },
    [results, rawFileId, rawUrl, loadRawUrl, runScan],
  );

  /** 左转 90°：先把当前原图旋转另存为新原图，再按当前模式重跑 */
  const rotateLeft = useCallback(async () => {
    if (rotating || scanning) return;
    setRotating(true);
    setError(null);
    try {
      const rotated = await scanFileApi({ fileId: rawFileId, rotate: 90, autoCrop: false, enhance: false, removeInk: false });
      runIdRef.current += 1; // 作废进行中的旧结果
      setRawFileId(rotated.fileId);
      setResults({});
      setRawUrl(null);
      await loadRawUrl(rotated.fileId);
      if (mode !== "raw") {
        await runScan(mode, rotated.fileId);
      }
      void logEvent("preview_rotate", { mode });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "旋转失败，请重试");
    } finally {
      setRotating(false);
    }
  }, [rotating, scanning, rawFileId, mode, loadRawUrl, runScan]);

  /** 重拍这张：回到相机，拍摄页会移除这一张 */
  const retake = useCallback(() => {
    if (localId) setRetakeRequest(localId);
    void logEvent("preview_retake", { localId: localId ?? "" });
    navigation.goBack();
  }, [localId, navigation]);

  /** 下一步：用当前模式的产物进入框选校正（跳过再次扫描） */
  const next = useCallback(() => {
    const activeFileId = mode === "raw" ? rawFileId : results[mode]?.fileId;
    if (!activeFileId) return;
    navigation.navigate("MistakesCropCorrection", { fileId: activeFileId, localUri, preScanned: true, subject });
  }, [mode, rawFileId, results, localUri, subject, navigation]);

  const active: ModeResult | null =
    mode === "raw"
      ? rawUrl
        ? { fileId: rawFileId, url: rawUrl, width: 0, height: 0, cropped: false }
        : null
      : results[mode] ?? null;
  const busy = scanning || rotating;
  const displayUri = active?.url ?? (mode === "raw" ? localUri : null);
  const nextReady = mode === "raw" ? Boolean(rawUrl) : Boolean(results[mode]) && !busy;

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        <AppText variant="caption" style={{ marginBottom: spacing.sm }}>
          {mode === "enhance"
            ? "已自动裁切纸页、去阴影并压成纯白底、锐化笔画边缘，并去除彩色手写（红笔/蓝笔/荧光笔等）；黑色或铅笔手写与印刷字颜色相同，无法自动区分；图形、公式等材料保留在图片里。"
            : mode === "crop"
              ? "仅自动裁切纸页四边，保留原色。"
              : "原始照片，不做任何处理。"}
        </AppText>

        {error ? <ErrorBanner message={error} onRetry={() => (mode === "raw" ? void loadRawUrl(rawFileId) : void runScan(mode, rawFileId))} /> : null}

        {/* 处理结果预览 */}
        <View style={styles.previewBox}>
          {displayUri ? (
            <Image source={{ uri: displayUri }} style={styles.previewImg} resizeMode="contain" />
          ) : (
            <View style={styles.previewPlaceholder}>
              <ActivityIndicator color={colors.primary} size="large" />
              <AppText variant="caption" style={{ marginTop: spacing.sm }}>
                {busy ? "正在裁切纸页、去阴影白底、锐化、去手写..." : "暂无预览"}
              </AppText>
            </View>
          )}
          {busy && displayUri ? (
            <View style={styles.busyMask}>
              <ActivityIndicator color="#fff" size="large" />
              <AppText variant="caption" color="#fff" style={{ marginTop: spacing.sm }}>
                {rotating ? "正在旋转..." : "正在处理（裁边/锐化/去手写）..."}
              </AppText>
            </View>
          ) : null}
        </View>

        {/* 质量提示 */}
        {mode === "enhance" && results.enhance?.quality && results.enhance.quality.ok === false ? (
          <View style={styles.qualityBanner}>
            <AppText variant="caption" color="#92400E">
              {`照片清晰度不足（${qualityReasonText(results.enhance.quality.reason)}），识别可能不准，建议重拍。`}
            </AppText>
          </View>
        ) : null}

        {/* 增强信息 */}
        {mode !== "raw" && results[mode] ? (
          <AppText variant="caption" style={{ textAlign: "center", marginTop: spacing.xs }}>
            {results[mode]!.cropped ? "已自动裁切纸页并矫正" : "未检测到明显纸页边框，未裁切"}
            {typeof results[mode]!.inkRemoved === "number" && results[mode]!.inkRemoved! > 0.002
              ? ` · 已去除彩色手写约 ${(results[mode]!.inkRemoved! * 100).toFixed(1)}%`
              : ""}
          </AppText>
        ) : null}

        {/* 滤镜/模式切换（原图 / 仅裁边 / 智能增强） */}
        <View style={styles.modesRow}>
          {MODES.map((m) => {
            const on = m.key === mode;
            const pending = m.key !== "raw" && scanning && on;
            return (
              <Pressable key={m.key} onPress={() => selectMode(m.key)} style={[styles.modeChip, on ? styles.modeChipOn : null]} accessibilityRole="button">
                <AppText variant="caption" color={on ? "#fff" : colors.text} style={{ fontWeight: "600" }}>
                  {pending ? `${m.label}…` : m.label}
                </AppText>
                <AppText variant="caption" color={on ? "#E0E7FF" : colors.textTertiary} style={{ fontSize: 10, marginTop: 1 }} numberOfLines={1}>
                  {m.sub}
                </AppText>
              </Pressable>
            );
          })}
        </View>

        {/* 工具条：重拍这张 / 左转 / 下一步 */}
        <View style={styles.toolRow}>
          <Pressable style={styles.toolBtn} onPress={retake} accessibilityRole="button">
            <AppText variant="caption" color={colors.text}>↺ 重拍这张</AppText>
          </Pressable>
          <Pressable style={[styles.toolBtn, busy ? { opacity: 0.5 } : null]} onPress={() => void rotateLeft()} disabled={busy} accessibilityRole="button">
            <AppText variant="caption" color={colors.text}>{rotating ? "旋转中..." : "⟲ 左转 90°"}</AppText>
          </Pressable>
        </View>

        <PrimaryButton
          title={busy ? "处理中..." : "下一步：标出题目框"}
          onPress={next}
          disabled={!nextReady || busy}
          loading={scanning && mode === "enhance" && !results.enhance}
          style={{ marginTop: spacing.sm }}
        />
        <AppText variant="caption" style={styles.hint}>
          下一步会在这张扫描图上标出题目框；框可以拖动、缩放、新增、删除后再逐题确认。
        </AppText>
      </ScrollView>
    </SafeAreaView>
  );
}

function qualityReasonText(reason?: string | null): string {
  switch (reason) {
    case "blurry":
      return "画面模糊";
    case "too_dark":
      return "光线太暗";
    case "too_bright":
      return "画面过曝";
    case "too_small":
      return "分辨率太小";
    default:
      return "不够清晰";
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  previewBox: {
    width: "100%",
    height: 420,
    backgroundColor: "#111827",
    borderRadius: radius.md,
    overflow: "hidden",
    marginBottom: spacing.sm,
  },
  previewImg: { width: "100%", height: "100%" },
  previewPlaceholder: { flex: 1, alignItems: "center", justifyContent: "center" },
  busyMask: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: "rgba(17,24,39,0.55)",
    alignItems: "center",
    justifyContent: "center",
  },
  qualityBanner: {
    backgroundColor: "#FEF3C7",
    borderRadius: radius.sm,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  modesRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  modeChip: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  modeChipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  toolRow: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  toolBtn: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  hint: { marginTop: spacing.md, textAlign: "center" },
});
