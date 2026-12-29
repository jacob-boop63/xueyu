import { z } from "zod";

/** 中国大陆手机号（11 位，1 开头，第二位 3-9） */
const PHONE_RE = /^1[3-9]\d{9}$/;

/** 注册：邮箱或手机号二选一，密码 8~64 位 */
export const registerSchema = z
  .object({
    email: z.string().trim().email("邮箱格式不正确").max(254).optional(),
    phone: z.string().trim().regex(PHONE_RE, "手机号格式不正确").optional(),
    password: z
      .string()
      .min(8, "密码至少 8 位")
      .max(64, "密码最多 64 位")
      .regex(/[a-zA-Z]/, "密码需包含字母")
      .regex(/\d/, "密码需包含数字"),
    displayName: z.string().trim().max(40).optional(),
  })
  .refine((v) => Boolean(v.email || v.phone), {
    message: "邮箱和手机号至少填写一个",
    path: ["email"],
  });

export type RegisterInput = z.infer<typeof registerSchema>;

/** 登录：account 可为邮箱或手机号 */
export const loginSchema = z.object({
  account: z.string().trim().min(3, "请输入邮箱或手机号"),
  password: z.string().min(1, "请输入密码"),
});

export type LoginInput = z.infer<typeof loginSchema>;
