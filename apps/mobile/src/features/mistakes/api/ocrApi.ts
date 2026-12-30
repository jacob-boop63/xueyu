import type { OcrResult, RecognizePagesResponse } from "@xueyu/shared";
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

export interface ScanQuality {
  ok: boolean;
  blurScore: number;
  brightness: number;
  reason: "blurry" | "too_dark" | "too_bright" | "too_small" | null;
}

export interface ScanResult {
  fileId: string;
  width: number;
  height: number;
  /** 是否检测到纸页并做了裁切 */
  cropped: boolean;
  /** 拍摄质量评估：ok=false 说明模糊/过暗/过曝/分辨率太小，应提示用户重拍 */
  quality?: ScanQuality;
  /** 去彩色手写（红笔/蓝笔）漂白的像素占比 */
  inkRemoved?: number;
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
  removeInk?: boolean;
}): Promise<ScanResult> {
  const { fileId, ...body } = input;
  return apiRequest<ScanResult>(`/api/v1/files/${fileId}/scan`, {
    method: "POST",
    body,
    timeoutMs: 45_000,
  });
}

/**
 * 多页连排识别：按页顺序传（扫描增强后的）fileId，后端逐页 OCR 后
 * 按 1.→(1)→① 层级归组、并把跨页续接的块合并进同一道题。
 */
export function recognizePagesApi(input: {
  pages: Array<{ fileId: string }>;
  language?: string;
  provider?: string;
}): Promise<RecognizePagesResponse> {
  return apiRequest<RecognizePagesResponse>("/api/v1/ocr/recognize-pages", {
    method: "POST",
    body: input,
    // 多页串行 OCR 可能较慢：按页数放宽超时（每页至少 45s）
    timeoutMs: Math.max(45_000, input.pages.length * 45_000),
  });
}
