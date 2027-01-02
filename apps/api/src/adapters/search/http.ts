import type { FetchLike } from "./types.js";

export interface HttpTextResult {
  status: number;
  ok: boolean;
  text: string;
}

/** 带超时的文本请求；网络错误/超时抛出中文错误信息 */
export async function requestText(
  f: FetchLike,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs: number,
): Promise<HttpTextResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, timeoutMs));
  try {
    const res = await f(url, { ...init, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  } catch (e) {
    if (controller.signal.aborted) throw new Error(`搜索请求超时（${timeoutMs}ms）`);
    throw new Error(`搜索请求失败：${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 压缩空白并截断，避免把超长摘要直接塞进模型上下文 */
export function cleanText(v: unknown, max = 1200): string {
  return String(v ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}
