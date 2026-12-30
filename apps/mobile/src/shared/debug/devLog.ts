import AsyncStorage from "@react-native-async-storage/async-storage";
import { API_BASE_URL } from "../config.js";

/**
 * 开发者日志通道（手机端）：把 App 的操作事件与 API 请求/响应批量上报到后端 /api/v1/dev/logs，
 * 由后端写入 <LITE_DATA_DIR>/devlog/client-YYYY-MM-DD.jsonl（与 server-*.jsonl 合并分析）。
 *
 * 目的：出问题时能拿到「真实拍摄→上传→扫描→OCR blocks→切题→保存」的完整链路，便于用真实照片调试。
 * 约定：
 * - 只记录元信息与截断后的数据（单条 ≤ 数 KB），不记录图片 base64；密码/token 等字段递归脱敏；
 * - 上报失败静默丢弃/退避重试，绝不影响正常功能；后端禁用 devlog 时（404）直接丢弃本批；
 * - 后端生产环境默认禁用 devlog（接口 404），因此本通道只在本机/内网调试环境生效。
 */

export interface DevLogEvent {
  t?: string;
  kind: string;
  data?: unknown;
}

const DEVICE_KEY = "xueyu.deviceId.v1";
const MAX_QUEUE = 300;
const BATCH_SIZE = 40;
const FLUSH_DELAY_MS = 900;
const RETRY_DELAY_MS = 15_000;

let deviceId: string | null = null;
let sessionId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
let appVersion: string | null = null;
let platform: string | null = null;
let initialized = false;

let queue: DevLogEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let sending = false;

/** 初始化（读取/生成设备 id）；可重复调用，只在第一次真正生效 */
export async function initDevLog(info?: { appVersion?: string; platform?: string }): Promise<void> {
  if (info?.appVersion) appVersion = info.appVersion;
  if (info?.platform) platform = info.platform;
  if (initialized) return;
  initialized = true;
  try {
    deviceId = await AsyncStorage.getItem(DEVICE_KEY);
    if (!deviceId) {
      deviceId = `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      await AsyncStorage.setItem(DEVICE_KEY, deviceId);
    }
  } catch {
    deviceId = "unknown";
  }
}

const SECRET_KEY_RE = /^(password|newPassword|oldPassword|passwordHash|token|accessToken|refreshToken|authorization|apiKey|api_key|apiKeyEncrypted|secret|jwt)$/i;

/** 递归脱敏 + 截断（密码/token 打码；长字符串/大数组裁剪），保证单条日志体积可控 */
export function sanitizeForLog(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (typeof value === "string") {
    return value.length > 1500 ? `${value.slice(0, 1500)}…[len=${value.length}]` : value;
  }
  if (typeof value !== "object") return value;
  if (depth >= 6) return "[depth-limit]";
  if (Array.isArray(value)) {
    const arr = value.slice(0, 60).map((v) => sanitizeForLog(v, depth + 1));
    if (value.length > 60) arr.push(`…[${value.length - 60} more]`);
    return arr;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = sanitizeForLog(v, depth + 1);
    }
  }
  return out;
}

function push(ev: DevLogEvent): void {
  queue.push(ev);
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  scheduleFlush(FLUSH_DELAY_MS);
}

function scheduleFlush(delay: number): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushDevLog();
  }, delay);
}

/** 记录一条操作事件（如相机开拍、切题结果、保存成功、文件夹清理） */
export function logEvent(kind: string, data?: unknown): void {
  push({ t: new Date().toISOString(), kind, data: data === undefined ? undefined : sanitizeForLog(data) });
}

/** 记录一次 API 调用（由 shared/api/client.ts 调用） */
export function logApi(entry: {
  method: string;
  path: string;
  status: number;
  ms: number;
  requestBody?: unknown;
  responsePreview?: unknown;
  error?: string;
  code?: string;
}): void {
  if (entry.path.startsWith("/api/v1/dev/")) return;
  push({
    t: new Date().toISOString(),
    kind: "api",
    data: sanitizeForLog(entry),
  });
}

/** 立即（或尽快）把队列上报到后端；失败按退避重试，不抛错 */
export async function flushDevLog(): Promise<void> {
  if (sending || queue.length === 0) return;
  sending = true;
  const batch = queue.splice(0, BATCH_SIZE);
  let requeue = false;
  try {
    const payload = JSON.stringify({
      deviceId: deviceId ?? "unknown",
      sessionId,
      appVersion,
      platform,
      events: batch,
    });
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}/api/v1/dev/logs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(t);
    }
    if (res.status === 404 || (res.status >= 400 && res.status < 500)) {
      // 后端未启用 devlog（如生产环境）/参数不合：丢弃这一批，不重试
      requeue = false;
    } else if (!res.ok) {
      requeue = true;
    }
  } catch {
    requeue = true;
  } finally {
    sending = false;
    if (requeue) {
      queue = [...batch, ...queue].slice(-MAX_QUEUE);
      scheduleFlush(RETRY_DELAY_MS);
    } else if (queue.length > 0) {
      scheduleFlush(FLUSH_DELAY_MS);
    }
  }
}
