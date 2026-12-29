import { z } from "zod";

/**
 * 环境变量校验（启动即失败原则）。
 * 说明：
 * - AI / OCR 的密钥只在这里从环境变量读取，绝不写进移动端、不入库、不返回客户端。
 * - 支持多组 AI / OCR Provider 配置（ADR-02 / ADR-03），通过编号变量声明：
 *   例如 AI_1_NAME=deepseek-main, AI_1_BASE_URL=..., AI_1_API_KEY=..., AI_1_MODEL=...
 *   OCR_1_NAME=qwen-ocr, OCR_1_BASE_URL=..., OCR_1_API_KEY=..., OCR_1_MODEL=...
 *   以及 AI_2_* / OCR_2_* ... 用于「不同场景调用不同模型」。
 */

function collectNumberedProviders(
  prefix: "AI" | "OCR",
  env: NodeJS.ProcessEnv,
): Array<{ name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number }> {
  const out: Array<{ name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number }> = [];
  // 扫描形如 AI_1_*, AI_2_* 的键（必须扫描传入的 env，而不是 process.env，便于测试注入）
  const idxSet = new Set<number>();
  const re = new RegExp(`^${prefix}_(\\d+)_NAME$`);
  for (const key of Object.keys(env)) {
    const m = re.exec(key);
    if (m) idxSet.add(Number(m[1]));
  }
  for (const i of [...idxSet].sort((a, b) => a - b)) {
    const name = env[`${prefix}_${i}_NAME`];
    const baseUrl = env[`${prefix}_${i}_BASE_URL`];
    const apiKey = env[`${prefix}_${i}_API_KEY`];
    const model = env[`${prefix}_${i}_MODEL`];
    if (!name || !baseUrl || !apiKey || !model) {
      // 不完整的编号组直接报错，避免静默跳过导致线上「看起来配了其实没配」
      throw new Error(
        `环境变量 ${prefix}_${i}_* 配置不完整：需要 ${prefix}_${i}_NAME / _BASE_URL / _API_KEY / _MODEL 四个都填`,
      );
    }
    out.push({ name, baseUrl, apiKey, model, timeoutMs: env[`${prefix}_${i}_TIMEOUT_MS`] ? Number(env[`${prefix}_${i}_TIMEOUT_MS`]) : undefined });
  }
  return out;
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),
  /** 对外访问地址；生产必须 https（数据安全基线 ADR-06） */
  API_BASE_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().default("postgresql://xueyu:xueyu_dev_password_change_me@localhost:5432/xueyu?schema=public"),
  JWT_SECRET: z.string().min(16).default("dev-only-change-me-please-0000"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  CORS_ORIGINS: z.string().default("*"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),

  // ---- S3 / MinIO ----
  S3_ENDPOINT: z.string().url().default("http://localhost:9000"),
  S3_REGION: z.string().default("us-east-1"),
  S3_ACCESS_KEY: z.string().default("xueyu_minio"),
  S3_SECRET_KEY: z.string().default("xueyu_minio_password"),
  S3_BUCKET: z.string().default("xueyu"),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),

  // ---- 上传限制 ----
  UPLOAD_MAX_BYTES: z.coerce.number().int().default(10 * 1024 * 1024),
  /**
   * AI / OCR Provider 模式：
   * - mock：无密钥时默认，返回带「模拟结果」标记的假数据，绝不冒充真实结果
   * - auto：有任一真实 Provider 配置则用真实，否则回退 mock
   * - real / deepseek / openai / qwen-ocr / ...：强制指定 Provider（未配置则启动报错）
   */
  AI_PROVIDER: z.string().default("auto"),
  /** 答案解析任务使用的 AI Provider 名称（对应 AI_1_NAME 等）；缺省取第一个 AI Provider */
  AI_TASK_ANSWER_PROVIDER: z.string().optional(),
  /** 文档调节任务使用的 AI Provider 名称；缺省同上 */
  AI_TASK_DOC_EDIT_PROVIDER: z.string().optional(),
  OCR_PROVIDER: z.string().default("auto"),
});

export type AiProviderConfig = { name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number };
export type OcrProviderConfig = { name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number };

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  apiBaseUrl: string;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  corsOrigins: string;
  logLevel: string;
  s3: { endpoint: string; region: string; accessKey: string; secretKey: string; bucket: string; forcePathStyle: boolean };
  uploadMaxBytes: number;
  aiMode: string;
  aiProviders: AiProviderConfig[];
  aiTaskAnswerProvider?: string;
  aiTaskDocEditProvider?: string;
  ocrMode: string;
  ocrProviders: OcrProviderConfig[];
}

/** 从环境变量构建配置（纯函数，便于测试注入） */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`环境变量校验失败: ${issues}`);
  }
  const e = parsed.data;

  // 生产环境强制 HTTPS（数据安全基线：防止 token / 图片明文传输）
  if (e.NODE_ENV === "production" && !e.API_BASE_URL.startsWith("https://")) {
    throw new Error(`生产环境 API_BASE_URL 必须为 https://（当前: ${e.API_BASE_URL}）`);
  }
  if (e.NODE_ENV === "production" && e.JWT_SECRET.startsWith("dev-only")) {
    throw new Error("生产环境必须设置自定义 JWT_SECRET，不能使用默认开发密钥");
  }

  const aiProviders = collectNumberedProviders("AI", env);
  const ocrProviders = collectNumberedProviders("OCR", env);

  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    apiBaseUrl: e.API_BASE_URL,
    databaseUrl: e.DATABASE_URL,
    jwtSecret: e.JWT_SECRET,
    jwtExpiresIn: e.JWT_EXPIRES_IN,
    corsOrigins: e.CORS_ORIGINS,
    logLevel: e.LOG_LEVEL,
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      accessKey: e.S3_ACCESS_KEY,
      secretKey: e.S3_SECRET_KEY,
      bucket: e.S3_BUCKET,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
    },
    uploadMaxBytes: e.UPLOAD_MAX_BYTES,
    aiMode: e.AI_PROVIDER,
    aiProviders,
    aiTaskAnswerProvider: e.AI_TASK_ANSWER_PROVIDER,
    aiTaskDocEditProvider: e.AI_TASK_DOC_EDIT_PROVIDER,
    ocrMode: e.OCR_PROVIDER,
    ocrProviders,
  };
}

/** 判断当前 AI 是否走真实 Provider（给 /health 或启动日志用，不泄露密钥） */
export function resolveAiMode(config: AppConfig): "mock" | "real" {
  if (config.aiMode === "mock") return "mock";
  if (config.aiMode === "auto") {
    return config.aiProviders.length > 0 ? "real" : "mock";
  }
  // 指定了具体 Provider 名
  return config.aiProviders.some((p) => p.name === config.aiMode) ? "real" : "mock";
}
