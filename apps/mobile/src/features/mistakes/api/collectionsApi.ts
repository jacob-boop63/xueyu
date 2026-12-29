import type {
  CollectionSummary,
  DuplicateHint,
  ExportRequestInput,
  Question,
  QuestionOption,
  QuestionType,
  MasteryStatus,
  NormalizedBox,
} from "@xueyu/shared";
import { apiRequest, ApiError } from "../../../shared/api/client.js";

/** 集合 + 题目（后端返回扁平结构） */
export interface CollectionDetail extends CollectionSummary {
  version: number;
  questions: Question[];
}

/** 新建错题集 */
export function createCollectionApi(input: { title: string; subject?: string | null }): Promise<CollectionSummary> {
  return apiRequest<CollectionSummary>("/api/v1/collections", { method: "POST", body: input });
}

export function listCollectionsApi(): Promise<Array<CollectionSummary & { questionCount: number }>> {
  return apiRequest("/api/v1/collections");
}

export function getCollectionApi(id: string): Promise<CollectionDetail> {
  return apiRequest<CollectionDetail>(`/api/v1/collections/${id}`);
}

export function deleteCollectionApi(id: string): Promise<void> {
  return apiRequest<void>(`/api/v1/collections/${id}`, { method: "DELETE" });
}

export interface SaveQuestionPayload {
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
  status?: "PENDING" | "CONFIRMED" | "NEEDS_REVIEW" | null;
  force?: boolean;
}

export type SaveQuestionResult =
  | { saved: true; question: Question; duplicates: DuplicateHint[] }
  | { saved: false; duplicates: DuplicateHint[] };

/**
 * 保存题目到错题集。
 * 后端命中重复且未 force 时返回 409 DUPLICATE_QUESTION，这里转换为 { saved:false, duplicates }
 * 让界面弹「合并/跳过/仍保存」，而不是抛错打断流程。
 */
export async function saveQuestionApi(collectionId: string, payload: SaveQuestionPayload): Promise<SaveQuestionResult> {
  try {
    const data = await apiRequest<{ question: Question; duplicates: DuplicateHint[] }>(
      `/api/v1/collections/${collectionId}/questions`,
      { method: "POST", body: payload },
    );
    return { saved: true, question: data.question, duplicates: data.duplicates ?? [] };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && e.code === "DUPLICATE_QUESTION") {
      const details = e.details as { duplicates?: DuplicateHint[] } | undefined;
      return { saved: false, duplicates: details?.duplicates ?? [] };
    }
    throw e;
  }
}

export function getQuestionApi(id: string): Promise<Question> {
  return apiRequest<Question>(`/api/v1/questions/${id}`);
}

export function updateQuestionApi(id: string, patch: Record<string, unknown>): Promise<Question> {
  return apiRequest<Question>(`/api/v1/questions/${id}`, { method: "PATCH", body: patch });
}

export function deleteQuestionApi(id: string): Promise<void> {
  return apiRequest<void>(`/api/v1/questions/${id}`, { method: "DELETE" });
}

export function mergeQuestionApi(targetId: string, sourceQuestionId: string): Promise<Question> {
  return apiRequest<Question>(`/api/v1/questions/${targetId}/merge`, {
    method: "POST",
    body: { sourceQuestionId },
  });
}

/** 云端同步：拉取自 since 以来的变更 */
export function pullSyncApi(since?: string): Promise<{
  serverTime: string;
  collections: CollectionSummary[];
  questions: Question[];
}> {
  const qs = since ? `?since=${encodeURIComponent(since)}` : "";
  return apiRequest(`/api/v1/sync/pull${qs}`);
}

/** 云端同步：推送本地修改（LWW，按 updatedAt 取新） */
export function pushSyncApi(
  collectionId: string,
  items: Array<{ clientId: string; updatedAt: string; payload: Record<string, unknown> }>,
): Promise<{ applied: number; conflicts: Array<{ clientId: string; keptServer: true }> }> {
  return apiRequest(`/api/v1/sync/push`, { method: "POST", body: { collectionId, items } });
}

export type { ExportRequestInput };
