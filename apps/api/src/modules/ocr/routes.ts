import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { detectQuestionsFromBlocks, mergeQuestionsAcrossPages } from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";
import { writeDevLog } from "../../lib/devlog.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { createPrismaFileStore } from "../files/store.prisma.js";
import { createMemoryFileStore, FilesService } from "../files/service.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { S3StorageAdapter } from "../../adapters/storage/s3.js";
import { OpenAiCompatibleOcrAdapter } from "../../adapters/ocr/openai-compatible.js";
import { createOcrService } from "./service.js";
import type { OcrAdapter } from "../../adapters/ocr/types.js";

const recognizeSchema = z.object({
  fileId: z.string().min(1),
  language: z.string().max(20).optional(),
  provider: z.string().max(64).optional(),
  region: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      width: z.number().min(0).max(1),
      height: z.number().min(0).max(1),
    })
    .optional(),
});

/** 多页连排识别请求：按页顺序传入（建议传扫描增强后的图片），服务端逐页 OCR 后做层级+跨页合并 */
const recognizePagesSchema = z.object({
  pages: z.array(z.object({ fileId: z.string().min(1) })).min(1).max(8),
  language: z.string().max(20).optional(),
  provider: z.string().max(64).optional(),
});

const detectSchema = z.object({
  blocks: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        bbox: z.object({
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          width: z.number().min(0).max(1),
          height: z.number().min(0).max(1),
        }),
        confidence: z.number().min(0).max(1).optional(),
      }),
    )
    .max(2000),
});

/**
 * OCR 模块路由（/api/v1/ocr）。
 * - POST /recognize        读取已上传图片 → OCR（真实 Provider 优先，失败可降级 Mock 并标注）→ 文本块 + 候选裁剪框
 * - POST /detect-questions 纯算法：对文本块做题号检测（不触网）
 *
 * 数据安全：图片只从自有对象存储读取（归属校验），不把图片 URL 暴露给第三方；
 * 发给 OCR Provider 的内容仅为图片本身 + 固定提示词，不附带用户身份。
 */
export async function ocrRoutes(app: FastifyInstance): Promise<void> {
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
  const fileStore =
    app.fileStore ??
    (app.fileStoreMode === "memory" ? createMemoryFileStore() : createPrismaFileStore(getPrismaClient()));
  const files = new FilesService({
    storage,
    store: fileStore,
    bucket: app.config.s3.bucket,
    maxBytes: app.config.uploadMaxBytes,
  });

  // Provider 适配器：可注入（测试）或按配置构造（多组 OCR_n_*）
  const adapters: OcrAdapter[] =
    app.ocrAdapters ??
    app.config.ocrProviders.map(
      (p) =>
        new OpenAiCompatibleOcrAdapter({
          name: p.name,
          baseUrl: p.baseUrl,
          apiKey: p.apiKey,
          model: p.model,
          timeoutMs: p.timeoutMs ?? 20_000,
          lowDetail: p.lowDetail,
          responseFormat: true,
        }),
    );
  const ocrService = createOcrService(adapters, true);

  const auth = { preHandler: [app.authenticate] };

  app.post("/recognize", auth, async (request) => {
    const body = recognizeSchema.parse(request.body);

    // 读取用户自己的图片（越权 → 404）
    let file: { record: { mimeType: string; width: number | null; height: number | null }; buffer: Buffer };
    try {
      file = await files.readObject(request.user.sub, body.fileId);
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw AppError.upstream("读取图片失败，请稍后重试");
    }
    if (file.buffer.byteLength === 0) throw AppError.badRequest("图片内容为空");

    const allowed = ["image/jpeg", "image/png", "image/webp"];
    if (!allowed.includes(file.record.mimeType)) {
      throw AppError.unsupportedMedia("仅支持 JPG/PNG/WebP 图片识别");
    }

    const result = await ocrService.recognize({
      fileId: body.fileId,
      input: {
        buffer: file.buffer,
        mimeType: file.record.mimeType,
        width: file.record.width,
        height: file.record.height,
        language: body.language,
      },
      providerName: body.provider,
      region: body.region,
    });

    // 日志只记元信息（耗时/块数/模式），不记文本内容与图片
    request.log.info(
      {
        ocrMode: result.mode,
        provider: result.provider,
        durationMs: result.durationMs,
        blockCount: result.blocks.length,
        questionCount: result.detectedQuestions.length,
      },
      "OCR 识别完成",
    );

    // 调试日志：保留 OCR 原始 blocks（文字+坐标）与候选题目，便于排查切题/框位置问题
    writeDevLog(app.config, "server", {
      kind: "ocr",
      fileId: body.fileId,
      mode: result.mode,
      provider: result.provider,
      durationMs: result.durationMs,
      warnings: result.warnings,
      blocks: result.blocks,
      detectedQuestions: result.detectedQuestions,
    });

    return { data: result };
  });

  /**
   * 多页连排识别：逐页 OCR → 按 1.→(1)→① 层级归组 → 跨页续接的块并入同一道题。
   * 返回每页的 blocks（含页码顺序）与合并后的 merged（含每页裁剪框 pageBoxes）。
   */
  app.post("/recognize-pages", auth, async (request) => {
    const body = recognizePagesSchema.parse(request.body);
    const allowed = ["image/jpeg", "image/png", "image/webp"];

    const pages: Array<{
      fileId: string;
      blocks: Awaited<ReturnType<typeof ocrService.recognize>>["blocks"];
      rawText: string;
      mode: "mock" | "real";
      provider: string;
      durationMs: number;
      warnings: string[];
    }> = [];

    for (let i = 0; i < body.pages.length; i++) {
      const fileId = body.pages[i]!.fileId;
      let file: { record: { mimeType: string; width: number | null; height: number | null }; buffer: Buffer };
      try {
        file = await files.readObject(request.user.sub, fileId);
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw AppError.upstream(`读取第 ${i + 1} 页图片失败，请稍后重试`);
      }
      if (file.buffer.byteLength === 0) throw AppError.badRequest(`第 ${i + 1} 页图片内容为空`);
      if (!allowed.includes(file.record.mimeType)) {
        throw AppError.unsupportedMedia(`第 ${i + 1} 页仅支持 JPG/PNG/WebP 图片识别`);
      }
      const result = await ocrService.recognize({
        fileId,
        input: {
          buffer: file.buffer,
          mimeType: file.record.mimeType,
          width: file.record.width,
          height: file.record.height,
          language: body.language,
        },
        providerName: body.provider,
      });
      pages.push({
        fileId,
        blocks: result.blocks,
        rawText: result.rawText,
        mode: result.mode,
        provider: result.provider,
        durationMs: result.durationMs,
        warnings: result.warnings,
      });
      // 调试日志：逐页 OCR 原始 blocks（文字+归一化坐标），含真实用户照片时可直接重放切题算法
      writeDevLog(app.config, "server", {
        kind: "ocr_page",
        pageIndex: i,
        fileId,
        mode: result.mode,
        provider: result.provider,
        durationMs: result.durationMs,
        warnings: result.warnings,
        blocks: result.blocks,
      });
    }

    const merged = mergeQuestionsAcrossPages(pages.map((p, index) => ({ pageIndex: index, blocks: p.blocks })));
    // 调试日志：合并后的题目结构与每页裁剪框（对应 App 里看到的题目框）
    writeDevLog(app.config, "server", {
      kind: "ocr_merged",
      pageCount: pages.length,
      merged: merged.map((q) => ({
        questionNumber: q.questionNumber,
        style: q.style,
        level: q.level,
        pages: q.pages,
        continued: q.continued,
        pageBoxes: q.pageBoxes,
        subQuestions: q.subQuestions.map((s) => s.number),
        blocks: q.blocks.map((b) => ({ key: b.key, role: b.role, bbox: b.bbox, text: b.text.slice(0, 80) })),
      })),
    });
    const allMock = pages.every((p) => p.mode === "mock");
    const mode: "mock" | "real" = allMock ? "mock" : "real";
    const provider = [...new Set(pages.map((p) => p.provider))].join(",");

    request.log.info(
      { pageCount: pages.length, mode, mergedCount: merged.length, continuedCount: merged.filter((q) => q.continued).length },
      "OCR 多页连排识别完成",
    );

    return { data: { mode, provider, pages, merged } };
  });

  app.post("/detect-questions", auth, async (request) => {
    const body = detectSchema.parse(request.body);
    return { data: detectQuestionsFromBlocks(body.blocks) };
  });
}
