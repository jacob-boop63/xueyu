import type { ExportRequestInput, ExportTemplate } from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";
import type { CollectionRecord, QuestionRecord, QuestionStore } from "../collections/service.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { buildDocxBuffer, type ExportOptions } from "./docx.js";

export interface ExportJobRecord {
  id: string;
  collectionId: string;
  userId: string;
  template: ExportTemplate;
  options: ExportOptions;
  status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED";
  errorMessage: string | null;
  fileId: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

/** 导出任务存储接口（Prisma / 内存） */
export interface ExportJobStore {
  create(data: Omit<ExportJobRecord, "id" | "createdAt" | "completedAt">): Promise<ExportJobRecord>;
  update(id: string, patch: Partial<Pick<ExportJobRecord, "status" | "errorMessage" | "fileId" | "completedAt">>): Promise<ExportJobRecord>;
  findById(id: string): Promise<ExportJobRecord | null>;
  listByCollection(collectionId: string, userId: string): Promise<ExportJobRecord[]>;
}

export interface ExportServiceDeps {
  questionStore: QuestionStore;
  jobStore: ExportJobStore;
  storage: StorageAdapter;
  bucket: string;
  /** 读取原图字节（按 sourceImageId）：内部使用 questionStore? 这里由 routes 注入 FileStore 能力 */
  readImage?: (userId: string, fileId: string) => Promise<{ buffer: Buffer; width: number | null; height: number | null } | null>;
  /** 文件元数据登记（导出文件入库 FileAsset） */
  registerFile?: (data: { userId: string; key: string; bucket: string; mimeType: string; size: number; ownerType: "EXPORT" }) => Promise<{ id: string }>;
}

/**
 * Word 导出服务：
 * 1. 校验集合归属 → 读题目
 * 2. 生成 .docx（docx 库）
 * 3. 上传对象存储（导出文件存 S3，私有桶）→ 登记 FileAsset
 * 4. ExportJob 记录（SUCCEEDED / FAILED + 错误信息）
 * 5. 返回签名下载链接（临时）
 */
export class ExportService {
  constructor(private readonly deps: ExportServiceDeps) {}

  async createExport(
    userId: string,
    collectionId: string,
    input: ExportRequestInput,
  ): Promise<{ job: ExportJobRecord; downloadUrl: string | null }> {
    // 校验归属（不存在/越权 → 404）
    const collection = await this.deps.questionStore.findCollection(collectionId);
    if (!collection || collection.userId !== userId) throw AppError.notFound("错题集不存在");
    const questions = await this.deps.questionStore.listQuestions(collectionId);

    const job = await this.deps.jobStore.create({
      collectionId,
      userId,
      template: input.template,
      options: input.options ?? {},
      status: "PROCESSING",
      errorMessage: null,
      fileId: null,
    });

    try {
      const docx = await this.buildDocx(userId, collection, questions, input);
      const key = `exports/${userId}/${job.id}.docx`;
      await this.deps.storage.putObject(
        key,
        docx,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      // 登记文件资产（FileAsset），便于审计与后续清理
      let fileId: string | null = null;
      if (this.deps.registerFile) {
        const rec = await this.deps.registerFile({
          userId,
          key,
          bucket: this.deps.bucket,
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size: docx.byteLength,
          ownerType: "EXPORT",
        });
        fileId = rec.id;
      }
      const done = await this.deps.jobStore.update(job.id, {
        status: "SUCCEEDED",
        fileId,
        errorMessage: null,
        completedAt: new Date(),
      });
      const downloadUrl = await this.deps.storage.presignGet(key, 300);
      return { job: done, downloadUrl };
    } catch (err) {
      const msg = err instanceof AppError ? err.message : "导出失败，请稍后重试";
      const failed = await this.deps.jobStore.update(job.id, {
        status: "FAILED",
        errorMessage: msg,
        completedAt: new Date(),
      });
      return { job: failed, downloadUrl: null };
    }
  }

  private async buildDocx(
    userId: string,
    collection: CollectionRecord,
    questions: QuestionRecord[],
    input: ExportRequestInput,
  ): Promise<Buffer> {
    const images = new Map<string, { buffer: Buffer; width: number; height: number }>();
    if (input.options?.includeOriginalImage && this.deps.readImage) {
      for (const q of questions) {
        if (!q.sourceImageId || images.has(q.sourceImageId)) continue;
        try {
          const img = await this.deps.readImage(userId, q.sourceImageId);
          if (img) images.set(q.sourceImageId, { buffer: img.buffer, width: img.width ?? 420, height: img.height ?? 300 });
        } catch {
          // 原图读取失败不影响导出，只是该题不出图
        }
      }
    }
    return buildDocxBuffer({
      template: input.template,
      collection,
      questions,
      options: {
        ...(input.options ?? {}),
        generatedAt: new Date().toISOString(),
        images,
      },
    });
  }

  async listJobs(userId: string, collectionId: string): Promise<ExportJobRecord[]> {
    const collection = await this.deps.questionStore.findCollection(collectionId);
    if (!collection || collection.userId !== userId) throw AppError.notFound("错题集不存在");
    return this.deps.jobStore.listByCollection(collectionId, userId);
  }

  /** 导出文件的下载链接（重新签名，任务必须归属当前用户） */
  async getDownloadUrl(userId: string, jobId: string): Promise<{ url: string; job: ExportJobRecord }> {
    const job = await this.deps.jobStore.findById(jobId);
    if (!job || job.userId !== userId) throw AppError.notFound("导出记录不存在");
    if (job.status !== "SUCCEEDED") throw AppError.badRequest("该导出任务未成功完成，无法下载");
    const key = `exports/${userId}/${job.id}.docx`;
    const url = await this.deps.storage.presignGet(key, 300);
    return { url, job };
  }
}

/** 内存实现（测试 / 无 DB 冒烟） */
export function createMemoryExportJobStore(): ExportJobStore {
  const map = new Map<string, ExportJobRecord>();
  let seq = 0;
  return {
    async create(data) {
      seq += 1;
      const rec: ExportJobRecord = { id: `export_${seq}`, createdAt: new Date(), completedAt: null, ...data };
      map.set(rec.id, rec);
      return rec;
    },
    async update(id, patch) {
      const cur = map.get(id)!;
      const next = { ...cur, ...patch };
      map.set(id, next);
      return next;
    },
    async findById(id) {
      return map.get(id) ?? null;
    },
    async listByCollection(collectionId, userId) {
      return [...map.values()]
        .filter((j) => j.collectionId === collectionId && j.userId === userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },
  };
}
