import { randomUUID } from "node:crypto";
import type { UserRecord, UserStore } from "./service.js";

/**
 * 内存用户存储（LITE_MODE 本机临时联调用 / 测试用）。
 * 生产必须使用 Prisma 实现（store.prisma.ts）。
 */
export function createMemoryUserStore(): UserStore {
  const map = new Map<string, UserRecord>();
  return {
    async findByEmail(email) {
      for (const u of map.values()) if (u.email === email) return u;
      return null;
    },
    async findByPhone(phone) {
      for (const u of map.values()) if (u.phone === phone) return u;
      return null;
    },
    async findById(id) {
      return map.get(id) ?? null;
    },
    async create(data) {
      const rec: UserRecord = { id: `u_${randomUUID().slice(0, 8)}`, createdAt: new Date(), ...data };
      map.set(rec.id, rec);
      return rec;
    },
  };
}
