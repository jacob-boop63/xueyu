import * as ImageManipulator from "expo-image-manipulator";
import { File } from "expo-file-system";
import { confirmUpload, presignUpload, putFileToSignedUrl } from "../api/mistakesApi.js";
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

/**
 * 从照片 EXIF 里读方向，换算成「顺时针需要旋转的角度」。
 * - expo-image-manipulator 在 Android 上不会自动应用 EXIF 方向（解码时忽略 Orientation），
 *   相机竖拍/横拍的照片像素可能横躺，若不做这步，上传后图片是歪的、OCR 也会识别失败。
 * - 常见值：1=正常；3=需转 180°；6=需顺时针转 90°；8=需顺时针转 270°（即逆时针 90°）。
 *   其余（镜像类 2/4/5/7 或缺失）按 0 处理。
 */
export function rotationFromExif(exif?: Record<string, unknown> | null): 0 | 90 | 180 | 270 {
  if (!exif) return 0;
  const raw = exif["Orientation"] ?? exif["orientation"];
  const o = Number(raw);
  if (o === 3) return 180;
  if (o === 6) return 90;
  if (o === 8) return 270;
  return 0;
}

/**
 * 本地压缩：先按 EXIF 摆正方向 → 限制最长边 1600px → 质量 0.7 → 统一转 JPEG（减小上传体积）。
 * 输出图片的像素方向即「人眼看到的正向」，上传、OCR、框选校正、后续导出都基于同一坐标系。
 * @param exif 拍照/选图时由 expo-image-picker 返回的 EXIF（含 Orientation）；没有则按 0
 */
export async function compressImage(
  uri: string,
  width?: number,
  height?: number,
  exif?: Record<string, unknown> | null,
): Promise<CompressedImage> {
  let outUri = uri;
  let outW = width ?? 0;
  let outH = height ?? 0;
  try {
    const rotation = rotationFromExif(exif);
    const actions: ImageManipulator.Action[] = [];
    // 1) 按 EXIF 显式旋转（正数为顺时针）
    if (rotation !== 0) actions.push({ rotate: rotation });
    // 2) 旋转 90/270 后宽高互换，按「摆正后」的尺寸计算缩放
    const swapped = rotation === 90 || rotation === 270;
    const effW = swapped ? height : width;
    const effH = swapped ? width : height;
    if (effW && effH && Math.max(effW, effH) > MAX_EDGE) {
      const scale = MAX_EDGE / Math.max(effW, effH);
      actions.push({ resize: { width: Math.round(effW * scale) } });
    }
    const result = await ImageManipulator.manipulateAsync(uri, actions, {
      compress: COMPRESS_QUALITY,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    outUri = result.uri;
    outW = result.width ?? (effW || outW);
    outH = result.height ?? (effH || outH);
  } catch {
    // 压缩失败（格式异常等）回退原图，仍可上传（服务端会再校验类型）
  }
  let size = 0;
  try {
    // expo-file-system 58：File 实例的 size 属性（字节）；拿不到时由上传 blob 兜底
    size = new File(outUri).size ?? 0;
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
  // 上传前先确认本地文件还在（归档/清理可能已把它删掉），并取真实大小
  const local = new File(task.localUri);
  if (!local.exists) {
    throw new ApiError(0, "LOCAL_FILE_MISSING", "本地照片不存在，请重新拍摄或选择");
  }
  const localSize = local.size ?? task.size;

  const presign = await presignUpload({
    mimeType: task.mimeType,
    size: Math.max(localSize, 1),
    width: task.width,
    height: task.height,
  });

  // 走原生文件上传（不吃 fetch(file://) 中文路径的坑）
  const put = await putFileToSignedUrl(presign.uploadUrl, presign.headers, task.localUri, {
    mimeType: task.mimeType,
    onProgress: (loaded, total) => {
      onProgress?.(Math.min(0.95, loaded / Math.max(total, 1)));
    },
  });
  if (!put.ok) {
    // 网络/本地文件类失败标记为可重试
    throw new ApiError(0, "UPLOAD_FAILED", put.message ?? "上传失败，请重试");
  }

  const asset = await confirmUpload(presign.fileId, {
    size: put.size ?? localSize,
    width: task.width,
    height: task.height,
  });
  return asset.id;
}
