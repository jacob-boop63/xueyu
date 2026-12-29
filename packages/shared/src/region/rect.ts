import type { NormalizedBox } from "../types/geometry.js";
import { clamp01, normalizeBox } from "../types/geometry.js";

/**
 * 裁剪框编辑的纯函数集合（框选校正页使用；与像素分辨率无关，坐标均为归一化 0~1）。
 * 页面上的拖拽/缩放/新增/删除/合并都通过这些函数修改状态，便于单测与撤销。
 */

export interface EditableQuestionRegion {
  id: string;
  questionNumber: string;
  style: string;
  bbox: NormalizedBox;
  confidence: number;
  blockIds: string[];
  /** 用户手动调整过（用于区分候选 vs 人工校正） */
  edited?: boolean;
}

export const MIN_BOX_SIZE = 0.02; // 最小框尺寸（归一化），避免误拖成 0

/** 限制框在 0~1 内且不小于最小尺寸 */
export function constrainBox(box: NormalizedBox, minSize = MIN_BOX_SIZE): NormalizedBox {
  const b = normalizeBox(box);
  return {
    x: b.x,
    y: b.y,
    width: Math.max(minSize, b.width),
    height: Math.max(minSize, b.height),
  };
}

/**
 * 移动一个框：只在边界内移动，不改变大小。
 * dx/dy 为归一化位移（拖拽像素 / 图片显示尺寸）。
 */
export function moveBox(box: NormalizedBox, dx: number, dy: number): NormalizedBox {
  const x = Math.min(1 - box.width, Math.max(0, box.x + dx));
  const y = Math.min(1 - box.height, Math.max(0, box.y + dy));
  return { x, y, width: box.width, height: box.height };
}

/**
 * 缩放一个框：固定左上角移动右下角（简化实现，够用）。
 * 若需要从任意角缩放，可传入 anchor；MVP 用左上角锚点 + 拖拽右下角手柄。
 */
export function resizeBoxByHandle(
  box: NormalizedBox,
  handle: "se" | "sw" | "ne" | "nw",
  dx: number,
  dy: number,
  minSize = MIN_BOX_SIZE,
): NormalizedBox {
  let { x, y, width, height } = box;
  if (handle === "se") {
    width = width + dx;
    height = height + dy;
  } else if (handle === "sw") {
    width = width - dx;
    x = x + dx;
    height = height + dy;
  } else if (handle === "ne") {
    width = width + dx;
    height = height - dy;
    y = y + dy;
  } else {
    width = width - dx;
    x = x + dx;
    height = height - dy;
    y = y + dy;
  }
  // 防止翻转/过小
  if (width < minSize) {
    if (handle === "sw" || handle === "nw") x = box.x + box.width - minSize;
    width = minSize;
  }
  if (height < minSize) {
    if (handle === "ne" || handle === "nw") y = box.y + box.height - minSize;
    height = minSize;
  }
  if (x < 0) {
    width += x;
    x = 0;
  }
  if (y < 0) {
    height += y;
    y = 0;
  }
  if (x + width > 1) width = 1 - x;
  if (y + height > 1) height = 1 - y;
  return { x: clamp01(x), y: clamp01(y), width: Math.max(minSize, width), height: Math.max(minSize, height) };
}

/** 新增一个空白裁剪框（默认放在画面中部，尺寸 0.5x0.15） */
export function createBox(centerX = 0.5, centerY = 0.5, width = 0.5, height = 0.15): NormalizedBox {
  const w = Math.max(MIN_BOX_SIZE, Math.min(1, width));
  const h = Math.max(MIN_BOX_SIZE, Math.min(1, height));
  return constrainBox({ x: centerX - w / 2, y: centerY - h / 2, width: w, height: h });
}

/** 合并两个框：外接框 + 文本块合并；题号保留第一个 */
export function mergeRegions(a: EditableQuestionRegion, b: EditableQuestionRegion): EditableQuestionRegion {
  const bbox = union(a.bbox, b.bbox);
  const blockIds = Array.from(new Set([...a.blockIds, ...b.blockIds]));
  return {
    id: a.id,
    questionNumber: a.questionNumber || b.questionNumber,
    style: a.style,
    bbox,
    confidence: Math.min(a.confidence, b.confidence),
    blockIds,
    edited: true,
  };
}

function union(a: NormalizedBox, b: NormalizedBox): NormalizedBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return constrainBox({ x, y, width: right - x, height: bottom - y });
}

/** 判断点是否落在框内（用于选中） */
export function hitTest(box: NormalizedBox, px: number, py: number): boolean {
  return px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height;
}
