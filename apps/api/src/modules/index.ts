import type { FastifyInstance } from "fastify";

/**
 * 学习模块注册表（扩展点）。
 *
 * 新增学习模块（背单词/学习计划/笔记/考试复习……）步骤：
 *   1. 在 src/modules/<module>/ 下实现 routes.ts，导出一个注册函数（Fastify 插件）
 *   2. 在本文件 MODULES 数组追加一项 { name, prefix, register }
 *   3. 无需改动 app.ts
 *
 * 模块约定：
 * - 业务路由统一挂在 /api/v1 前缀下；prefix 是模块级前缀
 * - 鉴权统一用 app.authenticate 装饰器（阶段 2 提供）
 */
export interface LearningModuleRegistration {
  /** 模块唯一标识，用于日志/特性开关 */
  name: string;
  /** 模块 API 前缀（相对 /api/v1） */
  prefix: string;
  register: (app: FastifyInstance) => Promise<void> | void;
}

/**
 * 当前已启用的学习模块（阶段 1 只有错题集占位说明，实际路由在阶段 2~7 逐步补齐）。
 * 注意：这里只留注册位，不提前堆空路由。
 */
const MODULES: LearningModuleRegistration[] = [];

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
