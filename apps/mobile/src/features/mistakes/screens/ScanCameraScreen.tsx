import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Image,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { setPendingShots, type CapturedShot } from "../state/captureBridge.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesScanCamera">;

const FLASH_CYCLE: Array<"auto" | "on" | "off"> = ["auto", "on", "off"];
const FLASH_LABEL: Record<string, string> = { auto: "闪光 自动", on: "闪光 开", off: "闪光 关" };

/**
 * 应用内扫描相机（全屏、连拍，类扫描全能王取景体验）：
 * - 点击拍照后进入这个取景界面：纸页放入取景框，快门可连续拍摄多张（连拍），右下角「完成」进入处理；
 * - 拍完的照片进入「扫描预览」页（自动裁边 + 锐化 + 去彩色手写，可选原图/增强并锐化/仅裁边、旋转、重拍、下一步）；
 * - 取景框只是辅助对齐（expo-camera 托管模式拿不到实时帧做实时边缘追踪），真正的裁边识别在拍完后由服务端 scan 完成。
 */
export function ScanCameraScreen({ navigation, route }: Props) {
  const subject = route.params?.subject ?? "";
  const insets = useSafeAreaInsets();
  const { width: screenW, height: screenH } = useWindowDimensions();

  const cameraRef = useRef<CameraView | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraReady, setCameraReady] = useState(false);
  const [flash, setFlash] = useState<"auto" | "on" | "off">("auto");
  const [shots, setShots] = useState<CapturedShot[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [mountError, setMountError] = useState<string | null>(null);

  const flashOpacity = useRef(new Animated.Value(0)).current;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shotsRef = useRef<CapturedShot[]>([]);
  shotsRef.current = shots;

  useEffect(() => {
    void logEvent("camera_open", { subject });
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [subject]);

  const showToast = useCallback((text: string) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1400);
  }, []);

  const playShutterFlash = useCallback(() => {
    flashOpacity.setValue(0.85);
    Animated.timing(flashOpacity, { toValue: 0, duration: 180, useNativeDriver: true }).start();
  }, [flashOpacity]);

  const takePhoto = useCallback(async () => {
    const cam = cameraRef.current;
    if (!cam || capturing || !cameraReady) return;
    setCapturing(true);
    try {
      const pic = (await cam.takePictureAsync({ quality: 0.9, exif: true, skipProcessing: false } as never)) as unknown as {
        uri?: string;
        width?: number;
        height?: number;
        exif?: Record<string, unknown> | null;
      };
      if (!pic?.uri) throw new Error("没有拿到照片");
      const shot: CapturedShot = {
        uri: pic.uri,
        width: pic.width,
        height: pic.height,
        exif: pic.exif ?? null,
      };
      const next = [...shotsRef.current, shot];
      shotsRef.current = next;
      setShots(next);
      playShutterFlash();
      showToast(`已拍第 ${next.length} 张 · 可继续拍`);
      if (next.length <= 3) void logEvent("camera_shot", { index: next.length, width: pic.width, height: pic.height });
    } catch (e) {
      Alert.alert("拍照失败", e instanceof Error ? e.message : "请重试，或检查相机是否被其他应用占用。");
    } finally {
      setCapturing(false);
    }
  }, [capturing, cameraReady, playShutterFlash, showToast]);

  /** 完成连拍：把照片交给拍摄页（自动上传 → 进入扫描预览/多页审核） */
  const finish = useCallback(() => {
    const list = shotsRef.current;
    if (list.length === 0) return;
    setPendingShots(list);
    void logEvent("camera_finish", { count: list.length, subject });
    navigation.goBack();
  }, [navigation, subject]);

  const close = useCallback(() => {
    if (shotsRef.current.length > 0) {
      Alert.alert("放弃已拍照片？", `已拍 ${shotsRef.current.length} 张，返回将丢弃这些照片。`, [
        { text: "继续拍", style: "cancel" },
        { text: "丢弃并返回", style: "destructive", onPress: () => navigation.goBack() },
      ]);
      return;
    }
    navigation.goBack();
  }, [navigation]);

  const cycleFlash = useCallback(() => {
    setFlash((cur) => FLASH_CYCLE[(FLASH_CYCLE.indexOf(cur) + 1) % FLASH_CYCLE.length] ?? "auto");
  }, []);

  // ---- 权限状态 ----
  if (!permission) {
    return (
      <View style={styles.blackCenter}>
        <ActivityIndicator color="#fff" />
        <AppText variant="caption" color="#D1D5DB" style={{ marginTop: spacing.sm }}>
          正在检查相机权限...
        </AppText>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={[styles.blackCenter, { paddingTop: insets.top + spacing.xl }]}>
        <AppText variant="subtitle" color="#fff">需要相机权限才能拍摄错题</AppText>
        <AppText variant="caption" color="#D1D5DB" style={{ marginTop: spacing.sm, textAlign: "center", paddingHorizontal: spacing.xl }}>
          允许后即可在此界面取景、连拍多张；拍完自动裁边、锐化并去彩色手写。不想授权也可以返回用「从相册选择」。
        </AppText>
        <Pressable style={styles.permBtn} onPress={() => void requestPermission()}>
          <AppText variant="button" color="#fff">允许使用相机</AppText>
        </Pressable>
        <Pressable style={styles.permCancel} onPress={() => navigation.goBack()}>
          <AppText variant="caption" color="#D1D5DB">返回，改用相册选择</AppText>
        </Pressable>
      </View>
    );
  }

  // 取景框：屏幕宽 86%，高度不超过屏幕 58%
  const frameW = Math.round(screenW * 0.86);
  const frameH = Math.min(Math.round(screenH * 0.58), Math.round(frameW * 1.45));
  const lastShot = shots.length > 0 ? shots[shots.length - 1] : null;

  return (
    <View style={styles.root}>
      <CameraView
        ref={(r) => {
          cameraRef.current = r as unknown as CameraView | null;
        }}
        style={StyleSheet.absoluteFill}
        facing="back"
        mode="picture"
        flash={flash}
        onCameraReady={() => setCameraReady(true)}
        onMountError={(e) => {
          const msg = (e as { message?: string })?.message ?? "无法启动相机";
          setMountError(msg);
          void logEvent("camera_mount_error", { message: msg });
        }}
      />

      {/* 白色快门闪屏动画 */}
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: "#fff", opacity: flashOpacity }]} />

      {/* 顶部栏：关闭 / 标题 / 闪光灯 / 已拍计数 */}
      <View style={[styles.topBar, { paddingTop: insets.top + spacing.sm }]}>
        <Pressable style={styles.circleBtn} onPress={close} accessibilityRole="button" accessibilityLabel="关闭相机">
          <AppText variant="title" color="#fff">✕</AppText>
        </Pressable>
        <View style={styles.topCenter}>
          <AppText variant="button" color="#fff">{subject ? `${subject} · 扫描拍摄` : "扫描拍摄"}</AppText>
          <AppText variant="caption" color="#D1D5DB" style={{ marginTop: 1 }}>
            {shots.length > 0 ? `已拍 ${shots.length} 张（连拍中）` : "可连续拍摄多张"}
          </AppText>
        </View>
        <Pressable style={styles.pillBtn} onPress={cycleFlash} accessibilityRole="button">
          <AppText variant="caption" color="#fff">{FLASH_LABEL[flash]}</AppText>
        </Pressable>
      </View>

      {/* 取景框（四角括号 + 提示） */}
      <View pointerEvents="none" style={[styles.frameWrap, { marginTop: -Math.round(screenH * 0.08) }]}>
        <View style={[styles.frame, { width: frameW, height: frameH }]}>
          <View style={[styles.corner, styles.tl]} />
          <View style={[styles.corner, styles.tr]} />
          <View style={[styles.corner, styles.bl]} />
          <View style={[styles.corner, styles.br]} />
          {!cameraReady && !mountError ? (
            <View style={styles.frameLoading}>
              <ActivityIndicator color="#fff" />
              <AppText variant="caption" color="#fff" style={{ marginTop: spacing.sm }}>
                正在启动相机...
              </AppText>
            </View>
          ) : null}
          {mountError ? (
            <View style={styles.frameLoading}>
              <AppText variant="caption" color="#fff" style={{ textAlign: "center" }}>
                {`相机启动失败：${mountError}\n请检查系统相机权限是否被其他应用占用，或返回改用相册。`}
              </AppText>
            </View>
          ) : null}
        </View>
        <AppText variant="caption" color="#fff" style={styles.frameHint}>
          将纸页放入框内 · 摆正、光线充足 · 拍完自动裁边 / 锐化 / 去彩色手写
        </AppText>
      </View>

      {/* 拍后提示 toast */}
      {toast ? (
        <View style={styles.toast} pointerEvents="none">
          <AppText variant="caption" color="#fff">{toast}</AppText>
        </View>
      ) : null}

      {/* 底部控制区：最近一张缩略图 / 快门 / 完成 */}
      <View style={[styles.bottomBar, { paddingBottom: insets.bottom + spacing.lg }]}>
        <View style={styles.sideSlot}>
          {lastShot ? (
            <Pressable
              onPress={() => {
                // 删除最后一张（拍错了重来）
                if (shotsRef.current.length <= 1) {
                  setShots([]);
                  shotsRef.current = [];
                  return;
                }
                const next = shotsRef.current.slice(0, -1);
                shotsRef.current = next;
                setShots(next);
                showToast(`已删除最后一张，剩 ${next.length} 张`);
              }}
              style={styles.thumbWrap}
              accessibilityRole="button"
              accessibilityLabel="删除最后一张"
            >
              <Image source={{ uri: lastShot.uri }} style={styles.thumb} />
              <View style={styles.thumbBadge}>
                <AppText variant="caption" color="#fff" style={styles.thumbBadgeText}>{`${shots.length}`}</AppText>
              </View>
              <View style={styles.thumbDel}>
                <AppText variant="caption" color="#fff" style={styles.thumbDelText}>删</AppText>
              </View>
            </Pressable>
          ) : (
            <View style={styles.sidePlaceholder} />
          )}
          <AppText variant="caption" color="#D1D5DB" style={{ marginTop: spacing.xs }}>
            {shots.length > 0 ? "点缩略图删最后一张" : ""}
          </AppText>
        </View>

        <Pressable
          onPress={() => void takePhoto()}
          disabled={capturing || !cameraReady || !!mountError}
          style={({ pressed }) => [
            styles.shutterOuter,
            { opacity: pressed || capturing ? 0.75 : 1, borderColor: cameraReady && !mountError ? "#fff" : "#6B7280" },
          ]}
          accessibilityRole="button"
          accessibilityLabel="拍照"
        >
          <View style={[styles.shutterInner, { backgroundColor: capturing ? "#D1D5DB" : "#fff" }]} />
        </Pressable>

        <View style={styles.sideSlot}>
          {shots.length > 0 ? (
            <Pressable onPress={finish} style={styles.doneBtn} accessibilityRole="button">
              <AppText variant="button" color="#fff">{`完成 ${shots.length}`}</AppText>
            </Pressable>
          ) : (
            <Pressable onPress={() => navigation.goBack()} style={styles.albumBtn} accessibilityRole="button">
              <AppText variant="caption" color="#fff">回相册</AppText>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}

const CORNER = 26;
const CORNER_W = 4;
const TEAL = "#2DD4BF";

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  blackCenter: { flex: 1, backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  permBtn: { marginTop: spacing.xl, backgroundColor: colors.primary, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, borderRadius: radius.md },
  permCancel: { marginTop: spacing.lg, padding: spacing.sm },
  topBar: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  circleBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  topCenter: { alignItems: "center", flex: 1 },
  pillBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  frameWrap: { flex: 1, alignItems: "center", justifyContent: "center" },
  frame: { position: "relative" },
  corner: { position: "absolute", width: CORNER, height: CORNER, borderColor: TEAL },
  tl: { left: 0, top: 0, borderLeftWidth: CORNER_W, borderTopWidth: CORNER_W, borderTopLeftRadius: 6 },
  tr: { right: 0, top: 0, borderRightWidth: CORNER_W, borderTopWidth: CORNER_W, borderTopRightRadius: 6 },
  bl: { left: 0, bottom: 0, borderLeftWidth: CORNER_W, borderBottomWidth: CORNER_W, borderBottomLeftRadius: 6 },
  br: { right: 0, bottom: 0, borderRightWidth: CORNER_W, borderBottomWidth: CORNER_W, borderBottomRightRadius: 6 },
  frameLoading: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  frameHint: { marginTop: spacing.md, textAlign: "center", paddingHorizontal: spacing.xl, textShadowColor: "rgba(0,0,0,0.6)", textShadowRadius: 4 },
  toast: {
    position: "absolute",
    alignSelf: "center",
    bottom: 190,
    backgroundColor: "rgba(17,24,39,0.78)",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: spacing.lg,
    paddingHorizontal: spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "rgba(0,0,0,0.45)",
  },
  sideSlot: { width: 96, alignItems: "center", justifyContent: "center" },
  sidePlaceholder: { width: 56, height: 56 },
  shutterOuter: {
    width: 82,
    height: 82,
    borderRadius: 41,
    borderWidth: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  shutterInner: { width: 62, height: 62, borderRadius: 31 },
  thumbWrap: {
    width: 56,
    height: 56,
    borderRadius: radius.sm,
    overflow: "visible",
  },
  thumb: { width: 56, height: 56, borderRadius: radius.sm, backgroundColor: "#374151" },
  thumbBadge: {
    position: "absolute",
    right: -6,
    top: -6,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  thumbBadgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  thumbDel: {
    position: "absolute",
    left: -6,
    bottom: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "rgba(239,68,68,0.95)",
    alignItems: "center",
    justifyContent: "center",
  },
  thumbDelText: { color: "#fff", fontSize: 10 },
  doneBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
  },
  albumBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    backgroundColor: "rgba(255,255,255,0.16)",
  },
});
