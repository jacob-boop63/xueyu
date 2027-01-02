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
import type { UserRecord } from "./modules/auth/service.js";
import type { FileRecord } from "./modules/files/service.js";
import type { CollectionRecord, QuestionRecord } from "./modules/collections/service.js";
import type { ExportJobRecord } from "./modules/export/service.js";

interface LiteDb {
  users: UserRecord[];
  files: FileRecord[];
  collections: CollectionRecord[];
  questions: QuestionRecord[];
  exportJobs: ExportJobRecord[];
}

/**
 * LITE_MODE：不用 Docker / PostgreSQL / MinIO，也能在本机或局域网跑起完整 API。
 * - 数据：用户 / 文件记录 / 错题集与题目 / 导出任务快照到 LITE_DATA_DIR/db.json（原子写入，防抖 120ms）
 *   重启后自动恢复，不再清空；快照损坏时忽略并从空库启动（磁盘文件不受影响）
 * - 文件：上传的图片与导出的 Word 落在本地磁盘 LITE_DATA_DIR（默认 var/lite）
 * - 密钥与 AI/OCR Provider 仍从 .env 读取（DeepSeek 等照常可用）
 * 仅用于本机/局域网联调；生产请用 docker compose（Postgres + MinIO）。
 */
async function buildLiteApp(config: AppConfig): Promise<FastifyInstance> {
  const dataDir = path.resolve(process.cwd(), config.liteDataDir);
  const dbFile = path.join(dataDir, "db.json");

  let db: LiteDb = { users: [], files: [], collections: [], questions: [], exportJobs: [] };
  try {
    if (fs.existsSync(dbFile)) {
      const raw = JSON.parse(fs.readFileSync(dbFile, "utf8")) as Partial<LiteDb>;
      db = {
        users: Array.isArray(raw.users) ? raw.users : [],
        files: Array.isArray(raw.files) ? raw.files : [],
        collections: Array.isArray(raw.collections) ? raw.collections : [],
        questions: Array.isArray(raw.questions) ? raw.questions : [],
        exportJobs: Array.isArray(raw.exportJobs) ? raw.exportJobs : [],
      };
    }
  } catch {
    // 快照损坏：从空库启动（上传/导出的磁盘文件仍在）
  }

  let saveTimer: NodeJS.Timeout | null = null;
  const persistNow = () => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${dbFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db), "utf8");
      fs.renameSync(tmp, dbFile);
    } catch {
      // 持久化失败不阻断请求处理
    }
  };
  const schedulePersist = () => {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persistNow();
    }, 120);
    saveTimer.unref?.();
  };

  const userStore = createMemoryUserStore({
    initial: db.users,
    onChange: (users) => {
      db.users = users;
      schedulePersist();
    },
  });
  const fileStore = createMemoryFileStore({
    initial: db.files,
    onChange: (files) => {
      db.files = files;
      schedulePersist();
    },
  });
  const questionStore = createMemoryQuestionStore({
    initial: { collections: db.collections, questions: db.questions },
    onChange: (snap) => {
      db.collections = snap.collections;
      db.questions = snap.questions;
      schedulePersist();
    },
  });
  const exportJobStore = createMemoryExportJobStore({
    initial: db.exportJobs,
    onChange: (jobs) => {
      db.exportJobs = jobs;
      schedulePersist();
    },
  });

  const storage = new LocalFsStorageAdapter({
    dir: dataDir,
    publicBaseUrl: config.apiBaseUrl,
    signSecret: config.jwtSecret,
  });
  const app = await buildApp({
    config,
    userStore,
    storage,
    fileStore,
    questionStore,
    exportJobStore,
    dbClient: { $disconnect: async () => undefined },
    dbReal: false,
  });
  // 退出前把待写快照落盘（Ctrl+C / 关闭窗口都会触发 onClose）
  app.addHook("onClose", async () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    persistNow();
  });
  app.log.warn(
    { dataDir, dbFile, publicBaseUrl: config.apiBaseUrl },
    "LITE_MODE 已启用：本地 JSON 持久化 + 本地磁盘文件（重启保留数据），仅用于本机/局域网联调",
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
