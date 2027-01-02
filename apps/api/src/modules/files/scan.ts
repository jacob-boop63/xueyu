import sharp from "sharp";

/**
 * 文档扫描预处理（拍照 → 纸页边缘检测裁切 → 去手写/去阴影/白底/锐化增强 → JPEG）。
 *
 * 目标：在送给 DeepSeek 视觉 OCR 之前，把「随手拍的照片」尽量变成「扫描件」：
 *   1) 按 EXIF 自动摆正（sharp.rotate() 无参）+ 可选手动旋转
 *   2) 自动检测纸页四个角（Otsu 阈值 + 最大亮连通域 + 极值角点），透视矫正裁切
 *   3) 去彩色手写（红笔/蓝笔/荧光笔漂白）
 *   4) 去阴影 + 纯白背景：局部背景（大窗盒式模糊）估计光照不均，按 像素/局部背景 归一化，
 *      背景（含阴影/灰底）统一压到纯白 255，笔画压深
 *   5) 文字笔画边缘增强：USM 反锐化掩模（小半径）让笔画边缘更锐利
 * 任何一步检测不到合理纸页时都安全降级：不裁切，仅做摆正 + 增强，绝不让流程失败。
 */

export interface ScanOptions {
  /** 手动旋转角度（顺时针，度），在 EXIF 自动摆正之后执行；缺省 0 */
  rotate?: 0 | 90 | 180 | 270;
  /** 是否自动检测纸页边缘并裁切（默认 true） */
  autoCrop?: boolean;
  /** 是否做扫描增强（灰度 + 归一化 + 锐化，默认 true） */
  enhance?: boolean;
  /**
   * 是否做「去彩色手写」处理（默认 true）：把高饱和度的彩色笔迹（红笔批改、蓝笔/荧光笔等）
   * 漂白成纸白。注意：只对彩色笔迹有效，黑色/铅笔手写与印刷体无法靠颜色区分，仍需人工/AI 整理。
   */
  removeInk?: boolean;
}

/** 拍摄质量评估（在缩略灰度图上计算）：用于提示用户「照片不够清晰，建议重拍」 */
export interface ScanQuality {
  ok: boolean;
  /** 拉普拉斯方差（越大越清晰）；明显模糊时通常 < 100 */
  blurScore: number;
  /** 平均亮度 0~255 */
  brightness: number;
  /** 不合格原因（ok=true 时为 null） */
  reason: "blurry" | "too_dark" | "too_bright" | "too_small" | null;
}

export interface ScanResult {
  /** 处理后的 JPEG 字节 */
  buffer: Buffer;
  width: number;
  height: number;
  /** 是否检测到纸页并做了裁切 */
  cropped: boolean;
  /** 裁切四边形（归一化 0~1，相对摆正后的原图；未裁切时为 null） */
  cropQuad: Array<{ x: number; y: number }> | null;
  /** 拍摄质量（模糊/过暗/过曝/分辨率太小） */
  quality: ScanQuality;
  /** 去彩色手写漂白的像素占比（0~1） */
  inkRemoved: number;
  durationMs: number;
}

/** 处理分辨率上限（足够 OCR 识别，同时控制耗时与内存） */
const MAX_EDGE = 2000;
/** 边缘检测用的缩略图宽度 */
const DETECT_WIDTH = 360;

interface Pt {
  x: number;
  y: number;
}

interface Quad {
  tl: Pt;
  tr: Pt;
  br: Pt;
  bl: Pt;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Otsu 大津法求灰度阈值（返回 0~255） */
function otsuThreshold(gray: Buffer, total: number): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < total; i++) hist[gray[i]!]! += 1;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let lo = 128;
  let hi = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      lo = t;
      hi = t;
    } else if (between === best) {
      // 双峰之间是一段平台：记录平台右端，最终取中点，避免把暗部噪声误判成亮部
      hi = t;
    }
  }
  return Math.round((lo + hi) / 2);
}

/** 四边形面积（顶点按顺时针/逆时针顺序） */
function polygonArea(p: Pt[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length]!;
    a += p[i]!.x * q.y - q.x * p[i]!.y;
  }
  return Math.abs(a) / 2;
}

/**
 * 检测纸页区域：亮色（纸张）最大连通域 → 取四个极值角点。
 * 返回归一化四边形；检测不到合理纸页返回 null。
 */
function detectPageQuad(gray: Buffer, w: number, h: number): Quad | null {
  const n = w * h;
  const threshold = otsuThreshold(gray, n);

  // 亮部（纸张）掩码
  const mask = new Uint8Array(n);
  let bright = 0;
  for (let i = 0; i < n; i++) {
    if (gray[i]! > threshold) {
      mask[i] = 1;
      bright += 1;
    }
  }
  // 全亮（整张都是纸）或亮部太小 → 不裁切
  if (bright < n * 0.12 || bright > n * 0.995) return null;

  // 最大连通域（4 邻域 BFS，显式栈）
  const visited = new Uint8Array(n);
  const stack = new Int32Array(n);
  let bestCount = 0;
  let bestTl: Pt = { x: 0, y: 0 };
  let bestTr: Pt = { x: 0, y: 0 };
  let bestBr: Pt = { x: 0, y: 0 };
  let bestBl: Pt = { x: 0, y: 0 };
  let bestMinX = 0;
  let bestMaxX = 0;
  let bestMinY = 0;
  let bestMaxY = 0;

  for (let start = 0; start < n; start++) {
    if (!mask[start] || visited[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    visited[start] = 1;
    let count = 0;
    let minSum = Infinity;
    let maxSum = -Infinity;
    let minDiff = Infinity;
    let maxDiff = -Infinity;
    // 直接记录极值点的坐标（不能用「和/差」反推，它们分属不同像素）
    let tl: Pt = { x: 0, y: 0 };
    let tr: Pt = { x: 0, y: 0 };
    let br: Pt = { x: 0, y: 0 };
    let bl: Pt = { x: 0, y: 0 };
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;
    while (sp > 0) {
      const idx = stack[--sp]!;
      const x = idx % w;
      const y = (idx - x) / w;
      count += 1;
      const sum = x + y;
      const diff = x - y;
      if (sum < minSum) {
        minSum = sum;
        tl = { x, y };
      }
      if (sum > maxSum) {
        maxSum = sum;
        br = { x, y };
      }
      if (diff > maxDiff) {
        maxDiff = diff;
        tr = { x, y };
      }
      if (diff < minDiff) {
        minDiff = diff;
        bl = { x, y };
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      // 四个邻居入栈
      if (x > 0) {
        const j = idx - 1;
        if (mask[j] && !visited[j]) {
          visited[j] = 1;
          stack[sp++] = j;
        }
      }
      if (x < w - 1) {
        const j = idx + 1;
        if (mask[j] && !visited[j]) {
          visited[j] = 1;
          stack[sp++] = j;
        }
      }
      if (y > 0) {
        const j = idx - w;
        if (mask[j] && !visited[j]) {
          visited[j] = 1;
          stack[sp++] = j;
        }
      }
      if (y < h - 1) {
        const j = idx + w;
        if (mask[j] && !visited[j]) {
          visited[j] = 1;
          stack[sp++] = j;
        }
      }
    }
    if (count > bestCount) {
      bestCount = count;
      bestTl = tl;
      bestTr = tr;
      bestBr = br;
      bestBl = bl;
      bestMinX = minX;
      bestMaxX = maxX;
      bestMinY = minY;
      bestMaxY = maxY;
    }
  }

  const areaRatio = bestCount / n;
  if (areaRatio < 0.15) return null; // 最大的亮块也太小，不像纸页

  const bw = bestMaxX - bestMinX + 1;
  const bh = bestMaxY - bestMinY + 1;
  if (bw < w * 0.35 || bh < h * 0.35) return null; // 太窄长，可能是条状反光

  // 极值点：x+y 最小 → 左上；最大 → 右下；x−y 最大 → 右上；最小 → 左下
  const quadPx: Quad = { tl: bestTl, tr: bestTr, br: bestBr, bl: bestBl };
  const qArea = polygonArea([bestTl, bestTr, bestBr, bestBl]);
  const bboxArea = bw * bh;

  // 形状校验：四角连线面积应占包围盒 55% 以上；否则改用轴对齐包围盒（防噪点孤立极值）
  let useQuad: Quad;
  if (qArea / bboxArea >= 0.55) {
    useQuad = quadPx;
  } else {
    useQuad = {
      tl: { x: bestMinX, y: bestMinY },
      tr: { x: bestMaxX, y: bestMinY },
      br: { x: bestMaxX, y: bestMaxY },
      bl: { x: bestMinX, y: bestMaxY },
    };
  }

  // 略向外扩 1.5%，避免把纸页边缘的字切掉
  const cx = (useQuad.tl.x + useQuad.tr.x + useQuad.br.x + useQuad.bl.x) / 4;
  const cy = (useQuad.tl.y + useQuad.tr.y + useQuad.br.y + useQuad.bl.y) / 4;
  const expand = (p: Pt): Pt => ({ x: p.x + (p.x - cx) * 0.015, y: p.y + (p.y - cy) * 0.015 });
  const e = { tl: expand(useQuad.tl), tr: expand(useQuad.tr), br: expand(useQuad.br), bl: expand(useQuad.bl) };

  const norm = (p: Pt): Pt => ({ x: clamp01(p.x / w), y: clamp01(p.y / h) });
  return { tl: norm(e.tl), tr: norm(e.tr), br: norm(e.br), bl: norm(e.bl) };
}

/**
 * 透视矫正：把源图里的四边形区域映射成一张矩形图（双线性采样）。
 * 使用「单位正方形 → 四边形」的投影映射（Heckbert），对每个目标像素反算源坐标。
 */
function warpQuad(src: Buffer, sw: number, sh: number, q: Quad, ow: number, oh: number): Buffer {
  const out = Buffer.alloc(ow * oh * 3);
  const x0 = q.tl.x;
  const y0 = q.tl.y;
  const x1 = q.tr.x;
  const y1 = q.tr.y;
  const x2 = q.br.x;
  const y2 = q.br.y;
  const x3 = q.bl.x;
  const y3 = q.bl.y;

  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;

  let a: number;
  let b: number;
  let c: number;
  let d: number;
  let e: number;
  let f: number;
  let g = 0;
  let h = 0;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    // 平行四边形/矩形：退化为仿射
    a = x1 - x0;
    b = x3 - x0;
    c = x0;
    d = y1 - y0;
    e = y3 - y0;
    f = y0;
  } else {
    const denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) < 1e-9) {
      // 退化四边形：直接返回原图中心裁剪（调用方已做兜底，这里防御）
      return Buffer.from(src);
    }
    g = (dx3 * dy2 - dy3 * dx2) / denom;
    h = (dx1 * dy3 - dy1 * dx3) / denom;
    a = x1 - x0 + g * x1;
    b = x3 - x0 + h * x3;
    c = x0;
    d = y1 - y0 + g * y1;
    e = y3 - y0 + h * y3;
    f = y0;
  }

  const maxX = sw - 1;
  const maxY = sh - 1;
  for (let v = 0; v < oh; v++) {
    const t = (v + 0.5) / oh;
    for (let u = 0; u < ow; u++) {
      const s = (u + 0.5) / ow;
      const den = g * s + h * t + 1;
      let sx = (a * s + b * t + c) / den;
      let sy = (d * s + e * t + f) / den;
      if (sx < 0) sx = 0;
      if (sx > maxX) sx = maxX;
      if (sy < 0) sy = 0;
      if (sy > maxY) sy = maxY;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;
      const ix1 = ix < maxX ? ix + 1 : ix;
      const iy1 = iy < maxY ? iy + 1 : iy;
      const i00 = (iy * sw + ix) * 3;
      const i10 = (iy * sw + ix1) * 3;
      const i01 = (iy1 * sw + ix) * 3;
      const i11 = (iy1 * sw + ix1) * 3;
      const o = (v * ow + u) * 3;
      for (let ch = 0; ch < 3; ch++) {
        const top = src[i00 + ch]! * (1 - fx) + src[i10 + ch]! * fx;
        const bot = src[i01 + ch]! * (1 - fx) + src[i11 + ch]! * fx;
        out[o + ch] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return out;
}

/** 拉普拉斯方差（清晰度）：值越小越模糊 */
function laplacianVariance(gray: Buffer, w: number, h: number): number {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = 4 * gray[i]! - gray[i - 1]! - gray[i + 1]! - gray[i - w]! - gray[i + w]!;
      sum += lap;
      sum2 += lap * lap;
      n += 1;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.max(0, sum2 / n - mean * mean);
}

/**
 * 去彩色手写：把带颜色的笔迹（红笔批改、蓝笔/蓝黑中性笔、荧光笔、彩色记号笔等）漂白。
 * 印刷体黑字与纸张都是低彩度（chroma 小），不会被误伤；极暗近黑像素保底保留。
 * 比旧版更宽松：深蓝/深红笔迹（mx 较低）也能识别，饱和度门槛从 0.38 降到 0.16。
 * @returns 被漂白的像素占比
 */
function removeColoredInk(rgb: Buffer, w: number, h: number): number {
  const total = w * h;
  let removed = 0;
  for (let i = 0; i < total; i++) {
    const o = i * 3;
    const r = rgb[o]!;
    const g = rgb[o + 1]!;
    const b = rgb[o + 2]!;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = mx - mn;
    if (chroma < 18 || mx < 30) continue;
    const sat = chroma / mx;
    // 有一定彩度且饱和度足够 → 判为彩色笔迹，漂白为纸白（纸底反光/淡色噪点 chroma 很小，不会触发）
    if (sat >= 0.16) {
      rgb[o] = 255;
      rgb[o + 1] = 255;
      rgb[o + 2] = 255;
      removed += 1;
    }
  }
  return total > 0 ? removed / total : 0;
}

/** 浮点灰度盒式模糊（积分图，O(N)，与半径无关）；用于平滑背景估计与小半径 USM 模糊 */
function boxBlurFloat(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = (y + 1) * stride;
    const prevOff = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += src[y * w + x]!;
      integral[rowOff + x + 1] = integral[prevOff + x + 1]! + rowSum;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    const top = y0 * stride;
    const bot = (y1 + 1) * stride;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      const sum =
        integral[bot + x1 + 1]! - integral[top + x1 + 1]! - integral[bot + x0]! + integral[top + x0]!;
      out[y * w + x] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return out;
}

/** 可分离滑动窗口最大值（灰度膨胀）：估计纸面亮度时取局部最亮值，避免被墨迹/阴影拉低 */
function maxFilterFloat(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let xx = x0; xx <= x1; xx++) {
        const v = src[y * w + xx]!;
        if (v > m) m = v;
      }
      tmp[y * w + x] = m;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const v = tmp[yy * w + x]!;
        if (v > m) m = v;
      }
      out[y * w + x] = m;
    }
  }
  return out;
}

/** 灰度图盒式模糊（u8 版，用于 USM 的小半径平滑） */
function boxBlurGray(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const f = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) f[i] = src[i]!;
  const b = boxBlurFloat(f, w, h, radius);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.round(b[i]!);
  return out;
}

/**
 * 扫描增强核心（灰度 + 去阴影/纯白底 + 笔画边缘增强）。
 * 输入 RGB（已去彩色手写），输出与原图同尺寸的 3 通道灰度像素（R=G=B，便于 JPEG 编码与前端显示）。
 *
 * 算法：
 * 1) 亮度 L = 0.299R+0.587G+0.114B
 * 2) 局部纸面亮度（背景）B 估计：
 *    - 1/4 降采样 → 最大值滤波（灰度膨胀）取局部最亮像素（纸面，不会被文字/线条拉低）
 *      → 盒式模糊平滑 → 双线性插值回原分辨率；阴影/光照不均会缓慢变化，被 B 跟随
 * 3) 阴影归一化：ratio = L / B（纸张哪怕在阴影/灰底里 ratio≈1；墨迹明显 <1）
 *    - ratio ≥ 0.86 → 255（背景统一纯白，不再是灰色）
 *    - ratio ≤ 0.38 → 0（笔画压黑）
 *    - 中间线性拉伸 + gamma 1.25 加深笔画
 * 4) USM 反锐化掩模（小半径 1px）：out = norm + k*(norm - blur(norm))，强化笔画边缘
 * 5) ≥246 的像素直接置 255，去掉纸纹/JPEG 灰噪
 */
function enhancePixels(rgb: Buffer, w: number, h: number, removeInk: boolean): { buffer: Buffer; inkRemoved: number } {
  const n = w * h;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    gray[i] = Math.round(0.299 * rgb[o]! + 0.587 * rgb[o + 1]! + 0.114 * rgb[o + 2]!);
  }

  // ---- 局部纸面亮度（背景）估计 ----
  const f = 4;
  const sw = Math.max(2, Math.floor(w / f));
  const sh = Math.max(2, Math.floor(h / f));
  const small = new Float32Array(sw * sh);
  for (let sy = 0; sy < sh; sy++) {
    for (let sx = 0; sx < sw; sx++) {
      let sum = 0;
      let cnt = 0;
      for (let dy = 0; dy < f; dy++) {
        const yy = sy * f + dy;
        if (yy >= h) break;
        for (let dx = 0; dx < f; dx++) {
          const xx = sx * f + dx;
          if (xx >= w) break;
          sum += gray[yy * w + xx]!;
          cnt += 1;
        }
      }
      small[sy * sw + sx] = sum / Math.max(cnt, 1);
    }
  }
  const rMax = Math.max(2, Math.round(Math.min(w, h) / f / 38));
  const bgSmall = boxBlurFloat(maxFilterFloat(small, sw, sh, rMax), sw, sh, 4);
  const bg = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5));
    const y0 = Math.floor(gy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = gy - y0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = gx - x0;
      const v00 = bgSmall[y0 * sw + x0]!;
      const v10 = bgSmall[y0 * sw + x1]!;
      const v01 = bgSmall[y1 * sw + x0]!;
      const v11 = bgSmall[y1 * sw + x1]!;
      bg[y * w + x] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
    }
  }

  const WHITE_LEVEL = 0.86;
  const BLACK_LEVEL = 0.38;
  const GAMMA = 1.25;
  const norm = new Uint8Array(n);
  let inkRemovedCount = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const r = rgb[o]!;
    const g = rgb[o + 1]!;
    const b = rgb[o + 2]!;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = mx - mn;
    // 去彩色手写：基于原始彩色像素判定，直接输出纯白。不能在背景估计之前把 RGB 漂白，
    // 否则阴影里的淡蓝纸底会变成白点、抬高局部背景估计，反而把周围阴影压成灰斑。
    if (removeInk && chroma >= 18 && mx >= 30 && chroma / mx >= 0.16) {
      norm[i] = 255;
      inkRemovedCount += 1;
      continue;
    }
    // 关闭去手写时，彩色大块内容（照片/色块/图表填充）不走阴影归一化，按原灰度保留，避免被漂白
    if (!removeInk && chroma >= 28) {
      norm[i] = gray[i]!;
      continue;
    }
    const ratio = gray[i]! / Math.max(1, bg[i]!);
    let v = (ratio - BLACK_LEVEL) / (WHITE_LEVEL - BLACK_LEVEL);
    if (v <= 0) norm[i] = 0;
    else if (v >= 1) norm[i] = 255;
    else norm[i] = Math.round(255 * Math.pow(v, GAMMA));
  }

  // 笔画边缘增强（USM）
  const soft = boxBlurGray(norm, w, h, 1);
  const AMOUNT = 1.0;
  const out = Buffer.alloc(n * 3);
  for (let i = 0; i < n; i++) {
    let v = norm[i]! + AMOUNT * (norm[i]! - soft[i]!);
    if (v < 0) v = 0;
    else if (v > 255) v = 255;
    if (v >= 246) v = 255; // 背景纯白
    const o = i * 3;
    out[o] = v;
    out[o + 1] = v;
    out[o + 2] = v;
  }
  return { buffer: out, inkRemoved: n > 0 ? inkRemovedCount / n : 0 };
}

/**
 * 扫描预处理主入口。
 * @param input 原图字节（JPEG/PNG/WebP）
 */
export async function scanDocument(input: Buffer, opts: ScanOptions = {}): Promise<ScanResult> {
  const t0 = Date.now();
  const rotateDeg = opts.rotate ?? 0;
  const doCrop = opts.autoCrop !== false;
  const doEnhance = opts.enhance !== false;
  const doRemoveInk = opts.removeInk !== false;

  // 1) EXIF 自动摆正（sharp().rotate() 无参 = 按 EXIF Orientation 旋转）；再叠加手动旋转
  let oriented: Buffer;
  try {
    oriented = await sharp(input, { failOn: "none" }).rotate().toBuffer();
    if (rotateDeg) oriented = await sharp(oriented).rotate(rotateDeg).toBuffer();
  } catch {
    // 解码失败（损坏/非常见格式）→ 交给调用方报错
    throw new Error("图片解码失败，无法扫描");
  }

  // 2) 限制处理分辨率并转成 RGB 原始像素（后续裁切/增强都基于它）
  const bounded = await sharp(oriented)
    .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const srcW = bounded.info.width;
  const srcH = bounded.info.height;
  const channels = bounded.info.channels;
  // 兜底：非 3 通道（理论不会出现，因为上面 removeAlpha + srgb）→ 直接返回原图
  if (channels !== 3) {
    const buf = await sharp(oriented).jpeg({ quality: 86 }).toBuffer();
    const meta = await sharp(buf).metadata();
    return {
      buffer: buf,
      width: meta.width ?? srcW,
      height: meta.height ?? srcH,
      cropped: false,
      cropQuad: null,
      quality: { ok: true, blurScore: 0, brightness: 0, reason: null },
      inkRemoved: 0,
      durationMs: Date.now() - t0,
    };
  }

  // 2.5) 拍摄质量评估（缩略灰度图）：清晰度 = 拉普拉斯方差，亮度 = 均值，分辨率 = 摆正后原图短边
  const orientedMeta = await sharp(oriented).metadata();
  const origW = orientedMeta.width ?? srcW;
  const origH = orientedMeta.height ?? srcH;
  let quality: ScanQuality = { ok: true, blurScore: 0, brightness: 0, reason: null };
  try {
    const qual = await sharp(oriented)
      .resize({ width: DETECT_WIDTH, withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const qw = qual.info.width;
    const qh = qual.info.height;
    let sum = 0;
    for (let i = 0; i < qual.data.length; i++) sum += qual.data[i]!;
    const brightness = qual.data.length > 0 ? sum / qual.data.length : 0;
    const blurScore = laplacianVariance(qual.data, qw, qh);
    let reason: ScanQuality["reason"] = null;
    if (brightness < 45) reason = "too_dark";
    else if (Math.min(origW, origH) < 480) reason = "too_small";
    else if (brightness > 246 && blurScore < 15) reason = "too_bright";
    else if (blurScore < 100) reason = "blurry";
    quality = { ok: reason === null, blurScore: Math.round(blurScore * 10) / 10, brightness: Math.round(brightness * 10) / 10, reason };
  } catch {
    quality = { ok: true, blurScore: 0, brightness: 0, reason: null };
  }

  // 2.6) 去彩色手写：
  // - 开启扫描增强时，去手写并入 enhancePixels（基于原始彩色像素判定，避免漂白点抬高背景估计产生灰斑）
  // - 不增强时（enhance=false）直接漂白后输出彩色 JPEG
  let inkRemoved = 0;
  if (!doEnhance && doRemoveInk) {
    try {
      inkRemoved = Math.round(removeColoredInk(bounded.data, srcW, srcH) * 1000) / 1000;
    } catch {
      inkRemoved = 0;
    }
  }

  // 3) 纸页检测（缩略灰度图）
  let quadNorm: Quad | null = null;
  let processed: Buffer = bounded.data;
  let outW = srcW;
  let outH = srcH;
  let cropped = false;

  if (doCrop) {
    try {
      const det = await sharp(oriented)
        .resize({ width: DETECT_WIDTH, withoutEnlargement: true })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const dw = det.info.width;
      const dh = det.info.height;
      quadNorm = detectPageQuad(det.data, dw, dh);
    } catch {
      quadNorm = null;
    }

    if (quadNorm) {
      // 归一化四边形映射到处理分辨率像素坐标
      const q: Quad = {
        tl: { x: quadNorm.tl.x * srcW, y: quadNorm.tl.y * srcH },
        tr: { x: quadNorm.tr.x * srcW, y: quadNorm.tr.y * srcH },
        br: { x: quadNorm.br.x * srcW, y: quadNorm.br.y * srcH },
        bl: { x: quadNorm.bl.x * srcW, y: quadNorm.bl.y * srcH },
      };
      const dist = (p: Pt, r: Pt): number => Math.hypot(p.x - r.x, p.y - r.y);
      const topW = dist(q.tl, q.tr);
      const botW = dist(q.bl, q.br);
      const leftH = dist(q.tl, q.bl);
      const rightH = dist(q.tr, q.br);
      let cw = Math.round((topW + botW) / 2);
      let chh = Math.round((leftH + rightH) / 2);
      const ratio = cw / Math.max(chh, 1);
      // 尺寸/长宽比合理性校验；不合理则不裁切
      if (cw >= 200 && chh >= 200 && ratio > 0.2 && ratio < 5) {
        const scale = Math.min(1, MAX_EDGE / Math.max(cw, chh));
        cw = Math.round(cw * scale);
        chh = Math.round(chh * scale);
        try {
          processed = warpQuad(bounded.data, srcW, srcH, q, cw, chh);
          outW = cw;
          outH = chh;
          cropped = true;
        } catch {
          quadNorm = null;
        }
      } else {
        quadNorm = null;
      }
    }
  }

  // 4) 扫描增强（去彩色手写 + 灰度 + 去阴影纯白底 + 笔画边缘增强）+ 输出 JPEG
  let outPixels = processed;
  if (doEnhance) {
    try {
      const enhanced = enhancePixels(processed, outW, outH, doRemoveInk);
      outPixels = enhanced.buffer;
      inkRemoved = Math.round(enhanced.inkRemoved * 1000) / 1000;
    } catch {
      outPixels = processed;
    }
  }
  const out = await sharp(outPixels, { raw: { width: outW, height: outH, channels: 3 } })
    .jpeg({ quality: 88 })
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: out.data,
    width: out.info.width,
    height: out.info.height,
    cropped,
    cropQuad: cropped && quadNorm ? [quadNorm.tl, quadNorm.tr, quadNorm.br, quadNorm.bl] : null,
    quality,
    inkRemoved,
    durationMs: Date.now() - t0,
  };
}
