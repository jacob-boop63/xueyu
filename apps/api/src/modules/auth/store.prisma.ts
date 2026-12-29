import type { PrismaClient } from "@prisma/client";
import type { UserRecord, UserStore } from "./service.js";

/** Prisma 实现：真实数据库用户存储 */
export function createPrismaUserStore(prisma: PrismaClient): UserStore {
  return {
    async findByEmail(email) {
      return prisma.user.findUnique({ where: { email } });
    },
    async findByPhone(phone) {
      return prisma.user.findUnique({ where: { phone } });
    },
    async findById(id) {
      return prisma.user.findUnique({ where: { id } });
    },
    async create(data) {
      return prisma.user.create({ data });
    },
  };
}
