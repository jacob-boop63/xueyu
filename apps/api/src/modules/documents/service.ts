import { randomUUID } from "node:crypto";
import type { BlockType, DocDiffItem, DocEditProposal, DocScope, DocSnapshot, DocVersionItem, DocumentBlock } from "@xueyu/shared";
import { AppError } from "../../lib/errors.js";
import type { CollectionRecord, QuestionRecord, QuestionStore } from "../collections/service.js";
import { QuestionService } from "../collections/service.js";
import { blocksToQuestionPatches, buildDocumentBlocks, diffSnapshots, labelOf, parseQuestionBlockId } from "./blocks.js";
import { runLocalInstruction } from "./localEditor.js";
import type { AiAdapter, AiTaskInput } from "../../adapters/ai/types.js";
import { extractJsonObject } from "../../adapters/ai/prompts.js";

/**
 * 文档调节服务（阶段 6）：
 * 1. 文档化：集合标题 + 题目 → DocumentBlock[]（快照）
 * 2. 指令调节：按作用域（collection / question:<id> / block:<id>）生成「修改建议」
 *    - 有真实 AI 适配器（doc_edit 任务）→ 调 LLM 返回 JSON：{summary, edits:[{blockId, content}]}
 *    - 无 AI / LLM 失败 / 未命中 JSON → 本地规则兜底（明确标注 mode=rule/mock）
 *    - **只生成建议（proposal），不修改任何数据**
 * 3. 应用：用户确认后把 after 写回题目字段 + 保存快照，记录 AiEditLog(applied=true)，version+1
 * 4. 撤销/重做：以 log 的 before/after 快照恢复；以 undone 标记当前状态
 *
 * 数据安全：发给 LLM 的只有文档块文本（题目内容），不含用户身份信息；日志不记录正文。
 */

export interface DocAiOptions {
  resolveAdapter: () => AiAdapter | null;
  allowFallback?: boolean;
}

export class DocumentService {
  private readonly questions: QuestionService;

  constructor(
    private readonly store: QuestionStore,
    private readonly ai: DocAiOptions,
  ) {
    this.questions = new QuestionService(store);
  }

  // ---------- 读取 ----------
  async getDoc(userId: string, collectionId: string): Promise<{
    collection: CollectionRecord;
    snapshot: DocSnapshot;
    version: number;
  }> {
    const { collection, snapshot } = await this.currentSnapshot(userId, collectionId);
    return { collection, snapshot, version: collection.version };
  }

  private async currentSnapshot(userId: string, collectionId: string): Promise<{ collection: CollectionRecord; snapshot: DocSnapshot; questions: QuestionRecord[] }> {
    const collection = await this.questions.getCollection(userId, collectionId);
    const questions = await this.store.listQuestions(collectionId);
    const saved = await this.store.loadDocSnapshot?.(collectionId);
    if (saved && Array.isArray(saved.blocks) && saved.blocks.length > 0) {
      return { collection, snapshot: saved as DocSnapshot, questions };
    }
    const snapshot: DocSnapshot = {
      title: collection.title,
      blocks: buildDocumentBlocks(collection.title, questions),
    };
    return { collection, snapshot, questions };
  }

  async listVersions(userId: string, collectionId: string): Promise<DocVersionItem[]> {
    await this.questions.getCollection(userId, collectionId);
    const logs = (await this.store.listAiLogs?.(collectionId, userId)) ?? [];
    return logs.map((l) => ({
      logId: l.id,
      scope: l.scope,
      instruction: l.instruction,
      applied: l.applied,
      undone: Boolean(l.undone),
      baseVersion: l.baseVersion,
      createdAt: l.createdAt.toISOString(),
      provider: l.provider,
    }));
  }

  // ---------- 生成建议 ----------
  async propose(
    userId: string,
    collectionId: string,
    input: { scope: DocScope; instruction: string },
  ): Promise<DocEditProposal> {
    const { snapshot } = await this.currentSnapshot(userId, collectionId);
    const scope = input.scope;
    const scoped = scopeBlockIds(snapshot, scope);

    // 1) 优先真实 AI
    let result: { after: DocSnapshot; summary: string; mode: "real" | "mock"; provider: string; warnings: string[] } | null = null;
    const adapter = this.ai.resolveAdapter();
    if (adapter) {
      try {
        const after = await this.callLlm(adapter, snapshot, scope, input.instruction, scoped);
        if (after) {
          // 若模型返回「无法执行 / 无修改」但本地规则能确定性处理（如 统一题号/去答案/精简解析/标题改名），
          // 用本地规则兜底并明确标注（仍不自动应用，用户确认后才生效）
          const llmMadeChange = JSON.stringify(after.snapshot.blocks) !== JSON.stringify(snapshot.blocks);
          if (!llmMadeChange) {
            const local = runLocalInstruction(snapshot, input.instruction, scoped);
            const localChanged = JSON.stringify(local.snapshot.blocks) !== JSON.stringify(snapshot.blocks);
            if (local.rule && localChanged) {
              result = {
                after: local.snapshot,
                summary: `${local.summary}（模型未做修改，改用本地规则兜底）`,
                mode: "mock",
                provider: "local-rule",
                warnings: [`模型未产生修改（${after.summary.slice(0, 60)}），已用本地规则兜底，请核对后再应用`],
              };
            }
          }
          if (!result) result = {
            after: after.snapshot,
            summary: after.summary,
            mode: "real",
            provider: adapter.name,
            warnings: [],
          };
        } else {
          // LLM 调用成功但输出不是约定的 JSON 结构 → 回退本地规则并明确标注
          result = this.localFallback(
            snapshot,
            input.instruction,
            scoped,
            `AI Provider「${adapter.name}」输出不是约定的 JSON 结构，已回退为本地规则建议（模拟结果）`,
            true,
          );
        }
      } catch (err) {
        // 真实调用失败 → 继续走本地规则兜底，并在 warnings 说明
        const reason = describeError(err);
        result = this.localFallback(snapshot, input.instruction, scoped, `AI Provider「${adapter.name}」调用失败（${reason}），已改用本地规则生成建议`, true);
      }
    }
    if (!result) {
      result = this.localFallback(snapshot, input.instruction, scoped, "未配置真实 AI 模型，使用本地规则生成建议（模拟结果）", true);
    }

    // 2) 计算 diff（只报告发生变化/作用域内的块）
    const diffAll = diffSnapshots(snapshot, result.after);
    const diff: DocDiffItem[] = diffAll.map((d) => ({
      blockId: d.blockId,
      type: d.type,
      kind: d.kind,
      before: d.before,
      after: d.after,
      label: d.label,
    }));
    const warnings = [...result.warnings];
    if (diff.length === 0) warnings.push("该指令未产生任何修改（可能指令未识别或内容已满足）");

    // 3) 写提案日志（applied=false，待用户确认）
    const logId = `docedit_${randomUUID().slice(0, 10)}`;
    const log = await this.store.appendAiLog?.({
      id: logId,
      collectionId,
      userId,
      taskType: "DOC_EDIT",
      scope: serializeScope(scope),
      instruction: input.instruction,
      before: snapshot,
      after: result.after,
      diff,
      applied: false,
      provider: result.provider,
      baseVersion: (await this.questions.getCollection(userId, collectionId)).version,
    });
    void log;

    return {
      logId,
      scope,
      instruction: input.instruction,
      summary: result.summary,
      diff,
      applied: false,
      mode: result.mode,
      provider: result.provider,
      warnings,
      createdAt: new Date().toISOString(),
    };
  }

  private localFallback(
    snapshot: DocSnapshot,
    instruction: string,
    scopeBlockIdsList: string[] | undefined,
    warn: string,
    mock: boolean,
  ): { after: DocSnapshot; summary: string; mode: "real" | "mock"; provider: string; warnings: string[] } {
    void mock;
    const local = runLocalInstruction(snapshot, instruction, scopeBlockIdsList);
    if (!local.rule) {
      return {
        after: snapshot,
        summary: "未识别该指令",
        mode: "mock",
        provider: "local-rule",
        warnings: [warn, "本地规则支持：把解析改简洁、按知识点分组、统一题号格式、去掉答案只保留题干、标题改成XXX；更复杂的指令请配置真实 AI 模型"],
      };
    }
    return { after: local.snapshot, summary: local.summary, mode: "mock", provider: "local-rule", warnings: [warn] };
  }

  /** 调真实模型：只允许修改作用域内的块；返回新快照 */
  private async callLlm(
    adapter: AiAdapter,
    snapshot: DocSnapshot,
    scope: DocScope,
    instruction: string,
    scopedIds: string[] | undefined,
  ): Promise<{ snapshot: DocSnapshot; summary: string } | null> {
    const inScopeBlocks = snapshot.blocks.filter((b) => !scopedIds || scopedIds.includes(b.id));
    const payload = {
      instruction,
      scope: serializeScope(scope),
      blocks: inScopeBlocks.map((b) => ({ blockId: b.id, type: b.type, label: labelOf(b.type), content: b.content })),
    };
    const system = [
      "你是错题集文档编辑助手。根据用户指令，只允许修改作用域内的文档块，返回 json 对象。",
      `输出格式：{"summary":"一句话说明改了什么","edits":[{"blockId":"要修改的块id","content":"修改后的完整文本"}]}`,
      `规则：`,
      `- 只能使用输入里给出的 blockId；不修改的块不要输出；不要输出新增/删除块。`,
      `- content 是修改后的完整内容（不是 diff、不是片段）。`,
      `- 保持学科严谨，不改动题目题干中的事实条件，除非指令明确要求。`,
      `- 字段含义：STEM=题干、OPTIONS=选项、ANSWER=答案、ANALYSIS=解析、KNOWLEDGE_POINTS=知识点、ERROR_REASON=错因、TAGS=标签、TITLE=文档标题。`,
      `- 「去掉答案」= 把 ANSWER 块的 content 改成空字符串（edits 里给 {"blockId":"...","content":""}）。`,
      `- 块已经有题号前缀时才能统一；「按知识点分组」在不新增块的前提下只排顺序。`,
      `- 若指令与文档无关或无法修改，返回 {"summary":"无法执行：原因","edits":[]}。`,
    ].join("\n");
    const taskInput: AiTaskInput = {
      taskType: "DOC_EDIT",
      task: "doc_edit",
      system,
      user: `【指令】${instruction}\n【文档片段（JSON）】\n${JSON.stringify(payload)}`,
      jsonSchemaHint: '{"summary": string, "edits": [{"blockId": string, "content": string}]}',
    };
    const raw = await adapter.complete(taskInput);
    const obj = extractJsonObject(raw.text) as { summary?: unknown; edits?: unknown } | null;
    if (!obj || typeof obj.summary !== "string" || !Array.isArray(obj.edits)) return null;

    const allow = new Set(inScopeBlocks.map((b) => b.id));
    const byId = new Map(snapshot.blocks.map((b) => [b.id, b] as const));
    const nextBlocks = snapshot.blocks.map((b) => ({ ...b }));
    const index = new Map(nextBlocks.map((b) => [b.id, b] as const));
    let appliedCount = 0;

    for (const e of obj.edits) {
      const edit = e as { blockId?: unknown; content?: unknown };
      if (typeof edit.blockId !== "string" || typeof edit.content !== "string") continue;
      if (!allow.has(edit.blockId)) continue; // 作用域外一律忽略
      const target = byId.get(edit.blockId);
      if (!target) continue;
      index.get(target.id)!.content = edit.content;
      appliedCount += 1;
    }
    // 特殊：作用域为整集且指令是改标题 → 允许改 title 块（blockId=title 已在块列表内）
    if (appliedCount === 0) {
      return { snapshot: snapshot, summary: typeof obj.summary === "string" ? obj.summary : "未产生修改" };
    }
    return { snapshot: { ...snapshot, blocks: nextBlocks }, summary: typeof obj.summary === "string" ? obj.summary : "已生成修改建议" };
  }

  // ---------- 应用 / 撤销 / 重做 ----------
  /** 确认应用：把 after 快照写回题目 + 保存快照 + 标记 applied=true + version+1 */
  async apply(userId: string, collectionId: string, logId: string): Promise<{ version: number; snapshot: DocSnapshot }> {
    await this.questions.getCollection(userId, collectionId);
    const log = await this.store.findAiLog?.(logId);
    if (!log || log.collectionId !== collectionId || log.userId !== userId) throw AppError.notFound("调节记录不存在");
    if (log.taskType !== "DOC_EDIT") throw AppError.badRequest("不是文档调节记录");
    if (log.applied) throw AppError.conflict("该建议已经应用过");
    if (log.undone) throw AppError.conflict("该建议已被撤销，不能重复应用");

    const after = log.after as DocSnapshot;
    await this.writeSnapshotToQuestions(userId, collectionId, after);
    await this.store.saveDocSnapshot?.(collectionId, { blocks: after.blocks, title: after.title });
    // 标题（整集）同步
    if (after.title) await this.questions.updateCollection(userId, collectionId, { title: after.title });
    // 写回后更新的 version
    const bumped = await this.store.bumpVersion(collectionId);
    await this.store.updateAiLog?.(logId, { applied: true, undone: false });
    return { version: bumped.version, snapshot: after };
  }

  /** 撤销：恢复到 before 快照；标记 applied=false, undone=true */
  async undo(userId: string, collectionId: string, logId: string): Promise<{ version: number; snapshot: DocSnapshot }> {
    await this.questions.getCollection(userId, collectionId);
    const log = await this.store.findAiLog?.(logId);
    if (!log || log.collectionId !== collectionId || log.userId !== userId) throw AppError.notFound("调节记录不存在");
    if (!log.applied) throw AppError.badRequest("该记录尚未应用，无需撤销");
    if (log.undone) throw AppError.conflict("该记录已撤销");

    const before = log.before as DocSnapshot;
    await this.writeSnapshotToQuestions(userId, collectionId, before);
    await this.store.saveDocSnapshot?.(collectionId, { blocks: before.blocks, title: before.title });
    if (before.title) await this.questions.updateCollection(userId, collectionId, { title: before.title });
    const bumped = await this.store.bumpVersion(collectionId);
    await this.store.updateAiLog?.(logId, { applied: false, undone: true });
    return { version: bumped.version, snapshot: before };
  }

  /** 重做：重新应用 after 快照 */
  async redo(userId: string, collectionId: string, logId: string): Promise<{ version: number; snapshot: DocSnapshot }> {
    const log = await this.store.findAiLog?.(logId);
    if (!log || log.collectionId !== collectionId || log.userId !== userId) throw AppError.notFound("调节记录不存在");
    if (!log.undone) throw AppError.badRequest("该记录不处于已撤销状态，无需重做");

    const after = log.after as DocSnapshot;
    await this.writeSnapshotToQuestions(userId, collectionId, after);
    await this.store.saveDocSnapshot?.(collectionId, { blocks: after.blocks, title: after.title });
    if (after.title) await this.questions.updateCollection(userId, collectionId, { title: after.title });
    const bumped = await this.store.bumpVersion(collectionId);
    await this.store.updateAiLog?.(logId, { applied: true, undone: false });
    return { version: bumped.version, snapshot: after };
  }

  /** 把快照中的题目字段块写回 Question 表（只写有变化的字段） */
  private async writeSnapshotToQuestions(userId: string, collectionId: string, snapshot: DocSnapshot): Promise<void> {
    const patches = blocksToQuestionPatches(snapshot.blocks);
    const questions = await this.store.listQuestions(collectionId);
    for (const q of questions) {
      const patch = patches.get(q.id);
      if (!patch) continue;
      // 只保留可写字段（parseFieldValue 生成的字段名）
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        if (["stem", "options", "answer", "analysis", "knowledgePoints", "errorReason", "tags", "solutionSteps"].includes(k)) clean[k] = v;
      }
      // 写回题目，同时记录来源（AI 调节）
      clean.status = q.status;
      await this.store.updateQuestion(q.id, clean as never);
      void userId;
    }
  }
}

/** 把作用域换算为允许修改的块 id 集合；整集时返回 undefined（不限制） */
export function scopeBlockIds(snapshot: DocSnapshot, scope: DocScope): string[] | undefined {
  if (scope.kind === "collection") return undefined;
  if (scope.kind === "block") {
    // 段落级：允许该块 + 同题相邻字段？MVP：仅该块本身
    return snapshot.blocks.some((b) => b.id === scope.blockId) ? [scope.blockId] : [];
  }
  // 题目级：该题全部字段块
  const prefix = `q:${scope.questionId}:`;
  return snapshot.blocks.filter((b) => b.id.startsWith(prefix)).map((b) => b.id);
}

export function serializeScope(scope: DocScope): string {
  if (scope.kind === "collection") return "collection";
  if (scope.kind === "question") return `question:${scope.questionId}`;
  return `block:${scope.blockId}`;
}

export function parseScope(raw: string): DocScope {
  if (raw === "collection") return { kind: "collection" };
  if (raw.startsWith("question:")) return { kind: "question", questionId: raw.slice("question:".length) };
  if (raw.startsWith("block:")) return { kind: "block", blockId: raw.slice("block:".length) };
  return { kind: "collection" };
}

function describeError(err: unknown): string {
  if (!err) return "未知错误";
  const e = err as { status?: number; code?: string; name?: string };
  if (typeof e.status === "number") return `HTTP ${e.status}`;
  if (e.name === "AbortError" || e.name === "APIConnectionTimeoutError") return "超时";
  if (e.code) return e.code;
  return "网络或服务异常";
}

/** 供 UI 用：把快照转成块列表（带 label） */
export function describeBlocks(snapshot: DocSnapshot): Array<{ id: string; label: string; type: BlockType; content: string }> {
  return snapshot.blocks.map((b) => ({ id: b.id, label: labelOf(b.type), type: b.type, content: b.content }));
}

export { parseQuestionBlockId };
export type { DocumentBlock };
