import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { LocalFsStorageAdapter, guessMimeByKey } from "../adapters/storage/local.js";
import { buildTestApp, PNG_HEADER, registerUser } from "./helpers.js";

/**
 * LITE_MODE 本地磁盘存储适配器测试：
 * 预签名 URL 指回本服务 /api/v1/files/local/*，带 HMAC 签名与有效期；
 * PUT 上传 → confirm 读盘校验 → 签名 GET 下载；签名错误/过期一律拒绝。
 */
describe("LITE_MODE 本地存储（LocalFsStorageAdapter）", () => {
  let app: FastifyInstance;
  let dir: string;
  const secret = "lite-test-sign-secret-0000";

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "xueyu-lite-"));
    const storage = new LocalFsStorageAdapter({ dir, publicBaseUrl: "http://lite.test", signSecret: secret });
    app = await buildTestApp({ storage });
  });

  afterAll(async () => {
    await app.close();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶发文件占用，忽略清理失败
    }
  });

  it("预签名 → PUT 到本地端点 → confirm 魔数校验 → 签名 GET 下载", async () => {
    const { token } = await registerUser(app, "lite@example.com");
    const auth = { authorization: `Bearer ${token}` };

    const pre = await app.inject({
      method: "POST",
      url: "/api/v1/files/presign",
      headers: auth,
      payload: { mimeType: "image/png", size: PNG_HEADER.byteLength, width: 1024, height: 384 },
    });
    expect(pre.statusCode).toBe(200);
    const p = pre.json().data as { fileId: string; uploadUrl: string };
    const uploadUrl = new URL(p.uploadUrl);
    expect(uploadUrl.host).toBe("lite.test");
    expect(uploadUrl.pathname.startsWith("/api/v1/files/local/")).toBe(true);

    // 未带签名的直传应被拒绝
    const noSig = await app.inject({
      method: "PUT",
      url: uploadUrl.pathname,
      headers: { "content-type": "image/png" },
      payload: PNG_HEADER,
    });
    expect(noSig.statusCode).toBe(400);

    // 带签名 PUT（模拟移动端直传）
    const put = await app.inject({
      method: "PUT",
      url: uploadUrl.pathname + uploadUrl.search,
      headers: { "content-type": "image/png" },
      payload: PNG_HEADER,
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().ok).toBe(true);

    // confirm：服务端从本地磁盘读回并校验 PNG 魔数
    const confirm = await app.inject({
      method: "POST",
      url: `/api/v1/files/${p.fileId}/confirm`,
      headers: auth,
      payload: { size: PNG_HEADER.byteLength },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json().data.size).toBe(PNG_HEADER.byteLength);
    expect(confirm.json().data.mimeType).toBe("image/png");

    // 签名 GET 下载
    const urlRes = await app.inject({ method: "GET", url: `/api/v1/files/${p.fileId}/url`, headers: auth });
    expect(urlRes.statusCode).toBe(200);
    const dl = new URL(urlRes.json().data.url as string);
    const got = await app.inject({ method: "GET", url: dl.pathname + dl.search });
    expect(got.statusCode).toBe(200);
    expect(got.headers["content-type"]).toContain("image/png");
    expect(got.rawPayload.equals(PNG_HEADER)).toBe(true);

    // 篡改签名 → 403
    const tampered = new URL(dl.toString());
    tampered.searchParams.set("sig", "0".repeat(40));
    const bad = await app.inject({ method: "GET", url: tampered.pathname + tampered.search });
    expect(bad.statusCode).toBe(403);

    // 签名 GET 的 token 不能用于 PUT（把 GET 签名拿去 PUT 同一 key → 403/404）
    const putWithGetSig = await app.inject({
      method: "PUT",
      url: dl.pathname + dl.search,
      headers: { "content-type": "image/png" },
      payload: PNG_HEADER,
    });
    expect(putWithGetSig.statusCode).toBe(403);

    // 过期 → 403（适配器层面直接验证）
    const adapter = new LocalFsStorageAdapter({ dir, publicBaseUrl: "http://lite.test", signSecret: secret });
    const key = "uploads/u/old.png";
    expect(adapter.verifySignedRequest("GET", key, "1", "abc")).toBe("expired");
    expect(adapter.verifySignedRequest("GET", key, undefined, undefined)).toBe("missing_token");
  });

  it("按扩展名推断 Content-Type", () => {
    expect(guessMimeByKey("a/b.JPG")).toBe("image/jpeg");
    expect(guessMimeByKey("x.webp")).toBe("image/webp");
    expect(guessMimeByKey("x.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(guessMimeByKey("x.bin")).toBe("application/octet-stream");
  });
});
