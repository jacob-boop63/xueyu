import React, { useCallback, useEffect, useRef } from "react";
import { FlatList, Image, Pressable, StyleSheet, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { useUploadQueue } from "../state/useUploadQueue.js";
import {
  ensureCameraPermission,
  ensureMediaLibraryPermission,
  explainPermissionsOnce,
} from "../state/permissions.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesCapture">;

/**
 * 错题拍摄/选图页（阶段 2 骨架）：
 * - 拍照（一次一张）或相册多选（一次多张）
 * - 每张自动压缩 → 进入本地待上传队列 → 显示上传进度
 * - 失败可单张重试 / 全部重试；弱网下任务保留在本地队列，重启 App 后仍可恢复
 * 阶段 3 会把 done 的 fileId 交给 OCR 与框选校正页。
 */
export function CaptureScreen({ navigation }: Props) {
  const { items, restored, enqueue, uploadAllPending, retry, remove } = useUploadQueue();
  // 用 ref 读取最新队列，保证连续多选时每张的 localId 都能拿到最新值
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    void explainPermissionsOnce();
  }, []);

  /** 处理一组选中的图片：逐张入队并立即上传 */
  const handleAssets = useCallback(
    async (assets: Array<{ uri: string; width?: number; height?: number; exif?: Record<string, unknown> | null }>) => {
      const ids: string[] = [];
      for (const asset of assets) {
        // exif 用于压缩前按 Orientation 摆正照片方向（避免竖拍照片被横着上传/识别）
        ids.push(await enqueue(asset.uri, asset.width, asset.height, asset.exif ?? null));
      }
      // 等待状态刷新后再触发上传（enqueue 内部 setItems 已在同一次渲染批次中）
      await new Promise((r) => setTimeout(r, 0));
      for (const id of ids) {
        void retry(id);
      }
    },
    [enqueue, retry],
  );

  const takePhoto = useCallback(async () => {
    const ok = await ensureCameraPermission();
    if (!ok) return;
    const res = await ImagePicker.launchCameraAsync({ quality: 1, allowsEditing: false, exif: true });
    if (res.canceled || res.assets.length === 0) return;
    await handleAssets(res.assets.map((a) => ({ uri: a.uri, width: a.width, height: a.height, exif: a.exif ?? null })));
  }, [handleAssets]);

  const pickImages = useCallback(async () => {
    const ok = await ensureMediaLibraryPermission();
    if (!ok) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      selectionLimit: 9,
      quality: 1,
      exif: true,
    });
    if (res.canceled || res.assets.length === 0) return;
    await handleAssets(res.assets.map((a) => ({ uri: a.uri, width: a.width, height: a.height, exif: a.exif ?? null })));
  }, [handleAssets]);

  /**
   * 进入识别校正：
   * - 1 张：沿用单页框选校正页
   * - 多张：进入「多页合并识别」页（按拍摄顺序连排，自动识别多级题号 (1)① 并合并跨页题目）
   */
  const startCorrection = useCallback(() => {
    const done = itemsRef.current.filter((i) => i.status === "done" && i.fileId);
    if (done.length === 0) return;
    if (done.length === 1) {
      const only = done[0]!;
      navigation.navigate("MistakesCropCorrection", { fileId: only.fileId!, localUri: only.localUri });
      return;
    }
    navigation.navigate("MistakesMultiPage", {
      pages: done.map((i) => ({ fileId: i.fileId!, localUri: i.localUri })),
    });
  }, [navigation]);

  const pendingCount = items.filter((i) => i.status === "pending" || i.status === "failed").length;
  const doneCount = items.filter((i) => i.status === "done").length;

  return (
    <SafeAreaView style={styles.safe} edges={["bottom"]}>
      <View style={styles.topBar}>
        <AppText variant="body">已上传 {doneCount}</AppText>
        {doneCount > 0 ? (
          <PrimaryButton
            title="去识别并校正"
            onPress={startCorrection}
            style={styles.smallBtn}
          />
        ) : null}
        {pendingCount > 0 ? (
          <PrimaryButton
            title={`重试全部（${pendingCount}）`}
            variant="ghost"
            onPress={() => void uploadAllPending()}
            style={styles.smallBtn}
          />
        ) : null}
      </View>

      <View style={styles.actions}>
        <PrimaryButton title="拍照" onPress={() => void takePhoto()} style={styles.actionBtn} />
        <PrimaryButton title="从相册多选" variant="ghost" onPress={() => void pickImages()} style={styles.actionBtn} />
      </View>

      <FlatList
        data={items}
        keyExtractor={(it) => it.localId}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.empty}>
            <AppText variant="subtitle">{restored ? "还没有待上传的错题" : "正在恢复本地队列..."}</AppText>
            <AppText variant="caption" style={{ marginTop: spacing.sm }}>
              拍照或从相册选择错题图片，一次可多选；弱网会自动保留在本地待上传队列。
            </AppText>
          </View>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Image source={{ uri: item.localUri }} style={styles.thumb} />
            <View style={styles.rowInfo}>
              <AppText variant="body" numberOfLines={1}>
                {item.status === "done"
                  ? "已上传"
                  : item.status === "uploading"
                    ? "上传中..."
                    : item.status === "failed"
                      ? "上传失败"
                      : "待上传"}
              </AppText>
              {item.status === "uploading" ? (
                <View style={styles.progressTrack}>
                  <View style={[styles.progressFill, { width: `${Math.round(item.progress * 100)}%` }]} />
                </View>
              ) : null}
              {item.status === "failed" && item.error ? (
                <AppText variant="caption" color={colors.danger} numberOfLines={2}>
                  {item.error}
                </AppText>
              ) : null}
              {item.status === "pending" ? <AppText variant="caption">网络可用时可重试上传</AppText> : null}
            </View>
            <View style={styles.rowActions}>
              {item.status === "failed" || item.status === "pending" ? (
                <Pressable onPress={() => void retry(item.localId)} accessibilityRole="button">
                  <AppText variant="caption" color={colors.primary} style={{ fontWeight: "600" }}>重试</AppText>
                </Pressable>
              ) : null}
              <Pressable onPress={() => remove(item.localId)} accessibilityRole="button">
                <AppText variant="caption" color={colors.textSecondary}>移除</AppText>
              </Pressable>
            </View>
          </View>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  smallBtn: { minHeight: 36, paddingHorizontal: spacing.md },
  actions: { flexDirection: "row", gap: spacing.md, padding: spacing.lg },
  actionBtn: { flex: 1 },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  empty: { paddingVertical: 80, alignItems: "center", paddingHorizontal: spacing.xl },
  row: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    gap: spacing.md,
  },
  thumb: { width: 56, height: 56, borderRadius: radius.sm, backgroundColor: colors.border },
  rowInfo: { flex: 1, gap: 4 },
  rowActions: { alignItems: "flex-end", gap: spacing.sm },
  progressTrack: { height: 6, borderRadius: radius.full, backgroundColor: colors.border, overflow: "hidden", marginTop: 4 },
  progressFill: { height: 6, backgroundColor: colors.primary },
});
