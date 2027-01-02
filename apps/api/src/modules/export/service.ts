import sharp from "sharp";
import type { ExportRequestInput, ExportTemplate, NormalizedBox } from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";
import type { CollectionRecord, QuestionRecord, QuestionStore } from "../collections/service.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";
import { buildDocxBuffer, type ExportOptions } from "./docx.js";

/**
 * 从扫描增强图按题目框 cropBox 裁出「原题图」（含 1.5% 外扩边距防切字）。
 * 返回 JPEG 字节与实际宽高；失败返回 null（该题退回文字兜底）。
 */
export async function cropQuestionImage(
  source: Buffer,
  box: NormalizedBox,
): Promise<{ buffer: Buffer; width: number; height: number } | null> {
  if (!(box.width > 0) || !(box.height > 0)) return null;
  try {
    const normalized = await sharp(source, { failOn: "none" }).rotate().toBuffer({ resolveWithObject: true });
    const W = normalized.info.width;
    const H = normalized.info.height;
    if (!W || !H) return null;
    const padX = Math.round(box.width * W * 0.015);
    const padY = Math.round(box.height * H * 0.015);
    const left = Math.max(0, Math.min(W - 2, Math.round(box.x * W) - padX));
    const top = Math.max(0, Math.min(H - 2, Math.round(box.y * H) - padY));
    const width = Math.max(8, Math.min(W - left, Math.round(box.width * W) + padX * 2));
    const height = Math.max(8, Math.min(H - top, Math.round(box.height * H) + padY * 2));
    const out = await sharp(normalized.data)
      .extract({ left, top, width, height })
      .resize({ width: 1400, withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    return { buffer: out.data, width: out.info.width, height: out.info.height };
  } catch {
    return null;
  }
}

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
    // 每道题都按 sourceImageId + cropBox 从扫描增强图裁剪出原题图（不转文字，保留图形/排版）。
    // 同页多题只读一次整页图；任何一题裁剪失败仅该题退回文字兜底，不影响整体导出。
    const questionImages = new Map<string, { buffer: Buffer; width: number; height: number }>();
    if (this.deps.readImage) {
      const sourceCache = new Map<string, { buffer: Buffer; width: number | null; height: number | null } | null>();
      for (const q of questions) {
        if (!q.sourceImageId || !q.cropBox) continue;
        let src = sourceCache.get(q.sourceImageId);
        if (src === undefined) {
          try {
            src = await this.deps.readImage(userId, q.sourceImageId);
          } catch {
            src = null;
          }
          sourceCache.set(q.sourceImageId, src);
        }
        if (!src) continue;
        const cropped = await cropQuestionImage(src.buffer, q.cropBox);
        if (cropped) questionImages.set(q.id, cropped);
      }
    }
    return buildDocxBuffer({
      template: input.template,
      collection,
      questions,
      options: {
        ...(input.options ?? {}),
        generatedAt: new Date().toISOString(),
        questionImages,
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

/** 内存实现（测试 / 无 DB 冒烟；LITE 模式可传入 initial/onChange 落盘持久化） */
export function createMemoryExportJobStore(
  opts: { initial?: ExportJobRecord[]; onChange?: (jobs: ExportJobRecord[]) => void } = {},
): ExportJobStore {
  const map = new Map<string, ExportJobRecord>();
  let seq = 0;
  for (const j of opts.initial ?? []) {
    const rec: ExportJobRecord = {
      ...j,
      createdAt: new Date(j.createdAt),
      completedAt: j.completedAt ? new Date(j.completedAt) : null,
    };
    map.set(rec.id, rec);
    const m = /^export_(\d+)$/.exec(rec.id);
    if (m) seq = Math.max(seq, Number(m[1]));
  }
  const changed = () => opts.onChange?.([...map.values()]);
  return {
    async create(data) {
      seq += 1;
      const rec: ExportJobRecord = { id: `export_${seq}`, createdAt: new Date(), completedAt: null, ...data };
      map.set(rec.id, rec);
      changed();
      return rec;
    },
    async update(id, patch) {
      const cur = map.get(id)!;
      const next = { ...cur, ...patch };
      map.set(id, next);
      changed();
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
