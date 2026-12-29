import type { MasteryStatus, QuestionStatus, QuestionType } from "./enums.js";
import type { NormalizedBox } from "./geometry.js";

/** 选择题选项：支持 "A. xxx" 形式的 string 或结构化对象 */
export type QuestionOption = string | { label: string; text: string };

/** 题目核心字段（保存/编辑/同步共用） */
export interface QuestionInput {
  questionNumber: string;
  stem: string;
  options: QuestionOption[];
  subject?: string;
  questionType?: QuestionType;
  answer?: string;
  analysis?: string;
  knowledgePoints: string[];
  errorReason?: string;
  tags: string[];
  rawOcrText?: string;
  /** 原图裁剪区域（归一化坐标） */
  cropBox?: NormalizedBox;
  /** 原图文件 id（→ FileAsset），可选保留 */
  sourceImageId?: string;
  masteryStatus?: MasteryStatus;
  status?: QuestionStatus;
}

/** 已持久化题目 */
export interface Question extends QuestionInput {
  id: string;
  collectionId: string;
  userId: string;
  /** 答案解析是否来自 AI 生成 */
  aiGenerated?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 保存时返回的重复提示项 */
export interface DuplicateHint {
  questionId: string;
  questionNumber?: string;
  stemPreview: string;
  /** 相似度 0~1（1 = 完全相同） */
  similarity: number;
  reason: "number" | "stem" | "number_and_stem";
}
