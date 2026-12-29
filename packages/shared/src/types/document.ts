import type { BlockType } from "./enums.js";

/**
 * 在线文档（错题集文档化）模型：
 * 一份错题集可被展开成一组 DocumentBlock（标题/题干/选项/答案/解析/知识点…），
 * 供「AI 指令式调节」按作用域（整份 / 某题 / 某段落）修改。
 *
 * blockId 约定：
 * - `title`：文档标题块（整集级）
 * - `q:<questionId>:<field>`：题目字段块（field = stem | options | answer | analysis | knowledgePoints | errorReason | tags）
 * - 其余为自由块（未来支持段落级手工插入）
 */
export interface DocumentBlock {
  id: string;
  type: BlockType;
  /** 文本内容（选项用 \n 分隔；知识点/标签用 、 分隔） */
  content: string;
  /** 文档内顺序 */
  order: number;
  /** 归属题目（文档标题块为 null） */
  questionId: string | null;
  format?: Record<string, unknown>;
}

/** 文档快照（撤销/重做/版本记录用） */
export interface DocSnapshot {
  title: string;
  blocks: DocumentBlock[];
}

/** 文档调节作用域：整份 / 某题 / 某段落（块） */
export type DocScope =
  | { kind: "collection" }
  | { kind: "question"; questionId: string }
  | { kind: "block"; blockId: string };

/** 文档调节 diff 项（前后对比，供客户端渲染预览） */
export interface DocDiffItem {
  blockId: string;
  type: BlockType;
  /** 变更类型：修改 / 删除 */
  kind: "modify" | "delete";
  before: string;
  after: string;
  label: string;
}

/** AI 调节建议（未应用，需用户确认） */
export interface DocEditProposal {
  logId: string;
  scope: DocScope;
  instruction: string;
  summary: string;
  diff: DocDiffItem[];
  applied: boolean;
  /** 生成方式：llm = 真实模型；rule/mock = 本地规则或模拟 */
  mode: "real" | "mock";
  provider: string;
  warnings: string[];
  createdAt: string;
}

/** 文档版本记录（AiEditLog 投影） */
export interface DocVersionItem {
  logId: string;
  scope: DocScope | string;
  instruction: string;
  applied: boolean;
  undone: boolean;
  baseVersion: number;
  createdAt: string;
  provider: string | null;
}

/** 文档详情（GET 文档） */
export interface DocDetail extends DocSnapshot {
  collectionId: string;
  version: number;
  instructions: string[];
  /** 最近一次提案（未应用）的 logId，若存在可继续应用 */
  pendingProposalId?: string | null;
}
