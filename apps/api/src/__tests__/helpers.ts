import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../app.js";
import { loadConfig } from "../config/env.js";
import type { UserRecord } from "../modules/auth/service.js";
import type { FileStore } from "../modules/files/service.js";
import type { StorageAdapter } from "../adapters/storage/types.js";
import type { OcrAdapter } from "../adapters/ocr/types.js";
import type { SearchAdapter } from "../adapters/search/types.js";
import { createMemoryQuestionStore } from "../modules/collections/service.js";
import { createMemoryExportJobStore } from "../modules/export/service.js";

/** 内存用户存储：每个测试独立，避免污染 */
export function makeUserStore() {
  const map = new Map<string, UserRecord>();
  let seq = 0;
  return {
    async findByEmail(email: string) {
      for (const u of map.values()) if (u.email === email) return u;
      return null;
    },
    async findByPhone(phone: string) {
      for (const u of map.values()) if (u.phone === phone) return u;
      return null;
    },
    async findById(id: string) {
      return map.get(id) ?? null;
    },
    async create(data: { email: string | null; phone: string | null; passwordHash: string; displayName: string }) {
      seq += 1;
      const rec: UserRecord = { id: `u_${seq}`, createdAt: new Date(), ...data };
      map.set(rec.id, rec);
      return rec;
    },
  };
}

/** 内存对象存储：不访问 S3 */
export function makeStorage(): StorageAdapter & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  return {
    name: "memory-test",
    objects,
    async healthy() {
      return true;
    },
    async presignPut(key: string) {
      return `https://storage.test/put/${key}?sig=test`;
    },
    async presignGet(key: string) {
      return `https://storage.test/get/${key}?sig=test`;
    },
    async putObject(key: string, body: Buffer) {
      objects.set(key, body);
    },
    async getObject(key: string) {
      const b = objects.get(key);
      if (!b) throw new Error("not found");
      return b;
    },
    async deleteObject(key: string) {
      objects.delete(key);
    },
  };
}

/** 内存文件元数据存储 */
export function makeFileStore(): FileStore {
  const map = new Map<string, import("../modules/files/service.js").FileRecord>();
  let seq = 0;
  return {
    async create(data) {
      seq += 1;
      const rec = {
        id: `file_${seq}`,
        ...data,
        width: data.width ?? null,
        height: data.height ?? null,
        ownerType: data.ownerType ?? "QUESTION",
        checksum: null,
        createdAt: new Date(),
      };
      map.set(rec.id, rec);
      return rec;
    },
    async findById(id) {
      return map.get(id) ?? null;
    },
    async deleteById(id) {
      map.delete(id);
    },
    async updateMeta(id, meta) {
      const cur = map.get(id)!;
      const next = { ...cur, ...meta };
      map.set(id, next);
      return next;
    },
  };
}

/** 数据库桩：让 /health 不走真实 Prisma（测试环境没装库） */
export function makeDbStub() {
  return {
    async $queryRaw() {
      return [{ "?column?": 1 }];
    },
    async $disconnect() {},
  };
}

export interface BuildTestAppOptions {
  /** 注入 OCR 适配器（缺省时真实列表为空 → 使用 Mock） */
  ocrAdapters?: OcrAdapter[];
  /** 注入 AI 适配器（缺省时无真实 Provider → Mock / 本地规则） */
  aiAdapters?: import("../adapters/ai/types.js").AiAdapter[];
  /** 注入存储适配器（LITE_MODE 本地存储测试用） */
  storage?: StorageAdapter;
  /** 注入联网搜索适配器（缺省 null = 明确关闭，避免单测误调真实搜索 API） */
  searchAdapter?: SearchAdapter | null;
  /**
   * 是否允许使用 process.env 里的真实 AI/OCR 配置（仅 E2E 冒烟用）。
   * 默认 false：强制 AI_PROVIDER=mock / OCR_PROVIDER=mock，
   * 否则 @prisma/client 导入时会把仓库根 .env 读进 process.env，单测会误调真实模型。
   */
  useRealProvidersFromEnv?: boolean;
}

export function buildTestApp(extra: BuildTestAppOptions = {}): Promise<FastifyInstance> {
  // 始终继承 process.env（可含真实 AI/OCR 配置，用于 E2E 冒烟）；显式覆盖测试专用值。
  // 单元测试通过 extra.ocrAdapters / extra.aiAdapters 注入假适配器，因此不会触网。
  const env: Record<string, string | undefined> = { ...process.env };
  if (!extra.useRealProvidersFromEnv) {
    // 默认清掉本机 .env 带来的 AI_*/OCR_* Provider 配置（@prisma/client 导入时会读 .env），
    // 让单测只依赖显式注入的假适配器；需要真实联调时传 useRealProvidersFromEnv: true。
    for (const k of Object.keys(env)) {
      if (/^(AI_|OCR_|SEARCH_)/.test(k) && !k.startsWith("AI_DOC")) delete env[k];
    }
  }
  const config = loadConfig({
    ...env,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "test-secret-for-vitest-only-0000",
  });
  const opts: BuildAppOptions = {
    config,
    userStore: makeUserStore(),
    storage: extra.storage ?? makeStorage(),
    fileStore: makeFileStore(),
    dbClient: makeDbStub(),
    dbReal: true,
    ocrAdapters: extra.ocrAdapters,
    aiAdapters: extra.aiAdapters,
    questionStore: createMemoryQuestionStore(),
    exportJobStore: createMemoryExportJobStore(),
    searchAdapter: extra.searchAdapter ?? null,
  };
  return buildApp(opts);
}

/** 最小 PNG 头（width=1024, height=384），用于魔数/宽高解析测试 */
export const PNG_HEADER = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from("IHDR"),
  Buffer.from([0, 0, 0x04, 0x00, 0, 0, 0x01, 0x80, 8, 6, 0, 0, 0]),
  Buffer.alloc(64, 0),
]);

export function multipartBody(
  filename: string,
  contentType: string,
  content: Buffer,
): { boundary: string; body: Buffer } {
  const boundary = "----xueyuTestBoundary";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { boundary, body: Buffer.concat([head, content, tail]) };
}

/** 上传一张测试图片（multipart 直传），返回 fileId */
export async function seedImage(app: FastifyInstance, token: string, bytes: Buffer = PNG_HEADER): Promise<string> {
  const { boundary, body } = multipartBody("q.png", "image/png", bytes);
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/files/direct",
    headers: { authorization: `Bearer ${token}`, "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: body,
  });
  if (res.statusCode !== 200) throw new Error(`seedImage failed: ${res.statusCode} ${res.body}`);
  return res.json().data.id as string;
}

/** 注册并返回 { token, userId } */
export async function registerUser(app: FastifyInstance, email: string, password = "secret123"): Promise<{ token: string; userId: string }> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { email, password } });
  if (res.statusCode !== 201) throw new Error(`registerUser failed: ${res.statusCode} ${res.body}`);
  const data = res.json().data;
  return { token: data.token as string, userId: data.user.id as string };
}
