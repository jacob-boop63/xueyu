import type { AiMode } from "./enums.js";
import type { NormalizedBox } from "./geometry.js";

/**
 * OCR 模块的接口契约（前后端共用）。
 * 后端 /api/v1/ocr/recognize 返回 OcrResult（见 types/ocr.ts）；
 * 这里放「请求体」与「识别质量/Provider 信息」等补充类型。
 */

/** POST /api/v1/ocr/recognize 请求体 */
export interface OcrRecognizeRequest {
  /** 文件 id（来自 /api/v1/files 上传成功后的返回） */
  fileId: string;
  /** 识别语言，默认 zh-CN（中英混合） */
  language?: string;
  /** 可选：强制指定 OCR Provider 名称（多组配置时用） */
  provider?: string;
  /** 可选：单道题裁剪区域（归一化坐标）；传了则只识别该区域（含该范围内文本块） */
  region?: NormalizedBox;
}

/** POST /api/v1/ocr/detect-questions 请求体（纯算法调用，不触网） */
export interface DetectQuestionsRequest {
  blocks: Array<{
    id: string;
    text: string;
    bbox: NormalizedBox;
    confidence?: number;
  }>;
}

/** OCR 模块健康/模式信息（给界面展示「当前是模拟结果还是真实识别」） */
export interface OcrModeInfo {
  mode: AiMode;
  provider: string | null;
}
