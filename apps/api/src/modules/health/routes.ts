import type { FastifyInstance } from "fastify";
import type { HealthResponse } from "@xueyu/shared";
import { APP_VERSION } from "../../lib/version.js";
import { checkDatabase, getPrismaClient } from "../../lib/prisma.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { S3StorageAdapter } from "../../adapters/storage/s3.js";

/**
 * 健康检查与就绪探针。
 * - GET /health：进程存活即 200；依赖不可用时 status=degraded（便于探活/告警区分）
 * - GET /ready ：就绪探针，database 与 storage 都 ok 才 200，否则 503
 *
 * 检查策略：
 * - database：注入的 dbClient（测试桩会返回 false）或真实 Prisma；真实环境下执行 SELECT 1
 * - storage ：注入的 storage 适配器或按配置构造的 S3 适配器；执行 HeadBucket
 * - 检查超时 1.5s，避免依赖挂起拖垮探活
 */
export function registerHealthRoutes(app: FastifyInstance): void {
  const storage: StorageAdapter =
    app.storageAdapter ??
    new S3StorageAdapter({
      endpoint: app.config.s3.endpoint,
      region: app.config.s3.region,
      accessKey: app.config.s3.accessKey,
      secretKey: app.config.s3.secretKey,
      bucket: app.config.s3.bucket,
      forcePathStyle: app.config.s3.forcePathStyle,
    });

  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  const check = async (): Promise<HealthResponse> => {
    const dbClient = app.dbClient ?? getPrismaClient();

    const [dbOk, storageOk] = await Promise.all([
      withTimeout(checkDatabase(dbClient as never), 1500, false),
      withTimeout(storage.healthy(), 1500, false),
    ]);

    const checks: HealthResponse["checks"] = {
      database: dbOk ? "ok" : app.dbReal === false ? "skipped" : "down",
      storage: storageOk ? "ok" : "down",
    };

    return {
      status: dbOk && storageOk ? "ok" : "degraded",
      service: "xueyu-api",
      version: APP_VERSION,
      uptimeSec: Math.max(0, Math.floor((Date.now() - app.appStartedAt) / 1000)),
      timestamp: new Date().toISOString(),
      checks,
    };
  };

  app.get("/health", async () => check());

  app.get("/ready", async (_request, reply) => {
    const body = await check();
    const ready = body.checks.database === "ok" && body.checks.storage === "ok";
    return reply.status(ready ? 200 : 503).send(body);
  });
}
