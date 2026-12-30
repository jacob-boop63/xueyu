import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { AnswerAiService, MockAiAdapter, parseAnswerAnalysis } from "../modules/ai/service.js";
import type { AiAdapter, AiTaskInput, AiAdapterResult } from "../adapters/ai/types.js";
import type { QuestionRecord } from "../modules/collections/service.js";
import { buildTestApp, registerUser, seedImage } from "./helpers.js";

function makeQuestion(overrides: Partial<QuestionRecord> = {}): QuestionRecord {
  return {
    id: "q1",
    collectionId: "c1",
    userId: "u1",
    sourceImageId: null,
    cropBox: null,
    questionNumber: "1",
    stem: "已知函数 f(x)=x²+2x，求最小值。",
    options: [{ label: "A", text: "1" }, { label: "B", text: "2" }],
    subject: "数学",
    questionType: "single_choice",
    answer: null,
    analysis: null,
    knowledgePoints: [],
    errorReason: null,
    tags: [],
    rawOcrText: null,
    status: "CONFIRMED",
    masteryStatus: "NEW",
    aiGenerated: false,
    aiModel: null,
    aiGeneratedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const validJson = JSON.stringify({
  answer: "B",
  analysis: "配方得 f(x)=(x+1)²+2，最小值为 2。",
  knowledgePoints: ["二次函数最值", "配方法"],
  errorReason: "忘记配方",
  solutionSteps: ["配方", "取最小值"],
});

const okAdapter = (name: string, text: string): AiAdapter => ({
  name,
  model: "deepseek-chat",
  async complete(): Promise<AiAdapterResult> {
    return { text, provider: name, model: "deepseek-chat", mock: false, durationMs: 10 };
  },
});

describe("答案结构解析 parseAnswerAnalysis", () => {
  it("解析合法 JSON（含 markdown 代码块包裹）", () => {
    const p = parseAnswerAnalysis("```json\n" + validJson + "\n```");
    expect(p).not.toBeNull();
    expect(p!.answer).toBe("B");
    expect(p!.knowledgePoints).toEqual(["二次函数最值", "配方法"]);
    expect(p!.solutionSteps).toHaveLength(2);
  });
  it("非法/缺字段返回 null", () => {
    expect(parseAnswerAnalysis("not json")).toBeNull();
    expect(parseAnswerAnalysis('{"answer":"A"}')).toBeNull();
    expect(parseAnswerAnalysis('{"answer":"","analysis":""}')).toBeNull();
  });
});

describe("AnswerAiService — 重试 / 降级 / Mock / 缓存键", () => {
  it("无真实 Provider → 走 Mock 并标注（mode=mock，warnings 含「模拟结果」）", async () => {
    const svc = new AnswerAiService({ resolveAdapter: () => null, mockAdapter: new MockAiAdapter() });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(res.mode).toBe("mock");
    expect(res.provider).toBe("mock");
    expect(res.analysis.answer).toContain("模拟结果");
    expect(res.warnings.join("")).toContain("模拟结果");
  });

  it("真实 Provider 成功 → mode=real，返回结构化解析", async () => {
    const svc = new AnswerAiService({ resolveAdapter: () => okAdapter("deepseek-main", validJson), mockAdapter: new MockAiAdapter() });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(res.mode).toBe("real");
    expect(res.provider).toBe("deepseek-main");
    expect(res.analysis.answer).toBe("B");
    expect(res.warnings).toEqual([]);
  });

  it("首次返回非法 JSON → 重试一次成功", async () => {
    let calls = 0;
    const flaky: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete() {
        calls += 1;
        return { text: calls === 1 ? "模型输出不是JSON" : validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const svc = new AnswerAiService({ resolveAdapter: () => flaky, mockAdapter: new MockAiAdapter(), retries: 1 });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(calls).toBe(2);
    expect(res.mode).toBe("real");
    expect(res.analysis.answer).toBe("B");
  });

  it("Provider 持续失败 → 降级 Mock 并明确 warnings（不冒充真实）", async () => {
    const broken: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete() {
        throw Object.assign(new Error("rate limit"), { status: 429 });
      },
    };
    const svc = new AnswerAiService({ resolveAdapter: () => broken, mockAdapter: new MockAiAdapter(), retries: 0 });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(res.mode).toBe("mock");
    expect(res.provider).toBe("mock");
    expect(res.warnings[0]).toContain("回退为模拟结果");
    expect(res.warnings[0]).toContain("HTTP 429");
    // 只透出错误码级别信息，不泄露上游原文
    expect(res.warnings.join("")).not.toContain("rate limit");
  });

  it("重试后仍无法解析 → 降级提示（不返回假的成功解析）", async () => {
    const garbage: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete() {
        return { text: "我拒绝输出", provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const svc = new AnswerAiService({ resolveAdapter: () => garbage, mockAdapter: new MockAiAdapter(), retries: 0 });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    // 真实输出无法解析 → 退化为 mock，并在 warnings 里明确说明原因（绝不冒充真实解析）
    expect(res.mode).toBe("mock");
    expect(res.warnings.join("")).toContain("回退为模拟结果");
    expect(res.warnings.join("")).toContain("不是合法 JSON");
    // 模拟答案带显式标记，不会让用户误以为是真实结果
    expect(res.analysis.answer).toContain("模拟结果");
  });

  it("缓存键：题干/选项变化会得到不同 key", () => {
    const a = AnswerAiService.cacheKey(makeQuestion(), "deepseek-chat");
    const b = AnswerAiService.cacheKey(makeQuestion({ stem: "另一道题" }), "deepseek-chat");
    const c = AnswerAiService.cacheKey(makeQuestion(), "qwen-plus");
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it("缓存键：来源图/裁剪框不同 → key 不同（纯图片题 stem 为空也不撞 key）", () => {
    const box = { x: 0, y: 0, width: 0.5, height: 0.2 };
    const base = makeQuestion({ stem: "", options: [], sourceImageId: "img1", cropBox: box });
    const k = AnswerAiService.cacheKey(base, "deepseek-chat");
    expect(k).not.toBe(
      AnswerAiService.cacheKey(makeQuestion({ stem: "", options: [], sourceImageId: "img1", cropBox: { ...box, y: 0.5 } }), "deepseek-chat"),
    );
    expect(k).not.toBe(
      AnswerAiService.cacheKey(makeQuestion({ stem: "", options: [], sourceImageId: "img2", cropBox: box }), "deepseek-chat"),
    );
  });
});

describe("图片题 AI 解析（vision 输入）", () => {
  it("带图片时把 images 与图片说明传给适配器", async () => {
    let got: AiTaskInput | null = null;
    const capture: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        got = input;
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const svc = new AnswerAiService({ resolveAdapter: () => capture, mockAdapter: new MockAiAdapter() });
    const res = await svc.generateAnswerAnalysis(makeQuestion({ stem: "" }), {
      image: { mimeType: "image/jpeg", base64: "AAAA" },
    });
    expect(res.mode).toBe("real");
    expect(got!.images).toEqual([{ mimeType: "image/jpeg", base64: "AAAA" }]);
    expect(got!.user).toContain("【题目图片】");
    expect(got!.user).toContain("见附图");
  });

  it("不带图片时不带 images（保持纯文本请求）", async () => {
    let got: AiTaskInput | null = null;
    const capture: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        got = input;
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const svc = new AnswerAiService({ resolveAdapter: () => capture, mockAdapter: new MockAiAdapter() });
    await svc.generateAnswerAnalysis(makeQuestion());
    expect(got!.images).toBeUndefined();
    expect(got!.user).not.toContain("【题目图片】");
  });

  it("路由：题目带 sourceImageId + cropBox → 解析请求携带裁剪后的 JPEG 图片", async () => {
    const captured: AiTaskInput[] = [];
    const adapter: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        captured.push(input);
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const app = await buildTestApp({ aiAdapters: [adapter] });
    try {
      const { token } = await registerUser(app, `ai-img-${Math.random().toString(36).slice(2, 8)}@example.com`);
      const auth = { authorization: `Bearer ${token}` };
      const col = (await app.inject({ method: "POST", url: "/api/v1/collections", headers: auth, payload: { title: "图片题集" } })).json().data;
      const png = await sharp({ create: { width: 240, height: 240, channels: 3, background: { r: 255, g: 255, b: 255 } } })
        .png()
        .toBuffer();
      const imgId = await seedImage(app, token, png);
      const q = (
        await app.inject({
          method: "POST",
          url: `/api/v1/collections/${col.id}/questions`,
          headers: auth,
          payload: {
            questionNumber: "1",
            stem: "",
            options: [],
            knowledgePoints: [],
            tags: [],
            sourceImageId: imgId,
            cropBox: { x: 0.1, y: 0.1, width: 0.5, height: 0.3 },
          },
        })
      ).json().data.question;
      expect(q.sourceImageId).toBe(imgId);

      const gen = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: {} });
      expect(gen.statusCode).toBe(200);
      expect(gen.json().data.mode).toBe("real");
      expect(captured).toHaveLength(1);
      expect(captured[0]!.images).toHaveLength(1);
      expect(captured[0]!.images![0]!.mimeType).toBe("image/jpeg");
      expect(captured[0]!.images![0]!.base64.length).toBeGreaterThan(200);
      expect(captured[0]!.user).toContain("【题目图片】");
      expect(captured[0]!.user).toContain("见附图");
    } finally {
      await app.close();
    }
  });
});

describe("AI 路由（/api/v1/questions/:id/ai/answer-analysis）", () => {
  async function seed(app: Awaited<ReturnType<typeof buildTestApp>>) {
    const { token } = await registerUser(app, `ai-${Math.random().toString(36).slice(2, 8)}@example.com`);
    const col = (await app.inject({ method: "POST", url: "/api/v1/collections", headers: { authorization: `Bearer ${token}` }, payload: { title: "AI 测试集" } })).json().data;
    const q = (await app.inject({
      method: "POST",
      url: `/api/v1/collections/${col.id}/questions`,
      headers: { authorization: `Bearer ${token}` },
      payload: { questionNumber: "1", stem: "已知函数 f(x)=x²+2x，求最小值。", options: [], knowledgePoints: [], tags: [] },
    })).json().data.question;
    return { token, col, q };
  }

  it("生成（mock）→ 采纳 → 题目带解析；再次生成命中缓存；重新生成忽略缓存", async () => {
    const app = await buildTestApp();
    try {
      const { token, q } = await seed(app);
      const auth = { authorization: `Bearer ${token}` };

      const gen = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: {} });
      expect(gen.statusCode).toBe(200);
      const g = gen.json().data;
      expect(g.mode).toBe("mock");
      expect(g.cached).toBe(false);
      expect(g.analysis.answer).toContain("模拟结果");

      const apply = await app.inject({
        method: "POST",
        url: `/api/v1/questions/${q.id}/ai/answer-analysis/apply`,
        headers: auth,
        payload: { ...g.analysis },
      });
      expect(apply.statusCode).toBe(200);
      const updated = apply.json().data.question;
      expect(updated.analysis).toContain("模拟结果");
      expect(updated.aiGenerated).toBe(true);
      expect(updated.aiModel).toBe("mock");

      // 再次生成：命中缓存
      const again = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: {} });
      expect(again.json().data.cached).toBe(true);

      // 重新生成：忽略缓存
      const regen = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: { regenerate: true } });
      expect(regen.json().data.cached).toBe(false);

      // 题干被修改后：缓存键失效，不再命中
      await app.inject({ method: "PATCH", url: `/api/v1/questions/${q.id}`, headers: auth, payload: { stem: "新的题干内容，与原题不同" } });
      const afterEdit = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: {} });
      expect(afterEdit.json().data.cached).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("采纳时可带人工编辑后的内容（编辑优先）", async () => {
    const app = await buildTestApp();
    try {
      const { token, q } = await seed(app);
      const auth = { authorization: `Bearer ${token}` };
      const apply = await app.inject({
        method: "POST",
        url: `/api/v1/questions/${q.id}/ai/answer-analysis/apply`,
        headers: auth,
        payload: { answer: "2", analysis: "我人工改过的解析", knowledgePoints: ["二次函数"] },
      });
      const updated = apply.json().data.question;
      expect(updated.answer).toBe("2");
      expect(updated.analysis).toBe("我人工改过的解析");
      expect(updated.knowledgePoints).toEqual(["二次函数"]);
    } finally {
      await app.close();
    }
  });

  it("放弃：不修改题目，仅记录日志", async () => {
    const app = await buildTestApp();
    try {
      const { token, q } = await seed(app);
      const auth = { authorization: `Bearer ${token}` };
      const discard = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis/discard`, headers: auth, payload: {} });
      expect(discard.statusCode).toBe(200);
      expect(discard.json().data.discarded).toBe(true);
      const after = await app.inject({ method: "GET", url: `/api/v1/questions/${q.id}`, headers: auth });
      expect(after.json().data.analysis).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("越权（他人题目）返回 404；未登录 401", async () => {
    const app = await buildTestApp();
    try {
      const { q } = await seed(app);
      const other = await registerUser(app, "ai-other@example.com");
      const res = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: { authorization: `Bearer ${other.token}` }, payload: {} });
      expect(res.statusCode).toBe(404);
      const unauth = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, payload: {} });
      expect(unauth.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
