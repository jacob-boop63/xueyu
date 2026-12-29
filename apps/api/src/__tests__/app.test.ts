import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp, type BuildAppOptions } from "../app.js";
import { loadConfig } from "../config/env.js";
import type { UserRecord } from "../modules/auth/service.js";
import type { FileStore } from "../modules/files/service.js";
import type { StorageAdapter } from "../adapters/storage/types.js";

/** 内存用户存储：每个测试独立，避免污染 */
function makeUserStore() {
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
function makeStorage(): StorageAdapter & { objects: Map<string, Buffer> } {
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
function makeFileStore(): FileStore {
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
function makeDbStub() {
  return {
    async $queryRaw() {
      return [{ "?column?": 1 }];
    },
    async $disconnect() {},
  };
}

function buildTestApp(): Promise<FastifyInstance> {
  const config = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    JWT_SECRET: "test-secret-for-vitest-only-0000",
  });
  const opts: BuildAppOptions = {
    config,
    userStore: makeUserStore(),
    storage: makeStorage(),
    fileStore: makeFileStore(),
    dbClient: makeDbStub(),
    dbReal: true,
  };
  return buildApp(opts);
}

describe("学屿 API 基础能力（阶段 1）", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("GET /health 返回统一健康检查结构", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.service).toBe("xueyu-api");
    expect(body.version).toBe("0.1.0");
    expect(typeof body.uptimeSec).toBe("number");
    expect(body.status).toBe("ok");
    expect(body.checks).toEqual({ database: "ok", storage: "ok" });
  });

  it("GET /api/v1/health 同样可用（版本前缀下）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe("xueyu-api");
  });

  it("依赖可用时 /ready 返回 200", async () => {
    const res = await app.inject({ method: "GET", url: "/ready" });
    expect(res.statusCode).toBe(200);
  });

  it("未知路由返回统一错误格式（含 requestId）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/does-not-exist" });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.error.code).toBe("NOT_FOUND");
    expect(body.error.message).toContain("接口不存在");
    expect(typeof body.error.requestId).toBe("string");
  });
});

describe("阶段 2：认证", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("邮箱注册 → 返回 token 与用户（不含密码哈希）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "Alice@Example.com", password: "secret123", displayName: "小爱" },
    });
    expect(res.statusCode).toBe(201);
    const { token, user } = res.json().data;
    expect(typeof token).toBe("string");
    expect(user.email).toBe("alice@example.com");
    expect(user.displayName).toBe("小爱");
    expect(user.passwordHash).toBeUndefined();
    // JWT 载荷不含邮箱/手机号（只含 sub）
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    expect(payload.sub).toBe(user.id);
    expect(payload.email).toBeUndefined();
    expect(payload.phone).toBeUndefined();
  });

  it("重复邮箱注册返回 409 统一错误", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "alice@example.com", password: "secret123" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONFLICT");
  });

  it("手机号注册", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { phone: "13800138000", password: "abc12345" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.user.phone).toBe("13800138000");
  });

  it("弱密码/格式错误返回 400 VALIDATION_ERROR", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "bad-email", password: "123" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(res.json().error.details)).toBe(true);
  });

  it("登录成功 + /me 带 token 可访问", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { account: "alice@example.com", password: "secret123" },
    });
    expect(login.statusCode).toBe(200);
    const token = login.json().data.token;

    const me = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user.email).toBe("alice@example.com");
  });

  it("密码错误与账号不存在返回同样的 401 文案（防账号枚举）", async () => {
    const wrongPwd = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { account: "alice@example.com", password: "wrongpass" },
    });
    const noUser = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { account: "nobody@example.com", password: "secret123" },
    });
    expect(wrongPwd.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPwd.json().error.message).toBe(noUser.json().error.message);
  });

  it("/me 未带 token 返回 401", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/auth/me" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
  });
});

describe("阶段 2：文件上传（无 DB 冒烟，注入内存存储）", () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildTestApp();
    const reg = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "bob@example.com", password: "secret123" },
    });
    token = reg.json().data.token;
  });
  afterAll(async () => {
    await app.close();
  });

  // 最小 PNG 头（width=1024, height=384），用于魔数/宽高解析测试
  const pngHeader = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0, 0, 0, 13]),
    Buffer.from("IHDR"),
    Buffer.from([0, 0, 0x04, 0x00, 0, 0, 0x01, 0x80, 8, 6, 0, 0, 0]),
    Buffer.alloc(64, 0),
  ]);

  it("预签名上传：返回 uploadUrl 与 fileId", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/files/presign",
      headers: { authorization: `Bearer ${token}` },
      payload: { mimeType: "image/png", size: 1024 },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(typeof data.uploadUrl).toBe("string");
    expect(data.uploadUrl).toContain("storage.test");
    expect(typeof data.fileId).toBe("string");
  });

  it("预签名拒绝超过大小限制的文件", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/files/presign",
      headers: { authorization: `Bearer ${token}` },
      payload: { mimeType: "image/png", size: 999 * 1024 * 1024 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("multipart 直传：校验魔数并落库，返回宽高", async () => {
    const boundary = "----xueyuTestBoundary";
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="q.png"\r\nContent-Type: image/png\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, pngHeader, tail]);

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/files/direct",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    const file = res.json().data;
    expect(file.mimeType).toBe("image/png");
    expect(file.width).toBe(1024);
    expect(file.height).toBe(384);
    expect(file.key.startsWith("u/")).toBe(true);
  });

  it("直传非图片内容返回 415（魔数校验）", async () => {
    const boundary = "----xueyuTestBoundary2";
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evil.txt"\r\nContent-Type: image/png\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, Buffer.from("this is not an image at all"), tail]);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/files/direct",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("未登录访问文件接口返回 401", async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/files/presign", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("越权读取他人文件返回 404（不暴露存在性）", async () => {
    const other = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: { email: "other@example.com", password: "secret123" },
    });
    const otherToken = other.json().data.token;

    const presign = await app.inject({
      method: "POST",
      url: "/api/v1/files/presign",
      headers: { authorization: `Bearer ${token}` },
      payload: { mimeType: "image/png", size: 100 },
    });
    const fileId = presign.json().data.fileId;

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/files/${fileId}/url`,
      headers: { authorization: `Bearer ${otherToken}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("环境变量校验（数据安全基线）", () => {
  it("生产环境非 https 的 API_BASE_URL 拒绝启动", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        API_BASE_URL: "http://api.example.com",
        JWT_SECRET: "a-strong-secret-123456",
      }),
    ).toThrow(/https/);
  });

  it("生产环境默认开发密钥拒绝启动", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", API_BASE_URL: "https://api.example.com" }),
    ).toThrow(/JWT_SECRET/);
  });

  it("多组 AI / OCR Provider 配置可被解析，且不完整配置直接报错", () => {
    const cfg = loadConfig({
      AI_1_NAME: "deepseek-main",
      AI_1_BASE_URL: "https://api.deepseek.com",
      AI_1_API_KEY: "sk-test-placeholder",
      AI_1_MODEL: "deepseek-chat",
      OCR_1_NAME: "qwen-ocr",
      OCR_1_BASE_URL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      OCR_1_API_KEY: "sk-test-placeholder",
      OCR_1_MODEL: "qwen-vl-ocr",
    });
    expect(cfg.aiProviders).toHaveLength(1);
    expect(cfg.aiProviders[0]!.name).toBe("deepseek-main");
    expect(cfg.aiProviders[0]!.model).toBe("deepseek-chat");
    expect(cfg.ocrProviders).toHaveLength(1);
    expect(cfg.ocrProviders[0]!.model).toBe("qwen-vl-ocr");

    expect(() =>
      loadConfig({
        AI_1_NAME: "deepseek-main",
        AI_1_BASE_URL: "https://api.deepseek.com",
      }),
    ).toThrow(/配置不完整/);
  });

  it("S3_FORCE_PATH_STYLE=false 正确解析为 false（不被 coerce 成 true）", () => {
    const cfg = loadConfig({ S3_FORCE_PATH_STYLE: "false" });
    expect(cfg.s3.forcePathStyle).toBe(false);
  });
});
