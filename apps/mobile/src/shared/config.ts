/**
 * 移动端运行时配置。
 * - API_BASE_URL 来自 EXPO_PUBLIC_API_BASE_URL（构建时内联）
 * - 非 https 且非本机/局域网开发地址时给出警告；生产构建必须 https（与后端 ADR-06 一致）
 */
const rawBaseUrl = process.env.EXPO_PUBLIC_API_BASE_URL ?? "http://localhost:3000";

export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, "");

export const IS_HTTPS = API_BASE_URL.startsWith("https://");

/** 本机/局域网地址（开发允许 http） */
export function isLocalDevHost(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname;
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "10.0.2.2" ||
      host.startsWith("192.168.") ||
      host.startsWith("10.") ||
      host.startsWith("172.16.") ||
      host.startsWith("172.17.") ||
      host.startsWith("172.18.") ||
      host.startsWith("172.19.") ||
      host.startsWith("172.2") ||
      host.startsWith("172.3")
    );
  } catch {
    return false;
  }
}

/** 生产模式下若 API 非 https，提示配置错误（不静默降级） */
export function assertProductionHttps(isDev: boolean): void {
  if (!isDev && !IS_HTTPS && !isLocalDevHost(API_BASE_URL)) {
    throw new Error("生产环境 EXPO_PUBLIC_API_BASE_URL 必须使用 https://");
  }
}
