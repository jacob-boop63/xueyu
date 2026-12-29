import type { FastifyInstance } from "fastify";
import { proposeDocEditSchema } from "@xueyu/shared";
import { getPrismaClient } from "../../lib/prisma.js";
import { createPrismaQuestionStore } from "../collections/store.prisma.js";
import { createMemoryQuestionStore } from "../collections/service.js";
import type { QuestionStore } from "../collections/service.js";
import { buildAiAdapters } from "../../adapters/ai/openai-compatible.js";
import { DocumentService, describeBlocks } from "./service.js";

/**
 * 文档模块路由（/api/v1/collections/:id/doc...）。
 * - GET  /doc                       取文档快照（块列表）
 * - GET  /doc/versions              版本记录（AiEditLog 列表，排除答案采纳）
 * - POST /doc/ai-edit/propose       指令调节 → 返回 diff 预览（不修改文档）
 * - POST /doc/ai-edit/:logId/apply  用户确认后应用（写回题目 + 版本+1）
 * - POST /doc/ai-edit/:logId/undo   撤销
 * - POST /doc/ai-edit/:logId/redo   重做
 *
 * 约定：所有 AI 建议都必须先 propose（不落库改动），用户确认后才 apply；撤销/重做基于日志快照。
 */
export async function documentsRoutes(app: FastifyInstance): Promise<void> {
  const store: QuestionStore =
    app.questionStore ?? (app.questionStoreMode === "memory" ? createMemoryQuestionStore() : createPrismaQuestionStore(getPrismaClient()));

  const adapters =
    app.aiAdapters ?? buildAiAdapters({ aiMode: app.config.aiMode, aiProviders: app.config.aiProviders });
  // 调试：记录可用适配器数量（不含密钥）
  // 文档调节任务用的 Provider：AI_TASK_DOC_EDIT_PROVIDER > 第一个（AI_PROVIDER=mock 时无）
  const resolveAdapter = () => {
    if (app.config.aiMode === "mock") return null;
    const wantName =
      app.config.aiMode !== "auto" ? app.config.aiMode : app.config.aiTaskDocEditProvider;
    if (wantName) return adapters.find((a) => a.name === wantName) ?? null;
    return adapters[0] ?? null;
  };
  const docs = new DocumentService(store, { resolveAdapter, allowFallback: true });

  const auth = { preHandler: [app.authenticate] };

  app.get("/collections/:id/doc", auth, async (request) => {
    const { id } = request.params as { id: string };
    const { snapshot, version } = await docs.getDoc(request.user.sub, id);
    return {
      data: {
        collectionId: id,
        version,
        title: snapshot.title,
        blocks: snapshot.blocks,
        view: describeBlocks(snapshot),
      },
    };
  });

  app.get("/collections/:id/doc/versions", auth, async (request) => {
    const { id } = request.params as { id: string };
    const versions = await docs.listVersions(request.user.sub, id);
    return { data: versions };
  });

  app.post("/collections/:id/doc/ai-edit/propose", auth, async (request) => {
    const { id } = request.params as { id: string };
    const input = proposeDocEditSchema.parse(request.body);
    const proposal = await docs.propose(request.user.sub, id, input);
    request.log.info(
      { docEdit: true, mode: proposal.mode, provider: proposal.provider, diffCount: proposal.diff.length },
      "文档调节建议已生成",
    );
    return { data: proposal };
  });

  app.post("/collections/:id/doc/ai-edit/:logId/apply", auth, async (request) => {
    const { id, logId } = request.params as { id: string; logId: string };
    const res = await docs.apply(request.user.sub, id, logId);
    return { data: res };
  });

  app.post("/collections/:id/doc/ai-edit/:logId/undo", auth, async (request) => {
    const { id, logId } = request.params as { id: string; logId: string };
    const res = await docs.undo(request.user.sub, id, logId);
    return { data: res };
  });

  app.post("/collections/:id/doc/ai-edit/:logId/redo", auth, async (request) => {
    const { id, logId } = request.params as { id: string; logId: string };
    const res = await docs.redo(request.user.sub, id, logId);
    return { data: res };
  });
}
