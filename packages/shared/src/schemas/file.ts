import { z } from "zod";

/** 允许上传的图片类型（白名单，后端按此校验，防止任意文件入库） */
export const ALLOWED_IMAGE_MIME = ["image/jpeg", "image/png", "image/webp"] as const;

/** 允许「客户端→对象存储」直传的类型：图片 + Word 导出包 */
export const ALLOWED_UPLOAD_MIME = [...ALLOWED_IMAGE_MIME, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

/** 单张图片默认上限 10MB，可由 UPLOAD_MAX_BYTES 覆盖 */
export const DEFAULT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** 预签名上传请求（客户端先声明类型和大小，后端校验后签发 PUT URL） */
export const presignSchema = z.object({
  mimeType: z.enum(ALLOWED_UPLOAD_MIME, "仅支持 JPG/PNG/WebP 图片或 DOCX 文档"),
  size: z
    .number()
    .int()
    .positive("文件大小必须大于 0")
    .max(DEFAULT_UPLOAD_MAX_BYTES, "图片不能超过 10MB"),
  ownerType: z.enum(["QUESTION", "EXPORT", "USER"]).optional(),
  /** 可选：图片宽高，便于后续裁剪坐标换算 */
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export type PresignInput = z.infer<typeof presignSchema>;

/** 直传完成后确认（预签名直传需要客户端回传文件大小，后端校验真实大小） */
export const confirmUploadSchema = z.object({
  size: z.number().int().positive().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export type ConfirmUploadInput = z.infer<typeof confirmUploadSchema>;
