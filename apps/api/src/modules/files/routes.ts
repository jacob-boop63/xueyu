import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { confirmUploadSchema, presignSchema } from "@xueyu/shared";
import { FilesService, createMemoryFileStore, type FileStore } from "./service.js";
import { createPrismaFileStore } from "./store.prisma.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { AppError } from "../../lib/errors.js";
import { writeDevLog } from "../../lib/devlog.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { S3StorageAdapter } from "../../adapters/storage/s3.js";
import { LocalFsStorageAdapter, guessMimeByKey } from "../../adapters/storage/local.js";
import { scanDocument } from "./scan.js";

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
    writeDevLog(app.config, "server", {
      kind: "file_upload",
      via: "direct",
      fileId: record.id,
      key: record.key,
      mimeType: record.mimeType,
      size: record.size,
      width: record.width,
      height: record.height,
    });
    return { data: record };
  });

  app.post("/:id/confirm", auth, async (request) => {
    const { id } = request.params as { id: string };
    const patch = confirmUploadSchema.parse(request.body ?? {});
    const record = await service.confirm(request.user.sub, id, patch);
    writeDevLog(app.config, "server", {
      kind: "file_confirm",
      fileId: record.id,
      key: record.key,
      mimeType: record.mimeType,
      size: record.size,
      width: record.width,
      height: record.height,
    });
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

  /**
   * 扫描预处理：检测纸页边缘 → 透视裁切 → 灰度/对比度/锐化增强 → 另存为新的图片资源。
   * 移动端「框选校正」页会先调用本接口拿到增强图 fileId，再对增强图做 OCR（DeepSeek）。
   * 任何检测失败都安全降级：只做摆正/旋转（+可选增强），不裁切；不会让请求失败。
   */
  const scanSchema = z.object({
    rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
    autoCrop: z.boolean().optional(),
    enhance: z.boolean().optional(),
    /** 去彩色手写（红笔/蓝笔等彩色笔迹漂白），默认 true */
    removeInk: z.boolean().optional(),
  });

  app.post("/:id/scan", auth, async (request) => {
    const { id } = request.params as { id: string };
    const body = scanSchema.parse(request.body ?? {});
    const record = await store.findById(id);
    // 越权一律 404，不暴露文件是否存在
    if (!record || record.userId !== request.user.sub) throw AppError.notFound("文件不存在");

    let input: Buffer;
    try {
      input = await storage.getObject(record.key);
    } catch {
      throw AppError.badRequest("原图不存在或已删除，请重新上传");
    }

    let scanned;
    try {
      scanned = await scanDocument(input, {
        rotate: body.rotate,
        autoCrop: body.autoCrop,
        enhance: body.enhance,
        removeInk: body.removeInk,
      });
    } catch {
      throw AppError.badRequest("图片无法处理（格式不支持或已损坏）");
    }

    // 处理结果作为新文件入库（新 key、新 fileId；原图保留）
    const created = await service.directUpload(request.user.sub, scanned.buffer, "image/jpeg");
    request.log.info(
      { srcFileId: id, newFileId: created.id, cropped: scanned.cropped, outW: scanned.width, outH: scanned.height, ms: scanned.durationMs },
      "扫描预处理完成",
    );
    // 调试日志：扫描参数 + 输出文件（key 对应 LITE_DATA_DIR/files 下的落盘路径）+ 裁切四边形/质量
    writeDevLog(app.config, "server", {
      kind: "scan",
      srcFileId: id,
      newFileId: created.id,
      key: created.key,
      options: { rotate: body.rotate ?? 0, autoCrop: body.autoCrop ?? null, enhance: body.enhance ?? null, removeInk: body.removeInk ?? null },
      width: created.width ?? scanned.width,
      height: created.height ?? scanned.height,
      cropped: scanned.cropped,
      cropQuad: scanned.cropQuad,
      quality: scanned.quality,
      inkRemoved: scanned.inkRemoved,
      durationMs: scanned.durationMs,
    });
    return {
      data: {
        fileId: created.id,
        width: created.width ?? scanned.width,
        height: created.height ?? scanned.height,
        cropped: scanned.cropped,
        /** 裁切四边形（归一化坐标；未裁切时为 null）：可用于在预览里画出检测到的纸页边框 */
        cropQuad: scanned.cropQuad,
        /** 拍摄质量：ok=false 时移动端提示用户重拍（reason: blurry/too_dark/too_bright/too_small） */
        quality: scanned.quality,
        /** 去彩色手写（红笔/蓝笔/荧光笔）漂白像素占比 */
        inkRemoved: scanned.inkRemoved,
        durationMs: scanned.durationMs,
      },
    };
  });

  // ---- LITE_MODE：本地磁盘存储的直传/读取端点（预签名 URL 指回本服务，替代 S3）----
  // 仅当注入的 storage 是 LocalFsStorageAdapter 时注册；必须带 HMAC 签名与有效期，不接受任意读写。
  if (storage instanceof LocalFsStorageAdapter) {
    const localAdapter: LocalFsStorageAdapter = storage;
    await app.register(async (local) => {
      // 子作用域内用二进制接收任意 Content-Type（图片/docx），不影响父作用域的 multipart 解析
      local.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

      local.put("/local/*", { bodyLimit: app.config.uploadMaxBytes }, async (request, reply) => {
        const key = (request.params as { "*": string })["*"] ?? "";
        const { exp, sig } = request.query as { exp?: string; sig?: string };
        const bad = localAdapter.verifySignedRequest("PUT", key, exp, sig);
        if (bad) {
          return reply.status(bad === "bad_signature" || bad === "expired" ? 403 : 400).send({
            error: { code: "INVALID_UPLOAD_TOKEN", message: "上传链接无效或已过期，请重试" },
          });
        }
        if (!Buffer.isBuffer(request.body) || request.body.byteLength === 0) {
          return reply.status(400).send({ error: { code: "EMPTY_BODY", message: "上传内容为空" } });
        }
        await localAdapter.putObject(key, request.body, String(request.headers["content-type"] ?? ""));
        return reply.status(200).send({ ok: true });
      });

      local.get("/local/*", async (request, reply) => {
        const key = (request.params as { "*": string })["*"] ?? "";
        const { exp, sig } = request.query as { exp?: string; sig?: string };
        const bad = localAdapter.verifySignedRequest("GET", key, exp, sig);
        if (bad) {
          return reply.status(bad === "bad_signature" || bad === "expired" ? 403 : 400).send({
            error: { code: "INVALID_DOWNLOAD_TOKEN", message: "下载链接无效或已过期" },
          });
        }
        try {
          const buf = await localAdapter.getObject(key);
          return reply.header("content-type", guessMimeByKey(key)).header("cache-control", "private, max-age=300").send(buf);
        } catch {
          return reply.status(404).send({ error: { code: "FILE_NOT_FOUND", message: "文件不存在" } });
        }
      });
    });
  }
}
