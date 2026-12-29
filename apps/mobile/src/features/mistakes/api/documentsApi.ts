import type { DocDiffItem, DocScope, DocVersionItem, DocumentBlock } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

export interface DocView {
  collectionId: string;
  version: number;
  title: string;
  blocks: DocumentBlock[];
  view: Array<{ id: string; label: string; type: string; content: string }>;
}

export interface DocProposal {
  logId: string;
  scope: DocScope;
  instruction: string;
  summary: string;
  diff: DocDiffItem[];
  applied: boolean;
  mode: "real" | "mock";
  provider: string;
  warnings: string[];
  createdAt: string;
}

export function getDocApi(collectionId: string): Promise<DocView> {
  return apiRequest<DocView>(`/api/v1/collections/${collectionId}/doc`);
}

export function listDocVersionsApi(collectionId: string): Promise<DocVersionItem[]> {
  return apiRequest<DocVersionItem[]>(`/api/v1/collections/${collectionId}/doc/versions`);
}

export function proposeDocEditApi(collectionId: string, scope: DocScope, instruction: string): Promise<DocProposal> {
  return apiRequest<DocProposal>(`/api/v1/collections/${collectionId}/doc/ai-edit/propose`, {
    method: "POST",
    body: { scope, instruction },
    timeoutMs: 90_000,
  });
}

export function applyDocEditApi(collectionId: string, logId: string): Promise<{ version: number }> {
  return apiRequest<{ version: number }>(`/api/v1/collections/${collectionId}/doc/ai-edit/${logId}/apply`, { method: "POST", body: {} });
}

export function undoDocEditApi(collectionId: string, logId: string): Promise<{ version: number }> {
  return apiRequest<{ version: number }>(`/api/v1/collections/${collectionId}/doc/ai-edit/${logId}/undo`, { method: "POST", body: {} });
}

export function redoDocEditApi(collectionId: string, logId: string): Promise<{ version: number }> {
  return apiRequest<{ version: number }>(`/api/v1/collections/${collectionId}/doc/ai-edit/${logId}/redo`, { method: "POST", body: {} });
}
