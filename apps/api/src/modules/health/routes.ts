import type { FastifyInstance } from "fastify";
import type { HealthResponse } from "@xueyu/shared";
import { APP_VERSION } from "../../lib/version.js";

/**
 * 健康检查与就绪探针。
 * - GET /health：进程存活即 200；数据库/存储不可用时状态为 degraded（便于探活区分）
 * - GET /ready ：就绪探针，所有依赖（DB/Storage）可用才 200，否则 503
 *
 * 阶段 1：DB/Storage 依赖尚未接入（阶段 2 接 Prisma/S3），检查项标记为 "skipped"，
 * 接口本身可用且 schema 与 shared/types/api.ts 的 HealthResponse 对齐。
 */
export function registerHealthRoutes(app: FastifyInstance): void {
  const build = (): HealthResponse => ({
    status: "ok",
    service: "xueyu-api",
    version: APP_VERSION,
    uptimeSec: Math.max(0, Math.floor((Date.now() - app.appStartedAt) / 1000)),
    timestamp: new Date().toISOString(),
    checks: {
      database: "skipped",
      storage: "skipped",
    },
  });

  app.get("/health", async () => {
    return build();
  });

  app.get("/ready", async (_request, reply) => {
    const body = build();
    const ready = body.status === "ok";
    return reply.status(ready ? 200 : 503).send(body);
  });
}
