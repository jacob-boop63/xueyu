import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StorageAdapter } from "./types.js";

export interface LocalFsStorageOptions {
  /** 文件落盘目录（如 var/lite） */
  dir: string;
  /** 对外可访问的 API 根地址（手机能访问到的地址，如 http://192.168.9.208:3000） */
  publicBaseUrl: string;
  /** URL 签名密钥（复用 JWT_SECRET 即可） */
  signSecret: string;
}

/**
 * 本地磁盘存储适配器（仅 LITE_MODE 本机/局域网临时联调用，替代 S3/MinIO）。
 *
 * 工作方式：
 * - putObject/getObject/deleteObject 直接读写本地文件（服务端内部使用：OCR 读图、导出写文件）
 * - presignPut/presignGet 生成「带 HMAC 签名 + 过期时间」的 URL，指向本服务自己暴露的
 *   /api/v1/files/local/<key> 端点（PUT 上传 / GET 下载），移动端流程（预签名直传 → confirm）保持不变
 *
 * 注意：不是生产方案——无持久保障、无多副本；生产仍用 S3/MinIO（S3StorageAdapter）。
 */
export class LocalFsStorageAdapter implements StorageAdapter {
  readonly name = "local-fs";
  private readonly root: string;

  constructor(private readonly opts: LocalFsStorageOptions) {
    this.root = path.resolve(opts.dir, "files");
  }

  /** key 仅允许安全字符与子目录；禁止路径穿越（.. / 绝对路径 / 反斜杠） */
  private resolveKey(key: string): string {
    const cleaned = key.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned || cleaned.includes("..")) throw new Error("invalid storage key");
    const full = path.resolve(this.root, cleaned);
    if (!full.startsWith(this.root + path.sep)) throw new Error("invalid storage key");
    return full;
  }

  private sign(method: "PUT" | "GET", key: string, exp: number): string {
    return createHmac("sha256", this.opts.signSecret).update(`${method}\n${key}\n${exp}`).digest("hex").slice(0, 40);
  }

  private buildUrl(method: "PUT" | "GET", key: string, expiresInSec: number): string {
    const exp = Math.floor(Date.now() / 1000) + expiresInSec;
    const sig = this.sign(method, key, exp);
    const base = this.opts.publicBaseUrl.replace(/\/+$/, "");
    const encoded = key.split("/").map(encodeURIComponent).join("/");
    return `${base}/api/v1/files/local/${encoded}?exp=${exp}&sig=${sig}`;
  }

  /**
   * 校验本地存储端点请求的签名与有效期。
   * @returns null 表示通过；否则返回错误原因
   */
  verifySignedRequest(
    method: "PUT" | "GET",
    key: string,
    expRaw: string | undefined,
    sig: string | undefined,
  ): "missing_token" | "expired" | "bad_signature" | null {
    const exp = Number(expRaw);
    if (!expRaw || !sig || !Number.isFinite(exp)) return "missing_token";
    if (exp * 1000 < Date.now()) return "expired";
    const expected = Buffer.from(this.sign(method, key, exp));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return "bad_signature";
    return null;
  }

  async healthy(): Promise<boolean> {
    await mkdir(this.root, { recursive: true });
    return true;
  }

  async presignPut(key: string, _contentType: string, expiresInSec: number): Promise<string> {
    await mkdir(path.dirname(this.resolveKey(key)), { recursive: true });
    return this.buildUrl("PUT", key, expiresInSec);
  }

  async presignGet(key: string, expiresInSec: number): Promise<string> {
    return this.buildUrl("GET", key, expiresInSec);
  }

  async putObject(key: string, body: Buffer, _contentType: string): Promise<void> {
    const full = this.resolveKey(key);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, body);
  }

  async getObject(key: string): Promise<Buffer> {
    return readFile(this.resolveKey(key));
  }

  async deleteObject(key: string): Promise<void> {
    await rm(this.resolveKey(key), { force: true });
  }
}

/** 按扩展名猜 Content-Type（本地存储 GET 返回时用；仅内部生成的安全 key） */
export function guessMimeByKey(key: string): string {
  const ext = path.extname(key).toLowerCase();
  switch (ext) {
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    default:
      return "application/octet-stream";
  }
}
