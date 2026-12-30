import type { FastifyInstance } from "fastify";
import {
  createCollectionSchema,
  mergeQuestionSchema,
  saveQuestionSchema,
  syncPushSchema,
  updateCollectionSchema,
  updateQuestionSchema,
} from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";
import { writeDevLog } from "../../lib/devlog.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { createPrismaQuestionStore } from "./store.prisma.js";
import { createMemoryQuestionStore, QuestionService } from "./service.js";

/**
 * 错题集模块路由（/api/v1/collections、/api/v1/questions、/api/v1/sync）。
 * 全部需要登录（Bearer JWT），越权访问统一 404（不暴露资源是否存在）。
 */
export async function collectionsRoutes(app: FastifyInstance): Promise<void> {
  const store = app.questionStore ?? (app.questionStoreMode === "memory" ? createMemoryQuestionStore() : createPrismaQuestionStore(getPrismaClient()));
  const service = new QuestionService(store);
  // 题目数与摘要需要集合列表的计数，这里提供简单聚合（内存/Prisma 通用：listCollections + listQuestions）
  const auth = { preHandler: [app.authenticate] };

  // ---------- 集合 ----------
  app.post("/collections", auth, async (request, reply) => {
    const input = createCollectionSchema.parse(request.body);
    const c = await service.createCollection(request.user.sub, input);
    return reply.status(201).send({ data: c });
  });

  app.get("/collections", auth, async (request) => {
    const list = await service.listCollections(request.user.sub);
    // 附带题目数量（列表页展示）
    const withCount = await Promise.all(
      list.map(async (c) => ({ ...c, questionCount: (await store.countQuestions(c.id)) })),
    );
    return { data: withCount };
  });

  app.get("/collections/:id", auth, async (request) => {
    const { id } = request.params as { id: string };
    const c = await service.getCollection(request.user.sub, id);
    const questions = await store.listQuestions(id);
    return { data: { ...c, questions } };
  });

  app.patch("/collections/:id", auth, async (request) => {
    const { id } = request.params as { id: string };
    const input = updateCollectionSchema.parse(request.body);
    const c = await service.updateCollection(request.user.sub, id, input);
    return { data: c };
  });

  app.delete("/collections/:id", auth, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.deleteCollection(request.user.sub, id);
    return reply.status(204).send();
  });

  // ---------- 题目（属于集合） ----------
  app.post("/collections/:id/questions", auth, async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = saveQuestionSchema.parse({ ...(request.body as object), collectionId: id });
    const result = await service.saveQuestion(request.user.sub, input);
    writeDevLog(app.config, "server", {
      kind: "question_save",
      collectionId: id,
      saved: result.saved,
      questionId: result.saved ? result.question.id : null,
      questionNumber: input.questionNumber,
      stemPreview: input.stem.slice(0, 200),
      optionsCount: input.options.length,
      sourceImageId: input.sourceImageId ?? null,
      cropBox: input.cropBox ?? null,
      rawOcrTextLen: input.rawOcrText?.length ?? 0,
      duplicateCount: result.duplicates.length,
    });
    if (!result.saved) {
      // 命中重复且未 force：409 + duplicates，客户端弹「合并/跳过/仍保存」
      return reply.status(409).send({
        error: {
          code: "DUPLICATE_QUESTION",
          message: "疑似与已有题目重复",
          details: { duplicates: result.duplicates },
          requestId: request.id,
        },
      });
    }
    return reply.status(201).send({ data: { question: result.question, duplicates: result.duplicates } });
  });

  app.get("/collections/:id/questions", auth, async (request) => {
    const { id } = request.params as { id: string };
    const questions = await service.listQuestions(request.user.sub, id);
    return { data: questions };
  });

  // ---------- 题目（独立资源） ----------
  app.get("/questions/:id", auth, async (request) => {
    const { id } = request.params as { id: string };
    return { data: await service.getQuestion(request.user.sub, id) };
  });

  app.patch("/questions/:id", auth, async (request) => {
    const { id } = request.params as { id: string };
    const input = updateQuestionSchema.parse(request.body);
    const q = await service.updateQuestion(request.user.sub, id, input);
    return { data: q };
  });

  app.delete("/questions/:id", auth, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.deleteQuestion(request.user.sub, id);
    return reply.status(204).send();
  });

  app.post("/questions/:id/merge", auth, async (request) => {
    const { id } = request.params as { id: string };
    const input = mergeQuestionSchema.parse(request.body);
    const q = await service.mergeQuestion(request.user.sub, id, input.sourceQuestionId);
    return { data: q };
  });

  // ---------- 云端同步 ----------
  app.get("/sync/pull", auth, async (request) => {
    const { since } = request.query as { since?: string };
    const result = await service.pull(request.user.sub, since);
    return { data: result };
  });

  app.post("/sync/push", auth, async (request) => {
    const input = syncPushSchema.parse(request.body);
    const result = await service.push(request.user.sub, input.collectionId, input.items);
    return { data: result };
  });

  void AppError;
}
