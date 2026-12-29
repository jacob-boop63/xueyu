import type { PrismaClient } from "@prisma/client";
import type { FileRecord, FileStore } from "./service.js";

/** Prisma 实现：真实数据库文件元数据存储 */
export function createPrismaFileStore(prisma: PrismaClient): FileStore {
  const normalize = (r: {
    id: string;
    userId: string;
    key: string;
    bucket: string;
    mimeType: string;
    size: number;
    width: number | null;
    height: number | null;
    ownerType: string;
    checksum: string | null;
    createdAt: Date;
  }): FileRecord => ({
    ...r,
    ownerType: r.ownerType as FileRecord["ownerType"],
  });

  return {
    async create(data) {
      const r = await prisma.fileAsset.create({
        data: {
          userId: data.userId,
          key: data.key,
          bucket: data.bucket,
          mimeType: data.mimeType,
          size: data.size,
          width: data.width ?? null,
          height: data.height ?? null,
          ownerType: data.ownerType ?? "QUESTION",
        },
      });
      return normalize(r);
    },
    async findById(id) {
      const r = await prisma.fileAsset.findUnique({ where: { id } });
      return r ? normalize(r) : null;
    },
    async deleteById(id) {
      await prisma.fileAsset.deleteMany({ where: { id } });
    },
    async updateMeta(id, meta) {
      const r = await prisma.fileAsset.update({
        where: { id },
        data: {
          size: meta.size,
          width: meta.width ?? undefined,
          height: meta.height ?? undefined,
          mimeType: meta.mimeType,
        },
      });
      return normalize(r);
    },
  };
}
