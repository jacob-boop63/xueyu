import type { NormalizedBox, OcrBlock, QuestionNumberStyle } from "../types/geometry.js";
import { unionBoxes } from "../types/geometry.js";
import type { MergedBlockRef, MergedQuestion, PageBlocksInput } from "../types/question-merge.js";
import { matchQuestionNumber, sortBlocksReadingOrder } from "./detector.js";

/**
 * 多页连排 + 多级题号（1. → (1) → ①）合并（纯函数，前后端共用）。
 *
 * 解决两个现实问题：
 * 1. 一道题常有「1. 大题 → (1)(2) 小问 → ① 更小问」的多级结构：
 *    只有最高级题号（1. / 一、/ 第1题）才开启新题；(1) ① 等子题归入当前大题并记入 subQuestions。
 * 2. 题目大概率跨页：若某页开头（在下一个顶级题号出现之前）是子题或无题号的续行块，
 *    自动并入上一页最后一道题（continued=true，pageBoxes 同时保留两页的裁剪框）。
 *
 * 层级自动适配：若整份文档只出现子级题号（例如通篇只有 (1)(2)(3) 或 ①②③），
 * 会把出现的最小编号层级提升为顶级，避免所有内容都粘成一题。
 */

type Level = 1 | 2 | 3;

interface Hit {
  number: string;
  style: QuestionNumberStyle;
  /** 原始层级：1=顶级写法，2=(1)/[1]，3=① */
  rawLevel: Level;
  /** 题号之后同一行的剩余文本 */
  textAfter: string;
}

interface Marked {
  pageIndex: number;
  block: OcrBlock;
  hit: Hit | null;
}

/** 题号写法 → 原始层级 */
function rawLevelOf(style: QuestionNumberStyle): Level {
  switch (style) {
    case "arabic_paren":
    case "arabic_bracket":
      return 2;
    case "circled":
      return 3;
    default:
      return 1;
  }
}

/** 在单个文本块开头识别题号，并给出题号后的文本 */
export function matchBlockMarker(text: string): Hit | null {
  const lines = text.split(/\r?\n/);
  const firstIdx = lines.findIndex((l) => l.trim().length > 0);
  if (firstIdx === -1) return null;
  const firstLine = lines[firstIdx]!;
  const m = matchQuestionNumber(firstLine);
  if (!m) return null;
  const trimmed = firstLine.trimStart();
  const after = [trimmed.slice(m.end), ...lines.slice(firstIdx + 1)].join(" ").trim();
  return { number: m.number, style: m.style, rawLevel: rawLevelOf(m.style), textAfter: after };
}

interface MutableQuestion {
  number: string;
  style: QuestionNumberStyle;
  level: Level;
  blocks: MergedBlockRef[];
  subQuestions: MergedQuestion["subQuestions"];
  continued: boolean;
}

/**
 * 把多页文本块按层级归组、并把跨页续接的块并入同一道题。
 *
 * @param pages 按页顺序排列的 { pageIndex, blocks }；pageIndex 会被保留到结果里
 */
export function mergeQuestionsAcrossPages(pages: PageBlocksInput[]): MergedQuestion[] {
  // 1) 每页按阅读顺序排序 + 识别块首题号
  const markedPages: Marked[][] = pages.map((p) => {
    const sorted = sortBlocksReadingOrder(p.blocks);
    return sorted.map((block) => ({ pageIndex: p.pageIndex, block, hit: matchBlockMarker(block.text) }));
  });

  // 2) 计算文档基准层级：把全局出现的最小层级当作 1（只在子题号文档里出现）
  let minRawLevel: Level = 3;
  let hasMarker = false;
  for (const page of markedPages) {
    for (const m of page) {
      if (!m.hit) continue;
      hasMarker = true;
      if (m.hit.rawLevel < minRawLevel) minRawLevel = m.hit.rawLevel;
    }
  }
  const base = hasMarker ? minRawLevel : 1;
  const effLevel = (raw: Level): Level => Math.max(1, raw - base + 1) as Level;

  // 3) 逐页归组
  const qs: MutableQuestion[] = [];
  let current: MutableQuestion | null = null;

  const createQuestion = (number: string, style: QuestionNumberStyle, level: Level): MutableQuestion => {
    const q: MutableQuestion = { number, style, level, blocks: [], subQuestions: [], continued: false };
    qs.push(q);
    return q;
  };

  const pushBlock = (q: MutableQuestion, m: Marked): void => {
    if (!m.hit) {
      q.blocks.push({
        key: `${m.pageIndex}:${m.block.id}`,
        pageIndex: m.pageIndex,
        blockId: m.block.id,
        text: m.block.text,
        bbox: m.block.bbox,
        role: "stem",
      });
      return;
    }
    const lvl = effLevel(m.hit.rawLevel);
    if (lvl === 1) {
      q.blocks.push({
        key: `${m.pageIndex}:${m.block.id}`,
        pageIndex: m.pageIndex,
        blockId: m.block.id,
        text: m.block.text,
        bbox: m.block.bbox,
        role: "stem",
      });
      return;
    }
    // 子题块
    q.blocks.push({
      key: `${m.pageIndex}:${m.block.id}`,
      pageIndex: m.pageIndex,
      blockId: m.block.id,
      text: m.block.text,
      bbox: m.block.bbox,
      role: "sub",
      subNumber: m.hit.number,
      subStyle: m.hit.style,
    });
    q.subQuestions.push({ number: m.hit.number, style: m.hit.style, text: m.hit.textAfter });
  };

  for (const items of markedPages) {
    if (items.length === 0) continue;
    // 本页第一个「顶级题号」的位置
    const firstTopIdx = items.findIndex((m) => m.hit !== null && effLevel(m.hit.rawLevel) === 1);
    const prevLast: MutableQuestion | null = qs.length > 0 ? qs[qs.length - 1]! : null;

    if (firstTopIdx === -1) {
      // 整页没有顶级题号
      if (prevLast) {
        // 整页都是上一页最后一题的续接（跨页题干/子题）
        for (const m of items) pushBlock(prevLast, m);
        prevLast.continued = true;
        current = prevLast;
      } else {
        // 首页且整页没有任何题号：兜底为一题（移动端可手动拆）
        const q = createQuestion("", "unknown", 1);
        for (const m of items) pushBlock(q, m);
        current = q;
      }
      continue;
    }

    // 本页开头到第一个顶级题号之前：若前面已有题目 → 续接上一页最后一道题
    if (firstTopIdx > 0 && prevLast) {
      for (let i = 0; i < firstTopIdx; i++) pushBlock(prevLast, items[i]!);
      prevLast.continued = true;
      current = prevLast;
    }

    // 从第一个顶级题号开始：顶级题号开新题，子题号归入当前题
    for (let i = firstTopIdx; i < items.length; i++) {
      const m = items[i]!;
      if (!m.hit) {
        // 无题号块：归属当前题（页首、且前面没有题目时属于页眉/说明，忽略）
        if (current) pushBlock(current, m);
        continue;
      }
      const lvl = effLevel(m.hit.rawLevel);
      if (lvl === 1) {
        current = createQuestion(m.hit.number, m.hit.style, 1);
        pushBlock(current, m);
      } else {
        if (!current) current = createQuestion("", m.hit.style, lvl);
        pushBlock(current, m);
      }
    }
  }

  // 4) 生成最终结构（每页裁剪框 = 该页所有块的并集）
  return qs.map((q, index) => {
    const byPage = new Map<number, NormalizedBox[]>();
    for (const b of q.blocks) {
      const arr = byPage.get(b.pageIndex);
      if (arr) arr.push(b.bbox);
      else byPage.set(b.pageIndex, [b.bbox]);
    }
    const pageBoxes = [...byPage.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([pageIndex, boxes]) => ({ pageIndex, bbox: unionBoxes(boxes) ?? { x: 0, y: 0, width: 1, height: 1 } }));
    const pagesInvolved = [...new Set(q.blocks.map((b) => b.pageIndex))].sort((a, b) => a - b);
    return {
      id: `mq_${index}_${q.number || "x"}`,
      questionNumber: q.number,
      style: q.style,
      level: q.level,
      blocks: q.blocks,
      pageBoxes,
      subQuestions: q.subQuestions,
      pages: pagesInvolved,
      continued: q.continued,
    };
  });
}
