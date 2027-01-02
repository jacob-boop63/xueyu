import type { AnswerAnalysis } from "@xueyu/shared";

/**
 * 答案解析任务的 Prompt（固定模板，前后端不共享——属于后端实现细节）。
 * 只要求结构化 JSON，并要求模型在解析失败时也不输出多余解释；
 * 明确「不要编造题目中不存在的信息」以降低幻觉。
 */

export const ANSWER_ANALYSIS_JSON_SHAPE = `{
  "answer": "最终答案（选择题给选项字母+内容；解答题给结论）",
  "analysis": "详细解析（分点，适合学生理解）",
  "knowledgePoints": ["知识点1", "知识点2"],
  "errorReason": "常见易错点（可选，没有就给空字符串）",
  "solutionSteps": ["步骤1", "步骤2", "步骤3"]
}`;

export function buildAnswerSystemPrompt(subjectHint?: string, opts: { webSearch?: boolean } = {}): string {
  return [
    `你是一名耐心细致的中小学/高中学科老师，负责为「错题集」中的题目写出参考答案与解析。`,
    `必须只输出一个合法 JSON 对象，不要输出 markdown 代码块或任何解释文字。`,
    `JSON 结构：${ANSWER_ANALYSIS_JSON_SHAPE}`,
    `要求：`,
    `- 如果题目信息不足以确定答案，在 answer 中写「无法确定」并在 analysis 中说明缺少什么。`,
    `- 不要编造题目没有给出的条件；数学公式用纯文本表示（如 x^2、√、≤）。`,
    `- analysis 用中文，条理清晰，尽量给出思路转折点。`,
    `- knowledgePoints 1~4 个，简洁（如「二次函数最值」「配方法」）。`,
    `- solutionSteps 每步一句话，按顺序。`,
    opts.webSearch
      ? `- 若用户消息提供了【联网搜题参考】，请先核对参考网页是否与本题是同一道题（题干、选项、图形/数值一致）：一致时优先采用其标准答案与解析思路，但必须独立复核；若只是相似题、题干或选项不一致、或来源明显不可靠，必须忽略，以题目本身为准，严禁照抄无关内容。`
      : "",
    opts.webSearch ? `- 不要编造参考来源或链接，也不要在解析中大段复制参考摘要原文。` : "",
    subjectHint ? `- 科目参考：${subjectHint}。` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface WebSearchRef {
  title: string;
  url: string;
  snippet: string;
  siteName?: string | null;
}

export function buildAnswerUserPrompt(input: {
  questionNumber: string;
  stem: string;
  options: string[];
  subject?: string | null;
  questionType?: string | null;
  errorReason?: string | null;
  rawOcrText?: string | null;
  /** 是否随请求附带了题目图片（扫描增强图按题目框裁剪的题面） */
  hasImage?: boolean;
  /** 联网搜题参考结果（可能为空） */
  webSearch?: { provider?: string; query: string; results: WebSearchRef[] };
}): string {
  const lines: string[] = [];
  lines.push("请为下面这道错题生成参考答案与解析：");
  lines.push(`【题号】${input.questionNumber || "未编号"}`);
  if (input.stem) {
    lines.push(`【题干】${input.stem}`);
  } else if (input.hasImage) {
    lines.push("【题干】见附图（未提供文字题干，请直接阅读图片中的题目）");
  } else {
    lines.push("【题干】（无）");
  }
  if (input.options.length > 0) lines.push(`【选项】${input.options.join("；")}`);
  if (input.subject) lines.push(`【科目】${input.subject}`);
  if (input.questionType) lines.push(`【题型】${input.questionType}`);
  if (input.errorReason) lines.push(`【学生错因记录】${input.errorReason}`);
  if (input.hasImage) {
    lines.push("【题目图片】见附图（扫描后的原题裁剪图，可能包含图形、图表、公式等材料；若文字题干与图片不一致，以图片为准）");
  }
  const refs = input.webSearch?.results ?? [];
  if (input.webSearch && refs.length > 0) {
    lines.push("");
    lines.push(
      `【联网搜题参考】用搜索词「${input.webSearch.query}」搜到前 ${Math.min(refs.length, 5)} 条网页结果${input.webSearch.provider ? `（来自 ${input.webSearch.provider} 搜索）` : ""}。` +
        `这些结果仅作参考，可能有错、不完整或只是相似题：请先核对题干与选项是否与本题一致，一致时参考其标准答案与解析并独立复核；不一致请直接忽略，严禁照抄无关内容。`,
    );
    refs.slice(0, 5).forEach((r, i) => {
      const site = r.siteName ? `（${r.siteName}）` : "";
      const snippet = r.snippet.replace(/\s+/g, " ").trim().slice(0, 260);
      lines.push(`${i + 1}. ${r.title.slice(0, 80)}${site}${snippet ? `\n   摘要：${snippet}` : ""}`);
    });
  }
  return lines.join("\n");
}

/** 解析并最小清洗模型 JSON（Zod 校验在外层） */
export function extractJsonObject(text: string): unknown {
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

/** Mock 答案解析（带显式「模拟结果」标记，绝不冒充真实） */
export function buildMockAnswerAnalysis(input: {
  questionNumber: string;
  stem: string;
  options: string[];
  subject?: string | null;
}): AnswerAnalysis {
  const stemShort = (input.stem || "（题干为空）").slice(0, 40);
  return {
    answer: "【模拟结果】无法确定（当前未配置真实 AI 模型，此答案为演示数据）",
    analysis: `【模拟结果】这是一道${input.subject ? `「${input.subject}」` : ""}题：${stemShort}……\n当前 AI_PROVIDER 为 mock，未调用真实大模型，因此解析内容仅用于走通流程。配置真实 API Key 后会替换为真实解析。`,
    knowledgePoints: ["模拟知识点"],
    errorReason: "",
    solutionSteps: [
      "【模拟结果】第一步：读题并提取已知条件",
      "第二步：选择对应知识点的方法",
      "第三步：计算并检验答案",
    ],
  };
}
