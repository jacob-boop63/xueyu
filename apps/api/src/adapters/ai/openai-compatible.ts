import OpenAI from "openai";
import type { AiAdapter, AiAdapterResult, AiTaskInput } from "./types.js";

/**
 * OpenAI 兼容 AI 适配器（DeepSeek 官方 /chat/completions 兼容）。
 *
 * 多组配置（ADR-02）：通过 AI_n_NAME / BASE_URL / API_KEY / MODEL 声明，
 * 不同场景（答案解析 / 文档调节）可指向不同 Provider，由 Service 按任务选择。
 *
 * 安全（ADR-06）：
 * - 密钥只在后端内存，不打印、不回传、不写库
 * - 请求带 store:false（不启用第三方数据留存）
 * - 用户内容仅为题目题干/解析片段，不含用户身份
 */
export interface OpenAiCompatibleAiOptions {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  /** 是否启用 JSON 输出模式（DeepSeek 支持 json_object；部分模型不支持，400 时自动去掉重试） */
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
}

/**
 * 按环境变量配置构造 AI 适配器列表（AI_PROVIDER 的行为）：
 * - "mock"：不构造任何真实适配器（强制模拟结果）
 * - "auto"：有 AI_n_* 配置就用真实，否则空列表 → 上层走 Mock
 * - 其他值（如 "deepseek-main"）：只保留该名称的 Provider；找不到则空列表（上层走 Mock 并告警）
 */
export function buildAiAdapters(config: {
  aiMode: string;
  aiProviders: Array<{ name: string; baseUrl: string; apiKey: string; model: string; timeoutMs?: number }>;
}): AiAdapter[] {
  if (config.aiMode === "mock") return [];
  const all = config.aiProviders.map(
    (p) =>
      new OpenAiCompatibleAiAdapter({
        name: p.name,
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        model: p.model,
        timeoutMs: p.timeoutMs ?? 60_000,
      }),
  );
  if (config.aiMode === "auto") return all;
  return all.filter((a) => a.name === config.aiMode);
}

export class OpenAiCompatibleAiAdapter implements AiAdapter {
  readonly name: string;
  readonly model: string;
  private readonly client: OpenAI;
  private readonly opts: OpenAiCompatibleAiOptions;

  constructor(opts: OpenAiCompatibleAiOptions) {
    this.opts = opts;
    this.name = opts.name;
    this.model = opts.model;
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      baseURL: opts.baseUrl,
      timeout: opts.timeoutMs ?? 60_000,
      maxRetries: 0, // 重试由 Service 层统一控制（带降级提示）
      dangerouslyAllowBrowser: false,
    });
  }

  async complete(input: AiTaskInput): Promise<AiAdapterResult> {
    const started = Date.now();
    // 带图片时用多模态 content 数组（OpenAI 兼容 image_url data URL）；无图仍是纯文本字符串
    const userContent:
      | string
      | OpenAI.Chat.Completions.ChatCompletionContentPart[] =
      input.images && input.images.length > 0
        ? [
            { type: "text", text: input.user },
            ...input.images.map(
              (img): OpenAI.Chat.Completions.ChatCompletionContentPart => ({
                type: "image_url",
                image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
              }),
            ),
          ]
        : input.user;
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: `${input.system}\n\n输出 JSON 结构：\n${input.jsonSchemaHint}` },
      { role: "user", content: userContent },
    ];
    const base = {
      model: this.opts.model,
      messages,
      max_tokens: this.opts.maxTokens ?? 2048,
      temperature: this.opts.temperature ?? 0.2,
      store: false,
    };

    const useJsonMode = this.opts.jsonMode !== false;
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        ...base,
        ...(useJsonMode ? { response_format: { type: "json_object" as const } } : {}),
      } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming);
    } catch (err) {
      const status = (err as { status?: number }).status;
      // 某些兼容端点不支持 response_format：400 时去掉 json 模式重试一次
      if (useJsonMode && status === 400) {
        completion = await this.client.chat.completions.create(
          base as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
        );
      } else {
        throw err;
      }
    }

    const text = completion.choices?.[0]?.message?.content ?? "";
    return {
      text,
      provider: this.name,
      model: this.opts.model,
      mock: false,
      durationMs: Date.now() - started,
    };
  }
}
