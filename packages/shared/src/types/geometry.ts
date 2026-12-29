/**
 * 几何模型约定（前后端共用）：
 * - 所有 bbox / cropBox 使用**归一化坐标**（0~1，相对图片宽高），与像素分辨率解耦，
 *   这样移动端任意缩放显示都能用同一份坐标。
 * - 左上角为原点，x 向右，y 向下。
 */

/** 归一化矩形框 */
export interface NormalizedBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** OCR 返回的文本块（带坐标） */
export interface OcrBlock {
  id: string;
  text: string;
  /** 文本块在图片中的归一化外接框 */
  bbox: NormalizedBox;
  /** 置信度 0~1，缺省按 1 处理 */
  confidence?: number;
  /** 该文本块是否疑似手写（MVP 依赖 Provider 能力，缺省 false） */
  handwritten?: boolean;
}

/** 自动检测得到的候选题目（题号 + 裁剪框） */
export interface DetectedQuestion {
  /** 稳定 id，由题号 + 位置生成；移动端校正时沿用 */
  id: string;
  questionNumber: string;
  /** 题号写法风格，用于「统一题号格式」等指令 */
  style: QuestionNumberStyle;
  bbox: NormalizedBox;
  /** 检测置信度 0~1 */
  confidence: number;
  /** 该题目包含的 OCR 文本块 id */
  blockIds: string[];
}

export type QuestionNumberStyle =
  | "arabic_dot" // 1.
  | "arabic" // 2
  | "arabic_paren" // (3) 或 （3）
  | "arabic_bracket" // [3]
  | "circled" // ①
  | "chinese" // 一、
  | "chinese_paren" // （一）
  | "di" // 第1题 / 第1小题
  | "section" // 题型数字（无标点，慎用）
  | "unknown";

/** 裁剪框的归一化约束工具 */
export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** 把任意矩形裁到 0~1 范围内，并保证宽高非负 */
export function normalizeBox(box: NormalizedBox): NormalizedBox {
  const x = clamp01(box.x);
  const y = clamp01(box.y);
  const width = clamp01(box.width);
  const height = clamp01(box.height);
  return {
    x,
    y,
    width: Math.min(width, 1 - x),
    height: Math.min(height, 1 - y),
  };
}

/** 计算包含一组框的最小外接框 */
export function unionBoxes(boxes: NormalizedBox[]): NormalizedBox | null {
  if (boxes.length === 0) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return normalizeBox({ x: minX, y: minY, width: maxX - minX, height: maxY - minY });
}

/** 判断两个框是否重叠（默认 0 容差） */
export function boxesOverlap(
  a: NormalizedBox,
  b: NormalizedBox,
  tolerance = 0,
): boolean {
  return (
    a.x < b.x + b.width + tolerance &&
    b.x < a.x + a.width + tolerance &&
    a.y < b.y + b.height + tolerance &&
    b.y < a.y + a.height + tolerance
  );
}
