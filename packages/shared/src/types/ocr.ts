import type { AiMode } from "./enums.js";
import type { DetectedQuestion, OcrBlock } from "./geometry.js";

/** 一次 OCR 识别的完整结果 */
export interface OcrResult {
  fileId: string;
  /** 提供商返回的图片尺寸（像素）；Provider 未返回时为 null */
  imageWidth: number | null;
  imageHeight: number | null;
  blocks: OcrBlock[];
  /** 所有文本块按阅读顺序拼接的原文 */
  rawText: string;
  /** 题号检测得到的候选题目（含候选裁剪框） */
  detectedQuestions: DetectedQuestion[];
  /** mock = 模拟结果；real = 真实 Provider */
  mode: AiMode;
  /** 实际使用的 Provider 名称（如 qwen-ocr / deepseek / mock） */
  provider: string;
  /** 本次识别耗时（毫秒） */
  durationMs: number;
  /** 降级/警告信息（如 Provider 超时后回退 mock），不阻断流程 */
  warnings: string[];
}

/** AI 生成的结构化答案与解析 */
export interface AnswerAnalysis {
  answer: string;
  analysis: string;
  knowledgePoints: string[];
  errorReason?: string;
  solutionSteps: string[];
}

/** AI 文档调节的一条变更（服务端返回给客户端做 diff 预览） */
export interface DocumentDiffItem {
  /** 变更目标：块 id 或题型字段 */
  target: string;
  field: string;
  before: string;
  after: string;
}

export interface AiEditProposal {
  logId: string;
  scope: string;
  instruction: string;
  summary: string;
  diff: DocumentDiffItem[];
  applied: boolean;
  createdAt: string;
}
