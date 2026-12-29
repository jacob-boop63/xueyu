import type { ExportRequestInput } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

export interface ExportJobDTO {
  id: string;
  collectionId: string;
  template: string;
  options: Record<string, unknown>;
  status: "PENDING" | "PROCESSING" | "SUCCEEDED" | "FAILED";
  errorMessage: string | null;
  fileId: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** 创建导出任务（同步生成，返回 job + 下载链接） */
export function createExportApi(
  collectionId: string,
  input: ExportRequestInput,
): Promise<{ job: ExportJobDTO; downloadUrl: string | null }> {
  return apiRequest(`/api/v1/collections/${collectionId}/exports`, {
    method: "POST",
    body: input,
    timeoutMs: 60_000,
  });
}

export function listExportsApi(collectionId: string): Promise<ExportJobDTO[]> {
  return apiRequest(`/api/v1/collections/${collectionId}/exports`);
}

export function getExportDownloadUrlApi(jobId: string): Promise<{ url: string; jobId: string; expiresIn: number }> {
  return apiRequest(`/api/v1/exports/${jobId}/download`);
}
