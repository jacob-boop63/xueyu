import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { AppText, ErrorBanner, PrimaryButton, TextField } from "../../../shared/components/Theme.js";
import { colors, spacing } from "../../../shared/theme.js";
import { useAuth } from "../state/AuthContext.js";
import { ApiError } from "../../../shared/api/client.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "Login">;

/** 登录页：账号（邮箱/手机号）+ 密码；注册入口在右上角 */
export function LoginScreen({ navigation }: Props) {
  const { login } = useAuth();
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    if (!account.trim() || !password) {
      setError("请输入账号和密码");
      return;
    }
    setLoading(true);
    try {
      await login(account.trim(), password);
      // 登录成功后导航由 RootNavigator 的登录态自动切换
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}>
          <AppText variant="title" style={styles.logo}>学屿</AppText>
          <AppText variant="caption">把错题留在岛上，把方法带上岸</AppText>
        </View>

        {error ? <ErrorBanner message={error} /> : null}

        <TextField
          label="邮箱或手机号"
          placeholder="example@mail.com 或 13800138000"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="username"
          value={account}
          onChangeText={setAccount}
        />
        <TextField
          label="密码"
          placeholder="请输入密码"
          secureTextEntry
          textContentType="password"
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={onSubmit}
          returnKeyType="done"
        />

        <PrimaryButton title={loading ? "登录中..." : "登录"} onPress={onSubmit} loading={loading} />

        <PrimaryButton
          title="还没有账号？去注册"
          variant="ghost"
          onPress={() => navigation.navigate("Register")}
          style={{ marginTop: spacing.md }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function toMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : "登录失败，请稍后重试";
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { flexGrow: 1, padding: spacing.xl, justifyContent: "center" },
  brand: { alignItems: "center", marginBottom: spacing.xxl },
  logo: { fontSize: 40, fontWeight: "800", color: colors.primary, marginBottom: spacing.sm },
});
