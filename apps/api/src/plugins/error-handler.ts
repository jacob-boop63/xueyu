import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { AppError } from "../lib/errors.js";

/** 统一错误响应格式（前后端共用，见 shared/types/api.ts ApiErrorBody） */
export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

/**
 * 注册统一错误处理与 404 处理。
 * - AppError → 原样映射状态码/错误码
 * - ZodError → 400 VALIDATION_ERROR（details 为字段级问题）
 * - 其余未知异常 → 500 INTERNAL_ERROR，日志记录 requestId，**响应不泄露堆栈/内部信息**
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    // 请求体校验等 Fastify 自身错误：带有 statusCode
    const statusFromFastify =
      typeof (error as { statusCode?: number }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (error instanceof AppError) {
      request.log.warn({ errCode: error.code, statusCode: error.statusCode }, "业务错误");
      return reply.status(error.statusCode).send(envelope(error.code, error.message, error.details, request.id));
    }

    if (error instanceof ZodError) {
      const details = error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      return reply.status(400).send(envelope("VALIDATION_ERROR", "请求参数校验失败", details, request.id));
    }

    // Fastify 内置校验/解析错误（如 JSON 格式错误、multipart 过大）
    if (statusFromFastify >= 400 && statusFromFastify < 500) {
      const code =
        statusFromFastify === 413
          ? "PAYLOAD_TOO_LARGE"
          : statusFromFastify === 415
            ? "UNSUPPORTED_MEDIA_TYPE"
            : "BAD_REQUEST";
      const message = error instanceof Error ? error.message : "请求错误";
      request.log.warn({ statusCode: statusFromFastify }, "请求错误");
      return reply.status(statusFromFastify).send(envelope(code, message || "请求错误", undefined, request.id));
    }

    // 未知异常：记录完整堆栈到服务端日志，但响应只给通用信息
    request.log.error({ err: error }, "未处理异常");
    return reply.status(500).send(envelope("INTERNAL_ERROR", "服务器内部错误，请稍后重试", undefined, request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply
      .status(404)
      .send(envelope("NOT_FOUND", `接口不存在: ${request.method} ${request.url}`, undefined, request.id));
  });
}

function envelope(code: string, message: string, details: unknown, requestId: string): ErrorEnvelope {
  return { error: { code, message, details, requestId } };
}
