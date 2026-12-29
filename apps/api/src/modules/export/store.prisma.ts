import type { PrismaClient } from "@prisma/client";
import type { ExportJobRecord, ExportJobStore } from "./service.js";
import type { ExportOptions } from "./docx.js";

function toRecord(row: {
  id: string;
  collectionId: string;
  userId: string;
  template: string;
  options: unknown;
  status: string;
  errorMessage: string | null;
  fileId: string | null;
  createdAt: Date;
  completedAt: Date | null;
}): ExportJobRecord {
  return {
    id: row.id,
    collectionId: row.collectionId,
    userId: row.userId,
    template: row.template as ExportJobRecord["template"],
    options: (row.options as ExportOptions) ?? {},
    status: row.status as ExportJobRecord["status"],
    errorMessage: row.errorMessage,
    fileId: row.fileId,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

/** Prisma 实现：ExportJob 存储 */
export function createPrismaExportJobStore(prisma: PrismaClient): ExportJobStore {
  return {
    async create(data) {
      const row = await prisma.exportJob.create({
        data: {
          collectionId: data.collectionId,
          userId: data.userId,
          template: data.template,
          options: data.options as never,
          status: data.status,
          errorMessage: data.errorMessage,
          fileId: data.fileId,
        },
      });
      return toRecord(row);
    },
    async update(id, patch) {
      const row = await prisma.exportJob.update({
        where: { id },
        data: {
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
          ...(patch.fileId !== undefined ? { fileId: patch.fileId } : {}),
          ...(patch.completedAt !== undefined ? { completedAt: patch.completedAt } : {}),
        },
      });
      return toRecord(row);
    },
    async findById(id) {
      const row = await prisma.exportJob.findUnique({ where: { id } });
      return row ? toRecord(row) : null;
    },
    async listByCollection(collectionId, userId) {
      const rows = await prisma.exportJob.findMany({
        where: { collectionId, userId },
        orderBy: { createdAt: "desc" },
      });
      return rows.map(toRecord);
    },
  };
}
