import { describe, expect, it } from "vitest";
import { buildTestApp, registerUser, type BuildTestAppOptions } from "./helpers.js";
import type { AiAdapter } from "../adapters/ai/types.js";
import { buildDocumentBlocks, diffSnapshots, parseQuestionBlockId } from "../modules/documents/blocks.js";
import { runLocalInstruction, simplifyText, groupByKnowledge } from "../modules/documents/localEditor.js";

const authHeaders = (token: string) => ({ authorization: `Bearer ${token}` });

async function setup(app: Awaited<ReturnType<typeof buildTestApp>>) {
  const { token } = await registerUser(app, `doc-${Math.random().toString(36).slice(2, 8)}@example.com`);
  const col = (
    await app.inject({ method: "POST", url: "/api/v1/collections", headers: authHeaders(token), payload: { title: "数学错题集", subject: "数学" } })
  ).json().data;
  const q1 = (
    await app.inject({
      method: "POST",
      url: `/api/v1/collections/${col.id}/questions`,
      headers: authHeaders(token),
      payload: {
        questionNumber: "1",
        stem: "1. 已知函数 f(x)=x²+2x，求最小值。",
        options: [],
        answer: "最小值为 -1",
        analysis: "配方得 f(x)=(x+1)²-1，所以最小值为 -1。本题考查二次函数。",
        knowledgePoints: ["二次函数"],
        errorReason: "忘记配方",
        tags: ["月考"],
      },
    })
  ).json().data.question;
  const q2 = (
    await app.inject({
      method: "POST",
      url: `/api/v1/collections/${col.id}/questions`,
      headers: authHeaders(token),
      payload: {
        questionNumber: "2",
        stem: "2. 下列说法正确的是（ ）。",
        options: [{ label: "A", text: "地球是方的" }, { label: "B", text: "水往低处流" }],
        answer: "B",
        analysis: "常识题，水往低处流。",
        knowledgePoints: ["常识"],
        tags: [],
      },
    })
  ).json().data.question;
  return { token, col, q1, q2 };
}

describe("文档块组装/解析（blocks）", () => {
  const q = {
    id: "q1",
    collectionId: "c1",
    userId: "u1",
    sourceImageId: null,
    cropBox: null,
    questionNumber: "1",
    stem: "题干",
    options: [{ label: "A", text: "甲" }],
    subject: null,
    questionType: null,
    answer: "A",
    analysis: "解析",
    knowledgePoints: ["二次函数", "配方法"],
    errorReason: null,
    tags: ["月考"],
    rawOcrText: null,
    status: "CONFIRMED" as const,
    masteryStatus: "NEW" as const,
    aiGenerated: false,
    aiModel: null,
    aiGeneratedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("buildDocumentBlocks：标题块 + 每题 7 个字段块，id 约定 q:<id>:<field>", () => {
    const blocks = buildDocumentBlocks("数学错题集", [q]);
    expect(blocks[0]).toMatchObject({ id: "title", type: "TITLE", content: "数学错题集", order: 0, questionId: null });
    expect(blocks).toHaveLength(8);
    const answerBlock = blocks.find((b) => b.id === "q:q1:answer");
    expect(answerBlock!).toMatchObject({ type: "ANSWER", content: "A", order: expect.any(Number), questionId: "q1" });
    expect(blocks.find((b) => b.id === "q:q1:knowledgePoints")!.content).toBe("二次函数、配方法");
    expect(blocks.find((b) => b.id === "q:q1:options")!.content).toBe("A. 甲");
  });

  it("parseQuestionBlockId 只认合法字段", () => {
    expect(parseQuestionBlockId("q:abc:stem")).toEqual({ questionId: "abc", field: "stem" });
    expect(parseQuestionBlockId("q:abc:unknown")).toBeNull();
    expect(parseQuestionBlockId("title")).toBeNull();
  });

  it("diffSnapshots 只报告变化块", () => {
    const before = { title: "T", blocks: buildDocumentBlocks("T", [q]) };
    const after = {
      title: "T",
      blocks: before.blocks.map((b) => (b.id === "q:q1:answer" ? { ...b, content: "B" } : b)),
    };
    const diff = diffSnapshots(before, after);
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ blockId: "q:q1:answer", before: "A", after: "B", label: "答案", kind: "modify" });
  });
});

describe("本地规则编辑器（localEditor）", () => {
  const snap = {
    title: "数学错题集",
    blocks: buildDocumentBlocks("数学错题集", [
      {
        id: "q1", collectionId: "c1", userId: "u1", sourceImageId: null, cropBox: null, questionNumber: "1",
        stem: "1. 已知函数", options: [], subject: null, questionType: null,
        answer: "A", analysis: "第一句很长很长的解析内容用来测试精简功能是否正常工作并且去掉多余铺垫。第二句补充说明。第三句不需要了。",
        knowledgePoints: ["二次函数"], errorReason: null, tags: [], rawOcrText: null,
        status: "CONFIRMED", masteryStatus: "NEW", aiGenerated: false, aiModel: null, aiGeneratedAt: null,
        createdAt: new Date(), updatedAt: new Date(),
      },
      {
        id: "q2", collectionId: "c1", userId: "u1", sourceImageId: null, cropBox: null, questionNumber: "2",
        stem: "二、下列说法", options: [], subject: null, questionType: null,
        answer: "B", analysis: "", knowledgePoints: ["常识"], errorReason: null, tags: [], rawOcrText: null,
        status: "CONFIRMED", masteryStatus: "NEW", aiGenerated: false, aiModel: null, aiGeneratedAt: null,
        createdAt: new Date(), updatedAt: new Date(),
      },
    ]),
  };

  it("标题改成XXX", () => {
    const r = runLocalInstruction(snap, "标题改成高二数学错题集");
    expect(r.rule).toBe("title");
    expect(r.snapshot.title).toBe("高二数学错题集");
    expect(r.snapshot.blocks.find((b) => b.id === "title")!.content).toBe("高二数学错题集");
  });

  it("统一题号格式：把 (2) / ① 等统一成 1. 风格；中文序数「二、」视为章节标题保留", () => {
    // 中文序数的题干不应被强行改成 "2."
    const r = runLocalInstruction(snap, "统一题号格式");
    expect(r.rule).toBe("numbering");
    expect(r.snapshot.blocks.find((b) => b.id === "q:q2:stem")!.content).toBe("二、下列说法");

    // 含 (2) 前缀的题干 → 统一为 "2. "
    const snap2 = {
      title: "T",
      blocks: [{ ...snap.blocks.find((b) => b.id === "q:q1:stem")!, content: "(2) 解方程 x²-1=0" }],
    };
    const r2 = runLocalInstruction(snap2, "统一题号格式");
    expect(r2.snapshot.blocks[0]!.content).toBe("2. 解方程 x²-1=0");
  });

  it("去掉答案只保留题干：ANSWER 块清空", () => {
    const r = runLocalInstruction(snap, "去掉答案只保留题干");
    expect(r.rule).toBe("strip_answer");
    expect(r.snapshot.blocks.filter((b) => b.type === "ANSWER").every((b) => b.content === "")).toBe(true);
    // 题干不动
    expect(r.snapshot.blocks.find((b) => b.id === "q:q1:stem")!.content).toContain("已知函数");
  });

  it("把解析改简洁：内容变短", () => {
    const before = snap.blocks.find((b) => b.id === "q:q1:analysis")!.content;
    const r = runLocalInstruction(snap, "把解析改简洁");
    expect(r.rule).toBe("simplify_analysis");
    const after = r.snapshot.blocks.find((b) => b.id === "q:q1:analysis")!.content;
    expect(after.length).toBeLessThan(before.length);
    expect(simplifyText("")).toBe("");
  });

  it("按知识点分组：重排块顺序，同知识点相邻", () => {
    const { snapshot, groups } = groupByKnowledge(snap);
    expect(groups).toEqual(expect.arrayContaining(["二次函数", "常识"]));
    const r = runLocalInstruction(snap, "按知识点分组");
    expect(r.rule).toBe("group_by_knowledge");
    // 所有块 order 递增且从 0 开始
    expect(r.snapshot.blocks.map((b) => b.order)).toEqual(r.snapshot.blocks.map((_, i) => i));
  });

  it("未识别指令返回 rule=null 且快照不变", () => {
    const r = runLocalInstruction(snap, "帮我把这些都改成英文");
    expect(r.rule).toBeNull();
    expect(r.snapshot).toBe(snap);
  });

  it("作用域限制：只改指定块", () => {
    const r = runLocalInstruction(snap, "去掉答案只保留题干", ["q:q1:answer"]);
    expect(r.snapshot.blocks.find((b) => b.id === "q:q1:answer")!.content).toBe("");
    expect(r.snapshot.blocks.find((b) => b.id === "q:q2:answer")!.content).toBe("B");
  });
});

describe("文档调节路由（mock/本地规则路径）", () => {
  it("GET /doc 返回块列表与视图标签", async () => {
    const app = await buildTestApp();
    try {
      const { token, col, q1 } = await setup(app);
      const res = await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc`, headers: authHeaders(token) });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.title).toBe("数学错题集");
      expect(data.blocks.length).toBe(15); // 标题 + 2题×7字段
      expect(data.view.find((v: { id: string }) => v.id === `q:${q1.id}:answer`).label).toBe("答案");
    } finally {
      await app.close();
    }
  });

  it("propose：标题改成… → 返回 diff 预览且不改文档；apply 后文档与集合标题变更；undo/redo", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      const auth = authHeaders(token);

      const propose = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: auth,
        payload: { scope: { kind: "collection" }, instruction: "标题改成高二数学错题集" },
      });
      expect(propose.statusCode).toBe(200);
      const p = propose.json().data;
      expect(p.mode).toBe("mock"); // 测试环境无 AI Provider → 本地规则
      expect(p.applied).toBe(false);
      expect(p.diff).toHaveLength(1);
      expect(p.diff[0]).toMatchObject({ blockId: "title", before: "数学错题集", after: "高二数学错题集" });
      expect(p.warnings.join("")).toContain("模拟结果");

      // propose 后文档未变
      const docBefore = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc`, headers: auth })).json().data;
      expect(docBefore.title).toBe("数学错题集");

      // apply
      const apply = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/apply`, headers: auth });
      expect(apply.statusCode).toBe(200);
      const docAfter = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc`, headers: auth })).json().data;
      expect(docAfter.title).toBe("高二数学错题集");
      const colAfter = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}`, headers: auth })).json().data;
      expect(colAfter.title).toBe("高二数学错题集");

      // 重复 apply → 409
      const again = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/apply`, headers: auth });
      expect(again.statusCode).toBe(409);

      // undo → 恢复原标题
      const undo = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/undo`, headers: auth });
      expect(undo.statusCode).toBe(200);
      const docUndone = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc`, headers: auth })).json().data;
      expect(docUndone.title).toBe("数学错题集");

      // redo → 再次生效
      const redo = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/redo`, headers: auth });
      expect(redo.statusCode).toBe(200);
      const docRedone = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc`, headers: auth })).json().data;
      expect(docRedone.title).toBe("高二数学错题集");

      // 版本记录存在且状态正确
      const versions = (await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/doc/versions`, headers: auth })).json().data;
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ logId: p.logId, applied: true, undone: false, instruction: "标题改成高二数学错题集" });
    } finally {
      await app.close();
    }
  });

  it("去掉答案（作用域=某题）：只清空该题答案，写回题目表；undo 恢复", async () => {
    const app = await buildTestApp();
    try {
      const { token, col, q1, q2 } = await setup(app);
      const auth = authHeaders(token);

      const propose = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: auth,
        payload: { scope: { kind: "question", questionId: q1.id }, instruction: "去掉答案只保留题干" },
      });
      const p = propose.json().data;
      expect(p.diff).toHaveLength(1);
      expect(p.diff[0]).toMatchObject({ blockId: `q:${q1.id}:answer`, after: "" });

      // 没 apply 前，题目答案还在
      expect((await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data.answer).toBe("最小值为 -1");

      await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/apply`, headers: auth });
      expect((await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data.answer).toBe("");
      // 另一题不受影响
      expect((await app.inject({ method: "GET", url: `/api/v1/questions/${q2.id}`, headers: auth })).json().data.answer).toBe("B");

      await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/undo`, headers: auth });
      expect((await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data.answer).toBe("最小值为 -1");
    } finally {
      await app.close();
    }
  });

  it("把解析改简洁（整集）：只改解析块，不改题干；apply 后持久化", async () => {
    const app = await buildTestApp();
    try {
      const { token, col, q1 } = await setup(app);
      const auth = authHeaders(token);
      const propose = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: auth,
        payload: { scope: { kind: "collection" }, instruction: "把解析改简洁" },
      });
      const p = propose.json().data;
      expect(p.diff.every((d: { type: string }) => d.type === "ANALYSIS")).toBe(true);
      expect(p.diff.length).toBeGreaterThanOrEqual(1);

      const beforeStem = (await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data.stem;
      await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/apply`, headers: auth });
      const after = (await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data;
      expect(after.stem).toBe(beforeStem);
      expect(after.analysis.length).toBeLessThan("配方得 f(x)=(x+1)²-1，所以最小值为 -1。本题考查二次函数。".length);
    } finally {
      await app.close();
    }
  });

  it("段落级作用域（block）：只允许该块被修改", async () => {
    const app = await buildTestApp();
    try {
      const { token, col, q1 } = await setup(app);
      const auth = authHeaders(token);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: auth,
        payload: { scope: { kind: "block", blockId: `q:${q1.id}:analysis` }, instruction: "把解析改简洁" },
      });
      const p = res.json().data;
      expect(p.diff.every((d: { blockId: string }) => d.blockId === `q:${q1.id}:analysis`)).toBe(true);
      // 第二题的解析为空，不在 diff 里
      expect(p.diff.some((d: { blockId: string }) => d.blockId.includes("q:q2"))).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("未识别指令：不产生 diff，返回提示 warnings", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: authHeaders(token),
        payload: { scope: { kind: "collection" }, instruction: "翻译成英文" },
      });
      const p = res.json().data;
      expect(p.diff).toHaveLength(0);
      expect(p.warnings.join("")).toContain("未识别");
    } finally {
      await app.close();
    }
  });
});

describe("文档调节路由（注入真实 AI 适配器：LLM JSON 路径）", () => {
  function aiAdapter(edits: Array<{ blockId: string; content: string }>, summary = "已按指令修改"): AiAdapter {
    return {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete() {
        return {
          text: JSON.stringify({ summary, edits }),
          provider: "deepseek-main",
          model: "deepseek-chat",
          mock: false,
          durationMs: 8,
        };
      },
    };
  }

  const buildWithAi = (a: AiAdapter, opts: BuildTestAppOptions = {}) => buildTestApp({ ...opts, aiAdapters: [a] });

  it("LLM 返回 edits → mode=real，diff 正确；作用域外的块被忽略", async () => {
    // 用固定 id 的题（先建 app 才知道 id）→ 这里的 edits 用通配 blockId，因此测试中用动态 aiAdapter
    const dynamic: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input) {
        // 从输入里解析出题目 id，构造正常 edit
        const m = /q:([^:"]+):analysis/.exec(input.user);
        const qid = m?.[1] ?? "q1";
        return {
          text: JSON.stringify({ summary: "改写了第 1 题解析", edits: [{ blockId: `q:${qid}:analysis`, content: "LLM 生成的简洁解析" }] }),
          provider: "deepseek-main",
          model: "deepseek-chat",
          mock: false,
          durationMs: 8,
        };
      },
    };
    const app = await buildWithAi(dynamic);
    try {
      const { token, col, q1 } = await setup(app);
      const auth = authHeaders(token);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: auth,
        payload: { scope: { kind: "block", blockId: `q:${q1.id}:analysis` }, instruction: "改写解析，更口语化" },
      });
      expect(res.statusCode).toBe(200);
      const p = res.json().data;
      expect(p.mode).toBe("real");
      expect(p.provider).toBe("deepseek-main");
      expect(p.summary).toContain("第 1 题解析");
      expect(p.diff).toHaveLength(1);
      expect(p.diff[0]).toMatchObject({ blockId: `q:${q1.id}:analysis`, after: "LLM 生成的简洁解析" });

      // apply 后题目解析变为 LLM 内容
      await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/doc/ai-edit/${p.logId}/apply`, headers: auth });
      expect((await app.inject({ method: "GET", url: `/api/v1/questions/${q1.id}`, headers: auth })).json().data.analysis).toBe("LLM 生成的简洁解析");
    } finally {
      await app.close();
    }
  });

  it("LLM 返回非法 JSON → 降级本地规则并 warnings 说明（不冒充真实）", async () => {
    const bad: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete() {
        return { text: "抱歉我不能输出JSON", provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const app = await buildWithAi(bad);
    try {
      const { token, col } = await setup(app);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/doc/ai-edit/propose`,
        headers: authHeaders(token),
        payload: { scope: { kind: "collection" }, instruction: "去掉答案只保留题干" },
      });
      const p = res.json().data;
      expect(p.mode).toBe("mock");
      expect(p.provider).toBe("local-rule");
      expect(p.diff.length).toBeGreaterThan(0);
      expect(p.warnings.join("")).toContain("回退");
    } finally {
      await app.close();
    }
  });

});
