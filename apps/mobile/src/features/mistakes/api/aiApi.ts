import type { Question } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

/** 结构化答案解析（与后端 AnswerAnalysisValidated 对齐） */
export interface GeneratedAnswerAnalysis {
  analysis: {
    answer: string;
    analysis: string;
    knowledgePoints: string[];
    errorReason: string;
    solutionSteps: string[];
  };
  mode: "mock" | "real";
  provider: string;
  model: string;
  durationMs: number;
  cached: boolean;
  warnings: string[];
}

/** 生成答案解析（AI 服务：Mock 或真实模型） */
export function generateAnswerAnalysisApi(questionId: string, regenerate = false): Promise<GeneratedAnswerAnalysis> {
  return apiRequest<GeneratedAnswerAnalysis>(`/api/v1/questions/${questionId}/ai/answer-analysis`, {
    method: "POST",
    body: { regenerate },
    timeoutMs: 90_000,
  });
}

/** 采纳（可带人工编辑后的内容） */
export function applyAnswerAnalysisApi(
  questionId: string,
  patch: {
    answer?: string;
    analysis?: string;
    knowledgePoints?: string[];
    errorReason?: string;
    solutionSteps?: string[];
  },
): Promise<{ question: Question }> {
  return apiRequest<{ question: Question }>(`/api/v1/questions/${questionId}/ai/answer-analysis/apply`, {
    method: "POST",
    body: patch,
  });
}

/** 放弃 */
export function discardAnswerAnalysisApi(questionId: string): Promise<{ discarded: boolean }> {
  return apiRequest<{ discarded: boolean }>(`/api/v1/questions/${questionId}/ai/answer-analysis/discard`, {
    method: "POST",
    body: {},
  });
}
