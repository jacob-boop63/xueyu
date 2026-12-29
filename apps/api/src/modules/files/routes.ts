import type { FastifyInstance } from "fastify";
import { confirmUploadSchema, presignSchema } from "@xueyu/shared";
import { FilesService, createMemoryFileStore, type FileStore } from "./service.js";
import { createPrismaFileStore } from "./store.prisma.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { AppError } from "../../lib/errors.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { S3StorageAdapter } from "../../adapters/storage/s3.js";

/**
 * 文件上传模块（/api/v1/files）。
 * 两条上传通道：
 *  1) 预签名直传（推荐，大文件/弱网）：POST /presign → 客户端 PUT 到 S3 → POST /:id/confirm
 *  2) 服务端 multipart 直传（备选，简单链路）：POST /direct
 * 读取：GET /:id/url 返回短时签名 URL；DELETE /:id 删除。
 */
export async function filesRoutes(app: FastifyInstance): Promise<void> {
  // 依赖组合：存储适配器、文件元数据存储均可注入（测试/无 DB 冒烟），否则用配置的 S3 + Prisma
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

  const store: FileStore =
    app.fileStore ??
    (app.fileStoreMode === "memory" ? createMemoryFileStore() : createPrismaFileStore(getPrismaClient()));

  const service = new FilesService({
    storage,
    store,
    bucket: app.config.s3.bucket,
    maxBytes: app.config.uploadMaxBytes,
  });

  const auth = { preHandler: [app.authenticate] };

  app.post("/presign", auth, async (request) => {
    const input = presignSchema.parse(request.body);
    const result = await service.presign(request.user.sub, input);
    return { data: result };
  });

  app.post("/direct", auth, async (request) => {
    const file = await request.file();
    if (!file) throw AppError.badRequest("缺少上传文件（multipart 字段名 file）");
    // 文件名不采用客户端原名，只取类型；内容由服务端魔数校验
    const buffer = await file.toBuffer();
    const record = await service.directUpload(request.user.sub, buffer, file.mimetype);
    return { data: record };
  });

  app.post("/:id/confirm", auth, async (request) => {
    const { id } = request.params as { id: string };
    const patch = confirmUploadSchema.parse(request.body ?? {});
    const record = await service.confirm(request.user.sub, id, patch);
    return { data: record };
  });

  app.get("/:id/url", auth, async (request) => {
    const { id } = request.params as { id: string };
    const result = await service.getSignedUrl(request.user.sub, id);
    return { data: result };
  });

  app.delete("/:id", auth, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.remove(request.user.sub, id);
    return reply.status(204).send();
  });
}
