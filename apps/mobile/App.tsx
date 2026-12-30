import React, { useEffect } from "react";
import { Platform } from "react-native";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AuthProvider } from "./src/features/auth/state/AuthContext.js";
import { RootNavigator } from "./src/app/navigation/RootNavigator.js";
import { initDevLog } from "./src/shared/debug/devLog.js";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      staleTime: 30_000,
      // 弱网：请求失败后自动重试，但不要指数级等待太久
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 4000),
    },
    mutations: { retry: 0 },
  },
});

export default function App() {
  // 开发者日志通道：初始化设备 id / 会话 id / 版本号（用于把操作与接口日志上报到后端 devlog，便于用真实数据调试）
  useEffect(() => {
    void initDevLog({
      appVersion: Constants.expoConfig?.version ?? "unknown",
      platform: Platform.OS,
    });
  }, []);

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StatusBar style="dark" />
          <RootNavigator />
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
