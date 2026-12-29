import bcrypt from "bcryptjs";

/**
 * 密码哈希工具（bcrypt，cost=12）。
 * 说明：纯 JS 实现，前后端都能跑；生产若在 Node 侧可换 bcrypt 原生版提速，
 * 但哈希格式兼容（都是 $2b$ / $2a$）。
 */
const SALT_ROUNDS = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}
