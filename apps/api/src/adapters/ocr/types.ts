import type { OcrBlock } from "@xueyu/shared";

/** OCR 适配器输入：图片字节 + 类型 + 语言（不传用户身份，满足数据最小化） */
export interface OcrInput {
  /** 图片二进制 */
  buffer: Buffer;
  mimeType: string;
  /** 图片像素宽高（用于坐标换算/校验） */
  width: number | null;
  height: number | null;
  /** 识别语言，默认 zh-CN */
  language?: string;
}

export interface OcrAdapterResult {
  blocks: OcrBlock[];
  rawText: string;
  provider: string;
  /** 是否模拟结果（mock 为 true；界面必须明确标注） */
  mock: boolean;
  /** 耗时毫秒（适配器内部统计，Service 还会统计端到端耗时） */
  durationMs: number;
  warnings: string[];
}

/** OCR 适配器接口：多组第三方视觉模型与 Mock 共用，Provider 可替换 */
export interface OcrAdapter {
  readonly name: string;
  recognize(input: OcrInput): Promise<OcrAdapterResult>;
}
