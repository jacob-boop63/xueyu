import { File, UploadType } from "expo-file-system";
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

/**
 * 把本地文件通过原生上传（expo-file-system）PUT 到预签名地址（带进度回调）。
 *
 * 不能用 `fetch(fileUri).then(r => r.blob())`：Expo 的 OkHttpFileUrlInterceptor 不会解码
 * URL 里的百分号编码，路径一旦含中文（归档目录 `学屿/错题照片/2026-12-30-数学/`）就找不到文件，
 * 返回 404 文本 "File not found"，结果把 14 字节文本当成 JPEG 传上去，confirm 必然 415。
 * 原生上传直接按文件路径读取字节并流式发送，非 ASCII 路径、弱网进度都正常。
 */
export async function putFileToSignedUrl(
  uploadUrl: string,
  headers: Record<string, string>,
  localUri: string,
  opts?: {
    mimeType?: string;
    onProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
  },
): Promise<{ ok: boolean; message?: string; size?: number }> {
  try {
    const file = new File(localUri);
    if (!file.exists) return { ok: false, message: "本地照片不存在，请重新拍摄或选择" };
    const size = file.size ?? 0;
    if (size <= 0) return { ok: false, message: "本地照片为空文件，请重新拍摄或选择" };

    const task = file.createUploadTask(uploadUrl, {
      httpMethod: "PUT",
      uploadType: UploadType.BINARY_CONTENT,
      headers,
      mimeType: opts?.mimeType,
      onProgress: ({ bytesSent, totalBytes }) => {
        opts?.onProgress?.(bytesSent, totalBytes > 0 ? totalBytes : size);
      },
      signal: opts?.signal,
    });
    const res = await task.uploadAsync();
    if (res.status >= 200 && res.status < 300) return { ok: true, size };
    return { ok: false, message: `上传失败（HTTP ${res.status}）` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e ?? "");
    if (/does not exist|ENOENT|No such file|FileNotFound/i.test(msg)) {
      return { ok: false, message: "本地照片不存在，请重新拍摄或选择" };
    }
    return { ok: false, message: msg ? `网络异常，上传失败（${msg}）` : "网络异常，上传失败" };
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

/**
 * 带内存缓存的签名 URL 获取（同一 fileId 在有效期内复用，避免列表/详情对同一张扫描图反复请求签名）。
 * 签名有效期为 300s，缓存 240s（留 60s 余量）。
 */
const fileUrlCache = new Map<string, { url: string; exp: number }>();
export async function getFileUrlCached(fileId: string): Promise<string> {
  const hit = fileUrlCache.get(fileId);
  if (hit && hit.exp > Date.now()) return hit.url;
  const { url, expiresIn } = await getFileUrl(fileId);
  const ttlSec = Math.max(30, Math.min(240, (expiresIn || 300) - 60));
  fileUrlCache.set(fileId, { url, exp: Date.now() + ttlSec * 1000 });
  return url;
}

/** 删除云端文件 */
export function deleteFile(fileId: string): Promise<void> {
  return apiRequest<void>(`/api/v1/files/${fileId}`, { method: "DELETE" });
}
