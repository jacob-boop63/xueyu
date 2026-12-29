/**
 * 学屿 — 共享枚举常量
 * 与后端 Prisma enum 保持语义一致（Prisma 用大写值，这里用字面量联合类型）。
 */

export const SUBJECTS = [
  "语文",
  "数学",
  "英语",
  "物理",
  "化学",
  "生物",
  "政治",
  "历史",
  "地理",
  "其他",
] as const;
export type Subject = (typeof SUBJECTS)[number];

export const QUESTION_TYPES = [
  "single_choice",
  "multiple_choice",
  "fill_blank",
  "judge",
  "calculation",
  "short_answer",
  "other",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  single_choice: "单选题",
  multiple_choice: "多选题",
  fill_blank: "填空题",
  judge: "判断题",
  calculation: "计算题",
  short_answer: "解答题",
  other: "其他",
};

export const QUESTION_STATUSES = ["PENDING", "CONFIRMED", "NEEDS_REVIEW"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const MASTERY_STATUSES = ["UNKNOWN", "NEW", "WRONG", "MASTERED"] as const;
export type MasteryStatus = (typeof MASTERY_STATUSES)[number];

export const MASTERY_LABELS: Record<MasteryStatus, string> = {
  UNKNOWN: "未标记",
  NEW: "新错题",
  WRONG: "未掌握",
  MASTERED: "已掌握",
};

export const BLOCK_TYPES = [
  "TITLE",
  "STEM",
  "OPTIONS",
  "ANSWER",
  "ANALYSIS",
  "KNOWLEDGE_POINTS",
  "ERROR_REASON",
  "TAGS",
  "IMAGE",
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];

export const EXPORT_TEMPLATES = [
  "FULL",
  "STEM_ONLY",
  "Q_AND_ANALYSIS",
  "BY_KNOWLEDGE",
] as const;
export type ExportTemplate = (typeof EXPORT_TEMPLATES)[number];

export const EXPORT_TEMPLATE_LABELS: Record<ExportTemplate, string> = {
  FULL: "题目 + 答案 + 解析",
  STEM_ONLY: "仅题目",
  Q_AND_ANALYSIS: "题目 + 解析",
  BY_KNOWLEDGE: "按知识点分组",
};

export const EXPORT_STATUSES = ["PENDING", "PROCESSING", "SUCCEEDED", "FAILED"] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];

export const AI_MODES = ["mock", "real"] as const;
export type AiMode = (typeof AI_MODES)[number];

export const AI_TASK_TYPES = ["ANSWER_ANALYSIS", "DOC_EDIT"] as const;
export type AiTaskType = (typeof AI_TASK_TYPES)[number];

/** 文档调节作用域前缀：collection / question / block */
export type AiEditScopeKind = "collection" | "question" | "block";
