import fp from "fastify-plugin";
import jwt from "@fastify/jwt";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../lib/errors.js";

/** JWT 载荷：只放用户 id（sub），不放邮箱/手机号等 PII */
export interface JwtPayload {
  sub: string;
  iat?: number;
  exp?: number;
}

declare module "fastify" {
  interface FastifyInstance {
    /** 路由 preHandler：校验 Bearer token，把载荷写入 request.user */
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
  interface FastifyRequest {
    user: JwtPayload;
  }
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

/**
 * JWT 鉴权插件。
 * - 未携带/过期/伪造 token 统一返回 401 UNAUTHORIZED（由统一错误处理序列化）
 * - 密钥来自后端环境变量 JWT_SECRET，不进日志/响应
 */
export const authPlugin = fp(
  async (app: FastifyInstance) => {
    await app.register(jwt, {
      secret: app.config.jwtSecret,
      sign: { algorithm: "HS256" },
      verify: { algorithms: ["HS256"] },
    });

    app.decorate("authenticate", async (request: FastifyRequest) => {
      try {
        await request.jwtVerify();
      } catch {
        throw AppError.unauthorized();
      }
      const sub = request.user?.sub;
      if (!sub || typeof sub !== "string") {
        throw AppError.unauthorized();
      }
    });
  },
  { name: "xueyu-auth" },
);
