import sharp from "sharp";

/**
 * 文档扫描预处理（拍照 → 纸页边缘检测裁切 → 灰度/对比度/锐化增强 → JPEG）。
 *
 * 目标：在送给 DeepSeek 视觉 OCR 之前，把「随手拍的照片」尽量变成「扫描件」：
 *   1) 按 EXIF 自动摆正（sharp.rotate() 无参）+ 可选手动旋转
 *   2) 自动检测纸页四个角（Otsu 阈值 + 最大亮连通域 + 极值角点），透视矫正裁切
 *   3) 灰度化 + 归一化对比度 + 锐化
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
 * 去彩色手写：把高饱和度的彩色像素（红笔/蓝笔/荧光笔等）漂白。
 * 印刷体黑字与纸张都是低饱和度，不会被误伤；灰色彩色印刷（如彩色底纹）饱和度低也会保留。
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
    // 饱和度高（彩色）+ 足够亮（不是深色印刷字）→ 判为彩色笔迹，漂白为纸白
    if (mx > 55 && mx - mn > 45) {
      const sat = (mx - mn) / mx;
      if (sat > 0.38) {
        rgb[o] = 255;
        rgb[o + 1] = 255;
        rgb[o + 2] = 255;
        removed += 1;
      }
    }
  }
  return total > 0 ? removed / total : 0;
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

  // 2.6) 去彩色手写（在裁切/增强前的 RGB 上做；只漂白高饱和彩色笔迹）
  let inkRemoved = 0;
  if (doRemoveInk) {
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

  // 4) 扫描增强（灰度 + 对比度归一化 + 锐化）+ 输出 JPEG
  let pipe = sharp(processed, { raw: { width: outW, height: outH, channels: 3 } });
  if (doEnhance) {
    pipe = pipe.greyscale().normalise().sharpen({ sigma: 1.1 });
  }
  const out = await pipe.jpeg({ quality: 86 }).toBuffer({ resolveWithObject: true });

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
