import type { NormalizedBox, OcrBlock, QuestionNumberStyle } from "../types/geometry.js";
import { unionBoxes } from "../types/geometry.js";
import type { MergedBlockRef, MergedQuestion, PageBlocksInput } from "../types/question-merge.js";
import { matchQuestionNumber, sortBlocksReadingOrder, type QuestionNumberMatch } from "./detector.js";

/**
 * 多页连排 + 多级题号（1. → (1) → ①）合并（纯函数，前后端共用）。
 *
 * 解决两个现实问题：
 * 1. 一道题常有「1. 大题 → (1)(2) 小问 → ① 更小问」的多级结构：
 *    只有最高级题号（1. / 第1题）才开启新题；(1) ① 等子题归入当前大题并记入 subQuestions。
 * 2. 题目大概率跨页：若某页开头（在下一个顶级题号出现之前）是子题或无题号的续行块，
 *    自动并入上一页最后一道题（continued=true，pageBoxes 同时保留两页的裁剪框）。
 *
 * 层级自动适配：若整份文档只出现子级题号（例如通篇只有 (1)(2)(3) 或 ①②③），
 * 会把出现的最小编号层级提升为顶级，避免所有内容都粘成一题。
 *
 * 真实照片的 OCR 噪声处理（v0.5.0：修复「小题号/页码/图表数字被当成题号，导致一个框吞掉多道题」）：
 * - 手写答案字母前缀：OCR 常把「D 1、」「C 4、」并入题号行 → 剥离开头的 A-D 字母后再识别题号；
 * - 裸数字块（"30"、"0 3 6 9 12…"、"25 35 45 55 65" 等坐标轴刻度/手写分数）不当作题号；
 * - 页码/页脚（"试卷第2页（共30页）"）与纯数字块不进入任何题目（也不撑大题目框）；
 * - 「一、物质的变化和性质」「二、空气」「一、选择题」这类型号是章节标题，不当作题目；
 * - 跨页续接只在「下一页开头未编号内容的纵向高度 ≤ 28% 页高」时才并入上一题；
 *   如果一整大段（如漏拍一页后的半页内容）直接接在下一页开头，不会硬塞进上一题，而是单独成一题待用户处理。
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

/**
 * 页码 / 纯数字等噪声块：不参与切题、不计入任何题目框。
 * 例：「试卷第2页（共30页）」「第 3 页 共 12 页」「30」「0 3 6 9 12 15 18」「25 35 45 55 65」「0.05%」
 */
export function isNoiseBlock(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (/^试卷\s*第\s*\d+\s*页/.test(t)) return true;
  if (/^第\s*\d+\s*页\s*[（(]?\s*共\s*\d+\s*页/.test(t)) return true;
  // 纯数字/刻度/百分号/分隔符（图表坐标轴标签、手写分数、选项里的纯数字行等）
  if (/^[\d\s.,:：%％\/\\\-—~～()（）]+$/.test(t)) return true;
  return false;
}

/** 题目特征：问号、括号填空、横线、考试来源年份等 */
const QUESTION_HINT = /[?？]|（\s*）|\(\s*\)|[_＿]{2,}|[（(]\s*20\d{2}/;

/** 判断「一、xxx」后面的内容是不是章节/大题标题而不是题目 */
function isHeadingLikeAfter(m: QuestionNumberMatch, after: string, restLines: string): boolean {
  if (m.style !== "chinese") return false;
  const afterAll = `${after} ${restLines}`.trim();
  if (QUESTION_HINT.test(afterAll)) return false;
  // 去掉结尾的括号说明（如「一、选择题（本题共10小题，每小题3分）」→「选择题」）
  const core = after.replace(/[（(][^）)]*[）)]\s*$/u, "").trim();
  if (!core) return true;
  return core.length <= 16 && !/[，,。；;]/.test(core);
}

/**
 * 手写答案字母常被 OCR 并入题号行首（如「D 1、」「C 4、」「BD. 3、」）：
 * 剥掉开头 1~2 个选项字母 + 空白后，若剩下的是「数字+题号分隔符」，返回剩余部分；否则 null。
 */
export function stripLeadingAnswerLetters(text: string): string | null {
  const m = /^[A-Da-d]{1,2}\s*[、,，.．]?\s+(\d{1,3}\s*[、.．)）])/.exec(text);
  if (!m) return null;
  return text.slice(text.length - text.trimStart().length).replace(/^[A-Da-d]{1,2}\s*[、,，.．]?\s+/, "").trimStart();
}

/** 对单行文本识别「题号行首」：先直接匹配；失败时剥掉手写答案字母前缀再匹配 */
function matchMarkerOnLine(line: string): { match: QuestionNumberMatch; text: string } | null {
  let text = line.trimStart();
  let m = matchQuestionNumber(text);
  if (!m) {
    const stripped = stripLeadingAnswerLetters(text);
    if (stripped) {
      text = stripped;
      m = matchQuestionNumber(text);
    }
  }
  if (!m) return null;
  // 裸数字（"2 已知…"）：在 OCR 块行首几乎都是图表刻度 / 手写分数 / 其他数字，不当作题号
  if (m.style === "arabic") return null;
  return { match: m, text };
}

/** 在单个文本块开头识别题号，并给出题号后的文本 */
export function matchBlockMarker(text: string): Hit | null {
  const lines = text.split(/\r?\n/);
  const nonEmpty = lines
    .map((line, index) => ({ line, index }))
    .filter((x) => x.line.trim().length > 0);
  if (nonEmpty.length === 0) return null;

  let found: { match: QuestionNumberMatch; text: string; lineIdx: number } | null = null;
  for (let k = 0; k < Math.min(2, nonEmpty.length); k++) {
    const { line, index } = nonEmpty[k]!;
    if (k === 1) {
      // 只有当第一行是极短噪声（如单独的手写字母 "B"、"D" 或一个词）时才看第二行
      const first = nonEmpty[0]!.line.trim();
      if (first.length > 4 || /\d/.test(first)) break;
    }
    const hit = matchMarkerOnLine(line);
    if (hit) {
      found = { ...hit, lineIdx: index };
      break;
    }
  }
  if (!found) return null;

  const after = found.text.slice(found.match.end);
  const restLines = lines.slice(found.lineIdx + 1).map((l) => l.trim());
  if (isHeadingLikeAfter(found.match, after, restLines.join(" "))) return null;
  const textAfter = [after, ...restLines].join(" ").replace(/\s+/g, " ").trim();
  return {
    number: found.match.number,
    style: found.match.style,
    rawLevel: rawLevelOf(found.match.style),
    textAfter,
  };
}

/** 章节/大题标题块（「一、物质的变化和性质」「二、空气」「一、选择题」）：整块忽略，不归入任何题目 */
export function isSectionHeadingBlock(text: string): boolean {
  const first = text.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!first) return false;
  const text0 = first.trimStart();
  const m = matchQuestionNumber(text0);
  if (!m || m.style !== "chinese") return false;
  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim().length > 0);
  const after = text0.slice(m.end);
  const rest = lines.slice(idx + 1).map((l) => l.trim()).join(" ");
  return isHeadingLikeAfter(m, after, rest);
}

/** 跨页续接块的总纵向高度阈值：超过它就不再把下一页开头的内容硬并入上一题 */
const CONTINUE_MAX_HEIGHT = 0.28;

/**
 * 修正 OCR 偶尔给出的越界/退化框：如页面最后一行常被报成 y=1.0（高度 0.05），
 * 直接 clamp 会把高度压成 0（框消失）——这里改为把框整体上移使其刚好落在页内。
 */
function fitBox(b: NormalizedBox): NormalizedBox {
  const width = Math.min(1, Math.max(0, b.width));
  const height = Math.min(1, Math.max(0, b.height));
  const x = Math.max(0, Math.min(1 - width, b.x));
  const y = Math.max(0, Math.min(1 - height, b.y));
  return { x, y, width, height };
}

function spanHeight(items: Marked[]): number {
  if (items.length === 0) return 0;
  const box = unionBoxes(items.map((m) => m.block.bbox));
  return box ? box.height : 0;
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
  //    噪声块（页码/纯数字刻度）与章节标题块（「一、物质的变化和性质」）在进入切题前就剔除：
  //    既不开启新题，也不计入任何题目框、不撑大题目框
  const markedPages: Marked[][] = pages.map((p) => {
    const sorted = sortBlocksReadingOrder(p.blocks).filter(
      (block) => !isNoiseBlock(block.text) && !isSectionHeadingBlock(block.text),
    );
    return sorted.map((block) => {
      const safeBlock: OcrBlock = { ...block, bbox: fitBox(block.bbox) };
      return { pageIndex: p.pageIndex, block: safeBlock, hit: matchBlockMarker(safeBlock.text) };
    });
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
      if (prevLast && spanHeight(items) <= CONTINUE_MAX_HEIGHT) {
        // 只有「薄薄一段」的整页才当作上一题的跨页尾巴（例如只延续了选项或一两行）
        for (const m of items) pushBlock(prevLast, m);
        prevLast.continued = true;
        current = prevLast;
      } else {
        // 内容较多的无题号页（或首页）：单独成一题（无题号），交给用户处理，避免整页被塞进上一题
        const q = createQuestion("", "unknown", 1);
        for (const m of items) pushBlock(q, m);
        current = q;
      }
      continue;
    }

    // 本页开头到第一个顶级题号之前：
    // - 首页开头（页标题/说明）→ 忽略；
    // - 只有「薄薄一段」（总高度 ≤ 28% 页高）才续接上一页最后一道题（真正的跨页尾巴）；
    // - 一整大段（如漏拍一页后直接接续的半页内容）→ 单独成一题，不硬塞给上一题。
    if (firstTopIdx > 0) {
      const leading = items.slice(0, firstTopIdx);
      if (!prevLast) {
        // 首页开头：忽略（沿用原行为）
      } else if (spanHeight(leading) <= CONTINUE_MAX_HEIGHT) {
        for (const m of leading) pushBlock(prevLast, m);
        prevLast.continued = true;
        current = prevLast;
      } else {
        const q = createQuestion("", "unknown", 1);
        for (const m of leading) pushBlock(q, m);
        current = q;
      }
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
