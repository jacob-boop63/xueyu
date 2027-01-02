import type { QuestionOption } from "@xueyu/shared";

function clean(s: string): string {
  return s.replace(/\s+/g, " ").replace(/[|｜]/g, " ").trim();
}

/**
 * 由题目文本生成「联网搜题库」的搜索关键词：
 * - 优先用题干（题干开头通常包含考点条件与试卷出处，最适合命中题库/解析页）；
 * - 题干为空（纯图片题且未填文字草稿）时用选项文本兜底；
 * - 去掉开头题号（1. / 1、/（1）/ ① / 第3题 等），截取前 90 字，追加「答案 解析」让搜索偏向题库解析页；
 * - 完全无文字时返回 null（调用方跳过联网，仅靠视觉模型解题）。
 */
export function buildQuestionSearchQuery(q: {
  stem?: string | null;
  options?: Array<string | QuestionOption>;
  subject?: string | null;
}): string | null {
  let text = clean(String(q.stem ?? ""));
  if (!text) {
    const opts = q.options ?? [];
    text = clean(
      opts
        .map((o) => (typeof o === "string" ? o : `${o.label}. ${o.text}`))
        .filter(Boolean)
        .join(" "),
    );
  }
  if (!text) return null;
  // 去掉开头题号/序号（可能连续多级，如 "1.（1）"）
  text = text.replace(/^(第?\s*[0-9０-９一二三四五六七八九十①-⑳]+\s*[题.、．)）:：]\s*)+/u, "").trim();
  if (text.length < 4) return null;
  const clipped = text.slice(0, 90).trim();
  return `${clipped} 答案 解析`;
}
