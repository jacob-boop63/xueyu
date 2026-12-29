import type { MasteryStatus, QuestionStatus, QuestionType, Subject, ExportTemplate } from "./enums.js";
import type { NormalizedBox } from "./geometry.js";
import type { QuestionOption } from "./question.js";

/** 统一响应包裹 */
export interface ApiOk<T> {
  data: T;
}

/** 统一错误格式（后端 errorHandler 产出，前端 api client 统一解析） */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export interface HealthResponse {
  status: "ok" | "degraded";
  service: string;
  version: string;
  uptimeSec: number;
  timestamp: string;
  checks: {
    database: "ok" | "down" | "skipped";
    storage: "ok" | "down" | "skipped";
  };
}

// ---------- 认证 ----------
export interface AuthUser {
  id: string;
  email: string | null;
  phone: string | null;
  displayName: string;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

// ---------- 文件 ----------
export interface FileAssetDTO {
  id: string;
  key: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  createdAt: string;
}

export interface PresignRequest {
  mimeType: string;
  size: number;
  ownerType?: "QUESTION" | "EXPORT";
}

export interface PresignResponse {
  fileId: string;
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresIn: number;
}

// ---------- 错题集 / 题目 ----------
export interface CollectionSummary {
  id: string;
  title: string;
  subject: string | null;
  questionCount: number;
  updatedAt: string;
}

export interface CreateCollectionInput {
  title: string;
  subject?: string | null;
}

export interface SaveQuestionInput {
  collectionId: string;
  questionNumber: string;
  stem: string;
  options: QuestionOption[];
  subject?: string | null;
  questionType?: QuestionType | null;
  answer?: string | null;
  analysis?: string | null;
  knowledgePoints: string[];
  errorReason?: string | null;
  tags: string[];
  rawOcrText?: string | null;
  cropBox?: NormalizedBox | null;
  sourceImageId?: string | null;
  masteryStatus?: MasteryStatus | null;
  status?: QuestionStatus | null;
  /** 去重交互：true = 用户已明确选择「仍保存」 */
  force?: boolean;
}

export interface UpdateQuestionInput {
  questionNumber?: string;
  stem?: string;
  options?: QuestionOption[];
  subject?: string | null;
  questionType?: QuestionType | null;
  answer?: string | null;
  analysis?: string | null;
  knowledgePoints?: string[];
  errorReason?: string | null;
  tags?: string[];
  status?: QuestionStatus;
  masteryStatus?: MasteryStatus;
}

// ---------- 导出 ----------
export interface ExportRequestInput {
  template: ExportTemplate;
  options: {
    includeAnswer?: boolean;
    includeAnalysis?: boolean;
    includeOriginalImage?: boolean;
    includeKnowledgePoints?: boolean;
    includeErrorReason?: boolean;
    includeTags?: boolean;
  };
}

export interface ExportJobDTO {
  id: string;
  collectionId: string;
  template: ExportTemplate;
  status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED";
  errorMessage: string | null;
  downloadUrl: string | null;
  createdAt: string;
  completedAt: string | null;
}
