import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "../config/env.js";

/**
 * 开发者日志通道（调试用，不参与业务逻辑、失败不影响业务）。
 *
 * 目的：出问题时能拿到「用户真实拍的照片 → 扫描参数 → OCR 原始 blocks → 切题结果 → 保存/解析」的完整链路。
 * 落盘：<devLogDir>/server-YYYY-MM-DD.jsonl（服务端事件）与 client-YYYY-MM-DD.jsonl（手机端上报的操作/网络事件）。
 * - LITE_MODE：默认 <LITE_DATA_DIR>/devlog（如 apps/api/var/lite/devlog），直接读磁盘即可取日志；
 * - 非生产开发环境：var/devlog；test / 生产环境默认不开启（DEV_LOG=false 可显式关闭）。
 * - 提供 GET /api/v1/dev/logs（请求头 x-dev-key）方便局域网内另一台设备拉取，见 modules/dev/routes.ts。
 *
 * 注意：日志里可能包含题目文本与图片 fileId（便于排查），不包含密码/密钥（客户端上报前已脱敏，
 * 服务端也不把 Authorization / apiKey 写进来）。仅在内网/本机调试环境开启。
 */

export type DevLogFile = "server" | "client";

export type DevLogEntry = Record<string, unknown> & { ts?: string; kind?: string };

export function resolveDevLogDir(config: Pick<AppConfig, "devLogDir">): string | null {
  return config.devLogDir ? path.resolve(process.cwd(), config.devLogDir) : null;
}

/** 本地日期 YYYY-MM-DD（日志文件按天切分） */
export function devLogDay(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 追加若干条 JSONL；任何失败都吞掉（调试日志不能影响业务） */
export async function writeDevLogEntries(
  config: Pick<AppConfig, "devLogDir">,
  file: DevLogFile,
  entries: DevLogEntry[],
): Promise<void> {
  const dir = resolveDevLogDir(config);
  if (!dir || entries.length === 0) return;
  try {
    await mkdir(dir, { recursive: true });
    const now = new Date();
    const lines = entries
      .map((e) => JSON.stringify({ ts: e.ts ?? now.toISOString(), source: file, ...e }))
      .join("\n");
    await appendFile(path.join(dir, `${file}-${devLogDay(now)}.jsonl`), lines + "\n", "utf8");
  } catch {
    // 忽略：日志失败不影响业务
  }
}

/** 追加单条（fire-and-forget） */
export function writeDevLog(config: Pick<AppConfig, "devLogDir">, file: DevLogFile, entry: DevLogEntry): void {
  void writeDevLogEntries(config, file, [entry]);
}

export interface DevLogTailResult {
  dir: string | null;
  files: string[];
  entries: Array<Record<string, unknown>>;
  total: number;
}

/** 读取日志尾部：按 ts 归并 server/client 的最近若干天文件，返回最后 limit 条 */
export async function readDevLogTail(
  config: Pick<AppConfig, "devLogDir">,
  opts: { limit?: number; source?: "server" | "client" | "all"; day?: string } = {},
): Promise<DevLogTailResult> {
  const dir = resolveDevLogDir(config);
  if (!dir) return { dir: null, files: [], entries: [], total: 0 };
  const limit = Math.max(1, Math.min(1000, opts.limit ?? 100));
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return { dir, files: [], entries: [], total: 0 };
  }
  const source = opts.source ?? "all";
  let files = names.filter((n) => /^(server|client)-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n));
  if (source !== "all") files = files.filter((n) => n.startsWith(`${source}-`));
  if (opts.day) files = files.filter((n) => n.includes(opts.day!));
  files.sort();
  const picked = files.slice(-6);

  const all: Array<Record<string, unknown>> = [];
  for (const f of picked) {
    try {
      const text = await readFile(path.join(dir, f), "utf8");
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          all.push(JSON.parse(line) as Record<string, unknown>);
        } catch {
          // 跳过坏行
        }
      }
    } catch {
      // 忽略单个文件读失败
    }
  }
  all.sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")));
  return { dir, files: picked, entries: all.slice(-limit), total: all.length };
}
