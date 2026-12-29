import * as ImageManipulator from "expo-image-manipulator";
import * as FileSystem from "expo-file-system";
import { confirmUpload, presignUpload, putToSignedUrl } from "../api/mistakesApi.js";
import { ApiError } from "../../../shared/api/client.js";
import type { UploadTask } from "../../../shared/storage/uploadQueue.js";

/**
 * 纯上传流程（不依赖 React 状态，便于单测与复用）：
 * 压缩 → 预签名 → PUT 直传（带进度）→ confirm → 返回 fileId。
 * 失败抛出 ApiError（retryable 标记是否可重试）。
 */
const MAX_EDGE = 1600;
const COMPRESS_QUALITY = 0.7;

export interface CompressedImage {
  uri: string;
  width: number;
  height: number;
  mimeType: "image/jpeg";
  size: number;
}

/** 本地压缩：限制最长边 1600px，质量 0.7，统一转 JPEG（减小上传体积） */
export async function compressImage(uri: string, width?: number, height?: number): Promise<CompressedImage> {
  let outUri = uri;
  let outW = width ?? 0;
  let outH = height ?? 0;
  try {
    const actions: ImageManipulator.Action[] = [];
    if (width && height && Math.max(width, height) > MAX_EDGE) {
      const scale = MAX_EDGE / Math.max(width, height);
      actions.push({ resize: { width: Math.round(width * scale) } });
    }
    const result = await ImageManipulator.manipulateAsync(uri, actions, {
      compress: COMPRESS_QUALITY,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    outUri = result.uri;
    outW = result.width ?? outW;
    outH = result.height ?? outH;
  } catch {
    // 压缩失败（格式异常等）回退原图，仍可上传（服务端会再校验类型）
  }
  let size = 0;
  try {
    const info = await FileSystem.getInfoAsync(outUri);
    if (info.exists && !info.isDirectory) size = info.size ?? 0;
  } catch {
    size = 0;
  }
  return { uri: outUri, width: outW, height: outH, mimeType: "image/jpeg", size };
}

/**
 * 上传单张已压缩图片。
 * @param task 本地任务（localUri/mimeType/size/width/height）
 * @param onProgress 进度回调 0~0.95（confirm 成功后由调用方置 1）
 * @returns 远程 fileId
 */
export async function uploadCompressedImage(
  task: Pick<UploadTask, "localUri" | "mimeType" | "size" | "width" | "height">,
  onProgress?: (ratio: number) => void,
): Promise<string> {
  const presign = await presignUpload({
    mimeType: task.mimeType,
    size: Math.max(task.size, 1),
    width: task.width,
    height: task.height,
  });

  const blob = await fetch(task.localUri).then((r) => r.blob());
  const put = await putToSignedUrl(presign.uploadUrl, presign.headers, blob, (loaded, total) => {
    onProgress?.(Math.min(0.95, loaded / Math.max(total, 1)));
  });
  if (!put.ok) {
    // 网络类失败标记为可重试
    throw new ApiError(0, "UPLOAD_FAILED", put.message ?? "上传失败，请重试");
  }

  const asset = await confirmUpload(presign.fileId, {
    size: blob.size,
    width: task.width,
    height: task.height,
  });
  return asset.id;
}
