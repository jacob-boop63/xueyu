import type { DetectQuestionsRequest, DetectedQuestion, OcrBlock, OcrResult } from "@xueyu/shared";
import { detectQuestionsFromBlocks, normalizeBox } from "@xueyu/shared";
import type { OcrAdapter, OcrInput, OcrAdapterResult } from "../../adapters/ocr/types.js";
import { MockOcrAdapter } from "../../adapters/ocr/mock.js";

/** 单次 OCR 尝试的参数 */
export interface RecognizeOptions {
  fileId: string;
  input: OcrInput;
  /** 强制指定 Provider 名称（多组配置时） */
  providerName?: string;
  /** 只返回与 region 重叠的文本块，并只在该区域内检测题号（可选） */
  region?: { x: number; y: number; width: number; height: number };
  /** 失败重试次数（不含首次），默认 1 */
  retries?: number;
}

export interface OcrAdapterWithFallback {
  /** 真实 Provider 列表（按配置顺序） */
  real: OcrAdapter[];
  /** Mock（无真实配置或降级时使用） */
  mock: OcrAdapter;
  /** 是否允许降级到 Mock（默认「是」，但结果会带 warnings 标注，绝不冒充真实） */
  allowFallback: boolean;
}

/** 统一的 OCR 服务：编排 Provider + 速度策略（超时/重试/降级）+ 题号检测 */
export class OcrService {
  constructor(private readonly adapters: OcrAdapterWithFallback) {}

  /**
   * 识别一张图片并返回带坐标的文本块 + 候选题目。
   * 速度与可靠性：
   * - 优先真实 Provider；失败（超时/网络/429/5xx）重试 retries 次
   * - 仍失败且允许降级 → 回退 Mock，并在 warnings 中说明（界面标注「模拟结果」）
   */
  async recognize(opts: RecognizeOptions): Promise<OcrResult> {
    const started = Date.now();
    const { input } = opts;
    let adapter: OcrAdapter | null = null;
    let result: OcrAdapterResult | null = null;
    const warnings: string[] = [];
    let lastError: unknown = null;

    // 选择适配器：指定名称 > 第一个真实 > mock
    const realList = opts.providerName
      ? this.adapters.real.filter((a) => a.name === opts.providerName)
      : this.adapters.real;
    const candidates = realList.length > 0 ? realList : [this.adapters.mock];

    // 只尝试第一个真实 Provider（多组配置的场景由调用方通过 providerName 指定）
    const primary = candidates[0]!;
    adapter = primary;

    const retries = Math.max(0, opts.retries ?? 1);
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        result = await primary.recognize(input);
        break;
      } catch (err) {
        lastError = err;
        if (attempt < retries) {
          // 轻微退避后重试，避免连续失败把上游打满
          await delay(300 * (attempt + 1));
        }
      }
    }

    // 真实 Provider 失败：降级到 Mock 并明确标注（绝不静默冒充真实结果）
    if (!result) {
      if (primary !== this.adapters.mock && this.adapters.allowFallback) {
        const mockResult = await this.adapters.mock.recognize(input);
        result = mockResult;
        adapter = this.adapters.mock;
        warnings.push(
          `OCR Provider「${primary.name}」调用失败，已回退为模拟结果（${describeError(lastError)}）`,
        );
      } else {
        throw lastError ?? new Error("OCR 识别失败");
      }
    }
    if (result.warnings.length > 0) warnings.push(...result.warnings);

    // 区域过滤（可选）
    const blocks = opts.region ? filterBlocksByRegion(result.blocks, opts.region) : result.blocks;
    const rawText = blocks.map((b) => b.text).join("\n");

    const detected = detectQuestionsFromBlocks(blocks);
    // 区域裁剪后的题号检测仍基于过滤后的块；坐标保持原图归一化不变

    return {
      fileId: opts.fileId,
      imageWidth: input.width,
      imageHeight: input.height,
      blocks,
      rawText,
      detectedQuestions: detected,
      mode: result.mock ? "mock" : "real",
      provider: result.provider,
      durationMs: Date.now() - started,
      warnings,
    };
  }

  /** 纯算法：对已有文本块做题号检测（不触网，用于移动端本地重算/调试） */
  detectQuestions(req: DetectQuestionsRequest): DetectedQuestion[] {
    return detectQuestionsFromBlocks(req.blocks);
  }
}

function filterBlocksByRegion(blocks: OcrBlock[], region: { x: number; y: number; width: number; height: number }): OcrBlock[] {
  const r = normalizeBox(region);
  return blocks.filter((b) => {
    const cx = b.bbox.x + b.bbox.width / 2;
    const cy = b.bbox.y + b.bbox.height / 2;
    return cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height;
  });
}

function describeError(err: unknown): string {
  // 只取错误类型/状态码级别的信息，不把上游返回的原始报文（可能含敏感内容）写进警告
  if (!err) return "未知错误";
  const e = err as { status?: number; code?: string; name?: string; message?: string };
  if (typeof e.status === "number") return `HTTP ${e.status}`;
  if (e.code) return e.code;
  if (e.name === "AbortError" || e.name === "APIConnectionTimeoutError") return "超时";
  return "网络或服务异常";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 便捷构造：从配置的 Provider 列表构造 OcrService */
export function createOcrService(providerAdapters: OcrAdapter[], allowFallback = true): OcrService {
  return new OcrService({
    real: providerAdapters,
    mock: new MockOcrAdapter(),
    allowFallback,
  });
}
