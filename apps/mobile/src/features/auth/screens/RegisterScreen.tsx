import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { registerSchema } from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton, TextField } from "../../../shared/components/Theme.js";
import { colors, spacing } from "../../../shared/theme.js";
import { useAuth } from "../state/AuthContext.js";
import { ApiError } from "../../../shared/api/client.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "Register">;

/** 注册页：邮箱或手机号二选一（同一表单两个输入，填哪个用哪个） */
export function RegisterScreen({ navigation }: Props) {
  const { register } = useAuth();
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    const emailTrim = email.trim();
    const phoneTrim = phone.trim();
    // 本地先用共享 schema 校验（与后端同一套规则）
    const parsed = registerSchema.safeParse({
      email: emailTrim || undefined,
      phone: phoneTrim || undefined,
      password,
      displayName: displayName.trim() || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "请检查输入");
      return;
    }
    setLoading(true);
    try {
      await register(parsed.data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "注册失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <AppText variant="title" style={{ marginBottom: spacing.lg }}>创建学屿账号</AppText>
        <AppText variant="caption" style={{ marginBottom: spacing.xl }}>
          邮箱和手机号至少填一个；密码需包含字母与数字，至少 8 位。
        </AppText>

        {error ? <ErrorBanner message={error} /> : null}

        <TextField label="邮箱（可选）" placeholder="example@mail.com" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
        <TextField label="手机号（可选）" placeholder="13800138000" keyboardType="phone-pad" maxLength={11} value={phone} onChangeText={setPhone} />
        <TextField label="昵称（可选）" placeholder="怎么称呼你" maxLength={40} value={displayName} onChangeText={setDisplayName} />
        <TextField label="密码" placeholder="至少 8 位，包含字母和数字" secureTextEntry value={password} onChangeText={setPassword} />

        <PrimaryButton title={loading ? "注册中..." : "注册并登录"} onPress={onSubmit} loading={loading} />
        <PrimaryButton title="已有账号？去登录" variant="ghost" onPress={() => navigation.canGoBack() ? navigation.goBack() : navigation.navigate("Login")} style={{ marginTop: spacing.md }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { flexGrow: 1, padding: spacing.xl, justifyContent: "center" },
});
