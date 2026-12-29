/**
 * 题干相似度（去重/合并提示用，纯函数，共享给前后端）。
 *
 * 做法：
 * 1. 归一化：去空白/标点/全角转半角/数字英文小写 —— 只留「内容字符」
 * 2. 字符 bigram 集合的 Dice 系数 = 2|A∩B| / (|A|+|B|)
 * 3. 长度极短（<2 个 bigram）时退化为字符级 Levenshtein 相似度
 *
 * 阈值默认 0.82（用户确认）：达到即认为「疑似重复」，由用户选择合并/跳过/仍保存。
 */

/** 题干相似度阈值（用户确认 ADR-07） */
export const STEM_SIMILARITY_THRESHOLD = 0.82;

/** 归一化题干：全角→半角、小写、去标点与空白、去零宽字符 */
export function normalizeStem(input: string): string {
  return input
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)) // 全角转半角
    .replace(/[\u200B-\u200D\uFEFF]/g, "") // 零宽字符
    .toLowerCase()
    .replace(/[\s]+/g, "")
    // 只去掉「分隔性」标点，保留数学符号（= + * / 等），否则公式会被误伤
    .replace(/[.,;:!?'"`~·、，。；：！？（）()【】[\]{}<>《》〈〉—\-_|…]/g, "")
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  if (s.length === 1) {
    m.set(s, 1);
    return m;
  }
  for (let i = 0; i < s.length - 1; i += 1) {
    const g = s.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** 编辑距离相似度 1 - dist/maxLen（短文本兜底） */
function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0 || lenB === 0) return 0;
  const dp = new Array<number>(lenB + 1);
  for (let j = 0; j <= lenB; j += 1) dp[j] = j;
  for (let i = 1; i <= lenA; i += 1) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= lenB; j += 1) {
      const tmp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return 1 - dp[lenB]! / Math.max(lenA, lenB);
}

/** 计算两段题干的相似度 0~1（1 = 完全相同） */
export function stemSimilarity(a: string, b: string): number {
  const na = normalizeStem(a);
  const nb = normalizeStem(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const ga = bigrams(na);
  const gb = bigrams(nb);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const [g, c] of ga) {
    totalA += c;
    const cb = gb.get(g);
    if (cb) overlap += Math.min(c, cb);
  }
  for (const c of gb.values()) totalB += c;
  const dice = (2 * overlap) / (totalA + totalB);

  // 极短文本（1~2 个字符）bigram 不稳，用编辑距离
  if (na.length < 3 || nb.length < 3) {
    return Math.max(0, Math.min(1, levenshteinSimilarity(na, nb)));
  }
  return Math.max(0, Math.min(1, dice));
}

/** 题号数字归一化："第1题"/"(1)"/"①"/"一" → "1"；失败返回空串 */
const CIRCLED_MAP: Record<string, string> = {
  "①": "1", "②": "2", "③": "3", "④": "4", "⑤": "5", "⑥": "6", "⑦": "7", "⑧": "8", "⑨": "9", "⑩": "10",
};
const CN_MAP: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function normalizeQuestionNumber(input: string): string {
  const s = input.trim();
  if (!s) return "";
  if (CIRCLED_MAP[s]) return CIRCLED_MAP[s]!;
  const digits = s.match(/[0-9０-９]+/g);
  if (digits) {
    return digits
      .join("")
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  }
  if (CN_MAP[s] !== undefined) return String(CN_MAP[s]);
  return "";
}

/**
 * 判断两条题目是否疑似重复（服务端保存/合并时调用）。
 * 规则：
 * - 题号相同且题干相似度 >= 阈值 → 重复
 * - 题干相似度 >= 阈值（不论题号）→ 重复
 * - 题号相同但题干差异大 → 不算重复（可能是不同试卷同题号）
 */
export function findDuplicateReason(
  a: { questionNumber: string; stem: string },
  b: { questionNumber: string; stem: string },
  threshold = STEM_SIMILARITY_THRESHOLD,
): "number" | "stem" | "number_and_stem" | null {
  const sim = stemSimilarity(a.stem, b.stem);
  const na = normalizeQuestionNumber(a.questionNumber);
  const nb = normalizeQuestionNumber(b.questionNumber);
  const sameNumber = Boolean(na) && na === nb;
  const stemDup = sim >= threshold;

  if (sameNumber && stemDup) return "number_and_stem";
  if (stemDup) return "stem";
  // 题号相同且题干很短（如只识别到题号没题干）时也提示，交给用户判断
  if (sameNumber && normalizeStem(a.stem).length <= 4 && normalizeStem(b.stem).length <= 4) return "number";
  return null;
}
