import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { loadConfig, type AppConfig } from "./config/env.js";
import { createMemoryUserStore } from "./modules/auth/memory-store.js";
import { createMemoryFileStore } from "./modules/files/service.js";
import { createMemoryQuestionStore } from "./modules/collections/service.js";
import { createMemoryExportJobStore } from "./modules/export/service.js";
import { LocalFsStorageAdapter } from "./adapters/storage/local.js";

/**
 * LITE_MODE：不用 Docker / PostgreSQL / MinIO，也能在本机或局域网跑起完整 API。
 * - 数据：用户/错题集/AI 日志/导出任务全在内存（重启清空）
 * - 文件：上传的图片与导出的 Word 落在本地磁盘 LITE_DATA_DIR（默认 var/lite）
 * - 密钥与 AI/OCR Provider 仍从 .env 读取（DeepSeek 等照常可用）
 * 仅用于本机/局域网临时联调；生产请用 docker compose（Postgres + MinIO）。
 */
async function buildLiteApp(config: AppConfig): Promise<FastifyInstance> {
  const dataDir = path.resolve(process.cwd(), config.liteDataDir);
  const storage = new LocalFsStorageAdapter({
    dir: dataDir,
    publicBaseUrl: config.apiBaseUrl,
    signSecret: config.jwtSecret,
  });
  const app = await buildApp({
    config,
    userStore: createMemoryUserStore(),
    storage,
    fileStore: createMemoryFileStore(),
    questionStore: createMemoryQuestionStore(),
    exportJobStore: createMemoryExportJobStore(),
    dbClient: { $disconnect: async () => undefined },
    dbReal: false,
  });
  app.log.warn(
    { dataDir, publicBaseUrl: config.apiBaseUrl },
    "LITE_MODE 已启用：内存存储 + 本地磁盘文件（重启后数据清空），仅用于本机/局域网临时联调",
  );
  return app;
}

/**
 * 本地开发便捷：按「当前目录 → monorepo 根」查找 .env 并载入。
 * - 已有环境变量优先级更高，不会被 .env 覆盖（Docker 注入的 env 不受影响）
 * - 容器内没有 .env 文件时直接跳过
 */
function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), "../.env"),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      try {
        process.loadEnvFile(file);
      } catch {
        // .env 解析失败忽略：loadConfig 会给出明确校验错误
      }
      return;
    }
  }
}

/**
 * 进程入口：加载配置 → 构建应用 → 监听端口 → 优雅退出。
 */
async function main(): Promise<void> {
  loadDotEnvIfPresent();
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (err) {
    // 配置错误直接退出，不带着错误配置启动
    console.error("[学屿] 配置加载失败:", err instanceof Error ? err.message : err);
    process.exit(1);
  }

  const app = config.liteMode ? await buildLiteApp(config) : await buildApp({ config });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "收到退出信号，正在关闭服务");
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "关闭服务失败");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error({ err }, "启动监听失败");
    process.exit(1);
  }
}

void main();
