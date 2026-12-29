import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { AuthUser } from "@xueyu/shared";
import { clearSession, loadToken, loadUser, saveSession } from "../../../shared/storage/secure.js";
import { setAuthTokenGetter, setOnUnauthorized } from "../../../shared/api/client.js";
import { loginApi, meApi, registerApi } from "../api/authApi.js";

interface AuthState {
  /** 是否还在恢复本地登录态 */
  restoring: boolean;
  token: string | null;
  user: AuthUser | null;
  login: (account: string, password: string) => Promise<void>;
  register: (input: { email?: string; phone?: string; password: string; displayName?: string }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [restoring, setRestoring] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);

  // 启动恢复：有 token 则先展示本地用户，再后台校验（离线也能先用本地缓存）
  useEffect(() => {
    let alive = true;
    (async () => {
      const [t, u] = await Promise.all([loadToken(), loadUser()]);
      if (!alive) return;
      if (t && u) {
        setToken(t);
        setUser(u);
      }
      setRestoring(false);
      if (t) {
        try {
          const res = await meApi(t);
          if (!alive) return;
          setUser(res.user);
          await saveSession(t, res.user);
        } catch {
          // 网络失败：保留本地登录态；401 会由 onUnauthorized 清理
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // 把 token 注入 api 请求；401 时清空登录态
  useMemo(() => setAuthTokenGetter(() => token), [token]);
  useEffect(() => {
    setOnUnauthorized(() => {
      setToken(null);
      setUser(null);
      void clearSession();
    });
  }, []);

  const applySession = useCallback(async (t: string, u: AuthUser) => {
    setToken(t);
    setUser(u);
    await saveSession(t, u);
  }, []);

  const login = useCallback(
    async (account: string, password: string) => {
      const res = await loginApi({ account, password });
      await applySession(res.token, res.user);
    },
    [applySession],
  );

  const register = useCallback(
    async (input: { email?: string; phone?: string; password: string; displayName?: string }) => {
      const res = await registerApi(input);
      await applySession(res.token, res.user);
    },
    [applySession],
  );

  const logout = useCallback(async () => {
    setToken(null);
    setUser(null);
    await clearSession();
  }, []);

  const value = useMemo<AuthState>(
    () => ({ restoring, token, user, login, register, logout }),
    [restoring, token, user, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth 必须在 AuthProvider 内使用");
  return ctx;
}
