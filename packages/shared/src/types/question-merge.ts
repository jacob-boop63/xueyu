import type { AiMode } from "./enums.js";
import type { NormalizedBox, OcrBlock, QuestionNumberStyle } from "./geometry.js";

/**
 * 多页连排 / 多级题号（1. → (1) → ①）合并相关的类型（前后端共用）。
 */

/** 合并后题目引用的一个文本块（pageIndex 为该块所在页，按页顺序从 0 开始） */
export interface MergedBlockRef {
  /** 全局唯一键 `${pageIndex}:${blockId}`，移动端 rawBlocks 映射用这个键 */
  key: string;
  pageIndex: number;
  blockId: string;
  text: string;
  bbox: NormalizedBox;
  /** stem = 题干/大题正文；sub = 子题（(1)/① 开头） */
  role: "stem" | "sub";
  /** 子题题号（role=sub 时） */
  subNumber?: string;
  subStyle?: QuestionNumberStyle;
}

/** 合并后的「一道题」：可能包含多级子题，也可能横跨多页 */
export interface MergedQuestion {
  id: string;
  /** 大题号（如 "1"、"一"）；整页/整段无题号兜底时为空字符串 */
  questionNumber: string;
  style: QuestionNumberStyle;
  /** 层级：1=大题（1./一、/第N题…），2=(1)，3=①；整份文档只有子级题号时会自动提升到 1 */
  level: 1 | 2 | 3;
  blocks: MergedBlockRef[];
  /** 每页的裁剪框（归一化，相对该页图片）；跨页题有多条 */
  pageBoxes: Array<{ pageIndex: number; bbox: NormalizedBox }>;
  /** 子题摘要（题号 + 题号后的文本） */
  subQuestions: Array<{ number: string; style: QuestionNumberStyle; text: string }>;
  /** 涉及到的页码（去重升序） */
  pages: number[];
  /** 是否发生了跨页续接（题干/子题从前一页延续到本页） */
  continued: boolean;
}

/** 单页的 OCR 文本块输入（pageIndex 为调用方给定的页序） */
export interface PageBlocksInput {
  pageIndex: number;
  blocks: OcrBlock[];
}

/** POST /api/v1/ocr/recognize-pages 请求体：多页连排识别 */
export interface RecognizePagesRequest {
  /** 按页顺序传入的图片 fileId（建议传经过扫描增强的图片） */
  pages: Array<{ fileId: string }>;
  language?: string;
  provider?: string;
}

/** 单页识别结果 */
export interface RecognizedPageResult {
  fileId: string;
  blocks: OcrBlock[];
  rawText: string;
  mode: AiMode;
  provider: string;
  durationMs: number;
  warnings: string[];
}

/** POST /api/v1/ocr/recognize-pages 响应 */
export interface RecognizePagesResponse {
  /** 全部页均为 mock 时为 mock，否则 real（各页自己的 mode 见 pages[]） */
  mode: AiMode;
  provider: string;
  pages: RecognizedPageResult[];
  /** 已按 1→(1)→① 层级 + 跨页续接合并好的题目 */
  merged: MergedQuestion[];
}
