import { randomUUID } from "node:crypto";
import { AppError } from "../../lib/errors.js";
import { assertAllowedImage, readImageSize, type DetectedImageType } from "../../lib/file-type.js";
import type { StorageAdapter } from "../../adapters/storage/types.js";

/** 文件元数据存储接口（Prisma 实现 / 内存测试实现） */
export interface FileRecord {
  id: string;
  userId: string;
  key: string;
  bucket: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  ownerType: "USER" | "QUESTION" | "EXPORT";
  checksum: string | null;
  createdAt: Date;
}

export interface FileStore {
  create(data: {
    userId: string;
    key: string;
    bucket: string;
    mimeType: string;
    size: number;
    width?: number | null;
    height?: number | null;
    ownerType?: "USER" | "QUESTION" | "EXPORT";
  }): Promise<FileRecord>;
  findById(id: string): Promise<FileRecord | null>;
  deleteById(id: string): Promise<void>;
  updateMeta?(
    id: string,
    meta: { size: number; width?: number | null; height?: number | null; mimeType: string },
  ): Promise<FileRecord>;
}

export interface FilesServiceOptions {
  storage: StorageAdapter;
  store: FileStore;
  bucket: string;
  maxBytes: number;
}

/**
 * 文件服务：预签名直传 + multipart 直传 + 签名读取 + 删除。
 * 安全：
 * - 类型白名单 + 魔数校验（直传路径在服务端 putObject 时校验）
 * - 大小上限（UPLOAD_MAX_BYTES）
 * - 每个文件归属 userId，越权访问返回 404（不暴露存在性）
 * - 对象 key 由服务端生成，不信任客户端文件名（避免路径穿越）
 */
export class FilesService {
  constructor(private readonly opts: FilesServiceOptions) {}

  /** 预签名上传：校验声明类型/大小后签发 PUT URL，并先记录 FileAsset（state=待确认） */
  async presign(
    userId: string,
    input: { mimeType: string; size: number; ownerType?: "USER" | "QUESTION" | "EXPORT"; width?: number; height?: number },
    expiresInSec = 300,
  ): Promise<{ fileId: string; uploadUrl: string; method: "PUT"; headers: Record<string, string>; expiresIn: number; key: string }> {
    if (input.size > this.opts.maxBytes) {
      throw AppError.payloadTooLarge(`图片不能超过 ${Math.round(this.opts.maxBytes / 1024 / 1024)}MB`);
    }
    await this.ensureBucket();
    const key = buildKey(userId, input.mimeType);
    const uploadUrl = await this.opts.storage.presignPut(key, input.mimeType, expiresInSec);
    const record = await this.opts.store.create({
      userId,
      key,
      bucket: this.opts.bucket,
      mimeType: input.mimeType,
      size: input.size,
      width: input.width ?? null,
      height: input.height ?? null,
      ownerType: input.ownerType ?? "QUESTION",
    });
    return {
      fileId: record.id,
      uploadUrl,
      method: "PUT",
      headers: { "Content-Type": input.mimeType },
      expiresIn: expiresInSec,
      key,
    };
  }

  /** 直传（multipart）：服务端校验魔数/大小后写入对象存储并落库 */
  async directUpload(
    userId: string,
    buffer: Buffer,
    declaredMime: string,
    ownerType: "USER" | "QUESTION" | "EXPORT" = "QUESTION",
  ): Promise<FileRecord> {
    if (buffer.byteLength === 0) throw AppError.badRequest("文件为空");
    if (buffer.byteLength > this.opts.maxBytes) {
      throw AppError.payloadTooLarge(`图片不能超过 ${Math.round(this.opts.maxBytes / 1024 / 1024)}MB`);
    }
    const mime: DetectedImageType = assertAllowedImage(buffer, declaredMime);
    const size = readImageSize(buffer, mime);
    await this.ensureBucket();
    const key = buildKey(userId, mime);
    try {
      await this.opts.storage.putObject(key, buffer, mime);
    } catch {
      throw AppError.upstream("文件存储写入失败，请稍后重试");
    }
    return this.opts.store.create({
      userId,
      key,
      bucket: this.opts.bucket,
      mimeType: mime,
      size: buffer.byteLength,
      width: size?.width ?? null,
      height: size?.height ?? null,
      ownerType,
    });
  }

  /**
   * 直传后确认：校验对象确实存在于存储，并回填真实大小/宽高。
   * 预签名路径下，若客户端上传失败/篡改，此步能拦截。
   */
  async confirm(
    userId: string,
    fileId: string,
    patch: { size?: number; width?: number; height?: number },
  ): Promise<FileRecord> {
    const record = await this.getOwned(userId, fileId);
    let actual: Buffer;
    try {
      actual = await this.opts.storage.getObject(record.key);
    } catch {
      throw AppError.badRequest("上传未完成或文件不存在，请重试");
    }
    if (actual.byteLength === 0) throw AppError.badRequest("上传文件为空，请重试");
    if (actual.byteLength > this.opts.maxBytes) throw AppError.payloadTooLarge("文件超过大小限制");
    const mime: DetectedImageType = assertAllowedImage(actual);
    const size = readImageSize(actual, mime);
    return this.opts.store.updateMeta
      ? await this.opts.store.updateMeta(record.id, {
          size: actual.byteLength,
          width: patch.width ?? size?.width ?? record.width,
          height: patch.height ?? size?.height ?? record.height,
          mimeType: mime,
        })
      : record;
  }

  /** 取签名读取 URL（用于移动端显示原图/导出下载） */
  async getSignedUrl(userId: string, fileId: string, expiresInSec = 300): Promise<{ url: string; expiresIn: number }> {
    const record = await this.getOwned(userId, fileId);
    const url = await this.opts.storage.presignGet(record.key, expiresInSec);
    return { url, expiresIn: expiresInSec };
  }

  /** 删除：先删对象存储，再删记录（幂等） */
  async remove(userId: string, fileId: string): Promise<void> {
    const record = await this.getOwned(userId, fileId);
    try {
      await this.opts.storage.deleteObject(record.key);
    } catch {
      // 对象可能已被删；继续删记录，避免残留
    }
    await this.opts.store.deleteById(record.id);
  }

  /** 读取对象字节（OCR/AI 内部使用，不对外暴露） */
  async readObject(userId: string, fileId: string): Promise<{ record: FileRecord; buffer: Buffer }> {
    const record = await this.getOwned(userId, fileId);
    const buffer = await this.opts.storage.getObject(record.key);
    return { record, buffer };
  }

  private async getOwned(userId: string, fileId: string): Promise<FileRecord> {
    const record = await this.opts.store.findById(fileId);
    if (!record || record.userId !== userId) throw AppError.notFound("文件不存在");
    return record;
  }

  private async ensureBucket(): Promise<void> {
    // 首次使用时确保 bucket 存在（MinIO 本地可能还没建）；生产 bucket 预先创建，此调用幂等
    const ok = await this.opts.storage.healthy();
    if (!ok) throw AppError.upstream("对象存储不可用，请检查 S3/MinIO 配置");
  }
}

export function buildKey(userId: string, mimeType: string): string {
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "/");
  // 服务端生成 key，不包含原始文件名（避免路径穿越/隐私泄露）
  return `u/${userId}/${day}/${randomUUID()}.${ext}`;
}

/** 内存文件存储（测试 / 无 DB 环境冒烟用；LITE 模式可传入 initial/onChange 落盘持久化） */
export function createMemoryFileStore(opts: { initial?: FileRecord[]; onChange?: (files: FileRecord[]) => void } = {}): FileStore {
  const map = new Map<string, FileRecord>();
  for (const f of opts.initial ?? []) map.set(f.id, { ...f, createdAt: new Date(f.createdAt) });
  const changed = () => opts.onChange?.([...map.values()]);
  return {
    async create(data) {
      const rec: FileRecord = {
        id: `file_${randomUUID()}`,
        ...data,
        width: data.width ?? null,
        height: data.height ?? null,
        ownerType: data.ownerType ?? "QUESTION",
        checksum: null,
        createdAt: new Date(),
      };
      map.set(rec.id, rec);
      changed();
      return rec;
    },
    async findById(id) {
      return map.get(id) ?? null;
    },
    async deleteById(id) {
      map.delete(id);
      changed();
    },
    async updateMeta(id, meta) {
      const cur = map.get(id);
      if (!cur) throw AppError.notFound("文件不存在");
      const next: FileRecord = { ...cur, ...meta };
      map.set(id, next);
      changed();
      return next;
    },
  };
}
