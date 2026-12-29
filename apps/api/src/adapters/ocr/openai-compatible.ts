import OpenAI from "openai";
import type { OcrBlock, NormalizedBox } from "@xueyu/shared";
import type { OcrAdapter, OcrInput, OcrAdapterResult } from "./types.js";

/**
 * 第三方 OCR 适配器：OpenAI 兼容的视觉模型（chat/completions + image_url）。
 *
 * 兼容选择（填不同 base_url / api_key / model 即可切换，见 .env.example）：
 *  - 阿里云百炼 Qwen-OCR：     https://dashscope.aliyuncs.com/compatible-mode/v1  qwen-vl-ocr
 *  - 智谱 GLM-4V：             https://open.bigmodel.cn/api/paas/v4            glm-4v-plus / glm-4v
 *  - 火山方舟 Doubao-Vision：   https://ark.cn-beijing.volces.com/api/v3       接入点ID / 模型名
 *  - 硅基流动 SiliconFlow：     https://api.siliconflow.cn/v1                  视觉模型名
 *  - 其他 OpenAI 兼容端点
 *
 * 速度策略（ADR-03 用户要求「保证识别速度」）：
 *  - timeoutMs 默认 20s，超时由 Service 层重试/降级
 *  - 只做一次模型调用，不做多轮对话
 *  - max_tokens 限制输出长度，避免模型废话拖慢速度
 *  - detail:"low"（可选）在 OCR_LOW_DETAIL=true 时降低图片编码成本
 *
 * 结构化输出：要求模型只返回 JSON 数组 [{text, bbox:[x0,y0,x1,y1] 或 {x,y,width,height}}]，
 * 坐标是相对图片的归一化 0~1 数值（模型被要求输出百分比再除以 100 更稳）。
 */
export interface OpenAiCompatibleOcrOptions {
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  /** 可选：强制 JSON 输出（部分模型不支持 response_format，默认 true，失败时降级提示） */
  useResponseFormat?: boolean;
  /** 可选：图片细节级别 low，降低 token/延迟（识别小字可能变差） */
  lowDetail?: boolean;
  /** 可选：模型限制 max_tokens */
  maxTokens?: number;
  /** 可选：是否强制 JSON 输出（默认 true；解析失败会重试一次「不要 response_format」） */
  responseFormat?: boolean;
}

/** 发给模型的系统提示（只给必要说明，不携带用户身份） */
function buildPrompt(language: string): string {
  // 注意：DeepSeek/OpenAI 启用 response_format=json_object 时要求提示词里必须出现 "json" 字样
  return [
    `你是 OCR 引擎。请识别图片中的全部文字，并只输出一个 json 对象（不要输出任何解释）。`,
    `输出格式（严格 json）：`,
    `{"blocks":[{"text":"识别到的文本（保持原样，包含题号/选项字母）","bbox":[x0,y0,x1,y1],"confidence":0.95}]}`,
    `说明：bbox 使用相对图片宽高的归一化坐标，取值 0~100 的百分比（x 向右、y 向下，x1>=x0、y1>=y0）。`,
    `保留数学符号/公式的原始写法；一行一个块；按阅读顺序从上到下、从左到右输出。`,
    `如果区域内有手写内容，也照常识别，但保留手写标记无法判断时不要臆造。`,
    `语言：${language}。`,
  ].join("\n");
}

export class OpenAiCompatibleOcrAdapter implements OcrAdapter {
  readonly name: string;
  private readonly client: OpenAI;
  private readonly opts: OpenAiCompatibleOcrOptions;

  constructor(opts: OpenAiCompatibleOcrOptions) {
    this.opts = opts;
    this.name = opts.name;
    // 密钥只存在后端内存；不打印、不回传
    this.client = new OpenAI({
      apiKey: opts.apiKey,
      baseURL: opts.baseUrl,
      timeout: opts.timeoutMs ?? 20_000,
      maxRetries: 0, // 重试由 Service 层统一控制（带降级策略）
      dangerouslyAllowBrowser: false,
    });
  }

  async recognize(input: OcrInput): Promise<OcrAdapterResult> {
    const started = Date.now();
    const dataUrl = `data:${input.mimeType};base64,${input.buffer.toString("base64")}`;
    const language = input.language ?? "zh-CN";

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      {
        role: "user",
        content: [
          { type: "text", text: buildPrompt(language) },
          {
            type: "image_url",
            image_url: {
              url: dataUrl,
              ...(this.opts.lowDetail ? { detail: "low" as const } : {}),
            },
          },
        ],
      },
    ];

    // 注意：不传 temperature（DeepSeek 推理模型会 400：「temperature does not support 0」；其他兼容端点缺省即可）
    const baseParams = {
      model: this.opts.model,
      messages,
      max_tokens: this.opts.maxTokens ?? 4096,
      store: false, // 不启用第三方数据留存（ADR-06）
    };

    const useJsonMode = this.opts.responseFormat !== false && this.opts.useResponseFormat !== false;
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        ...baseParams,
        ...(useJsonMode ? { response_format: { type: "json_object" as const } } : {}),
      } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming);
    } catch (err) {
      // 部分模型不支持 response_format：仅当错误是 400 类参数错误时，去掉 json 模式重试一次
      const status = (err as { status?: number }).status;
      if (useJsonMode && status === 400) {
        try {
          completion = await this.client.chat.completions.create(
            baseParams as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
          );
        } catch (err2) {
          throw annotateProviderError(err2);
        }
      } else {
        throw annotateProviderError(err);
      }
    }

    const content = completion.choices?.[0]?.message?.content ?? "";
    const parsed = parseOcrJson(content);

    const warnings: string[] = [];
    if (parsed.blocks.length === 0) {
      warnings.push("OCR 返回为空或格式无法解析，可能是图片不清晰或模型不支持 JSON 输出");
    }

    return {
      blocks: parsed.blocks,
      rawText: parsed.rawText || parsed.blocks.map((b) => b.text).join("\n"),
      provider: this.name,
      mock: false,
      durationMs: Date.now() - started,
      warnings,
    };
  }
}

/** 只给错误附加状态码/错误码（不带上游返回的原文，避免敏感内容进日志/响应） */
function annotateProviderError(err: unknown): unknown {
  if (err && typeof err === "object") {
    const e = err as { status?: number; code?: string; name?: string; error?: { code?: string } };
    return { name: e.name ?? "ProviderError", status: e.status ?? e.error?.code, code: e.code };
  }
  return err;
}

/**
 * 解析模型返回的 JSON：兼容多种常见写法
 * - 直接 JSON 数组
 * - { blocks: [...] }
 * - Markdown 代码块包裹 ```json ... ```
 * - bbox 为 [x0,y0,x1,y1]（百分比 0~100）或 {x,y,width,height}（百分比或 0~1）
 */
export function parseOcrJson(content: string): { blocks: OcrBlock[]; rawText: string } {
  if (!content || !content.trim()) return { blocks: [], rawText: "" };

  const cleaned = stripCodeFence(content);
  let data: unknown;
  try {
    data = JSON.parse(cleaned);
  } catch {
    // 尝试截取第一个 { 或 [ 到最后一个 } / ]
    const start = cleaned.search(/[[{]/);
    const end = Math.max(cleaned.lastIndexOf("}"), cleaned.lastIndexOf("]"));
    if (start < 0 || end <= start) return { blocks: [], rawText: "" };
    try {
      data = JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return { blocks: [], rawText: "" };
    }
  }

  const arr: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as { blocks?: unknown[] }).blocks)
      ? ((data as { blocks: unknown[] }).blocks)
      : Array.isArray((data as { items?: unknown[] }).items)
        ? ((data as { items: unknown[] }).items)
        : [];

  const blocks: OcrBlock[] = [];
  arr.forEach((raw, i) => {
    if (!raw || typeof raw !== "object") return;
    const r = raw as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text : typeof r.content === "string" ? r.content : "";
    if (!text.trim()) return;
    const bbox = parseBbox(r.bbox ?? r.box ?? r.rect ?? r.coordinates);
    if (!bbox) return;
    blocks.push({
      id: `b${i + 1}`,
      text,
      bbox,
      confidence: typeof r.confidence === "number" ? clamp01(r.confidence) : undefined,
    });
  });

  return { blocks, rawText: blocks.map((b) => b.text).join("\n") };
}

function stripCodeFence(s: string): string {
  return s
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

/** 解析 bbox：支持 [x0,y0,x1,y1] 与 {x,y,width,height}；百分比(>1)自动除 100 */
function parseBbox(raw: unknown): NormalizedBox | null {
  let x = 0;
  let y = 0;
  let w = 0;
  let h = 0;
  let isPercent = false;

  if (Array.isArray(raw) && raw.length >= 4) {
    const n = raw.map((v) => Number(v));
    if (n.some((v) => Number.isNaN(v))) return null;
    let [x0, y0, x1, y1] = n as [number, number, number, number];
    if (Math.max(x0, y0, x1, y1) > 1) isPercent = true;
    if (x1 < x0) [x0, x1] = [x1, x0];
    if (y1 < y0) [y0, y1] = [y1, y0];
    x = x0;
    y = y0;
    w = x1 - x0;
    h = y1 - y0;
  } else if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const nums = [r.x, r.y, r.width, r.height].map((v) => Number(v));
    if (nums.some((v) => Number.isNaN(v))) return null;
    const [bx, by, bw, bh] = nums as [number, number, number, number];
    if (Math.max(bx, by, bw, bh) > 1) isPercent = true;
    x = bx;
    y = by;
    w = bw;
    h = bh;
  } else {
    return null;
  }

  if (isPercent) {
    x /= 100;
    y /= 100;
    w /= 100;
    h /= 100;
  }

  const clamped = {
    x: clamp01(x),
    y: clamp01(y),
    width: clamp01(w),
    height: clamp01(h),
  };
  if (clamped.width <= 0 || clamped.height <= 0) return null;
  return clamped;
}
