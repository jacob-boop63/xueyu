import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { getPrismaClient } from "../../lib/prisma.js";
import { createPrismaQuestionStore } from "../collections/store.prisma.js";
import { createMemoryQuestionStore, QuestionService, type QuestionStore } from "../collections/service.js";
import type { AiAdapter } from "../../adapters/ai/types.js";
import { buildAiAdapters } from "../../adapters/ai/openai-compatible.js";
import { AnswerAiService, MockAiAdapter } from "./service.js";

const generateSchema = z.object({
  /** true = 忽略缓存强制重新生成 */
  regenerate: z.boolean().optional(),
});

const applySchema = z.object({
  answer: z.string().max(8000).optional(),
  analysis: z.string().max(20000).optional(),
  knowledgePoints: z.array(z.string().max(60)).max(30).optional(),
  errorReason: z.string().max(2000).optional(),
  solutionSteps: z.array(z.string().max(2000)).max(50).optional(),
});

/**
 * AI 模块路由（/api/v1/questions/:id/ai/...）。
 * - POST /ai/answer-analysis          生成参考答案+解析（结构化 JSON，含缓存判断/重试/降级标注）
 * - POST /ai/answer-analysis/apply    采纳（可带人工编辑后的内容）→ 写回题目 + AiEditLog(applied=true)
 * - POST /ai/answer-analysis/discard  放弃 → AiEditLog(applied=false)
 *
 * 数据安全：发送给模型的内容仅题干/选项/科目标签等，不含用户身份信息；
 * 日志只记录 provider/model/耗时/是否成功，不记录题干与解析正文。
 */
export async function aiRoutes(app: FastifyInstance): Promise<void> {
  const qstore: QuestionStore =
    app.questionStore ?? (app.questionStoreMode === "memory" ? createMemoryQuestionStore() : createPrismaQuestionStore(getPrismaClient()));
  const questions = new QuestionService(qstore);

  // 多组 AI Provider：可注入（测试）或按配置构造；按任务（answer / doc_edit）解析
  const adapters: AiAdapter[] =
    app.aiAdapters ??
    buildAiAdapters({ aiMode: app.config.aiMode, aiProviders: app.config.aiProviders });
  const resolveByTask = (task: "answer" | "doc_edit"): AiAdapter | null => {
    if (app.config?.aiMode === "mock") return null;
    const wantName =
      app.config?.aiMode && app.config.aiMode !== "auto"
        ? app.config.aiMode
        : task === "answer"
          ? app.config?.aiTaskAnswerProvider
          : app.config?.aiTaskDocEditProvider;
    if (wantName) return adapters.find((a) => a.name === wantName) ?? null;
    return adapters[0] ?? null;
  };

  const answerAi = new AnswerAiService({
    resolveAdapter: resolveByTask,
    mockAdapter: new MockAiAdapter(),
    allowFallback: true,
    retries: 1,
  });

  const auth = { preHandler: [app.authenticate] };

  app.post("/questions/:id/ai/answer-analysis", auth, async (request) => {
    const { id } = request.params as { id: string };
    const body = generateSchema.parse(request.body ?? {});
    const q = await questions.getQuestion(request.user.sub, id);

    // 缓存判断：题目已带有 AI 解析、模型一致、且未要求重新生成 → 直接返回缓存。
    // 额外：aiInputHash 记录生成时的题干/选项哈希，题干改过则缓存失效（避免返回过期的解析）。
    const adapter = resolveByTask("answer");
    const modelTag = adapter?.model ?? "mock";
    const inputHash = AnswerAiService.cacheKey(q, modelTag);
    const cacheValid =
      !body.regenerate &&
      q.analysis != null &&
      q.aiGenerated &&
      q.aiModel === modelTag &&
      q.aiGeneratedAt != null &&
      (qstore.getAiInputHash?.(id) ?? null) === inputHash;

    if (cacheValid) {
      // 直接返回题目上已保存的解析内容（不重复调用模型）
      return {
        data: {
          analysis: {
            answer: q.answer ?? "",
            analysis: q.analysis ?? "",
            knowledgePoints: q.knowledgePoints,
            errorReason: q.errorReason ?? "",
            solutionSteps: [],
          },
          mode: "real" as const,
          provider: "cached",
          model: q.aiModel ?? modelTag,
          durationMs: 0,
          cached: true,
          warnings: [],
        },
      };
    }

    const generated = await answerAi.generateAnswerAnalysis(q, { regenerate: body.regenerate });
    // 记录本次生成对应的题干哈希（采纳时写入，用于缓存失效判断）
    qstore.setAiInputHash?.(id, inputHash);

    request.log.info(
      {
        aiTask: "answer_analysis",
        mode: generated.mode,
        provider: generated.provider,
        model: generated.model,
        durationMs: generated.durationMs,
        cached: generated.cached,
      },
      "AI 答案解析生成完成",
    );

    return { data: generated };
  });

  app.post("/questions/:id/ai/answer-analysis/apply", auth, async (request) => {
    const { id } = request.params as { id: string };
    const patch = applySchema.parse(request.body ?? {});
    const before = await questions.getQuestion(request.user.sub, id);

    const afterPatch: Record<string, unknown> = {};
    if (patch.answer !== undefined) afterPatch.answer = patch.answer;
    if (patch.analysis !== undefined) afterPatch.analysis = patch.analysis;
    if (patch.knowledgePoints !== undefined) afterPatch.knowledgePoints = patch.knowledgePoints;
    if (patch.errorReason !== undefined) afterPatch.errorReason = patch.errorReason;
    // 记录 AI 生成标记与实际使用的模型（不含密钥）
    afterPatch.aiGenerated = true;
    afterPatch.aiModel = app.aiAdapters?.[0]?.model ?? resolveByTask("answer")?.model ?? "mock";
    afterPatch.aiGeneratedAt = new Date();
    // 采纳时把当前题干哈希写入缓存键（下次生成时若题干未变即可命中缓存）
    qstore.setAiInputHash?.(id, AnswerAiService.cacheKey(before, afterPatch.aiModel as string));

    const updated = await questions.updateQuestion(request.user.sub, id, afterPatch);

    // 审计日志（before/after 快照，不含 PII；不记录完整题干到日志系统）
    if (qstore.appendAiLog) {
      await qstore.appendAiLog({
        collectionId: before.collectionId,
        userId: request.user.sub,
        taskType: "ANSWER_ANALYSIS",
        scope: `question:${id}`,
        instruction: "采纳 AI 答案解析",
        before: { answer: before.answer, analysis: before.analysis, knowledgePoints: before.knowledgePoints, errorReason: before.errorReason },
        after: { answer: updated.answer, analysis: updated.analysis, knowledgePoints: updated.knowledgePoints, errorReason: updated.errorReason },
        diff: [
          ...(before.analysis !== updated.analysis ? [{ target: id, field: "analysis", before: before.analysis ?? "", after: updated.analysis ?? "" }] : []),
          ...(before.answer !== updated.answer ? [{ target: id, field: "answer", before: before.answer ?? "", after: updated.answer ?? "" }] : []),
        ],
        applied: true,
        provider: updated.aiModel ?? null,
      });
    }

    return { data: { question: updated } };
  });

  app.post("/questions/:id/ai/answer-analysis/discard", auth, async (request) => {
    const { id } = request.params as { id: string };
    const q = await questions.getQuestion(request.user.sub, id);
    if (qstore.appendAiLog) {
      await qstore.appendAiLog({
        collectionId: q.collectionId,
        userId: request.user.sub,
        taskType: "ANSWER_ANALYSIS",
        scope: `question:${id}`,
        instruction: "放弃 AI 答案解析",
        before: { answer: q.answer, analysis: q.analysis },
        after: { answer: q.answer, analysis: q.analysis },
        diff: [],
        applied: false,
        provider: null,
      });
    }
    return { data: { discarded: true } };
  });

  void AppError;
}
