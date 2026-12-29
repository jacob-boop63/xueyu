import { PrismaClient } from "@prisma/client";

/**
 * PrismaClient 单例（Fastify 插件中懒创建）。
 * 注意：不要在每个请求里 new PrismaClient，否则连接池爆炸。
 */

/** 可选：数据库不可用时的降级桩（仅测试/无 DB 冒烟用，生产不启用） */
export interface DbLike {
  $queryRaw?: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $disconnect: () => Promise<void>;
}

export interface DbProvider {
  client: DbLike;
  /** 是否真实连接（false = 测试桩） */
  real: boolean;
  healthy: () => Promise<boolean>;
}

let cached: PrismaClient | null = null;

export function getPrismaClient(): PrismaClient {
  if (!cached) {
    cached = new PrismaClient({
      log: ["error", "warn"],
      errorFormat: "minimal",
    });
  }
  return cached;
}

/** 健康检查：执行一条最轻量查询判断数据库连通性 */
export async function checkDatabase(client: DbLike = getPrismaClient()): Promise<boolean> {
  try {
    if (!client.$queryRaw) return false;
    await client.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

/**
 * 测试桩：不连接数据库，仅满足类型与健康检查（阶段 2 单测在不装 DB 的机器上也能跑）。
 * 真实业务逻辑在带 DB 的环境验证；单测中禁止用假数据冒充真实结果。
 */
export function createDbStub(): DbProvider {
  return {
    client: { $disconnect: async () => undefined },
    real: false,
    healthy: async () => false,
  };
}

export function createDbProvider(): DbProvider {
  const client = getPrismaClient();
  return {
    client,
    real: true,
    healthy: () => checkDatabase(client),
  };
}
