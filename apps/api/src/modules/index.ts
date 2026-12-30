import type { FastifyInstance } from "fastify";
import { authRoutes } from "./auth/routes.js";
import { filesRoutes } from "./files/routes.js";
import { ocrRoutes } from "./ocr/routes.js";
import { collectionsRoutes } from "./collections/routes.js";
import { aiRoutes } from "./ai/routes.js";
import { documentsRoutes } from "./documents/routes.js";
import { exportRoutes } from "./export/routes.js";
import { devRoutes } from "./dev/routes.js";

/**
 * 学习模块注册表（扩展点）。
 *
 * 新增学习模块（背单词/学习计划/笔记/考试复习……）步骤：
 *   1. 在 src/modules/<module>/ 下实现 routes.ts，导出注册函数（Fastify 插件）
 *   2. 在本文件 MODULES 数组追加一项 { name, prefix, register }
 *   3. 无需改动 app.ts
 *
 * 模块约定：
 * - 业务路由统一挂在 /api/v1 前缀下；prefix 是模块级前缀
 * - 需要登录的路由用 { preHandler: [app.authenticate] }
 */
export interface LearningModuleRegistration {
  /** 模块唯一标识，用于日志/特性开关 */
  name: string;
  /** 模块 API 前缀（相对 /api/v1） */
  prefix: string;
  register: (app: FastifyInstance) => Promise<void> | void;
}

/**
 * 已启用的模块（阶段 2：auth + files）。
 * 错题集（questions/collections）在阶段 4 追加；OCR 在阶段 3 追加。
 */
const MODULES: LearningModuleRegistration[] = [
  { name: "auth", prefix: "/auth", register: authRoutes },
  { name: "files", prefix: "/files", register: filesRoutes },
  { name: "ocr", prefix: "/ocr", register: ocrRoutes },
  { name: "collections", prefix: "", register: collectionsRoutes },
  { name: "ai", prefix: "", register: aiRoutes },
  { name: "documents", prefix: "", register: documentsRoutes },
  { name: "export", prefix: "", register: exportRoutes },
  // 开发者日志通道（调试）：手机端上报操作/网络日志 + 读取日志尾部；生产环境自动禁用（404）
  { name: "dev", prefix: "/dev", register: devRoutes },
];

export async function registerModules(app: FastifyInstance): Promise<void> {
  await app.register(
    async (api) => {
      // /api/v1 版本前缀统一在这里挂
      for (const mod of MODULES) {
        await api.register(mod.register, { prefix: mod.prefix });
        app.log.info({ module: mod.name, prefix: `/api/v1${mod.prefix}` }, "学习模块已注册");
      }
    },
    { prefix: "/api/v1" },
  );
}
