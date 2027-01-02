import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect } from "@react-navigation/native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { useUploadQueue } from "../state/useUploadQueue.js";
import { ensureMediaLibraryPermission, explainPermissionsOnce } from "../state/permissions.js";
import {
  PHOTO_SUBJECTS,
  beginBatch,
  deletePhotoFile,
  discardBatchIfUnsaved,
  loadBatch,
  loadLastSubject,
  saveBatch,
  saveLastSubject,
  todayStr,
  type PhotoBatch,
} from "../state/photoStore.js";
import { takePendingShots, takeRetakeRequest } from "../state/captureBridge.js";
import { saveQueue } from "../../../shared/storage/uploadQueue.js";
import { logEvent } from "../../../shared/debug/devLog.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesCapture">;

interface AssetInput {
  uri: string;
  width?: number;
  height?: number;
  exif?: Record<string, unknown> | null;
}

/**
 * 错题拍摄页（v0.5.0 重新设计）：
 * - 上面选学科（照片按 `日期-学科` 文件夹归档到 文档/学屿/错题照片/<日期>-<学科>/）
 * - 中间只显示「当前这一批」照片（带上传状态，可单张移除）；不再把历史照片全堆在列表里
 * - 底部固定「拍照」「从相册选择」两个按钮（不再放在顶部，避免被状态栏/任务栏挡住）
 * - 拍照 → 应用内扫描相机（可连续连拍多张）→ 完成后自动上传并进入「扫描预览」（1 张）或「多页合并识别」（多张）
 * - 相册多选确认后同样自动上传并进入下一步（不需要再点顶部按钮）
 * - 如果这批照片最终没有整理成错题集（退出拍摄流程 / 切换学科 / 全部移除）→ 直接删除这批本地照片
 */
export function CaptureScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const { items, restored, enqueue, uploadAllPending, retry, remove, clearAll, getItem } = useUploadQueue();

  const [subject, setSubject] = useState<string>("数学");
  const subjectRef = useRef(subject);
  subjectRef.current = subject;
  const [processing, setProcessing] = useState(false);
  const batchRef = useRef<PhotoBatch | null>(null);
  const initedRef = useRef(false);

  useEffect(() => {
    void explainPermissionsOnce();
  }, []);

  // 进入页面初始化：每次进来都是全新一批（上一批没整理成错题的残留直接删除，队列清空）
  useEffect(() => {
    if (!restored || initedRef.current) return;
    initedRef.current = true;
    void (async () => {
      const existing = await loadBatch();
      if (existing) {
        if (!existing.saved) await discardBatchIfUnsaved();
        else await saveBatch(null);
      }
      batchRef.current = null;
      clearAll();
      const subj = await loadLastSubject();
      setSubject(subj);
      subjectRef.current = subj;
    })();
  }, [restored, clearAll]);

  // 离开拍摄页（返回首页）时：这批照片没整理成错题集 → 直接删除
  useEffect(() => {
    return () => {
      void (async () => {
        const b = await loadBatch();
        if (b && !b.saved) {
          await discardBatchIfUnsaved();
          await saveQueue([]);
        }
      })();
    };
  }, []);

  /** 进入识别：1 张 → 扫描预览（增强/滤镜/旋转/重拍）；多张 → 多页合并识别 */
  const proceed = useCallback(
    (done: Array<{ fileId: string; localUri: string; localId: string }>) => {
      if (done.length === 0) return;
      void logEvent("proceed", { count: done.length, subject: subjectRef.current });
      if (done.length === 1) {
        const only = done[0]!;
        navigation.navigate("MistakesScanPreview", {
          fileId: only.fileId,
          localUri: only.localUri,
          localId: only.localId,
          subject: subjectRef.current,
        });
        return;
      }
      navigation.navigate("MistakesMultiPage", {
        pages: done.map((d) => ({ fileId: d.fileId, localUri: d.localUri })),
        subject: subjectRef.current,
      });
    },
    [navigation],
  );

  /** 确保当前学科批次存在（今天+学科文件夹） */
  const ensureBatch = useCallback(async (): Promise<PhotoBatch> => {
    if (batchRef.current && !batchRef.current.saved) return batchRef.current;
    const b = await beginBatch(subjectRef.current);
    batchRef.current = b;
    return b;
  }, []);

  /**
   * 处理一组新照片（来自相机连拍 / 相册多选）：
   * 压缩 → 归档到 日期-学科 文件夹 → 上传 → 全部成功后自动进入下一步
   */
  const handleAssets = useCallback(
    async (assets: AssetInput[]) => {
      if (assets.length === 0 || processing) return;
      setProcessing(true);
      try {
        const batch = await ensureBatch();
        const ids: string[] = [];
        for (const asset of assets) {
          ids.push(await enqueue(asset.uri, asset.width, asset.height, asset.exif ?? null, { batch }));
        }
        void logEvent("batch_enqueued", { count: ids.length, folder: batch.folderName, subject: batch.subject });
        // 逐张上传（弱网下避免并发争抢）
        const results: boolean[] = [];
        for (const id of ids) results.push(await retry(id));
        const okCount = results.filter(Boolean).length;
        if (okCount === ids.length) {
          const done = ids
            .map((id) => getItem(id))
            .filter((it): it is NonNullable<typeof it> => Boolean(it && it.status === "done" && it.fileId))
            .map((it) => ({ localId: it.localId, fileId: it.fileId!, localUri: it.localUri }));
          proceed(done);
        } else {
          void logEvent("batch_upload_partial", { total: ids.length, ok: okCount });
        }
      } finally {
        setProcessing(false);
      }
    },
    [processing, ensureBatch, enqueue, retry, getItem, proceed],
  );

  // 从相机页返回：取走连拍照片自动处理；从扫描预览点「重拍这张」：移除该张并重新打开相机
  useFocusEffect(
    useCallback(() => {
      const shots = takePendingShots();
      if (shots && shots.length > 0) {
        void handleAssets(shots);
        return;
      }
      const retakeId = takeRetakeRequest();
      if (retakeId) {
        void (async () => {
          const it = getItem(retakeId);
          if (it) await deletePhotoFile(it.localUri);
          remove(retakeId);
          void logEvent("retake", { localId: retakeId });
          navigation.navigate("MistakesScanCamera", { subject: subjectRef.current });
        })();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [handleAssets, getItem, remove, navigation]),
  );

  /** 打开应用内扫描相机（可连拍多张） */
  const openCamera = useCallback(() => {
    if (processing) return;
    navigation.navigate("MistakesScanCamera", { subject });
  }, [navigation, subject, processing]);

  /** 相册多选（一次最多 9 张）→ 确认后自动进入下一步 */
  const pickImages = useCallback(async () => {
    if (processing) return;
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
  }, [processing, handleAssets]);

  /** 切换学科：若当前批已有照片且未整理 → 提示会清空这批照片后切换 */
  const changeSubject = useCallback(
    (next: string) => {
      if (next === subject || processing) return;
      const doSwitch = () => {
        void (async () => {
          await discardBatchIfUnsaved();
          await saveQueue([]);
          batchRef.current = null;
          clearAll();
          setSubject(next);
          subjectRef.current = next;
          await saveLastSubject(next);
          void logEvent("subject_change", { subject: next });
        })();
      };
      if (items.length > 0) {
        Alert.alert("切换学科", `当前这批 ${items.length} 张照片还没整理成错题集，切换学科会直接删除它们。继续吗？`, [
          { text: "取消", style: "cancel" },
          { text: "删除并切换", style: "destructive", onPress: doSwitch },
        ]);
        return;
      }
      doSwitch();
    },
    [subject, processing, items.length, clearAll],
  );

  /** 移除一张（同时删本地文件） */
  const handleRemove = useCallback(
    (localId: string) => {
      if (processing) return;
      const it = getItem(localId);
      if (it) void deletePhotoFile(it.localUri);
      remove(localId);
    },
    [processing, getItem, remove],
  );

  /** 重试全部失败/待上传，成功后自动进入下一步 */
  const retryAll = useCallback(async () => {
    if (processing) return;
    const ids = items.map((i) => i.localId);
    if (ids.length === 0) return;
    setProcessing(true);
    try {
      await uploadAllPending();
      const done = ids
        .map((id) => getItem(id))
        .filter((it): it is NonNullable<typeof it> => Boolean(it && it.status === "done" && it.fileId))
        .map((it) => ({ localId: it.localId, fileId: it.fileId!, localUri: it.localUri }));
      if (done.length === ids.length) proceed(done);
    } finally {
      setProcessing(false);
    }
  }, [processing, items, uploadAllPending, getItem, proceed]);

  const doneItems = items
    .filter((i) => i.status === "done" && i.fileId)
    .map((i) => ({ localId: i.localId, fileId: i.fileId!, localUri: i.localUri }));
  const pendingCount = items.filter((i) => i.status === "pending" || i.status === "failed").length;
  const failedItems = items.filter((i) => i.status === "failed");
  const uploadingCount = items.filter((i) => i.status === "uploading").length;
  const folderLabel = `${todayStr()}-${subject}`;

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.header}>
          <AppText variant="title">拍错题</AppText>
          <AppText variant="caption" style={{ marginTop: 2 }}>
            拍照支持连续连拍；拍完自动裁边、去阴影纯白底、锐化笔画、去彩色手写并切题
          </AppText>
        </View>

        {/* 学科选择：决定照片归档文件夹（日期-学科） */}
        <View style={styles.subjectHead}>
          <AppText variant="caption" color={colors.textSecondary}>学科</AppText>
          <AppText variant="caption" color={colors.textTertiary}>{`归档文件夹：${folderLabel}`}</AppText>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.subjectsRow}>
          {PHOTO_SUBJECTS.map((s) => {
            const on = s === subject;
            return (
              <Pressable key={s} onPress={() => changeSubject(s)} style={[styles.chip, on ? styles.chipOn : null]} accessibilityRole="button">
                <AppText variant="caption" color={on ? "#fff" : colors.text}>{s}</AppText>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* 当前批次照片（只展示这一批；不保留历史） */}
        {items.length === 0 ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyIcon}>
              <AppText variant="title" color={colors.primary}>▣</AppText>
            </View>
            <AppText variant="subtitle">还没有照片</AppText>
            <AppText variant="caption" style={{ textAlign: "center", marginTop: spacing.sm, paddingHorizontal: spacing.lg }}>
              点下方「拍照」打开扫描相机，可一次连拍多张；也可以「从相册选择」一次多选。{"\n"}
              照片会按「日期-学科」存到本机文件夹，整理成错题集才保留，否则自动删除。
            </AppText>
          </View>
        ) : (
          <>
            <View style={styles.batchHead}>
              <AppText variant="body">{`本批 ${items.length} 张`}</AppText>
              <AppText variant="caption">
                {uploadingCount > 0
                  ? `上传中 ${uploadingCount} 张...`
                  : pendingCount > 0
                    ? `有 ${pendingCount} 张未上传`
                    : processing
                      ? "处理中..."
                      : "已全部上传"}
              </AppText>
            </View>
            <View style={styles.grid}>
              {items.map((item, idx) => (
                <View key={item.localId} style={styles.gridItem}>
                  <Image source={{ uri: item.localUri }} style={styles.gridImg} resizeMode="cover" />
                  <View style={styles.orderBadge}>
                    <AppText variant="caption" color="#fff" style={styles.orderText}>{`${idx + 1}`}</AppText>
                  </View>
                  {item.status === "uploading" ? (
                    <View style={styles.stateOverlay}>
                      <ActivityIndicator color="#fff" size="small" />
                      <AppText variant="caption" color="#fff" style={{ marginTop: 2 }}>{`${Math.round(item.progress * 100)}%`}</AppText>
                    </View>
                  ) : null}
                  {item.status === "done" ? (
                    <View style={styles.doneBadge}>
                      <AppText variant="caption" color="#fff" style={styles.doneText}>✓</AppText>
                    </View>
                  ) : null}
                  {item.status === "failed" || item.status === "pending" ? (
                    <Pressable style={styles.failBadge} onPress={() => void retry(item.localId)} accessibilityRole="button">
                      <AppText variant="caption" color="#fff" style={styles.failText}>
                        {item.status === "failed" ? "重试" : "待传"}
                      </AppText>
                    </Pressable>
                  ) : null}
                  <Pressable style={styles.removeX} onPress={() => handleRemove(item.localId)} hitSlop={8} accessibilityRole="button" accessibilityLabel="移除这张">
                    <AppText variant="caption" color="#fff" style={styles.removeText}>✕</AppText>
                  </Pressable>
                </View>
              ))}
            </View>
            {uploadingCount > 0 || processing ? (
              <View style={styles.processingRow}>
                <ActivityIndicator color={colors.primary} size="small" />
                <AppText variant="caption" style={{ marginLeft: spacing.sm }}>
                  {processing ? "正在压缩、归档并上传..." : "正在上传..."}
                </AppText>
              </View>
            ) : null}
            {failedItems.length > 0 ? (
              <AppText variant="caption" color={colors.danger} style={styles.failReason}>
                {`上传失败：${failedItems[0]!.error ?? "请检查网络后重试"}`}
              </AppText>
            ) : null}
            {pendingCount > 0 ? (
              <PrimaryButton
                title={`重试上传（${pendingCount} 张）`}
                variant="ghost"
                onPress={() => void retryAll()}
                disabled={processing}
                style={{ marginTop: spacing.sm }}
              />
            ) : null}
            {doneItems.length > 0 && pendingCount === 0 ? (
              <PrimaryButton
                title={`去识别并校正（${doneItems.length} 张）`}
                onPress={() => proceed(doneItems)}
                disabled={processing}
                style={{ marginTop: spacing.sm }}
              />
            ) : null}
            <AppText variant="caption" style={styles.batchHint}>
              这些照片还没整理成错题集：返回首页或切换学科时会直接删除本批照片。
            </AppText>
          </>
        )}
      </ScrollView>

      {/* 底部操作区：拍照 / 从相册选择 */}
      <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        <PrimaryButton title={processing ? "处理中..." : "拍照"} onPress={openCamera} disabled={processing} style={styles.bottomBtn} />
        <PrimaryButton title="从相册选择" variant="ghost" onPress={() => void pickImages()} disabled={processing} style={styles.bottomBtn} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  scroll: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  header: { paddingTop: spacing.md, marginBottom: spacing.md },
  subjectHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.xs },
  subjectsRow: { paddingBottom: spacing.md, gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    marginTop: spacing.sm,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#EAF0FF",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.md,
  },
  batchHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: spacing.sm },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  gridItem: {
    width: "31.5%",
    aspectRatio: 0.78,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: "#E5E7EB",
  },
  gridImg: { width: "100%", height: "100%" },
  orderBadge: {
    position: "absolute",
    left: 6,
    top: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(17,24,39,0.65)",
    alignItems: "center",
    justifyContent: "center",
  },
  orderText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  stateOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: "rgba(17,24,39,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  doneBadge: {
    position: "absolute",
    right: 6,
    bottom: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.success,
    alignItems: "center",
    justifyContent: "center",
  },
  doneText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  failBadge: {
    position: "absolute",
    right: 6,
    bottom: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    backgroundColor: colors.danger,
  },
  failText: { color: "#fff", fontSize: 11, fontWeight: "600" },
  removeX: {
    position: "absolute",
    right: 6,
    top: 6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(17,24,39,0.65)",
    alignItems: "center",
    justifyContent: "center",
  },
  removeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  processingRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", marginTop: spacing.md },
  batchHint: { marginTop: spacing.md, textAlign: "center" },
  failReason: { marginTop: spacing.sm, textAlign: "center" },
  bottomBar: {
    flexDirection: "row",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  bottomBtn: { flex: 1 },
});
