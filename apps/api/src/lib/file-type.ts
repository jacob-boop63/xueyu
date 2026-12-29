import { AppError } from "./errors.js";

/**
 * 文件头魔数识别：不信任客户端声明的 Content-Type，服务端按字节判断真实类型。
 * 支持 JPG / PNG / WebP（与 shared ALLOWED_IMAGE_MIME 一致）。
 */
export type DetectedImageType = "image/jpeg" | "image/png" | "image/webp";

export function detectImageMime(buf: Buffer): DetectedImageType | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  )
    return "image/png";
  // WebP: "RIFF"…"WEBP"
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";

  return null;
}

/** 校验上传内容：类型必须在白名单，且与声明类型一致；返回识别结果 */
export function assertAllowedImage(buf: Buffer, declaredMime?: string): DetectedImageType {
  const detected = detectImageMime(buf);
  if (!detected) {
    throw AppError.unsupportedMedia("文件内容不是受支持的图片（仅支持 JPG/PNG/WebP）");
  }
  if (declaredMime && declaredMime !== detected) {
    throw AppError.unsupportedMedia(`声明类型 ${declaredMime} 与文件实际类型 ${detected} 不一致`);
  }
  return detected;
}

/** 从 PNG / JPEG 字节读取图片宽高（用于后续裁剪坐标与导出） */
export function readImageSize(buf: Buffer, mime: DetectedImageType): { width: number; height: number } | null {
  try {
    if (mime === "image/png" && buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mime === "image/jpeg") {
      // 扫描 SOF0/SOF2 段
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i += 1;
          continue;
        }
        const marker = buf[i + 1]!;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        if (i + 4 > buf.length) break;
        const len = buf.readUInt16BE(i + 2);
        // SOF0-SOF3 / SOF5-SOF7 / SOF9-SOF11 / SOF13-SOF15
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buf.readUInt16BE(i + 5);
          const width = buf.readUInt16BE(i + 7);
          if (width > 0 && height > 0) return { width, height };
        }
        i += 2 + len;
      }
      return null;
    }
    if (mime === "image/webp") {
      // RIFF....WEBP + chunk header(4) + payload(>=10)
      if (buf.length < 30) return null;
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X" && buf.length >= 30) {
        const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
        const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
        return { width, height };
      }
      if (chunk === "VP8 " && buf.length >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunk === "VP8L" && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    return null;
  } catch {
    return null;
  }
}
