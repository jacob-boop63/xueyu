import React, { useCallback, useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesConfirm">;

/** 识别结果确认页（阶段 3 骨架）：展示 OCR 结果与所选裁剪框，进入「确认后保存」前的编辑 */
export function QuestionConfirmScreen({ route }: Props) {
  const { localUri, questions, rawText, mode, provider } = route.params;
  const [selectedIdx, setSelectedIdx] = useState(0);
  const q = questions[selectedIdx];

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={[styles.banner, mode === "mock" ? styles.bannerMock : styles.bannerReal]}>
          <AppText variant="caption" color={mode === "mock" ? "#92400E" : "#065F46"}>
            {mode === "mock" ? "模拟结果：未配置真实 OCR Provider" : `真实识别 · ${provider}`}
          </AppText>
        </View>

        <Image source={{ uri: localUri }} style={styles.image} resizeMode="contain" />

        <AppText variant="subtitle" style={{ marginBottom: spacing.sm }}>
          已检测到 {questions.length} 道题（阶段 4 将接入完整题干编辑与保存）
        </AppText>

        {questions.map((item, idx) => (
          <Pressable key={item.id} onPress={() => setSelectedIdx(idx)} style={[styles.card, idx === selectedIdx ? styles.cardSelected : null]}>
            <AppText variant="body">{`${item.questionNumber || "未编号"}  ·  置信度 ${(item.confidence * 100).toFixed(0)}%`}</AppText>
            <AppText variant="caption" style={{ marginTop: spacing.xs }}>
              {`裁剪框 x=${(item.bbox.x * 100).toFixed(0)}% y=${(item.bbox.y * 100).toFixed(0)}% w=${(item.bbox.width * 100).toFixed(0)}% h=${(item.bbox.height * 100).toFixed(0)}%`}
            </AppText>
          </Pressable>
        ))}

        <View style={styles.rawBox}>
          <AppText variant="caption">OCR 原文（未整理）</AppText>
          <AppText variant="body" style={{ marginTop: spacing.xs }}>{rawText || "（无文本）"}</AppText>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  banner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  bannerMock: { backgroundColor: "#FEF3C7" },
  bannerReal: { backgroundColor: "#D1FAE5" },
  image: { width: "100%", height: 200, borderRadius: radius.md, backgroundColor: "#111827", marginBottom: spacing.md },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm, borderWidth: 1, borderColor: "transparent" },
  cardSelected: { borderColor: colors.primary },
  rawBox: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginTop: spacing.md },
});
