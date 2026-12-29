import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { createPrismaQuestionStore } from "../collections/store.prisma.js";
import { createMemoryQuestionStore, type QuestionStore } from "../collections/service.js";
import { createPrismaFileStore } from "../files/store.prisma.js";
import { createMemoryFileStore, FilesService, type FileStore } from "../files/service.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { S3StorageAdapter } from "../../adapters/storage/s3.js";
import { ExportService, createMemoryExportJobStore, type ExportJobStore } from "./service.js";
import { createPrismaExportJobStore } from "./store.prisma.js";

const exportSchema = z.object({
  template: z.enum(["FULL", "STEM_ONLY", "Q_AND_ANALYSIS", "BY_KNOWLEDGE"]),
  options: z
    .object({
      includeAnswer: z.boolean().optional(),
      includeAnalysis: z.boolean().optional(),
      includeOriginalImage: z.boolean().optional(),
      includeKnowledgePoints: z.boolean().optional(),
      includeErrorReason: z.boolean().optional(),
      includeTags: z.boolean().optional(),
    })
    .optional(),
});

/**
 * 导出模块路由（/api/v1/collections/:id/exports、/api/v1/exports/:jobId）。
 * - POST /collections/:id/exports   { template, options } → { job, downloadUrl }
 * - GET  /collections/:id/exports   导出记录列表（最新在前）
 * - GET  /exports/:jobId/download   重新签发下载链接（5 分钟有效）
 *
 * 导出文件存私有桶（exports/<userId>/<jobId>.docx），不直接暴露公网 URL；
 * 下载用短时预签名，校验归属（越权 404）。
 */
export async function exportRoutes(app: FastifyInstance): Promise<void> {
  const questionStore: QuestionStore =
    app.questionStore ??
    (app.questionStoreMode === "memory" ? createMemoryQuestionStore() : createPrismaQuestionStore(getPrismaClient()));

  const storage: StorageAdapter =
    app.storageAdapter ??
    new S3StorageAdapter({
      endpoint: app.config.s3.endpoint,
      region: app.config.s3.region,
      accessKey: app.config.s3.accessKey,
      secretKey: app.config.s3.secretKey,
      bucket: app.config.s3.bucket,
      forcePathStyle: app.config.s3.forcePathStyle,
    });

  const fileStore: FileStore =
    app.fileStore ??
    (app.fileStoreMode === "memory" ? createMemoryFileStore() : createPrismaFileStore(getPrismaClient()));
  const files = new FilesService({
    storage,
    store: fileStore,
    bucket: app.config.s3.bucket,
    maxBytes: app.config.uploadMaxBytes,
  });

  const jobStore: ExportJobStore =
    app.exportJobStore ?? (app.questionStoreMode === "memory" ? createMemoryExportJobStore() : createPrismaExportJobStore(getPrismaClient()));

  const service = new ExportService({
    questionStore,
    jobStore,
    storage,
    bucket: app.config.s3.bucket,
    readImage: async (userId, fileId) => {
      try {
        const { record, buffer } = await files.readObject(userId, fileId);
        return { buffer, width: record.width, height: record.height };
      } catch {
        return null;
      }
    },
    registerFile: async (data) => {
      const rec = await fileStore.create({
        userId: data.userId,
        key: data.key,
        bucket: data.bucket,
        mimeType: data.mimeType,
        size: data.size,
        ownerType: data.ownerType,
      });
      return { id: rec.id };
    },
  });

  const auth = { preHandler: [app.authenticate] };

  app.post("/collections/:id/exports", auth, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = exportSchema.parse(request.body);
    const { job, downloadUrl } = await service.createExport(request.user.sub, id, { template: input.template, options: input.options ?? {} });
    if (job.status === "FAILED") {
      return reply.status(502).send({
        error: {
          code: "EXPORT_FAILED",
          message: job.errorMessage ?? "导出失败，请稍后重试",
          details: { job },
          requestId: request.id,
        },
      });
    }
    return reply.status(201).send({ data: { job, downloadUrl } });
  });

  app.get("/collections/:id/exports", auth, async (request) => {
    const { id } = request.params as { id: string };
    const jobs = await service.listJobs(request.user.sub, id);
    return { data: jobs };
  });

  app.get("/exports/:jobId/download", auth, async (request) => {
    const { jobId } = request.params as { jobId: string };
    const { url, job } = await service.getDownloadUrl(request.user.sub, jobId);
    return { data: { url, jobId: job.id, expiresIn: 300 } };
  });

  void AppError;
}
