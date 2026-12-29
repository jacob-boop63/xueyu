import { z } from "zod";

/** 归一化裁剪框（0~1） */
export const boxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

export const optionSchema = z.union([
  z.string(),
  z.object({ label: z.string().min(1).max(4), text: z.string() }),
]);

export const masteryStatusSchema = z.enum(["UNKNOWN", "NEW", "WRONG", "MASTERED"]);
export const questionStatusSchema = z.enum(["PENDING", "CONFIRMED", "NEEDS_REVIEW"]);

/** 创建错题集 */
export const createCollectionSchema = z.object({
  title: z.string().trim().min(1, "标题不能为空").max(60, "标题最多 60 字"),
  subject: z.string().trim().max(20).nullable().optional(),
});

export const updateCollectionSchema = z.object({
  title: z.string().trim().min(1).max(60).optional(),
  subject: z.string().trim().max(20).nullable().optional(),
});

/** 保存题目（确认后入库）；force=true 表示用户已确认「仍然保存」（跳过重复拦截） */
export const saveQuestionSchema = z.object({
  collectionId: z.string().min(1),
  questionNumber: z.string().trim().max(30).default(""),
  stem: z.string().trim().max(8000).default(""),
  options: z.array(optionSchema).max(40).default([]),
  subject: z.string().trim().max(20).nullable().optional(),
  questionType: z.string().trim().max(30).nullable().optional(),
  answer: z.string().max(8000).nullable().optional(),
  analysis: z.string().max(20000).nullable().optional(),
  knowledgePoints: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  errorReason: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(30).default([]),
  rawOcrText: z.string().max(20000).nullable().optional(),
  cropBox: boxSchema.nullable().optional(),
  sourceImageId: z.string().nullable().optional(),
  masteryStatus: masteryStatusSchema.nullable().optional(),
  status: questionStatusSchema.nullable().optional(),
  force: z.boolean().optional(),
});

export type SaveQuestionSchemaInput = z.infer<typeof saveQuestionSchema>;

/** 更新题目（部分字段） */
export const updateQuestionSchema = z.object({
  questionNumber: z.string().trim().max(30).optional(),
  stem: z.string().trim().max(8000).optional(),
  options: z.array(optionSchema).max(40).optional(),
  subject: z.string().trim().max(20).nullable().optional(),
  questionType: z.string().trim().max(30).nullable().optional(),
  answer: z.string().max(8000).nullable().optional(),
  analysis: z.string().max(20000).nullable().optional(),
  knowledgePoints: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  errorReason: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(30).optional(),
  status: questionStatusSchema.optional(),
  masteryStatus: masteryStatusSchema.optional(),
});

export type UpdateQuestionSchemaInput = z.infer<typeof updateQuestionSchema>;

/** 合并重复题：把 sourceQuestionId 合并进目标题（保留目标题，来源题删除或标记） */
export const mergeQuestionSchema = z.object({
  sourceQuestionId: z.string().min(1),
});

/** 同步问候：客户端带上本地有变化的题目列表（LWW 简单冲突策略） */
export const syncPushSchema = z.object({
  collectionId: z.string().min(1),
  items: z
    .array(
      z.object({
        clientId: z.string().min(1),
        updatedAt: z.string(),
        payload: updateQuestionSchema,
      }),
    )
    .max(200),
});

export const syncPullQuerySchema = z.object({
  since: z.string().optional(),
});
