import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { colors, fontSize, radius, spacing } from "../theme.js";

export function AppText({
  children,
  variant = "body",
  color,
  style,
  numberOfLines,
}: {
  children: React.ReactNode;
  variant?: "title" | "subtitle" | "body" | "caption" | "button";
  color?: string;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const map: Record<string, object> = {
    title: { fontSize: fontSize.xl, fontWeight: "700", color: colors.text },
    subtitle: { fontSize: fontSize.lg, fontWeight: "600", color: colors.text },
    body: { fontSize: fontSize.md, color: colors.text },
    caption: { fontSize: fontSize.xs, color: colors.textSecondary },
    button: { fontSize: fontSize.md, fontWeight: "600" },
  };
  return (
    <Text numberOfLines={numberOfLines} style={[map[variant], color ? { color } : null, style]}>
      {children}
    </Text>
  );
}

export function PrimaryButton({
  title,
  onPress,
  loading = false,
  disabled = false,
  style,
  variant = "primary",
}: {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
  variant?: "primary" | "ghost" | "danger";
}) {
  const isDisabled = disabled || loading;
  const bg =
    variant === "ghost" ? "transparent" : variant === "danger" ? colors.danger : colors.primary;
  const fg = variant === "ghost" ? colors.primary : "#FFFFFF";
  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: isDisabled ? 0.55 : pressed ? 0.85 : 1 },
        variant === "ghost" ? styles.ghostBorder : null,
        style,
      ]}
    >
      {loading ? <ActivityIndicator color={fg} size="small" /> : null}
      <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function TextField(props: TextInputProps & { label?: string; error?: string }) {
  const { label, error, style, ...rest } = props;
  return (
    <View style={styles.fieldWrap}>
      {label ? <AppText variant="caption" style={styles.fieldLabel}>{label}</AppText> : null}
      <TextInput
        placeholderTextColor={colors.textTertiary}
        style={[styles.input, error ? { borderColor: colors.danger } : null, style]}
        {...rest}
      />
      {error ? <AppText variant="caption" color={colors.danger}>{error}</AppText> : null}
    </View>
  );
}

export function EmptyState({ title, desc, actionText, onAction }: { title: string; desc: string; actionText?: string; onAction?: () => void }) {
  return (
    <View style={styles.empty}>
      <AppText variant="subtitle">{title}</AppText>
      <AppText variant="caption" style={{ textAlign: "center", marginTop: spacing.sm }}>{desc}</AppText>
      {actionText && onAction ? (
        <PrimaryButton title={actionText} onPress={onAction} style={{ marginTop: spacing.lg, alignSelf: "center", paddingHorizontal: spacing.xl }} />
      ) : null}
    </View>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <View style={styles.banner}>
      <AppText variant="caption" color={colors.danger} style={{ flex: 1 }}>{message}</AppText>
      {onRetry ? (
        <Pressable onPress={onRetry} accessibilityRole="button">
          <AppText variant="caption" color={colors.primary} style={{ fontWeight: "600" }}>重试</AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  ghostBorder: { borderWidth: 1, borderColor: colors.primary },
  buttonText: { fontSize: fontSize.md, fontWeight: "600" },
  fieldWrap: { marginBottom: spacing.md },
  fieldLabel: { marginBottom: spacing.xs },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    fontSize: fontSize.md,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  empty: { alignItems: "center", paddingVertical: spacing.xxl, paddingHorizontal: spacing.xl },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: "#FEF2F2",
    borderRadius: radius.sm,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
});
