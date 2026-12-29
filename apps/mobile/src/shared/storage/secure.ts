import * as SecureStore from "expo-secure-store";
import type { AuthUser } from "@xueyu/shared";

/**
 * 登录态安全存储（expo-secure-store → iOS Keychain / Android Keystore）。
 * token 不落 AsyncStorage 明文，避免被其他 App/备份读取。
 */
const TOKEN_KEY = "xueyu.auth.token";
const USER_KEY = "xueyu.auth.user";

export async function saveSession(token: string, user: AuthUser): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, token, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
  await SecureStore.setItemAsync(USER_KEY, JSON.stringify(user));
}

export async function loadToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function loadUser(): Promise<AuthUser | null> {
  try {
    const raw = await SecureStore.getItemAsync(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    await SecureStore.deleteItemAsync(USER_KEY);
  } catch {
    // 清理失败不阻断退出流程
  }
}
