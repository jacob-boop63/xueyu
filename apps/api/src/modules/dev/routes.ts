import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { devLogDay, readDevLogTail, resolveDevLogDir, writeDevLogEntries } from "../../lib/devlog.js";

/**
 * 开发者日志通道（/api/v1/dev）。
 * - POST /logs  手机端上报操作/网络事件（无需登录：调试通道，仅在启用 devlog 的内网/本机环境注册生效）
 * - GET  /logs  读取日志尾部（需要请求头 x-dev-key = 配置 DEV_LOG_KEY，默认 xueyu-dev）
 *
 * 安全：未启用 devlog（生产默认禁用）时两个接口都返回 404；读取必须带口令；
 * 客户端上报内容已在端侧脱敏（不包含密码/token/Authorization）。
 */

const clientEventSchema = z
  .object({
    t: z.string().max(40).optional(),
    kind: z.string().min(1).max(80),
    data: z.unknown().optional(),
  })
  .passthrough();

const clientLogSchema = z.object({
  deviceId: z.string().max(120).optional(),
  sessionId: z.string().max(120).optional(),
  appVersion: z.string().max(40).optional(),
  platform: z.string().max(40).optional(),
  events: z.array(clientEventSchema).min(1).max(300),
});

const tailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  source: z.enum(["server", "client", "all"]).optional(),
  day: z.string().max(20).optional(),
});

/** 上报批次总字符上限：防止超大 body 把日志目录写爆（超出部分截断为摘要） */
const MAX_BATCH_CHARS = 600 * 1024;

export async function devRoutes(app: FastifyInstance): Promise<void> {
  app.post("/logs", async (request) => {
    if (!resolveDevLogDir(app.config)) {
      throw AppError.notFound("调试日志未启用（需 LITE_MODE 或非生产环境且 DEV_LOG 未关闭）");
    }
    const body = clientLogSchema.parse(request.body ?? {});
    const now = new Date().toISOString();
    let entries = body.events.map((ev) => ({
      ts: ev.t ?? now,
      source: "client" as const,
      deviceId: body.deviceId ?? "unknown",
      sessionId: body.sessionId ?? "unknown",
      appVersion: body.appVersion ?? null,
      platform: body.platform ?? null,
      kind: ev.kind,
      ...(ev.data !== undefined ? { data: ev.data } : {}),
    }));
    const serialized = JSON.stringify(entries);
    if (serialized.length > MAX_BATCH_CHARS) {
      entries = [
        {
          ts: now,
          source: "client" as const,
          deviceId: body.deviceId ?? "unknown",
          sessionId: body.sessionId ?? "unknown",
          appVersion: body.appVersion ?? null,
          platform: body.platform ?? null,
          kind: "client_batch_truncated",
          data: { count: body.events.length, bytes: serialized.length, preview: serialized.slice(0, 2000) },
        },
      ];
    }
    await writeDevLogEntries(app.config, "client", entries);
    return { data: { accepted: entries.length, day: devLogDay() } };
  });

  app.get("/logs", async (request) => {
    if (!resolveDevLogDir(app.config)) {
      throw AppError.notFound("调试日志未启用");
    }
    const key = String(request.headers["x-dev-key"] ?? "");
    if (key !== app.config.devLogKey) {
      throw AppError.unauthorized("需要正确的 x-dev-key 请求头才能读取调试日志");
    }
    const q = tailQuerySchema.parse(request.query ?? {});
    const res = await readDevLogTail(app.config, { limit: q.limit ?? 100, source: q.source ?? "all", day: q.day });
    return { data: { day: devLogDay(), ...res } };
  });
}
