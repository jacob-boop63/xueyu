import { API_BASE_URL } from "../config.js";

/** 统一 API 错误：与后端错误格式 { error: { code, message, details, requestId } } 对齐 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;
  readonly requestId?: string;
  constructor(status: number, code: string, message: string, details?: unknown, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
  /** 是否属于可重试的瞬时错误（网络/超时/5xx/429） */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  token?: string | null;
  timeoutMs?: number;
  /** 外部取消/进度用 signal */
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT = 20_000;

/** 简单 token 容器：由 AuthProvider 注入，避免循环依赖 */
let tokenGetter: () => string | null = () => null;
let onUnauthorized: () => void = () => undefined;

export function setAuthTokenGetter(fn: () => string | null): void {
  tokenGetter = fn;
}
export function setOnUnauthorized(fn: () => void): void {
  onUnauthorized = fn;
}

async function parseError(res: Response, fallback: string): Promise<ApiError> {
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string; details?: unknown; requestId?: string } };
    const e = json.error;
    return new ApiError(res.status, e?.code ?? "HTTP_ERROR", e?.message ?? fallback, e?.details, e?.requestId);
  } catch {
    return new ApiError(res.status, "HTTP_ERROR", fallback);
  }
}

/**
 * 统一请求入口：
 * - 自动带 Bearer token
 * - 超时控制（AbortController）
 * - 401 时触发 onUnauthorized（清理登录态）
 * - 后端统一 { data } 包裹，这里拆包返回 data
 */
export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onAbort);

  const token = opts.token ?? tokenGetter();
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}${path}`, {
        method: opts.method ?? "GET",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: controller.signal,
      });
    } catch (err) {
      // 网络中断/超时：status=0，前端可重试
      const aborted = controller.signal.aborted;
      throw new ApiError(0, aborted ? "TIMEOUT" : "NETWORK_ERROR", aborted ? "请求超时，请检查网络后重试" : "网络连接失败，请检查网络后重试");
    }

    if (res.status === 401) {
      onUnauthorized();
    }

    if (!res.ok) {
      throw await parseError(res, `请求失败（HTTP ${res.status}）`);
    }
    if (res.status === 204) return undefined as T;

    const json = (await res.json()) as { data?: T } & T;
    // 约定：后端成功响应包裹在 { data } 里；若不是包裹格式则原样返回
    return (json && typeof json === "object" && "data" in json ? (json as { data: T }).data : json) as T;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}
