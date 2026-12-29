import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { randomUUID } from "node:crypto";
import type { AppConfig } from "./config/env.js";
import { loadConfig, resolveAiMode } from "./config/env.js";
import { registerErrorHandler } from "./plugins/error-handler.js";
import { registerHealthRoutes } from "./modules/health/routes.js";
import { registerModules } from "./modules/index.js";

export interface BuildAppOptions {
  config?: AppConfig;
}

/**
 * 构建 Fastify 应用（不监听端口，便于测试用 app.inject）。
 * 启动顺序：
 *   1. 日志（脱敏配置在 logger 里，禁止输出密钥/图片内容）
 *   2. 错误处理（统一错误格式）
 *   3. 基础插件（cors）
 *   4. 模块注册（health 放最前，其余按学习模块注册表加载）
 */
export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = opts.config ?? loadConfig();

  const app = Fastify({
    logger: {
      level: config.logLevel,
      // 数据安全基线：日志中出现的敏感字段一律脱敏，绝不落盘明文
      redact: {
        paths: [
          "authorization",
          "headers.authorization",
          "cookie",
          "req.headers.authorization",
          "*.password",
          "*.passwordHash",
          "*.apiKey",
          "*.api_key",
          "*.secret",
          "*.token",
          "*.accessKey",
          "*.secretKey",
        ],
        censor: "[REDACTED]",
      },
      // 只记录必要的请求元信息；不记录请求体/响应体（避免题干、图片 base64 进日志）
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: request.url,
            // 不记录 headers 中的 authorization / cookie
          };
        },
      },
    },
    genReqId: () => randomUUID(),
    // 关闭 Fastify 默认的请求/响应体日志摘要，防止用户内容进日志
    disableRequestLogging: true,
    bodyLimit: 2 * 1024 * 1024, // JSON 请求体上限 2MB；文件上传走 multipart 单独限制
  });

  // 把 config 挂到实例上，供各模块读取（类型见 plugins/types 的声明合并）
  app.decorate("config", config);
  app.decorate("appStartedAt", Date.now());

  registerErrorHandler(app);

  await app.register(cors, {
    origin: config.corsOrigins === "*" ? true : config.corsOrigins.split(",").map((s) => s.trim()),
    credentials: true,
  });

  // 健康检查不鉴权，最先注册
  await app.register(async (instance) => registerHealthRoutes(instance), { prefix: "/api/v1" });
  // 根路径 /health 别名（运维探活常用，避免依赖前缀）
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
