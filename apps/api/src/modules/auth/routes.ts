import type { FastifyInstance } from "fastify";
import { loginSchema, registerSchema } from "@xueyu/shared";
import { AuthService } from "./service.js";
import { createPrismaUserStore } from "./store.prisma.js";
import { getPrismaClient } from "../../lib/prisma.js";

/**
 * 认证模块路由（挂在 /api/v1/auth 前缀下）。
 * - POST /register  邮箱或手机号 + 密码注册
 * - POST /login     账号（邮箱/手机号）+ 密码登录
 * - GET  /me        需 Bearer JWT，返回当前用户
 *
 * 第三方登录 / 短信验证码扩展点：后续在 register/login 前增加 provider 分支，
 * 或新增 POST /oauth/:provider，复用同一 token 签发逻辑。
 */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  // 用户存储：注入（测试）或 Prisma（默认）
  const store = app.authUserStore ?? createPrismaUserStore(getPrismaClient());
  const service = new AuthService(store);

  /** 签发 JWT：只带用户 id（sub），不带邮箱/手机号等 PII */
  const signToken = (userId: string): string =>
    app.jwt.sign({ sub: userId }, { expiresIn: app.config.jwtExpiresIn });

  app.post("/register", async (request, reply) => {
    const input = registerSchema.parse(request.body);
    const user = await service.register(input);
    const token = signToken(user.id);
    return reply.status(201).send({ data: { token, user } });
  });

  app.post("/login", async (request) => {
    const input = loginSchema.parse(request.body);
    const user = await service.login(input);
    const token = signToken(user.id);
    return { data: { token, user } };
  });

  app.get("/me", { preHandler: [app.authenticate] }, async (request) => {
    const user = await service.getById(request.user.sub);
    return { data: { user } };
  });
}
