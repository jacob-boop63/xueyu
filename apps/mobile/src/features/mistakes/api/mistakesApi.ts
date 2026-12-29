import type { FileAssetDTO, PresignResponse } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

/** 预签名上传：后端校验类型/大小后返回 PUT URL */
export function presignUpload(input: {
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
}): Promise<PresignResponse> {
  return apiRequest<PresignResponse>("/api/v1/files/presign", { method: "POST", body: input });
}

/** 预签名直传 PUT 到对象存储（带进度回调）；返回 null 表示网络失败可重试 */
export async function putToSignedUrl(
  uploadUrl: string,
  headers: Record<string, string>,
  blob: Blob,
  onProgress?: (loaded: number, total: number) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message?: string }> {
  try {
    // RN 的 fetch 不支持上传进度；用 XMLHttpRequest 获取 progress 事件
    return await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", uploadUrl, true);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onProgress?.(ev.loaded, ev.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve({ ok: true });
        else resolve({ ok: false, message: `上传失败（HTTP ${xhr.status}）` });
      };
      xhr.onerror = () => resolve({ ok: false, message: "网络异常，上传失败" });
      xhr.onabort = () => resolve({ ok: false, message: "上传已取消" });
      signal?.addEventListener("abort", () => xhr.abort());
      xhr.send(blob);
    });
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "上传失败" };
  }
}

/** 上传完成后确认：后端校验对象确实存在并回填真实宽高 */
export function confirmUpload(fileId: string, patch: { size?: number; width?: number; height?: number }): Promise<FileAssetDTO> {
  return apiRequest<FileAssetDTO>(`/api/v1/files/${fileId}/confirm`, { method: "POST", body: patch });
}

/** 获取短时签名读取 URL（展示原图/后续 OCR） */
export function getFileUrl(fileId: string): Promise<{ url: string; expiresIn: number }> {
  return apiRequest<{ url: string; expiresIn: number }>(`/api/v1/files/${fileId}/url`);
}

/** 删除云端文件 */
export function deleteFile(fileId: string): Promise<void> {
  return apiRequest<void>(`/api/v1/files/${fileId}`, { method: "DELETE" });
}
