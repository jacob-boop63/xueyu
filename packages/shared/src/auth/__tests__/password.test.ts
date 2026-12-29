import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../password.js";
import { loginSchema, registerSchema } from "../../schemas/auth.js";

describe("密码哈希", () => {
  it("哈希后可校验，错误密码不通过", async () => {
    const hash = await hashPassword("secret123");
    expect(hash.startsWith("$2")).toBe(true);
    expect(hash).not.toContain("secret123");
    expect(await verifyPassword("secret123", hash)).toBe(true);
    expect(await verifyPassword("secret124", hash)).toBe(false);
    expect(await verifyPassword("secret123", "not-a-hash")).toBe(false);
  });
});

describe("认证 schema", () => {
  it("注册：邮箱或手机号二选一", () => {
    expect(registerSchema.safeParse({ email: "a@b.com", password: "abc12345" }).success).toBe(true);
    expect(registerSchema.safeParse({ phone: "13800138000", password: "abc12345" }).success).toBe(true);
    expect(registerSchema.safeParse({ password: "abc12345" }).success).toBe(false);
  });

  it("注册：弱密码/非法手机号被拒", () => {
    expect(registerSchema.safeParse({ email: "a@b.com", password: "12345678" }).success).toBe(false);
    expect(registerSchema.safeParse({ email: "a@b.com", password: "abcdefgh" }).success).toBe(false);
    expect(registerSchema.safeParse({ phone: "12345", password: "abc12345" }).success).toBe(false);
  });

  it("登录：账号与密码必填", () => {
    expect(loginSchema.safeParse({ account: "a@b.com", password: "x" }).success).toBe(true);
    expect(loginSchema.safeParse({ account: "", password: "x" }).success).toBe(false);
  });
});
