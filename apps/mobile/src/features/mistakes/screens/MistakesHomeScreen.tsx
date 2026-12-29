import React from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { useAuth } from "../../auth/state/AuthContext.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "Home">;

/**
 * 错题集首页（阶段 2 骨架）：
 * - 顶部显示当前用户
 * - 入口：去拍错题（进入 CaptureScreen）
 * 阶段 4 会在这里接入「错题集列表/云端同步」。
 */
export function MistakesHomeScreen({ navigation }: Props) {
  const { user, logout } = useAuth();
  return (
    <SafeAreaView style={styles.safe} edges={["bottom"]}>
      <View style={styles.container}>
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
            拍下错题或从相册多选，自动压缩上传；OCR、框选校正与题目编辑将在下一阶段接入。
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

        <PrimaryButton title="退出登录" variant="ghost" onPress={() => void logout()} style={{ marginTop: spacing.lg }} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { flex: 1, padding: spacing.lg, gap: spacing.lg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: spacing.lg },
});
