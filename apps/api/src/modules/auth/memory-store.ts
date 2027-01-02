import { randomUUID } from "node:crypto";
import type { UserRecord, UserStore } from "./service.js";

export interface MemoryUserStoreOptions {
  /** 从磁盘快照恢复的用户（LITE 持久化） */
  initial?: UserRecord[];
  /** 数据变更回调（LITE 持久化写盘用） */
  onChange?: (users: UserRecord[]) => void;
}

/**
 * 内存用户存储（LITE_MODE 本机联调 / 测试用）。
 * 可传入 initial/onChange 让 LITE 模式把用户落到本地 JSON（重启不丢账号）。
 * 生产必须使用 Prisma 实现（store.prisma.ts）。
 */
export function createMemoryUserStore(opts: MemoryUserStoreOptions = {}): UserStore {
  const map = new Map<string, UserRecord>();
  for (const u of opts.initial ?? []) {
    map.set(u.id, { ...u, createdAt: new Date(u.createdAt) });
  }
  const changed = () => opts.onChange?.([...map.values()]);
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
      changed();
      return rec;
    },
  };
}
