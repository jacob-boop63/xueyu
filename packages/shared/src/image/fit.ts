import type { NormalizedBox } from "../types/geometry.js";

/**
 * 图片显示与框选坐标映射（前后端共用，纯函数，可单测）。
 *
 * 背景（「拍两张图后框位置全错」的根因）：
 * - RN 的 <Image resizeMode="contain"> 在容器宽高比与图片不一致时会自动留黑边并居中缩小图片；
 * - 如果框仍按「归一化坐标 × 容器宽高」去画，就会整体错位（尤其竖拍页被限高截断时）。
 * 解决：让画布容器的宽高比永远等于图片宽高比（用 fitSize 算出真实显示尺寸），
 * 这样「归一化坐标 × 画布尺寸」与图片像素一一对应，留边为 0，框不会偏。
 */

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 在 maxW × maxH 的包围盒内，按图片宽高比等比缩放到最大可用尺寸。
 * @param aspect 图片的 高/宽（height / width）；非法值按 1 处理
 */
export function fitSize(maxW: number, maxH: number, aspect: number): Size {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const mw = Number.isFinite(maxW) && maxW > 0 ? maxW : 1;
  const mh = Number.isFinite(maxH) && maxH > 0 ? maxH : 1;
  let width = mw;
  let height = width * a;
  if (height > mh) {
    height = mh;
    width = height / a;
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

/** 归一化 bbox → 画布像素矩形（画布与图片同宽高比时精确对齐） */
export function boxToRect(bbox: NormalizedBox, canvasW: number, canvasH: number): Rect {
  const w = Math.max(0, canvasW);
  const h = Math.max(0, canvasH);
  return {
    left: bbox.x * w,
    top: bbox.y * h,
    width: Math.max(2, bbox.width * w),
    height: Math.max(2, bbox.height * h),
  };
}

/** 指针位移（像素）→ 归一化位移（拖拽/缩放换算用；画布宽高为 0 时安全返回 0） */
export function deltaToNormalized(
  dx: number,
  dy: number,
  canvasW: number,
  canvasH: number,
): { dx: number; dy: number } {
  return {
    dx: canvasW > 0 ? dx / canvasW : 0,
    dy: canvasH > 0 ? dy / canvasH : 0,
  };
}

/**
 * 计算「在 W 宽容器里裁出 cropBox 区域」时内层整图的摆放参数（用于题目裁剪图预览）：
 * - 外层容器宽度为 W（高度由调用方按 scale 算出：W × cropBox.height × imgH / (cropBox.width × imgW)）；
 * - 内层图按 dispW = W / cropBox.width 放大，向左/向上偏移 -cropBox.x*dispW / -cropBox.y*dispH。
 * 返回内层图片的显示尺寸与偏移（像素），外层 overflow:hidden 即得到裁剪图。
 */
export function cropViewLayout(
  cropBox: NormalizedBox,
  containerW: number,
  imgW: number,
  imgH: number,
): { dispW: number; dispH: number; left: number; top: number; height: number } {
  const w = Math.max(1, containerW);
  const iw = Math.max(1, imgW);
  const ih = Math.max(1, imgH);
  const cw = cropBox.width > 0 ? cropBox.width : 1;
  const ch = cropBox.height > 0 ? cropBox.height : 1;
  const dispW = w / cw;
  const dispH = dispW * (ih / iw);
  return {
    dispW,
    dispH,
    left: cropBox.x > 0 ? -cropBox.x * dispW : 0,
    top: cropBox.y > 0 ? -cropBox.y * dispH : 0,
    height: Math.max(1, Math.round(w * (ch / cw) * (ih / iw))),
  };
}
