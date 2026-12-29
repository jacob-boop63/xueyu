import type { DocSnapshot } from "@xueyu/shared";
import { applyBlockEdits, parseQuestionBlockId } from "./blocks.js";
import { formatQuestionNumber } from "@xueyu/shared";

/**
 * 本地规则编辑器（Mock / LLM 不可用时的确定性兜底）。
 * 只覆盖常见指令；语义由规则解析，结果可预测；**任何结果都必须用户确认后才应用**。
 *
 * 支持的指令（模糊匹配关键词）：
 * - 把解析改简洁 / 简化解析
 * - 按知识点分组（重排块：按 knowledgePoints 分组排序）
 * - 统一题号格式（统一为 "1." 阿拉伯点号）
 * - 去掉答案只保留题干（清空 ANSWER 块）
 * - 标题改成XXX（改文档标题块）
 */

export interface LocalEditResult {
  snapshot: DocSnapshot;
  summary: string;
  /** 命中的规则名；null 表示未识别（由调用方决定走 LLM 或提示） */
  rule: string | null;
}

export function runLocalInstruction(input: DocSnapshot, instruction: string, scopeBlockIds?: string[]): LocalEditResult {
  const text = instruction.trim();
  const inScope = (blockId: string) => !scopeBlockIds || scopeBlockIds.includes(blockId);

  // 1) 标题改成 / 标题改为 / 改标题
  const titleMatch = /(?:标题\s*(?:改成|改为|设为|换成)|改标题)[:：\s]*(.{1,60})/.exec(text);
  if (titleMatch) {
    const newTitle = titleMatch[1]!.trim().replace(/^["'“”]|["'“”]$/g, "");
    const next: DocSnapshot = {
      ...input,
      title: newTitle,
      blocks: input.blocks.map((b) => (b.id === "title" ? { ...b, content: newTitle } : b)),
    };
    return { snapshot: next, summary: `标题改为「${newTitle}」`, rule: "title" };
  }

  // 2) 统一题号格式
  if (/统一题号|题号格式|题号统一/.test(text)) {
    let changed = 0;
    const blocks = input.blocks.map((b) => {
      const parsed = parseQuestionBlockId(b.id);
      if (!parsed || parsed.field !== "stem" || !inScope(b.id)) return b;
      // 只处理「阿拉伯数字/第N题/圈号」题号（"二、"这类中文序数是章节标题，不改成 2.）
      const m = /^\s*(?:第\s*[0-9０-９]{1,3}\s*题|[（(]\s*[0-9０-９]{1,3}\s*[)）]|[0-9０-９]{1,3}\s*[.、．)）:：]|[①-⑳])\s*/.exec(b.content);
      const numMatch = m ? /[0-9０-９]+/.exec(m[0]) : null;
      if (!m || !numMatch) return b;
      const num = numMatch[0].replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
      const next = `${formatQuestionNumber(num, "arabic_dot")} ${b.content.slice(m[0].length)}`;
      if (next !== b.content) changed += 1;
      return next === b.content ? b : { ...b, content: next };
    });
    return { snapshot: { ...input, blocks }, summary: `统一题号格式为「1.」样式，共调整 ${changed} 处`, rule: "numbering" };
  }

  // 3) 去掉答案只保留题干
  if (/去掉答案|只保留题干|删除答案|不要答案/.test(text)) {
    let changed = 0;
    const blocks = input.blocks.map((b) => {
      if (b.type === "ANSWER" && inScope(b.id) && b.content.trim() !== "") {
        changed += 1;
        return { ...b, content: "" };
      }
      return b;
    });
    return { snapshot: { ...input, blocks }, summary: `已去掉 ${changed} 处答案`, rule: "strip_answer" };
  }

  // 4) 把解析改简洁 / 简化解析
  if (/解析.*(简洁|简短|精简|简单)|(简洁|精简).*解析/.test(text)) {
    let changed = 0;
    const blocks = input.blocks.map((b) => {
      if (b.type !== "ANALYSIS" || !inScope(b.id)) return b;
      const simplified = simplifyText(b.content);
      if (simplified !== b.content) changed += 1;
      return { ...b, content: simplified };
    });
    return { snapshot: { ...input, blocks }, summary: `解析精简为要点，共调整 ${changed} 处`, rule: "simplify_analysis" };
  }

  // 5) 按知识点分组（重排块顺序：按知识点排序题目块）
  if (/按知识点分组|按知识点|知识点分组/.test(text)) {
    const { snapshot, groups } = groupByKnowledge(input);
    return { snapshot, summary: `已按知识点分组（${groups.join("、") || "无知识点"}）`, rule: "group_by_knowledge" };
  }

  return { snapshot: input, summary: "未识别的指令（本地规则未命中）", rule: null };
}

/** 精简解析：取要点句（最多前两条 + 每句 ≤ 60 字），去掉废话从句 */
export function simplifyText(content: string): string {
  const text = content.trim();
  if (!text) return content;
  // 按句/行切分
  const parts = text
    .split(/\r?\n|[。；;！!？?]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const keep: string[] = [];
  for (const p of parts) {
    // 跳过明显的铺垫/客套句
    if (/^(综上|因此|所以|本题|这道题|首先|然后|最后|总之)/.test(p) && p.length < 6) continue;
    const cleaned = p.replace(/^(【.*?】)/, "").trim();
    if (!cleaned) continue;
    keep.push(cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned);
    if (keep.length >= 2) break;
  }
  return keep.join("；");
}

/**
 * 按知识点分组：把题目块按「第一知识点」排序重排（同一知识点连续），并返回分组名。
 * 说明：不改内容，只改块的 order 顺序（文档渲染顺序）。
 */
export function groupByKnowledge(input: DocSnapshot): { snapshot: DocSnapshot; groups: string[] } {
  // 收集每个题目的知识点（取第一个）
  const qFirstKp = new Map<string, string>();
  const qBlocks = new Map<string, typeof input.blocks>();
  for (const b of input.blocks) {
    const parsed = parseQuestionBlockId(b.id);
    if (!parsed) continue;
    if (parsed.field === "knowledgePoints") {
      const kp = b.content.split(/[、,，;；\n]/)[0]?.trim() ?? "";
      qFirstKp.set(parsed.questionId, kp || "未分类");
    }
    const arr = qBlocks.get(parsed.questionId) ?? [];
    arr.push(b);
    qBlocks.set(parsed.questionId, arr);
  }
  const titleBlock = input.blocks.find((b) => b.id === "title");
  const questionIds = [...qBlocks.keys()];
  // 稳定排序：按知识点名字典序（"未分类"放最后）
  const sorted = [...questionIds].sort((a, b) => {
    const ka = qFirstKp.get(a) ?? "未分类";
    const kb = qFirstKp.get(b) ?? "未分类";
    if (ka === "未分类" && kb !== "未分类") return 1;
    if (kb === "未分类" && ka !== "未分类") return -1;
    return ka.localeCompare(kb, "zh");
  });
  const blocks: DocSnapshot["blocks"] = [];
  let order = 0;
  if (titleBlock) blocks.push({ ...titleBlock, order: order++ });
  for (const qid of sorted) {
    for (const b of qBlocks.get(qid) ?? []) blocks.push({ ...b, order: order++ });
  }
  // 其它非题目块（如手工段）保持原顺序追加
  for (const b of input.blocks) {
    if (b.id === "title" || parseQuestionBlockId(b.id)) continue;
    blocks.push({ ...b, order: order++ });
  }
  const groups = [...new Set(sorted.map((qid) => qFirstKp.get(qid) ?? "未分类"))];
  return { snapshot: { ...input, blocks }, groups };
}

void applyBlockEdits;
