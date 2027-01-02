import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config/env.js";
import { loadConfig, resolveAiMode } from "./config/env.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { writeDevLog } from "./lib/devlog.js";
import { registerHealthRoutes } from "./modules/health/routes.js";
import { registerModules } from "./modules/index.js";
import { authPlugin } from "./plugins/auth.js";
import { getPrismaClient, type DbLike } from "./lib/prisma.js";
import type { StorageAdapter } from "./adapters/storage/types.js";
import type { AuthUserStore } from "./modules/auth/store.types.js";
import type { FileStore } from "./modules/files/service.js";
import type { OcrAdapter } from "./adapters/ocr/types.js";
import type { QuestionStore } from "./modules/collections/service.js";
import type { AiAdapter } from "./adapters/ai/types.js";
import type { ExportJobStore } from "./modules/export/service.js";
import type { SearchAdapter } from "./adapters/search/types.js";
import { S3StorageAdapter } from "./adapters/storage/s3.js";

export interface BuildAppOptions {
  config?: AppConfig;
  /** 测试 / 无 DB 冒烟：注入内存用户存储，避免连接数据库 */
  userStore?: AuthUserStore;
  /** 测试 / 无 DB 冒烟：注入对象存储适配器（如内存实现） */
  storage?: StorageAdapter;
  /** 测试 / 无 DB 冒烟：注入文件元数据存储 */
  fileStore?: FileStore;
  /** 测试 / 无 DB 冒烟：注入数据库客户端桩 */
  dbClient?: DbLike;
  /** 数据库是否真实可用（false 时 /health 把 database 标为 skipped） */
  dbReal?: boolean;
  /** 测试 / 无 Key 冒烟：注入 OCR 适配器列表 */
  ocrAdapters?: OcrAdapter[];
  /** 测试 / 无 DB 冒烟：注入错题集存储 */
  questionStore?: QuestionStore;
  questionStoreMode?: "memory" | "prisma";
  /** 测试 / 无 Key 冒烟：注入 AI 适配器列表（真实 Provider） */
  aiAdapters?: AiAdapter[];
  /** 测试 / 无 DB 冒烟：注入导出任务存储 */
  exportJobStore?: ExportJobStore;
  /** 测试 / 无 Key 冒烟：注入联网搜索适配器（null 表示明确关闭） */
  searchAdapter?: SearchAdapter | null;
}

/**
 * 构建 Fastify 应用（不监听端口，便于测试用 app.inject）。
 * 启动顺序：
 *   1. 日志（脱敏配置，禁止输出密钥/图片内容）
 *   2. 错误处理（统一错误格式）
 *   3. 基础插件（cors / multipart / JWT 鉴权）
 *   4. 模块注册（health 放最前，其余按学习模块注册表加载）
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();

  const app = Fastify({
    logger: {
      level: config.logLevel,
      // 数据安全基线：日志中出现的敏感字段一律脱敏，绝不落盘明文
      // pino redact 语义：顶部字段要写裸名；"*.password" 只匹配嵌套一层
      redact: {
        paths: [
          "authorization",
          "headers.authorization",
          "cookie",
          "req.headers.authorization",
          "password",
          "passwordHash",
          "apiKey",
          "api_key",
          "secret",
          "token",
          "accessKey",
          "secretKey",
          "*.password",
          "*.passwordHash",
          "*.apiKey",
          "*.api_key",
          "*.secret",
          "*.token",
          "*.accessKey",
          "*.secretKey",
          "*.authorization",
        ],
        censor: "[REDACTED]",
      },
      // 只记录必要的请求元信息；不记录请求体/响应体（避免题干、图片 base64 进日志）
      serializers: {
        req(request) {
          return { method: request.method, url: request.url };
        },
      },
    },
    genReqId: () => randomUUID(),
    bodyLimit: 2 * 1024 * 1024, // JSON 请求体上限 2MB；文件上传走 multipart 单独限制
  });

  // 把 config 挂到实例上，供各模块读取（类型见 plugins/types 的声明合并）
  app.decorate("config", config);
  app.decorate("appStartedAt", Date.now());

  // 依赖注入（测试/无 DB 冒烟）；未注入时各模块默认走 Prisma / S3
  if (opts.userStore) app.decorate("authUserStore", opts.userStore);
  if (opts.storage) app.decorate("storageAdapter", opts.storage);
  if (opts.fileStore) app.decorate("fileStore", opts.fileStore);
  if (opts.fileStore) app.decorate("fileStoreMode", "memory");
  if (opts.ocrAdapters) app.decorate("ocrAdapters", opts.ocrAdapters);
  if (opts.questionStore) app.decorate("questionStore", opts.questionStore);
  if (opts.questionStoreMode) app.decorate("questionStoreMode", opts.questionStoreMode);
  if (opts.aiAdapters) app.decorate("aiAdapters", opts.aiAdapters);
  if (opts.exportJobStore) app.decorate("exportJobStore", opts.exportJobStore);
  if (opts.searchAdapter !== undefined) app.decorate("searchAdapter", opts.searchAdapter);
  if (opts.dbClient) {
    app.decorate("dbClient", opts.dbClient);
    app.decorate("dbReal", opts.dbReal ?? false);
  }
  // 未注入但在测试环境且无真实 DB 时，仍保持默认 Prisma 延迟连接（不主动连，直到被使用）

  registerErrorHandler(app);

  await app.register(cors, {
    origin: config.corsOrigins === "*" ? true : config.corsOrigins.split(",").map((s) => s.trim()),
    credentials: true,
  });

  // multipart：限制单文件大小与文件数，超出返回统一 413
  await app.register(multipart, {
    limits: {
      fileSize: config.uploadMaxBytes,
      files: 1,
      fields: 10,
    },
  });

  // JWT 鉴权（app.authenticate）
  await app.register(authPlugin);

  // 调试日志通道：记录每次 API 请求（方法/路径/状态码/耗时/用户），把手机端操作与服务端处理串成一条链路。
  // 仅在启用 devlog 的环境生效（LITE_MODE / 非生产开发环境）；日志失败不影响业务。
  if (config.devLogDir) {
    app.addHook("onResponse", async (request, reply) => {
      if (request.url.startsWith("/api/v1/dev/")) return;
      writeDevLog(config, "server", {
        kind: "http",
        method: request.method,
        url: request.url,
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
        userId: (request as { user?: { sub?: string } }).user?.sub ?? null,
      });
    });
  }

  // 健康检查不鉴权，最先注册
  await app.register(async (instance) => registerHealthRoutes(instance), { prefix: "/api/v1" });
  await app.register(async (instance) => registerHealthRoutes(instance), { prefix: "" });

  // 注册学习模块（扩展点）
  await registerModules(app);

  // 启动时打印一次模式信息（不含密钥），让部署者确认 Mock/真实配置是否生效
  app.log.info(
    {
      nodeEnv: config.nodeEnv,
      aiMode: resolveAiMode(config),
      aiProviders: config.aiProviders.map((p) => p.name),
      ocrProviders: config.ocrProviders.map((p) => p.name),
      ocrMode: config.ocrMode,
    },
    "学屿 API 启动配置",
  );

  return app;
}

/** 默认存储适配器构造（供 health 等使用；实际 files 模块内部也会构造） */
export function createDefaultStorage(config: AppConfig): StorageAdapter {
  return new S3StorageAdapter({
    endpoint: config.s3.endpoint,
    region: config.s3.region,
    accessKey: config.s3.accessKey,
    secretKey: config.s3.secretKey,
    bucket: config.s3.bucket,
    forcePathStyle: config.s3.forcePathStyle,
  });
}

export { getPrismaClient };
