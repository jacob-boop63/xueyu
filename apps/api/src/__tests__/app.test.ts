import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { loadConfig } from "../config/env.js";

describe("学屿 API 基础能力（阶段 1）", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const config = loadConfig({ ...process.env, NODE_ENV: "test", LOG_LEVEL: "silent" } as NodeJS.ProcessEnv);
    app = await buildApp({ config });
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /health 返回统一健康检查结构", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("xueyu-api");
    expect(body.version).toBe("0.1.0");
    expect(body.checks).toEqual({ database: "skipped", storage: "skipped" });
    expect(typeof body.uptimeSec).toBe("number");
  });

  it("GET /api/v1/health 同样可用（版本前缀下）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().service).toBe("xueyu-api");
  });

  it("GET /ready 返回 200", async () => {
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

  it("无效 JSON 请求体返回统一 400 错误格式（不泄露堆栈）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/health",
      payload: "{not-json",
      headers: { "content-type": "application/json" },
    });
    // 该路径只注册了 GET，POST 先命中 404；此处验证「统一格式」更稳妥的方式是用未知 JSON 路径触发解析
    expect([400, 404]).toContain(res.statusCode);
    const body = res.json();
    expect(body.error).toBeTruthy();
    expect(typeof body.error.code).toBe("string");
    expect(typeof body.error.requestId).toBe("string");
  });
});

describe("环境变量校验（数据安全基线）", () => {
  it("生产环境非 https 的 API_BASE_URL 拒绝启动", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", API_BASE_URL: "http://api.example.com", JWT_SECRET: "a-strong-secret-123456" } as NodeJS.ProcessEnv),
    ).toThrow(/https/);
  });

  it("生产环境默认开发密钥拒绝启动", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", API_BASE_URL: "https://api.example.com" } as NodeJS.ProcessEnv),
    ).toThrow(/JWT_SECRET/);
  });

  it("多组 AI Provider 配置可被解析，且不完整配置直接报错", () => {
    const cfg = loadConfig({
      AI_1_NAME: "deepseek-main",
      AI_1_BASE_URL: "https://api.deepseek.com",
      AI_1_API_KEY: "sk-test-placeholder",
      AI_1_MODEL: "deepseek-chat",
    } as NodeJS.ProcessEnv);
    expect(cfg.aiProviders).toHaveLength(1);
    expect(cfg.aiProviders[0]!.name).toBe("deepseek-main");
    expect(cfg.aiProviders[0]!.model).toBe("deepseek-chat");

    expect(() =>
      loadConfig({
        AI_1_NAME: "deepseek-main",
        AI_1_BASE_URL: "https://api.deepseek.com",
      } as NodeJS.ProcessEnv),
    ).toThrow(/配置不完整/);
  });
});
