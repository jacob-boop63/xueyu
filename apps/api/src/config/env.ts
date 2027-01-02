import { z } from "zod";

/**
 * 环境变量校验（启动即失败原则）。
 * 说明：
 * - AI / OCR 的密钥只在这里从环境变量读取，绝不写进移动端、不入库、不返回客户端。
 * - 支持多组 AI / OCR Provider 配置（ADR-02 / ADR-03），通过编号变量声明：
 *   例如 AI_1_NAME=deepseek-main, AI_1_BASE_URL=..., AI_1_API_KEY=..., AI_1_MODEL=...
 *   OCR_1_NAME=qwen-ocr, OCR_1_BASE_URL=..., OCR_1_API_KEY=..., OCR_1_MODEL=...
 *   以及 AI_2_* / OCR_2_* ... 用于「不同场景调用不同模型」。
 *   说明：DeepSeek 的 chat 模型实测支持图片输入（返回带坐标文本块），可作为 OCR_2_* 的 Provider。
 */

const ENV_SCHEMA = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),
  /** 对外访问地址；生产必须 https（数据安全基线 ADR-06） */
  API_BASE_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z
    .string()
    .default("postgresql://xueyu:xueyu_dev_password_change_me@localhost:5432/xueyu?schema=public"),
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
  /** 不能用 z.coerce.boolean()：字符串 "false" 会被当成 true */
  S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("true"),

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
  /**
   * 临时逃生开关：生产环境没有域名/HTTPS 时（仅内测 IP 访问）设为 true 可跳过 https 强制校验。
   * 强烈建议只在正式 HTTPS 就绪前短期使用；默认 false。
   */
  ALLOW_INSECURE_PRODUCTION: z.enum(["true", "false"]).default("false"),
  /**
   * 本机/局域网临时联调模式（默认 false，仅开发/内测用）：
   * 用「内存存储 + 本地磁盘文件存储」替代 PostgreSQL + MinIO/S3，无需 Docker 即可启动完整 API。
   * 注意：重启进程后数据清空，不可用于生产（生产 NODE_ENV=production 时禁止开启）。
   */
  LITE_MODE: z.enum(["true", "false"]).default("false"),
  /** LITE_MODE 下上传/导出文件的落盘目录（相对进程工作目录，默认 var/lite） */
  LITE_DATA_DIR: z.string().default("var/lite"),
  /**
   * 开发者日志通道（调试用）：true（默认）= 按环境自动开启（LITE_MODE → LITE_DATA_DIR/devlog；非生产 → var/devlog；test/生产不写）；
   * false = 完全关闭。记录客户端操作/网络日志 + 服务端 OCR 原始 blocks/切题结果/扫描参数/AI 问答，供排查识别问题。
   */
  DEV_LOG: z.enum(["true", "false"]).default("true"),
  /** 调试日志目录（可选，覆盖默认位置；相对进程工作目录） */
  DEV_LOG_DIR: z.string().optional(),
  /** GET /api/v1/dev/logs 读取口令（请求头 x-dev-key） */
  DEV_LOG_KEY: z.string().default("xueyu-dev"),

  // ---------- 联网搜题库（可选；不配置则跳过联网，只靠模型自身知识解题） ----------
  /**
   * 搜索 Provider：auto（默认，配置了 SEARCH_API_KEY 即启用「博查」）| bocha | tavily | serper | searxng | off
   * 推荐 bocha（博查 AI 搜索，中文题库/教育站覆盖好，deepseek 官方联网搜索供应方）。
   */
  SEARCH_PROVIDER: z.string().default("auto"),
  /** 搜索 API Key（博查在 https://open.bochaai.com 获取；tavily/serper 填各自 key） */
  SEARCH_API_KEY: z.string().default(""),
  /** 可选：覆盖搜索服务地址（自建/代理；searxng 必填如 http://127.0.0.1:8080；博查缺省 https://api.bochaai.com） */
  SEARCH_BASE_URL: z.string().optional(),
  /** 每次搜题取前 N 条结果（1~10，默认 5） */
  SEARCH_TOP_K: z.coerce.number().int().min(1).max(10).default(5),
  /** 搜索请求超时（毫秒，默认 8000） */
  SEARCH_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
  /** 生成答案解析时是否自动联网搜题（默认 true；未配置搜索 API 时自动跳过） */
  SEARCH_IN_ANSWER: z.enum(["true", "false"]).default("true"),
});

export type ProviderConfig = { name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number; lowDetail?: boolean };
export type AiProviderConfig = ProviderConfig;
export type OcrProviderConfig = ProviderConfig;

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
  /** 本机临时联调模式（内存 + 本地磁盘存储，无需数据库/对象存储） */
  liteMode: boolean;
  liteDataDir: string;
  /** 调试日志目录（相对 cwd 或绝对路径；null = 未启用） */
  devLogDir: string | null;
  /** 读取调试日志的口令（x-dev-key） */
  devLogKey: string;
  /** 联网搜题库（provider=auto 且无 key 时视为未启用） */
  search: {
    provider: string;
    apiKey: string;
    baseUrl?: string;
    topK: number;
    timeoutMs: number;
    inAnswer: boolean;
  };
}

/**
 * 收集编号 Provider 组（AI_1_* / AI_2_* / OCR_1_* …）。
 * - 只扫描传入的 env（不是 process.env），便于测试注入
 * - 编号组只要出现任一键就视为「已声明」，缺字段直接抛错（避免静默跳过）
 */
export function collectNumberedProviders(prefix: "AI" | "OCR", env: Record<string, string | undefined>): ProviderConfig[] {
  const out: ProviderConfig[] = [];
  const idxSet = new Set<number>();
  const re = new RegExp(`^${prefix}_(\\d+)_(NAME|BASE_URL|API_KEY|MODEL|TIMEOUT_MS|LOW_DETAIL)$`);
  for (const key of Object.keys(env)) {
    const m = re.exec(key);
    if (m && env[key] !== undefined && env[key] !== "") idxSet.add(Number(m[1]));
  }
  for (const i of [...idxSet].sort((a, b) => a - b)) {
    const name = env[`${prefix}_${i}_NAME`];
    const baseUrl = env[`${prefix}_${i}_BASE_URL`];
    const apiKey = env[`${prefix}_${i}_API_KEY`];
    const model = env[`${prefix}_${i}_MODEL`];
    if (!name || !baseUrl || !apiKey || !model) {
      throw new Error(
        `环境变量 ${prefix}_${i}_* 配置不完整：需要 ${prefix}_${i}_NAME / _BASE_URL / _API_KEY / _MODEL 四个都填`,
      );
    }
    const timeoutRaw = env[`${prefix}_${i}_TIMEOUT_MS`];
    out.push({
      name,
      baseUrl,
      apiKey,
      model,
      timeoutMs: timeoutRaw ? Number(timeoutRaw) : undefined,
      lowDetail: env[`${prefix}_${i}_LOW_DETAIL`] === "true",
    });
  }
  return out;
}

/** 从环境变量构建配置（纯函数，便于测试注入） */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = ENV_SCHEMA.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`环境变量校验失败: ${issues}`);
  }
  const e = parsed.data;

  // 生产环境强制 HTTPS（数据安全基线：防止 token / 图片明文传输）
  // 例外：ALLOW_INSECURE_PRODUCTION=true 时允许纯 IP 的内测环境（域名/证书就绪前临时用）
  if (e.NODE_ENV === "production" && !e.API_BASE_URL.startsWith("https://") && e.ALLOW_INSECURE_PRODUCTION !== "true") {
    throw new Error(`生产环境 API_BASE_URL 必须为 https://（当前: ${e.API_BASE_URL}）；如为内测 IP 访问请显式设置 ALLOW_INSECURE_PRODUCTION=true`);
  }
  if (e.NODE_ENV === "production" && e.JWT_SECRET.startsWith("dev-only")) {
    throw new Error("生产环境必须设置自定义 JWT_SECRET，不能使用默认开发密钥");
  }
  if (e.NODE_ENV === "production" && e.LITE_MODE === "true") {
    throw new Error("生产环境禁止开启 LITE_MODE（内存存储重启即丢数据）；请使用 PostgreSQL + S3/MinIO");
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
      forcePathStyle: e.S3_FORCE_PATH_STYLE === "true",
    },
    uploadMaxBytes: e.UPLOAD_MAX_BYTES,
    aiMode: e.AI_PROVIDER,
    aiProviders,
    aiTaskAnswerProvider: e.AI_TASK_ANSWER_PROVIDER || undefined,
    aiTaskDocEditProvider: e.AI_TASK_DOC_EDIT_PROVIDER || undefined,
    ocrMode: e.OCR_PROVIDER,
    ocrProviders,
    liteMode: e.LITE_MODE === "true",
    liteDataDir: e.LITE_DATA_DIR,
    devLogDir:
      e.DEV_LOG === "false"
        ? null
        : e.DEV_LOG_DIR && e.DEV_LOG_DIR.trim()
          ? e.DEV_LOG_DIR.trim()
          : e.LITE_MODE === "true"
            ? `${e.LITE_DATA_DIR.replace(/[\\/]+$/, "")}/devlog`
            : e.NODE_ENV === "test" || e.NODE_ENV === "production"
              ? null
              : "var/devlog",
    devLogKey: e.DEV_LOG_KEY,
    search: {
      provider: e.SEARCH_PROVIDER,
      apiKey: e.SEARCH_API_KEY,
      baseUrl: e.SEARCH_BASE_URL && e.SEARCH_BASE_URL.trim() ? e.SEARCH_BASE_URL.trim() : undefined,
      topK: e.SEARCH_TOP_K,
      timeoutMs: e.SEARCH_TIMEOUT_MS,
      inAnswer: e.SEARCH_IN_ANSWER === "true",
    },
  };
}

/** 判断当前 AI 是否走真实 Provider（给 /health 或启动日志用，不泄露密钥） */
export function resolveAiMode(config: AppConfig): "mock" | "real" {
  if (config.aiMode === "mock") return "mock";
  if (config.aiMode === "auto") {
    return config.aiProviders.length > 0 ? "real" : "mock";
  }
  return config.aiProviders.some((p) => p.name === config.aiMode) ? "real" : "mock";
}

/** 按任务类型解析 AI Provider：显式指定 > 任务指定 > 第一组 */
export function resolveAiProvider(config: AppConfig, task?: "answer" | "doc_edit"): AiProviderConfig | null {
  if (resolveAiMode(config) === "mock") return null;
  const wantName =
    config.aiMode !== "auto"
      ? config.aiMode
      : task === "answer"
        ? config.aiTaskAnswerProvider
        : task === "doc_edit"
          ? config.aiTaskDocEditProvider
          : undefined;
  if (wantName) {
    return config.aiProviders.find((p) => p.name === wantName) ?? null;
  }
  return config.aiProviders[0] ?? null;
}

/** 按名称解析 OCR Provider */
export function resolveOcrProvider(config: AppConfig): OcrProviderConfig | null {
  if (config.ocrMode === "mock") return null;
  if (config.ocrMode === "auto") return config.ocrProviders[0] ?? null;
  return config.ocrProviders.find((p) => p.name === config.ocrMode) ?? null;
}
