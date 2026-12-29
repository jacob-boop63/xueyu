/** 业务错误基类：携带 HTTP 状态码与稳定错误码，由 errorHandler 统一序列化 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message = "请求参数错误", details?: unknown): AppError {
    return new AppError(400, "BAD_REQUEST", message, details);
  }

  static unauthorized(message = "未登录或登录已过期"): AppError {
    return new AppError(401, "UNAUTHORIZED", message);
  }

  static forbidden(message = "没有权限访问该资源"): AppError {
    return new AppError(403, "FORBIDDEN", message);
  }

  static notFound(message = "资源不存在"): AppError {
    return new AppError(404, "NOT_FOUND", message);
  }

  static conflict(message = "资源冲突"): AppError {
    return new AppError(409, "CONFLICT", message);
  }

  static payloadTooLarge(message = "文件过大"): AppError {
    return new AppError(413, "PAYLOAD_TOO_LARGE", message);
  }

  static unsupportedMedia(message = "不支持的文件类型"): AppError {
    return new AppError(415, "UNSUPPORTED_MEDIA_TYPE", message);
  }

  static tooManyRequests(message = "请求过于频繁，请稍后重试"): AppError {
    return new AppError(429, "TOO_MANY_REQUESTS", message);
  }

  static upstream(message = "上游服务调用失败", details?: unknown): AppError {
    return new AppError(502, "UPSTREAM_ERROR", message, details);
  }

  static internal(message = "服务器内部错误", details?: unknown): AppError {
    return new AppError(500, "INTERNAL_ERROR", message, details);
  }
}
