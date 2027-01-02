import { z } from "zod";
import type { AiAdapter, AiAdapterResult, AiTaskImage, AiTaskInput } from "../../adapters/ai/types.js";
import type { SearchOutput } from "../../adapters/search/types.js";
import {
  ANSWER_ANALYSIS_JSON_SHAPE,
  buildAnswerSystemPrompt,
  buildAnswerUserPrompt,
  extractJsonObject,
  type WebSearchRef,
} from "../../adapters/ai/prompts.js";
import { AppError } from "../../lib/errors.js";
import type { QuestionRecord } from "../collections/service.js";
import { buildQuestionSearchQuery } from "../search/query.js";

/**
 * 答案解析结构化输出的 Zod 校验（与 shared AnswerAnalysis 对齐）。
 * 校验失败 → 重试（提示模型修正）→ 仍失败 → 降级提示（不冒充成功）。
 */
const answerAnalysisSchema = z.object({
  answer: z.string().min(1, "answer 不能为空"),
  analysis: z.string().min(1, "analysis 不能为空"),
  knowledgePoints: z.array(z.string()).default([]),
  errorReason: z.string().optional().default(""),
  solutionSteps: z.array(z.string()).default([]),
});

export type AnswerAnalysisValidated = z.infer<typeof answerAnalysisSchema>;

/** 本次解析的联网搜题信息（用于日志/排查；不包含搜索 API Key） */
export interface GeneratedSearchInfo {
  provider: string;
  query: string;
  resultCount: number;
  durationMs: number;
  cached: boolean;
  results: Array<{ title: string; url: string; siteName: string | null }>;
  /** 搜题失败时的错误说明（失败不影响模型自身解题） */
  error?: string;
}

export interface GeneratedAnswerAnalysis {
  analysis: AnswerAnalysisValidated;
  /** mock = 模拟结果；real = 真实模型 */
  mode: "mock" | "real";
  provider: string;
  model: string;
  durationMs: number;
  /** 是否命中缓存（同一题干 + 同一模型 + 未要求重新生成） */
  cached: boolean;
  warnings: string[];
  /** 本次解析是否联网搜题（以及搜到的参考来源列表） */
  search?: GeneratedSearchInfo;
}

/** 联网搜索服务的最小依赖形状（与 SearchService 兼容，便于测试注入假实现） */
export interface SearchLike {
  configured: boolean;
  provider?: string;
  search(query: string, opts?: { count?: number }): Promise<SearchOutput>;
}

export interface AnswerAiServiceOptions {
  /** 任务类型 → 适配器（nullable 表示该任务无真实配置，走 mock） */
  resolveAdapter: (task: "answer" | "doc_edit") => AiAdapter | null;
  /** Mock 适配器（无真实配置 / 降级时使用） */
  mockAdapter: AiAdapter;
  /** 允许真实 Provider 失败后降级 mock 并标注（默认 true；界面必须显示模拟结果） */
  allowFallback?: boolean;
  /** 调用失败重试次数（不含首次），默认 1 */
  retries?: number;
  /** 联网搜题库服务（未配置 / null 时跳过联网） */
  searchService?: SearchLike | null;
  /** 每次搜题取前 N 条参考结果（默认 5） */
  searchTopK?: number;
  /** 是否在生成答案解析时自动联网搜题（默认 true；仍需 searchService.configured=true） */
  searchInAnswer?: boolean;
}

/** 答案解析 AI 服务：编排 多 Provider 选择 + 重试 + 结构化校验 + 缓存判断 + 降级标注 */
export class AnswerAiService {
  constructor(private readonly opts: AnswerAiServiceOptions) {}

  /**
   * 缓存键：题干+选项+模型+题目图片（裁剪框与来源图）。
   * 纯图片题（stem 为空）必须把 sourceImageId/cropBox 纳入，否则不同图片题会撞 key。
   */
  static cacheKey(
    q: Pick<QuestionRecord, "stem" | "options" | "questionNumber" | "sourceImageId" | "cropBox">,
    model: string,
  ): string {
    const opt = q.options.map((o) => (typeof o === "string" ? o : `${o.label}:${o.text}`)).join("|");
    const box = q.cropBox
      ? [q.cropBox.x, q.cropBox.y, q.cropBox.width, q.cropBox.height].map((n) => n.toFixed(4)).join(",")
      : "";
    return `${model}::${q.questionNumber}::${q.stem}::${opt}::${q.sourceImageId ?? ""}::${box}`;
  }

  async generateAnswerAnalysis(
    q: QuestionRecord,
    opts: { regenerate?: boolean; image?: AiTaskImage | null; search?: boolean } = {},
  ): Promise<GeneratedAnswerAnalysis> {
    const started = Date.now();
    const warnings: string[] = [];
    let adapter = this.opts.resolveAdapter("answer");
    let mock = false;
    const image = opts.image ?? null;

    // ---- 联网搜题库（可选）：仅在真实模型可用且启用时执行；失败只记 warning，不阻断解题 ----
    let searchInfo: GeneratedSearchInfo | undefined;
    let webSearch: { provider?: string; query: string; results: WebSearchRef[] } | undefined;
    const searchSvc = this.opts.searchService;
    if (adapter && opts.search !== false && this.opts.searchInAnswer !== false && searchSvc?.configured) {
      const query = buildQuestionSearchQuery(q);
      if (query) {
        try {
          const out = await searchSvc.search(query, { count: this.opts.searchTopK });
          const refs = out.results.slice(0, this.opts.searchTopK ?? 5);
          searchInfo = {
            provider: out.provider,
            query: out.query,
            resultCount: out.results.length,
            durationMs: out.durationMs,
            cached: out.cached === true,
            results: refs.map((r) => ({ title: r.title.slice(0, 100), url: r.url, siteName: r.siteName ?? null })),
          };
          if (refs.length > 0) webSearch = { provider: out.provider, query: out.query, results: refs };
        } catch (e) {
          const reason = e instanceof Error ? e.message.slice(0, 120) : "未知错误";
          warnings.push(`联网搜题暂不可用（已改用模型自身知识解答）：${reason}`);
          searchInfo = {
            provider: searchSvc.provider ?? "unknown",
            query,
            resultCount: 0,
            durationMs: 0,
            cached: false,
            results: [],
            error: reason,
          };
        }
      }
    }

    // 缓存判断：已有解析 + 非重新生成 + 题干未变（service 层在调用前比较 cacheKey）
    // 这里只负责「如果 q 标记了 aiModel 且缓存键一致」由 routes 决定，见 isCacheValid
    const taskInput: AiTaskInput = {
      taskType: "ANSWER_ANALYSIS",
      task: "answer",
      system: buildAnswerSystemPrompt(q.subject ?? undefined, { webSearch: Boolean(webSearch) }),
      user: buildAnswerUserPrompt({
        questionNumber: q.questionNumber,
        stem: q.stem,
        options: q.options.map((o) => (typeof o === "string" ? o : `${o.label}. ${o.text}`)),
        subject: q.subject,
        questionType: q.questionType,
        errorReason: q.errorReason,
        hasImage: Boolean(image),
        ...(webSearch ? { webSearch } : {}),
      }),
      jsonSchemaHint: ANSWER_ANALYSIS_JSON_SHAPE,
      ...(image ? { images: [image] } : {}),
    };

    // 无真实配置 → 直接 Mock（明确标注）
    if (!adapter) {
      adapter = this.opts.mockAdapter;
      mock = true;
    }

    let result: AiAdapterResult | null = null;
    let lastError: unknown = null;
    const retries = Math.max(0, this.opts.retries ?? 1);

    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const raw = await adapter.complete(taskInput);
        const parsed = parseAnswerAnalysis(raw.text);
        if (parsed) {
          result = raw;
          break;
        }
        lastError = new Error("INVALID_JSON");
        // 交给下一轮重试（模型偶发输出不合结构）
      } catch (err) {
        lastError = err;
      }
      if (attempt < retries) await delay(250 * (attempt + 1));
    }

    // 真实失败 → 降级 Mock 并明确警告
    if (!result) {
      if (!mock && this.opts.allowFallback !== false) {
        const mockRaw = await this.opts.mockAdapter.complete(taskInput);
        result = mockRaw;
        mock = true;
        warnings.push(`AI Provider「${adapter.name}」调用失败，已回退为模拟结果（${describeError(lastError)}）`);
      } else {
        throw AppError.upstream("AI 答案解析生成失败，请稍后重试");
      }
    }

    const parsed = parseAnswerAnalysis(result.text);
    if (!parsed) {
      // 仍解析失败：不冒充成功，返回带明确说明的结果，界面必须提示用户重试
      warnings.push("AI 输出不是合法的结构化 JSON，已降级为提示文案，请点击「重新生成」重试");
      return {
        analysis: {
          answer: "",
          analysis: "模型返回内容无法解析为结构化 JSON，未能生成有效解析。",
          knowledgePoints: [],
          errorReason: "",
          solutionSteps: [],
        },
        mode: "mock",
        provider: result.provider,
        model: result.model,
        durationMs: Date.now() - started,
        cached: false,
        warnings,
        ...(searchInfo ? { search: searchInfo } : {}),
      };
    }

    if (mock && result.mock && warnings.length === 0) {
      warnings.push("当前为模拟结果（未配置真实 AI 模型或 AI_PROVIDER=mock）");
    }

    return {
      analysis: parsed,
      mode: mock || result.mock ? "mock" : "real",
      provider: result.provider,
      model: result.model,
      durationMs: Date.now() - started,
      cached: false,
      warnings,
      ...(searchInfo ? { search: searchInfo } : {}),
    };
  }
}

/** 解析 + 校验结构化 JSON；失败返回 null（由调用方重试/降级） */
export function parseAnswerAnalysis(text: string): AnswerAnalysisValidated | null {
  const obj = extractJsonObject(text);
  if (!obj || typeof obj !== "object") return null;
  const parsed = answerAnalysisSchema.safeParse(obj);
  if (!parsed.success) return null;
  return parsed.data;
}

/** Mock 适配器：返回固定 JSON（带「模拟结果」标记），保证无 Key 时流程可走通 */
export class MockAiAdapter implements AiAdapter {
  readonly name = "mock";
  readonly model = "mock";

  async complete(input: AiTaskInput): Promise<AiAdapterResult> {
    await delay(60);
    const json =
      input.taskType === "ANSWER_ANALYSIS"
        ? buildMockAnswerJson(input.user)
        : JSON.stringify({ mock: true, suggestion: "【模拟结果】未配置真实模型，无法生成真实修改建议" });
    return { text: json, provider: "mock", model: "mock", mock: true, durationMs: 60 };
  }
}

function buildMockAnswerJson(userPrompt: string): string {
  const stemMatch = /【题干】(.*)/.exec(userPrompt);
  const stem = stemMatch?.[1]?.slice(0, 40) ?? "";
  return JSON.stringify({
    answer: "【模拟结果】无法确定（未配置真实 AI 模型，此答案为演示数据）",
    analysis: `【模拟结果】这是一道题目：${stem}。\n当前为 mock 模式，未调用真实大模型，解析仅用于走通流程。`,
    knowledgePoints: ["模拟知识点"],
    errorReason: "",
    solutionSteps: ["【模拟结果】第一步：读题提取条件", "第二步：选择方法", "第三步：计算并检验"],
  });
}

function describeError(err: unknown): string {
  if (!err) return "未知错误";
  const e = err as { status?: number; code?: string; name?: string; message?: string };
  if (typeof e.status === "number") return `HTTP ${e.status}`;
  if (e.message === "INVALID_JSON") return "输出不是合法 JSON";
  if (e.name === "AbortError" || e.name === "APIConnectionTimeoutError") return "超时";
  if (e.code) return e.code;
  return "网络或服务异常";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
