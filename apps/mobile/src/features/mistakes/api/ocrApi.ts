import type { OcrResult } from "@xueyu/shared";
import { apiRequest } from "../../../shared/api/client.js";

/** OCR 识别（后端读取自有对象存储中的图片 → Provider/Mock → 文本块 + 候选裁剪框） */
export function recognizeApi(input: {
  fileId: string;
  language?: string;
  provider?: string;
  region?: { x: number; y: number; width: number; height: number };
}): Promise<OcrResult> {
  return apiRequest<OcrResult>("/api/v1/ocr/recognize", {
    method: "POST",
    body: input,
    // OCR 可能较慢（第三方视觉模型），给更宽松的超时
    timeoutMs: 45_000,
  });
}

export interface ScanResult {
  fileId: string;
  width: number;
  height: number;
  /** 是否检测到纸页并做了裁切 */
  cropped: boolean;
  durationMs: number;
}

/**
 * 文档扫描预处理（后端）：EXIF 摆正 → 纸页边缘检测透视裁切 → 灰度/对比度/锐化增强，
 * 返回处理后的新图片 fileId（原图保留）。之后对该 fileId 调 recognizeApi 做 OCR。
 */
export function scanFileApi(input: {
  fileId: string;
  rotate?: 0 | 90 | 180 | 270;
  autoCrop?: boolean;
  enhance?: boolean;
}): Promise<ScanResult> {
  const { fileId, ...body } = input;
  return apiRequest<ScanResult>(`/api/v1/files/${fileId}/scan`, {
    method: "POST",
    body,
    timeoutMs: 45_000,
  });
}
