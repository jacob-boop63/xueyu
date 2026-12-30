import type { DetectedQuestion, NormalizedBox, OcrBlock, QuestionNumberStyle } from "../types/geometry.js";
import { unionBoxes } from "../types/geometry.js";

/**
 * 题号检测算法（纯函数，可单测，前后端共用）。
 *
 * 设计原则：
 * 1. 不写死单一格式：按「① 中文序数 → 第N题 → (N) → N. / N、 → N → 罗马数字」顺序匹配，
 *    优先匹配信息量更大的写法，避免 "2" 被当作年份的一部分。
 * 2. 只在「文本块开头」或「换行后开头」识别题号 —— 题干正文中间的 "3." 不应切断题目。
 * 3. 结合布局：块顶部题号开启一道新题，后续块归属到该题，直到下一个题号块。
 *    没有坐标信息的纯文本输入（如粘贴文本）退化为「每行一个题号起点」。
 * 4. 返回候选裁剪框（归一化坐标）与题号，移动端必须在「框选校正页」人工确认/调整，
 *    算法只做候选，不直接落库。
 */

/** 题号匹配结果 */
export interface QuestionNumberMatch {
  /** 规范化的题号，如 "1"、"12"、"①"、"一"、"第1题" */
  number: string;
  /** 写法风格 */
  style: QuestionNumberStyle;
  /** 匹配在行内的结束位置（用于剥离题号后的题干文本） */
  end: number;
  /** 原始匹配文本 */
  raw: string;
}

/**
 * 题号正则表（按优先级排序）。
 * 注意：
 * - 阿拉伯数字后必须跟分隔符（.、．、。、,、：、:）或右括号/顿号，单独数字需在行首且后接空白才认。
 * - 排除常见误判："1.5"（小数）、"2024."（年份后接句点）需要额外 guard。
 */
const NUMBER_PATTERNS: Array<{
  style: QuestionNumberStyle;
  regex: RegExp;
  /** 从 match 中取规范题号 */
  normalize: (m: RegExpMatchArray) => string;
}> = [
  // ① ② ③ … ⑳  以及括号圈号 ⑴⑵
  {
    style: "circled",
    regex: /^([①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽])/u,
    normalize: (m) => m[1] ?? "",
  },
  // 第1题 / 第 1 题 / 第1小题
  {
    style: "di",
    regex: /^第\s*([0-9０-９一二三四五六七八九十百零〇]+)\s*(?:小?题|题)?/u,
    normalize: (m) => `第${(m[1] ?? "").trim()}题`,
  },
  // (1) / （1） / (1、)  —— 1~999
  {
    style: "arabic_paren",
    regex: /^[（(]\s*([0-9０-９]{1,3})\s*[)）][、.．]?/u,
    normalize: (m) => (m[1] ?? "").trim(),
  },
  // [1] / 【1】
  {
    style: "arabic_bracket",
    regex: /^[\[【]\s*([0-9０-９]{1,3})\s*[\]】]/u,
    normalize: (m) => (m[1] ?? "").trim(),
  },
  // 一、二、三、  /  （一） / (一)
  {
    style: "chinese",
    regex: /^([一二三四五六七八九十]{1,3})\s*[、.．]/u,
    normalize: (m) => m[1] ?? "",
  },
  // 1. / 1、 / 1． / 1:  / 1）  —— 后接非数字（避免 1.5）
  {
    style: "arabic_dot",
    regex: /^([0-9０-９]{1,3})\s*(?:[.．、:：]|[)）])(?![0-9０-９])/u,
    normalize: (m) => (m[1] ?? "").trim(),
  },
  // 罗马数字 I. II. III.
  {
    style: "unknown",
    regex: /^(?=[IVX]{1,5}\s*[.、])([IVX]{1,5})\s*[.、]/u,
    normalize: (m) => m[1] ?? "",
  },
  // 单独阿拉伯数字在行首：仅当后面是空白/换行/结尾 才认（"2  x=3"）
  {
    style: "arabic",
    regex: /^([0-9０-９]{1,3})(?=\s|$)/u,
    normalize: (m) => (m[1] ?? "").trim(),
  },
];

/**
 * 在单行开头匹配题号。
 * 返回 null 表示该行不是题号起点（可能是题干/选项 "A." / 选项 "(A)"）。
 */
export function matchQuestionNumber(line: string): QuestionNumberMatch | null {
  const text = line.trimStart();
  if (!text) return null;

  // 先排除选项标记：A. / (A) / A、 / A) —— 选项不是题号
  if (/^(?:[（(]\s*)?[A-Da-d]\s*[.)、）:：]/.test(text)) return null;

  for (const p of NUMBER_PATTERNS) {
    const m = p.regex.exec(text);
    if (!m) continue;

    // 对 "1." 这类，排除年份/编号误判：如 "2024. 北京卷"、"3.14" 已由 lookahead 排除
    if (p.style === "arabic_dot") {
      const num = Number((m[1] ?? "").replace(/[０-９]/g, (c) =>
        String.fromCharCode(c.charCodeAt(0) - 0xfee0),
      ));
      // 4 位年份且后面像日期/试卷名，不当作题号
      if (num >= 1900 && num <= 2100) continue;
    }

    return { number: p.normalize(m), style: p.style, end: text.indexOf(m[0]) + m[0].length, raw: m[0] };
  }
  return null;
}

/** 行内是否包含题号（用于没有坐标时的保守切分） */
export function findQuestionNumberInLine(line: string): Array<{ match: QuestionNumberMatch; index: number }> {
  // 无坐标输入：仅在行首匹配，避免把正文中的 "3." 当题号
  const m = matchQuestionNumber(line);
  if (!m) return [];
  const idx = line.length - line.trimStart().length;
  return [{ match: m, index: idx }];
}

/** 计算一组文本块的并集外接框 */
function blocksBbox(blocks: OcrBlock[]): NormalizedBox | null {
  return unionBoxes(blocks.map((b) => b.bbox));
}

/**
 * 把文本块按阅读顺序排序（先上后下，同一行内先左后右）。
 * 容忍 OCR Provider 返回乱序。
 */
export function sortBlocksReadingOrder(blocks: OcrBlock[]): OcrBlock[] {
  return [...blocks].sort((a, b) => {
    const dy = a.bbox.y - b.bbox.y;
    // 纵向差超过「较矮那块」的半个行高视为不同行。
    // 用 min 而不是 max：OCR 常把插图/多行内容返回成很高的块（如高 0.19 的「图2」），
    // 若用 max 会把它和后面单行题干误判成同一行（按 x 排到题干之后），导致归属错题、把上一题的图框进下一题。
    const lineTolerance = Math.min(a.bbox.height, b.bbox.height) * 0.5;
    if (Math.abs(dy) > lineTolerance) return dy;
    return a.bbox.x - b.bbox.x;
  });
}

/**
 * 从 OCR 文本块中检测题目边界。
 *
 * @param blocks 带坐标的文本块
 * @returns 候选题目数组（按阅读顺序）；每题包含题号、写法风格与候选裁剪框
 */
export function detectQuestionsFromBlocks(blocks: OcrBlock[]): DetectedQuestion[] {
  if (blocks.length === 0) return [];
  const sorted = sortBlocksReadingOrder(blocks);

  type Group = { number: string; style: QuestionNumberStyle; members: OcrBlock[] };
  const groups: Group[] = [];
  let current: Group | null = null;

  for (const block of sorted) {
    const firstLine = block.text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
    const hit = matchQuestionNumber(firstLine);

    if (hit) {
      // 新题号出现：开启新题目
      current = { number: hit.number, style: hit.style, members: [block] };
      groups.push(current);
    } else if (current) {
      // 属于上一题（题干续行/选项/公式块）
      current.members.push(block);
    } else {
      // 题号之前的页眉/说明文字：忽略，不归入任何题目
      // （若需要可返回 "前言块"，MVP 不强行当成一题）
    }
  }

  const results: DetectedQuestion[] = [];
  groups.forEach((g, index) => {
    const bbox = blocksBbox(g.members);
    if (!bbox) return;
    results.push({
      id: `q_${index}_${g.number}`,
      questionNumber: g.number,
      style: g.style,
      bbox,
      // 置信度启发式：题号块有置信度则沿用；否则 0.9（结构清晰）
      confidence: Math.min(1, Math.max(0, (g.members[0]?.confidence ?? 0.9))),
      blockIds: g.members.map((b) => b.id),
    });
  });

  // 兜底：如果整页一个题号都没有，但确实有内容，则返回「整页作为一个候选」，
  // 让用户在框选校正页手动拆题，而不是空白页。
  if (results.length === 0 && sorted.length > 0) {
    const bbox = blocksBbox(sorted);
    if (bbox) {
      results.push({
        id: "q_0_full",
        questionNumber: "",
        style: "unknown",
        bbox,
        confidence: 0.3,
        blockIds: sorted.map((b) => b.id),
      });
    }
  }

  return results;
}

/**
 * 纯文本模式（无坐标）：按行切分并识别行首题号。
 * 用于粘贴文本导入或 Provider 只返回 rawText 时的降级路径。
 */
export function detectQuestionsFromText(text: string): DetectedQuestion[] {
  const lines = text.split(/\r?\n/);
  type Group = { number: string; style: QuestionNumberStyle; lines: string[] };
  const groups: Group[] = [];
  let current: Group | null = null;

  for (const line of lines) {
    const hit = matchQuestionNumber(line);
    if (hit) {
      current = { number: hit.number, style: hit.style, lines: [line] };
      groups.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }

  return groups.map((g, index) => ({
    id: `q_${index}_${g.number}`,
    questionNumber: g.number,
    style: g.style,
    // 纯文本无坐标：给一个占位整页框，移动端必须人工校正
    bbox: { x: 0, y: 0, width: 1, height: 1 },
    confidence: 0.5,
    blockIds: [],
  }));
}

/** 统一题号格式（供「统一题号格式」指令/导出使用） */
export function formatQuestionNumber(number: string, style: QuestionNumberStyle): string {
  const cn = toChineseNumber(number);
  switch (style) {
    case "arabic_dot":
      return `${number}.`;
    case "arabic":
      return number;
    case "arabic_paren":
      return `(${number})`;
    case "arabic_bracket":
      return `[${number}]`;
    case "circled":
      return toCircledCN(number) ?? `(${number})`;
    case "chinese":
      return `${cn}、`;
    case "chinese_paren":
      return `（${cn}）`;
    case "di":
      return `第${cn}题`;
    default:
      return number;
  }
}

/** 阿拉伯数字 → 中文序数（1~99 够用） */
function toChineseNumber(num: string): string {
  const n = Number(num);
  if (!Number.isFinite(n) || n <= 0 || n > 99) return num;
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (n < 10) return digits[n] ?? num;
  if (n === 10) return "十";
  if (n < 20) return `十${digits[n % 10] ?? ""}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${digits[tens] ?? ""}十${ones ? digits[ones] ?? "" : ""}`;
}

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
function toCircledCN(num: string): string | null {
  const n = Number(num);
  if (!Number.isInteger(n) || n < 1 || n > 20) return null;
  return CIRCLED[n - 1] ?? null;
}
