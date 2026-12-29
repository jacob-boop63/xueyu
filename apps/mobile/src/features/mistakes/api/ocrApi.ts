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
