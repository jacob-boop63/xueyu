import type { BlockType, DocumentBlock, DocSnapshot } from "@xueyu/shared";
import type { QuestionRecord } from "../collections/service.js";
import { formatQuestionNumber } from "@xueyu/shared";

/**
 * 文档块组装与还原（纯函数，可单测）：
 * - 由集合标题 + 题目列表 → DocumentBlock[]（错题集文档化）
 * - 由 DocumentBlock[] → QuestionRecord 补丁（应用调节后写回题目）
 */

export const QUESTION_FIELDS = ["stem", "options", "answer", "analysis", "knowledgePoints", "errorReason", "tags"] as const;
export type QuestionField = (typeof QUESTION_FIELDS)[number];

const FIELD_TO_TYPE: Record<QuestionField, BlockType> = {
  stem: "STEM",
  options: "OPTIONS",
  answer: "ANSWER",
  analysis: "ANALYSIS",
  knowledgePoints: "KNOWLEDGE_POINTS",
  errorReason: "ERROR_REASON",
  tags: "TAGS",
};

const TYPE_TO_FIELD: Partial<Record<BlockType, QuestionField>> = {
  STEM: "stem",
  OPTIONS: "options",
  ANSWER: "answer",
  ANALYSIS: "analysis",
  KNOWLEDGE_POINTS: "knowledgePoints",
  ERROR_REASON: "errorReason",
  TAGS: "tags",
};

export function fieldBlockId(questionId: string, field: QuestionField): string {
  return `q:${questionId}:${field}`;
}

export function parseQuestionBlockId(blockId: string): { questionId: string; field: QuestionField } | null {
  const m = /^q:([^:]+):([a-zA-Z]+)$/.exec(blockId);
  if (!m) return null;
  const field = m[2] as QuestionField;
  if (!QUESTION_FIELDS.includes(field)) return null;
  return { questionId: m[1]!, field };
}

/** 文本化一个题目字段（文档块 content 的统一表示） */
export function stringifyField(q: QuestionRecord, field: QuestionField): string {
  switch (field) {
    case "stem":
      return q.stem ?? "";
    case "options":
      return q.options.map((o) => (typeof o === "string" ? o : `${o.label}. ${o.text}`)).join("\n");
    case "answer":
      return q.answer ?? "";
    case "analysis":
      return q.analysis ?? "";
    case "knowledgePoints":
      return q.knowledgePoints.join("、");
    case "errorReason":
      return q.errorReason ?? "";
    case "tags":
      return q.tags.join("、");
  }
}

/** 文档块 content → 题目字段值（解析回结构化） */
export function parseFieldValue(field: QuestionField, content: string): {
  questionType?: string | null; tags?: string[]; knowledgePoints?: string[]; options?: Array<{ label: string; text: string }>;
  stem?: string; answer?: string; analysis?: string; errorReason?: string;
} {
  const text = content.trim();
  switch (field) {
    case "stem":
      return { stem: text };
    case "answer":
      return { answer: text };
    case "analysis":
      return { analysis: text };
    case "errorReason":
      return { errorReason: text };
    case "knowledgePoints":
      return { knowledgePoints: splitList(text) };
    case "tags":
      return { tags: splitList(text) };
    case "options": {
      const options = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l, i) => {
          const m = /^([A-Za-z])[.、．:：)]\s*(.*)$/.exec(l);
          return m ? { label: m[1]!.toUpperCase(), text: m[2]!.trim() } : { label: String.fromCharCode(65 + i), text: l };
        });
      return { options };
    }
  }
}

function splitList(text: string): string[] {
  return text
    .split(/[、,，;；\n]/)
    .map((s) => s.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean);
}

/** 文档块顺序号分配器 */
function makeOrder() {
  let n = 0;
  return () => n++;
}

/**
 * 由集合与题目生成整份文档块（含文档标题块 + 每题 7 个字段块）。
 * 空字段也保留块（content 为空），便于「AI 填入」类指令对所有块统一处理。
 */
export function buildDocumentBlocks(title: string, questions: QuestionRecord[]): DocumentBlock[] {
  const next = makeOrder();
  const blocks: DocumentBlock[] = [];
  blocks.push({ id: "title", type: "TITLE", content: title, order: next(), questionId: null });
  for (const q of questions) {
    for (const field of QUESTION_FIELDS) {
      blocks.push({
        id: fieldBlockId(q.id, field),
        type: FIELD_TO_TYPE[field],
        content: stringifyField(q, field),
        order: next(),
        questionId: q.id,
      });
    }
  }
  return blocks;
}

/** 文档块 → 题目字段补丁（按 questionId 分组） */
export function blocksToQuestionPatches(blocks: DocumentBlock[]): Map<string, Record<string, unknown>> {
  const patches = new Map<string, Record<string, unknown>>();
  for (const b of blocks) {
    const parsed = parseQuestionBlockId(b.id);
    if (!parsed) continue;
    const patch = patches.get(parsed.questionId) ?? {};
    Object.assign(patch, parseFieldValue(parsed.field, b.content));
    patches.set(parsed.questionId, patch);
  }
  return patches;
}

/** 应用一组块变更（diff 的 after）到快照（生成新快照，不修改原对象） */
export function applyBlockEdits(snapshot: DocSnapshot, edits: Array<{ blockId: string; content: string }>): DocSnapshot {
  const map = new Map(edits.map((e) => [e.blockId, e.content]));
  return {
    title: snapshot.title,
    blocks: snapshot.blocks.map((b) => (map.has(b.id) ? { ...b, content: map.get(b.id)! } : b)),
  };
}

/** 计算两个快照之间的块级 diff（只报告有变化的块） */
export function diffSnapshots(
  before: DocSnapshot,
  after: DocSnapshot,
): Array<{ blockId: string; type: BlockType; kind: "modify" | "delete"; before: string; after: string; label: string }> {
  const out: Array<{ blockId: string; type: BlockType; kind: "modify" | "delete"; before: string; after: string; label: string }> = [];
  const beforeMap = new Map(before.blocks.map((b) => [b.id, b]));
  for (const b of after.blocks) {
    const old = beforeMap.get(b.id);
    if (!old) continue;
    if (old.content !== b.content) {
      out.push({ blockId: b.id, type: b.type, kind: "modify", before: old.content, after: b.content, label: labelOf(b.type) });
    }
  }
  return out;
}

export function labelOf(type: BlockType): string {
  switch (type) {
    case "TITLE":
      return "标题";
    case "STEM":
      return "题干";
    case "OPTIONS":
      return "选项";
    case "ANSWER":
      return "答案";
    case "ANALYSIS":
      return "解析";
    case "KNOWLEDGE_POINTS":
      return "知识点";
    case "ERROR_REASON":
      return "错因";
    case "TAGS":
      return "标签";
    case "IMAGE":
      return "图片";
  }
}

/** 按题号统一格式（「统一题号格式」指令）：把题目标题块/题号字段标准化 */
export function normalizeQuestionNumbers(
  snapshot: DocSnapshot,
  style: Parameters<typeof formatQuestionNumber>[1] = "arabic_dot",
): { snapshot: DocSnapshot; edits: Array<{ blockId: string; content: string }> } {
  const edits: Array<{ blockId: string; content: string }> = [];
  for (const b of snapshot.blocks) {
    const parsed = parseQuestionBlockId(b.id);
    if (!parsed || parsed.field !== "stem") continue;
    // 题干首行的题号前缀（如 "1. "、"一、"、"第2题"）
    const m = /^\s*(?:第?\s*[0-9０-９一二三四五六七八九十①-⑳]{1,3}\s*(?:题)?\s*[.、．)）:：]?)\s*/.exec(b.content);
    if (!m) continue;
    const raw = m[0];
    const numMatch = /[0-9０-９]+/.exec(raw);
    if (!numMatch) continue;
    const num = numMatch[0].replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    const formatted = formatQuestionNumber(num, style);
    const rest = b.content.slice(raw.length);
    const next = `${formatted} ${rest}`;
    if (next !== b.content) edits.push({ blockId: b.id, content: next });
  }
  return { snapshot: applyBlockEdits(snapshot, edits), edits };
}
