import type { PrismaClient } from "@prisma/client";
import type { QuestionOption, NormalizedBox } from "@xueyu/shared";
import type { CollectionRecord, QuestionRecord, QuestionStore } from "./service.js";

/**
 * Prisma 实现：错题集 / 题目存储。
 * JSON 字段（options/knowledgePoints/tags/cropBox）在数据库是 JSONB，这里做类型断言转换。
 */

type RawQuestion = {
  id: string;
  collectionId: string;
  userId: string;
  sourceImageId: string | null;
  cropBox: unknown;
  questionNumber: string;
  stem: string;
  options: unknown;
  subject: string | null;
  questionType: string | null;
  answer: string | null;
  analysis: string | null;
  knowledgePoints: unknown;
  errorReason: string | null;
  tags: unknown;
  rawOcrText: string | null;
  status: string;
  masteryStatus: string;
  aiGenerated: boolean;
  aiModel: string | null;
  aiGeneratedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

function toRecord(r: RawQuestion): QuestionRecord {
  return {
    ...r,
    cropBox: (r.cropBox as NormalizedBox | null) ?? null,
    options: (r.options as QuestionOption[]) ?? [],
    knowledgePoints: (r.knowledgePoints as string[]) ?? [],
    tags: (r.tags as string[]) ?? [],
    status: r.status as QuestionRecord["status"],
    masteryStatus: r.masteryStatus as QuestionRecord["masteryStatus"],
  };
}

function toAiLog(row: {
  id: string;
  collectionId: string;
  userId: string;
  taskType: string;
  scope: string;
  instruction: string;
  before: unknown;
  after: unknown;
  diff: unknown;
  applied: boolean;
  undone: boolean;
  baseVersion: number;
  provider: string | null;
  model: string | null;
  durationMs: number | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    collectionId: row.collectionId,
    userId: row.userId,
    taskType: row.taskType as "ANSWER_ANALYSIS" | "DOC_EDIT",
    scope: row.scope,
    instruction: row.instruction,
    before: row.before,
    after: row.after,
    diff: (row.diff as unknown[]) ?? [],
    applied: row.applied,
    undone: row.undone,
    baseVersion: row.baseVersion,
    provider: row.provider,
    model: row.model,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  };
}

function toCollection(c: {
  id: string;
  userId: string;
  title: string;
  subject: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}): CollectionRecord {
  return { id: c.id, userId: c.userId, title: c.title, subject: c.subject, version: c.version, createdAt: c.createdAt, updatedAt: c.updatedAt };
}

/** 把领域字段转成 Prisma 可写入的值（JSON 字段保持原样对象即可） */
function toPrismaData(patch: Partial<Omit<QuestionRecord, "id" | "collectionId" | "userId" | "createdAt" | "updatedAt">>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const keys = [
    "questionNumber",
    "stem",
    "options",
    "subject",
    "questionType",
    "answer",
    "analysis",
    "knowledgePoints",
    "errorReason",
    "tags",
    "rawOcrText",
    "cropBox",
    "sourceImageId",
    "status",
    "masteryStatus",
    "aiGenerated",
    "aiModel",
    "aiGeneratedAt",
  ] as const;
  for (const k of keys) {
    if (patch[k] !== undefined) data[k] = patch[k];
  }
  return data;
}

export function createPrismaQuestionStore(prisma: PrismaClient): QuestionStore {
  // 答案解析缓存键（内存保存；进程重启后首次生成会重新调用模型，可接受）
  const aiInputHashes = new Map<string, string>();
  return {
    async createCollection(data) {
      const c = await prisma.collection.create({ data: { userId: data.userId, title: data.title, subject: data.subject } });
      return toCollection(c);
    },
    async findCollection(id) {
      const c = await prisma.collection.findUnique({ where: { id } });
      return c ? toCollection(c) : null;
    },
    async listCollections(userId) {
      const list = await prisma.collection.findMany({ where: { userId }, orderBy: { updatedAt: "desc" } });
      return list.map(toCollection);
    },
    async updateCollection(id, patch) {
      const c = await prisma.collection.update({
        where: { id },
        data: {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
        },
      });
      return toCollection(c);
    },
    async deleteCollection(id) {
      await prisma.collection.delete({ where: { id } });
    },
    async bumpVersion(id) {
      const c = await prisma.collection.update({ where: { id }, data: { version: { increment: 1 } } });
      return toCollection(c);
    },
    async createQuestion(data) {
      const q = await prisma.question.create({
        data: {
          collectionId: data.collectionId,
          userId: data.userId,
          sourceImageId: data.sourceImageId,
          cropBox: data.cropBox as never,
          questionNumber: data.questionNumber,
          stem: data.stem,
          options: data.options as never,
          subject: data.subject,
          questionType: data.questionType,
          answer: data.answer,
          analysis: data.analysis,
          knowledgePoints: data.knowledgePoints as never,
          errorReason: data.errorReason,
          tags: data.tags as never,
          rawOcrText: data.rawOcrText,
          status: data.status,
          masteryStatus: data.masteryStatus,
          aiGenerated: data.aiGenerated,
          aiModel: data.aiModel,
          aiGeneratedAt: data.aiGeneratedAt,
        },
      });
      return toRecord(q as unknown as RawQuestion);
    },
    async findQuestion(id) {
      const q = await prisma.question.findUnique({ where: { id } });
      return q ? toRecord(q as unknown as RawQuestion) : null;
    },
    async listQuestions(collectionId) {
      const list = await prisma.question.findMany({ where: { collectionId }, orderBy: { createdAt: "asc" } });
      return list.map((q) => toRecord(q as unknown as RawQuestion));
    },
    async listQuestionsByUser(userId) {
      const list = await prisma.question.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
      return list.map((q) => toRecord(q as unknown as RawQuestion));
    },
    async updateQuestion(id, patch) {
      const q = await prisma.question.update({ where: { id }, data: toPrismaData(patch) as never });
      return toRecord(q as unknown as RawQuestion);
    },
    async deleteQuestion(id) {
      await prisma.question.delete({ where: { id } });
    },
    async countQuestions(collectionId) {
      return prisma.question.count({ where: { collectionId } });
    },
    getAiInputHash(questionId) {
      return aiInputHashes.get(questionId) ?? null;
    },
    setAiInputHash(questionId, hash) {
      aiInputHashes.set(questionId, hash);
    },
    async appendAiLog(data) {
      const row = await prisma.aiEditLog.create({
        data: {
          ...(data.id ? { id: data.id } : {}),
          collectionId: data.collectionId,
          userId: data.userId,
          taskType: data.taskType,
          scope: data.scope,
          instruction: data.instruction,
          before: data.before as never,
          after: data.after as never,
          diff: data.diff as never,
          applied: data.applied,
          baseVersion: data.baseVersion ?? 1,
          provider: data.provider,
          model: data.model ?? null,
          durationMs: data.durationMs ?? null,
        },
      });
      return toAiLog(row);
    },
    async listAiLogs(collectionId, userId) {
      const rows = await prisma.aiEditLog.findMany({
        where: { collectionId, userId, taskType: "DOC_EDIT" },
        orderBy: { createdAt: "asc" },
      });
      return rows.map(toAiLog);
    },
    async findAiLog(id) {
      const row = await prisma.aiEditLog.findUnique({ where: { id } });
      return row ? toAiLog(row) : null;
    },
    async updateAiLog(id, patch) {
      const row = await prisma.aiEditLog.update({ where: { id }, data: patch });
      return toAiLog(row);
    },
    async saveDocSnapshot(collectionId, snapshot) {
      // 用 DocumentBlock 表保存整集文档快照：每集一个元块 type=TITLE（文档标题）+ 每个块一行
      // 简化：快照作为一条 JSON 存在 DocumentBlock（questionId=null, type=TITLE, order=-1）的 format 字段
      const existing = await prisma.documentBlock.findMany({
        where: { collectionId, questionId: null, order: -1 },
      });
      const payload = JSON.stringify(snapshot);
      if (existing.length > 0) {
        await prisma.documentBlock.update({
          where: { id: existing[0]!.id },
          data: { content: payload, format: { kind: "doc_snapshot" } as never },
        });
      } else {
        await prisma.documentBlock.create({
          data: {
            collectionId,
            questionId: null,
            type: "TITLE",
            content: payload,
            order: -1,
            format: { kind: "doc_snapshot" } as never,
          },
        });
      }
    },
    async loadDocSnapshot(collectionId) {
      const row = await prisma.documentBlock.findFirst({
        where: { collectionId, questionId: null, order: -1 },
        orderBy: { createdAt: "desc" },
      });
      if (!row) return null;
      try {
        return JSON.parse(row.content) as { blocks: unknown[]; title: string };
      } catch {
        return null;
      }
    },
    async listQuestionsSince(userId, since) {
      const list = await prisma.question.findMany({
        where: { userId, ...(since ? { updatedAt: { gt: since } } : {}) },
        orderBy: { updatedAt: "asc" },
      });
      return list.map((q) => toRecord(q as unknown as RawQuestion));
    },
  };
}
