import React, { useCallback, useEffect, useState } from "react";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { useAuth } from "../../auth/state/AuthContext.js";
import {
  CURRENT_VERSION,
  checkForUpdate,
  openUpdateDownload,
  type UpdateInfo,
} from "../../../shared/update/updateChecker.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "Home">;

/**
 * 错题集首页：
 * - 顶部显示当前用户
 * - 入口：去拍错题（CaptureScreen）、查看错题集（CollectionsScreen）
 * - 底部：联网更新通道（GitHub Releases 最新 APK，提示下载覆盖安装）
 */
export function MistakesHomeScreen({ navigation }: Props) {
  const { user, logout } = useAuth();

  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);

  const promptUpdate = useCallback((info: UpdateInfo) => {
    Alert.alert(
      `发现新版本 v${info.version}`,
      `${info.notes ? info.notes + "\n\n" : ""}下载新安装包后直接安装即可覆盖旧版本，数据不会丢失。`,
      [
        { text: "稍后再说", style: "cancel" },
        {
          text: "去下载安装",
          onPress: () => {
            void openUpdateDownload(info.downloadUrl).catch(() => {
              Alert.alert("无法打开浏览器", `请手动复制链接下载：\n${info.downloadUrl}`);
            });
          },
        },
      ],
    );
  }, []);

  // 进首页时静默检查一次（失败不打扰用户），发现新版本显示更新条
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await checkForUpdate();
      if (!cancelled && res.info) setUpdateInfo(res.info);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onCheckUpdate = useCallback(async () => {
    if (checking) return;
    if (updateInfo) {
      promptUpdate(updateInfo);
      return;
    }
    setChecking(true);
    try {
      const res = await checkForUpdate();
      if (res.info) {
        setUpdateInfo(res.info);
        promptUpdate(res.info);
      } else if (res.error) {
        Alert.alert("检查更新失败", res.error);
      } else {
        Alert.alert("已是最新版本", `当前版本 v${CURRENT_VERSION}`);
      }
    } finally {
      setChecking(false);
    }
  }, [checking, updateInfo, promptUpdate]);

  return (
    <SafeAreaView style={styles.safe} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.card}>
          <AppText variant="caption">已登录</AppText>
          <AppText variant="subtitle" style={{ marginTop: spacing.xs }}>
            {user?.displayName || "同学"}
          </AppText>
          <AppText variant="caption" style={{ marginTop: spacing.xs }}>
            {user?.email ?? user?.phone ?? ""}
          </AppText>
        </View>

        <View style={styles.card}>
          <AppText variant="subtitle">错题集</AppText>
          <AppText variant="caption" style={{ marginTop: spacing.sm }}>
            拍下错题或从相册多选，自动压缩上传；自动裁切纸页并增强清晰度后识别、框选校正、AI 解析与导出 Word。
          </AppText>
          <PrimaryButton
            title="拍照 / 选图上传错题"
            onPress={() => navigation.navigate("MistakesCapture")}
            style={{ marginTop: spacing.lg }}
          />
          <PrimaryButton
            title="查看错题集"
            variant="ghost"
            onPress={() => navigation.navigate("MistakesCollections")}
            style={{ marginTop: spacing.sm }}
          />
        </View>

        <View style={styles.card}>
          <AppText variant="subtitle">软件更新</AppText>
          <AppText variant="caption" style={{ marginTop: spacing.xs }}>
            当前版本 v{CURRENT_VERSION} · 联网从 GitHub Releases 获取最新安装包
          </AppText>
          {updateInfo ? (
            <PrimaryButton
              title={`发现新版本 v${updateInfo.version}，点此更新`}
              onPress={() => promptUpdate(updateInfo)}
              style={{ marginTop: spacing.sm }}
            />
          ) : null}
          <PrimaryButton
            title={checking ? "检查中..." : "检查更新"}
            variant="ghost"
            loading={checking}
            onPress={() => void onCheckUpdate()}
            style={{ marginTop: spacing.sm }}
          />
          <AppText variant="caption" style={{ marginTop: spacing.xs }}>
            有新版本时会用浏览器打开 APK 下载链接，下载完成后点开即可覆盖安装（无需卸载、数据保留）。
          </AppText>
        </View>

        <PrimaryButton title="退出登录" variant="ghost" onPress={() => void logout()} style={{ marginTop: spacing.sm }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.lg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.lg },
});
