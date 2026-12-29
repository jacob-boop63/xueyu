import type { AppConfig } from "../config/env.js";

declare module "fastify" {
  interface FastifyInstance {
    config: AppConfig;
    /** 进程启动时间戳（ms），用于 /health 计算 uptime */
    appStartedAt: number;
  }
}

export {};
