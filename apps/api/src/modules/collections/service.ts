import { AppError } from "../../lib/errors.js";
import { randomUUID } from "node:crypto";
import type {
  DuplicateHint,
  NormalizedBox,
  QuestionOption,
} from "@xueyu/shared";
import { findDuplicateReason, STEM_SIMILARITY_THRESHOLD, stemSimilarity } from "@xueyu/shared";

/** 集合记录（与 Prisma 字段对齐的领域模型） */
export interface CollectionRecord {
  id: string;
  userId: string;
  title: string;
  subject: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** 题目记录 */
export interface QuestionRecord {
  id: string;
  collectionId: string;
  userId: string;
  sourceImageId: string | null;
  cropBox: NormalizedBox | null;
  questionNumber: string;
  stem: string;
  options: QuestionOption[];
  subject: string | null;
  questionType: string | null;
  answer: string | null;
  analysis: string | null;
  knowledgePoints: string[];
  errorReason: string | null;
  tags: string[];
  rawOcrText: string | null;
  status: "PENDING" | "CONFIRMED" | "NEEDS_REVIEW";
  masteryStatus: "UNKNOWN" | "NEW" | "WRONG" | "MASTERED";
  aiGenerated: boolean;
  aiModel: string | null;
  aiGeneratedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 存储接口（Prisma 实现 / 内存测试实现） */
export interface QuestionStore {
  createCollection(data: { userId: string; title: string; subject: string | null }): Promise<CollectionRecord>;
  findCollection(id: string): Promise<CollectionRecord | null>;
  listCollections(userId: string): Promise<CollectionRecord[]>;
  updateCollection(id: string, patch: { title?: string; subject?: string | null }): Promise<CollectionRecord>;
  deleteCollection(id: string): Promise<void>;
  bumpVersion(id: string): Promise<CollectionRecord>;

  createQuestion(data: Omit<QuestionRecord, "id" | "createdAt" | "updatedAt">): Promise<QuestionRecord>;
  findQuestion(id: string): Promise<QuestionRecord | null>;
  listQuestions(collectionId: string): Promise<QuestionRecord[]>;
  listQuestionsByUser(userId: string): Promise<QuestionRecord[]>;
  updateQuestion(id: string, patch: Partial<Omit<QuestionRecord, "id" | "collectionId" | "userId" | "createdAt" | "updatedAt">>): Promise<QuestionRecord>;
  deleteQuestion(id: string): Promise<void>;
  countQuestions(collectionId: string): Promise<number>;
  /** 自某时间以来的变更（增量同步） */
  listQuestionsSince(userId: string, since: Date | null): Promise<QuestionRecord[]>;
  /** AI 答案解析缓存键（生成/采纳时写入的题干哈希；无则视为无缓存） */
  getAiInputHash?(questionId: string): Promise<string | null> | string | null;
  setAiInputHash?(questionId: string, hash: string): Promise<void> | void;
  /** 追加 AI 编辑/采纳审计日志（题目级答案采纳或文档级指令调节） */
  appendAiLog?(data: {
    collectionId: string;
    userId: string;
    taskType: "ANSWER_ANALYSIS" | "DOC_EDIT";
    scope: string;
    instruction: string;
    before: unknown;
    after: unknown;
    diff: unknown[];
    applied: boolean;
    provider: string | null;
    baseVersion?: number;
    model?: string | null;
    durationMs?: number | null;
    /** 仅当调用方需要拿到日志 id（文档调节）时使用 */
    id?: string;
  }): Promise<AiEditLogRecord | void>;
  listAiLogs?(collectionId: string, userId: string): Promise<AiEditLogRecord[]>;
  findAiLog?(id: string): Promise<AiEditLogRecord | null>;
  updateAiLog?(id: string, patch: { applied?: boolean; undone?: boolean }): Promise<AiEditLogRecord | void>;
  /** 整集文档快照（before/after/版本）整体写入 / 读取（文档调节的版本快照存储） */
  saveDocSnapshot?(collectionId: string, snapshot: { blocks: unknown[]; title: string }): Promise<void>;
  loadDocSnapshot?(collectionId: string): Promise<{ blocks: unknown[]; title: string } | null>;
}

export type SaveQuestionResult =
  | {
      /** 成功保存 */
      saved: true;
      question: QuestionRecord;
      /** 疑似重复的已有题目（force=true 时仍会返回，便于界面提示） */
      duplicates: DuplicateHint[];
    }
  | {
      /** 命中重复且未 force：未落库，客户端需让用户选「合并/跳过/仍保存」 */
      saved: false;
      duplicates: DuplicateHint[];
    };

/**
 * 错题集/题目领域服务：
 * - 集合 CRUD（归属校验：越权一律 404）
 * - 题目保存：确认后才入库（status 默认 CONFIRMED），保存前做题号+题干相似度去重
 * - 去重阈值 0.82（用户确认 ADR-07）：命中时若 force!=true 则「不落库 + 返回 duplicates」，
 *   由客户端弹窗让用户选「合并 / 跳过 / 仍保存」
 * - 合并：保留目标题，把来源题的题干/答案/标签等合并过去，来源题删除
 * - 云端同步：pull（since 增量）/ push（LWW，按 updatedAt 取新）
 */
export class QuestionService {
  constructor(private readonly store: QuestionStore) {}

  // ---------- 集合 ----------
  async createCollection(userId: string, input: { title: string; subject?: string | null }): Promise<CollectionRecord> {
    const title = input.title.trim();
    if (!title) throw AppError.badRequest("标题不能为空");
    return this.store.createCollection({ userId, title, subject: input.subject?.trim() || null });
  }

  async listCollections(userId: string): Promise<CollectionRecord[]> {
    return this.store.listCollections(userId);
  }

  async getCollection(userId: string, id: string): Promise<CollectionRecord> {
    const c = await this.store.findCollection(id);
    if (!c || c.userId !== userId) throw AppError.notFound("错题集不存在");
    return c;
  }

  async updateCollection(userId: string, id: string, patch: { title?: string; subject?: string | null }): Promise<CollectionRecord> {
    await this.getCollection(userId, id);
    return this.store.updateCollection(id, {
      title: patch.title?.trim(),
      subject: patch.subject === undefined ? undefined : patch.subject?.trim() || null,
    });
  }

  async deleteCollection(userId: string, id: string): Promise<void> {
    await this.getCollection(userId, id);
    await this.store.deleteCollection(id);
  }

  // ---------- 题目 ----------
  async listQuestions(userId: string, collectionId: string): Promise<QuestionRecord[]> {
    await this.getCollection(userId, collectionId);
    return this.store.listQuestions(collectionId);
  }

  async getQuestion(userId: string, id: string): Promise<QuestionRecord> {
    const q = await this.store.findQuestion(id);
    if (!q || q.userId !== userId) throw AppError.notFound("题目不存在");
    return q;
  }

  /**
   * 保存题目（确认后入库）。
   * 去重：与同集合已有题目比对，命中则返回 duplicates；force!=true 时不保存。
   */
  async saveQuestion(
    userId: string,
    input: {
      collectionId: string;
      questionNumber: string;
      stem: string;
      options: QuestionOption[];
      subject?: string | null;
      questionType?: string | null;
      answer?: string | null;
      analysis?: string | null;
      knowledgePoints: string[];
      errorReason?: string | null;
      tags: string[];
      rawOcrText?: string | null;
      cropBox?: NormalizedBox | null;
      sourceImageId?: string | null;
      masteryStatus?: "UNKNOWN" | "NEW" | "WRONG" | "MASTERED" | null;
      status?: "PENDING" | "CONFIRMED" | "NEEDS_REVIEW" | null;
      force?: boolean;
    },
  ): Promise<SaveQuestionResult> {
    await this.getCollection(userId, input.collectionId);

    const existing = await this.store.listQuestions(input.collectionId);
    const duplicates = findDuplicateHints(input, existing, STEM_SIMILARITY_THRESHOLD);

    // 去重拦截：未 force 且命中 → 不落库，交给客户端让用户决定
    if (duplicates.length > 0 && !input.force) {
      return { saved: false, duplicates };
    }

    const created = await this.store.createQuestion({
      collectionId: input.collectionId,
      userId,
      sourceImageId: input.sourceImageId ?? null,
      cropBox: input.cropBox ?? null,
      questionNumber: input.questionNumber.trim(),
      stem: input.stem.trim(),
      options: input.options,
      subject: input.subject?.trim() || null,
      questionType: input.questionType ?? null,
      answer: input.answer ?? null,
      analysis: input.analysis ?? null,
      knowledgePoints: input.knowledgePoints,
      errorReason: input.errorReason ?? null,
      tags: input.tags,
      rawOcrText: input.rawOcrText ?? null,
      // 确认后才保存：未显式指定则标记为 CONFIRMED
      status: input.status ?? "CONFIRMED",
      masteryStatus: input.masteryStatus ?? "NEW",
      aiGenerated: false,
      aiModel: null,
      aiGeneratedAt: null,
    });
    await this.store.bumpVersion(input.collectionId);
    return { saved: true, question: created, duplicates };
  }

  async updateQuestion(
    userId: string,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<QuestionRecord> {
    await this.getQuestion(userId, id);
    return this.store.updateQuestion(id, patch as never);
  }

  async deleteQuestion(userId: string, id: string): Promise<void> {
    const q = await this.getQuestion(userId, id);
    await this.store.deleteQuestion(id);
    await this.store.bumpVersion(q.collectionId);
  }

  /**
   * 合并重复题：把 sourceQuestionId 合并进目标题（保留目标题）。
   * 合并规则（MVP）：目标题缺失的字段用来源题补齐；标签/知识点取并集；来源题删除。
   */
  async mergeQuestion(userId: string, targetId: string, sourceId: string): Promise<QuestionRecord> {
    if (targetId === sourceId) throw AppError.badRequest("不能把题目合并到自己");
    const target = await this.getQuestion(userId, targetId);
    const source = await this.getQuestion(userId, sourceId);
    if (target.collectionId !== source.collectionId) {
      throw AppError.badRequest("只能合并同一错题集内的题目");
    }

    const merged = await this.store.updateQuestion(targetId, {
      stem: target.stem || source.stem,
      options: target.options.length > 0 ? target.options : source.options,
      answer: target.answer ?? source.answer,
      analysis: target.analysis ?? source.analysis,
      errorReason: target.errorReason ?? source.errorReason,
      questionNumber: target.questionNumber || source.questionNumber,
      knowledgePoints: Array.from(new Set([...target.knowledgePoints, ...source.knowledgePoints])),
      tags: Array.from(new Set([...target.tags, ...source.tags])),
      rawOcrText: target.rawOcrText ?? source.rawOcrText,
      sourceImageId: target.sourceImageId ?? source.sourceImageId,
      cropBox: target.cropBox ?? source.cropBox,
    });
    await this.store.deleteQuestion(sourceId);
    await this.store.bumpVersion(target.collectionId);
    return merged;
  }

  // ---------- 云端同步 ----------
  /** 拉取：返回集合列表 + 自 since 以来有变更的题目（增量） */
  async pull(userId: string, since?: string): Promise<{ serverTime: string; collections: CollectionRecord[]; questions: QuestionRecord[] }> {
    const sinceDate = since ? new Date(since) : null;
    if (since && Number.isNaN(sinceDate?.getTime())) throw AppError.badRequest("since 时间格式不正确");
    const collections = await this.store.listCollections(userId);
    const questions = await this.store.listQuestionsSince(userId, sinceDate);
    return { serverTime: new Date().toISOString(), collections, questions };
  }

  /**
   * 推送：客户端把本地修改的题目推上来。
   * 冲突策略：LWW（Last-Write-Wins）—— 客户端 updatedAt 晚于服务端则覆盖，否则保留服务端版本。
   */
  async push(
    userId: string,
    collectionId: string,
    items: Array<{ clientId: string; updatedAt: string; payload: Record<string, unknown> }>,
  ): Promise<{ applied: number; conflicts: Array<{ clientId: string; keptServer: true }> }> {
    await this.getCollection(userId, collectionId);
    let applied = 0;
    const conflicts: Array<{ clientId: string; keptServer: true }> = [];
    for (const item of items) {
      const existing = await this.store.findQuestion(item.clientId);
      if (!existing) {
        // 不存在则忽略（MVP 同步只处理已有题目的字段更新；新建走 saveQuestion）
        conflicts.push({ clientId: item.clientId, keptServer: true });
        continue;
      }
      if (existing.userId !== userId || existing.collectionId !== collectionId) {
        conflicts.push({ clientId: item.clientId, keptServer: true });
        continue;
      }
      const clientTime = new Date(item.updatedAt).getTime();
      if (Number.isNaN(clientTime) || clientTime <= existing.updatedAt.getTime()) {
        conflicts.push({ clientId: item.clientId, keptServer: true });
        continue;
      }
      await this.store.updateQuestion(item.clientId, item.payload as never);
      applied += 1;
    }
    if (applied > 0) await this.store.bumpVersion(collectionId);
    return { applied, conflicts };
  }
}

/** 计算待保存题目与已有题目的重复提示（题号/题干相似度） */
export function findDuplicateHints(
  candidate: { questionNumber: string; stem: string },
  existing: QuestionRecord[],
  threshold = STEM_SIMILARITY_THRESHOLD,
): DuplicateHint[] {
  const hints: DuplicateHint[] = [];
  for (const q of existing) {
    const reason = findDuplicateReason(candidate, q, threshold);
    if (!reason) continue;
    hints.push({
      questionId: q.id,
      questionNumber: q.questionNumber,
      stemPreview: q.stem.slice(0, 60),
      similarity: Number(stemSimilarity(candidate.stem, q.stem).toFixed(4)),
      reason,
    });
  }
  // 相似度从高到低
  hints.sort((a, b) => b.similarity - a.similarity);
  return hints;
}

/** 内存实现（测试 / 无 DB 冒烟） */
export interface AiEditLogRecord {
  id: string;
  collectionId: string;
  userId: string;
  taskType: "ANSWER_ANALYSIS" | "DOC_EDIT";
  scope: string;
  instruction: string;
  before: unknown;
  after: unknown;
  diff: unknown[];
  applied: boolean;
  undone?: boolean;
  baseVersion: number;
  provider: string | null;
  model?: string | null;
  durationMs?: number | null;
  createdAt: Date;
}

export type MemoryQuestionStore = QuestionStore & {
  latestAiLog: { questionId: string; before: QuestionRecord } | null;
  aiLogs: Array<AiEditLogRecord>;
  getCollections: () => Map<string, CollectionRecord>;
  getQuestions: () => Map<string, QuestionRecord>;
};

export interface MemoryQuestionStoreOptions {
  /** 从磁盘快照恢复错题集/题目（LITE 持久化） */
  initial?: { collections?: CollectionRecord[]; questions?: QuestionRecord[] };
  /** 数据变更回调（LITE 持久化写盘用） */
  onChange?: (snapshot: { collections: CollectionRecord[]; questions: QuestionRecord[] }) => void;
}

export function createMemoryQuestionStore(opts: MemoryQuestionStoreOptions = {}): MemoryQuestionStore {
  const collections = new Map<string, CollectionRecord>();
  const questions = new Map<string, QuestionRecord>();
  for (const c of opts.initial?.collections ?? []) {
    collections.set(c.id, { ...c, createdAt: new Date(c.createdAt), updatedAt: new Date(c.updatedAt) });
  }
  for (const q of opts.initial?.questions ?? []) {
    questions.set(q.id, {
      ...q,
      createdAt: new Date(q.createdAt),
      updatedAt: new Date(q.updatedAt),
      aiGeneratedAt: q.aiGeneratedAt ? new Date(q.aiGeneratedAt) : null,
    });
  }
  const changed = () =>
    opts.onChange?.({ collections: [...collections.values()], questions: [...questions.values()] });
  const extra = {
    latestAiLog: null as { questionId: string; before: QuestionRecord } | null,
    aiLogs: [] as AiEditLogRecord[],
    aiInputHashes: new Map<string, string>(),
    docSnapshots: new Map<string, { blocks: unknown[]; title: string }>(),
  };

  return {
    get latestAiLog() {
      return extra.latestAiLog;
    },
    set latestAiLog(v) {
      extra.latestAiLog = v;
    },
    aiLogs: extra.aiLogs,
    getCollections: () => collections,
    getQuestions: () => questions,
    async createCollection(data) {
      const now = new Date();
      const c: CollectionRecord = {
        id: `col_${randomUUID().slice(0, 8)}`,
        userId: data.userId,
        title: data.title,
        subject: data.subject,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      collections.set(c.id, c);
      changed();
      return c;
    },
    async findCollection(id) {
      return collections.get(id) ?? null;
    },
    async listCollections(userId) {
      return [...collections.values()]
        .filter((c) => c.userId === userId)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    },
    async updateCollection(id, patch) {
      const cur = collections.get(id)!;
      const next: CollectionRecord = {
        ...cur,
        title: patch.title ?? cur.title,
        subject: patch.subject === undefined ? cur.subject : patch.subject,
        updatedAt: new Date(),
      };
      collections.set(id, next);
      changed();
      return next;
    },
    async deleteCollection(id) {
      collections.delete(id);
      for (const [qid, q] of questions) if (q.collectionId === id) questions.delete(qid);
      changed();
    },
    async bumpVersion(id) {
      const cur = collections.get(id)!;
      const next = { ...cur, version: cur.version + 1, updatedAt: new Date() };
      collections.set(id, next);
      changed();
      return next;
    },
    async createQuestion(data) {
      const now = new Date();
      const q: QuestionRecord = { id: `q_${randomUUID().slice(0, 8)}`, ...data, createdAt: now, updatedAt: now };
      questions.set(q.id, q);
      changed();
      return q;
    },
    async findQuestion(id) {
      return questions.get(id) ?? null;
    },
    async listQuestions(collectionId) {
      return [...questions.values()].filter((q) => q.collectionId === collectionId);
    },
    async listQuestionsByUser(userId) {
      return [...questions.values()].filter((q) => q.userId === userId);
    },
    async updateQuestion(id, patch) {
      const cur = questions.get(id)!;
      // 供「AI 解析采纳/放弃」存 before 快照用：仅记录最近一次带答案/解析字段的更新
      if ("answer" in patch || "analysis" in patch || "knowledgePoints" in patch) {
        extra.latestAiLog = { questionId: id, before: cur };
      }
      const next = { ...cur, ...patch, updatedAt: new Date() } as QuestionRecord;
      questions.set(id, next);
      changed();
      return next;
    },
    async deleteQuestion(id) {
      questions.delete(id);
      changed();
    },
    async countQuestions(collectionId) {
      return [...questions.values()].filter((q) => q.collectionId === collectionId).length;
    },
    async listQuestionsSince(userId, since) {
      return [...questions.values()].filter(
        (q) => q.userId === userId && (!since || q.updatedAt.getTime() > since.getTime()),
      );
    },
    async appendAiLog(data) {
      const log: AiEditLogRecord = {
        id: data.id ?? `ailog_${randomUUID().slice(0, 8)}`,
        createdAt: new Date(),
        baseVersion: 1,
        ...data,
      };
      extra.aiLogs.push(log);
      return log;
    },
    async listAiLogs(collectionId, userId) {
      return extra.aiLogs
        .filter((l) => l.collectionId === collectionId && l.userId === userId && l.taskType === "DOC_EDIT")
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    },
    async findAiLog(id) {
      return extra.aiLogs.find((l) => l.id === id) ?? null;
    },
    async updateAiLog(id, patch) {
      const log = extra.aiLogs.find((l) => l.id === id);
      if (log) Object.assign(log, patch);
      return log;
    },
    async saveDocSnapshot(collectionId, snapshot) {
      extra.docSnapshots.set(collectionId, snapshot);
    },
    async loadDocSnapshot(collectionId) {
      return extra.docSnapshots.get(collectionId) ?? null;
    },
    getAiInputHash(questionId) {
      return extra.aiInputHashes.get(questionId) ?? null;
    },
    setAiInputHash(questionId, hash) {
      extra.aiInputHashes.set(questionId, hash);
    },
  };
}
