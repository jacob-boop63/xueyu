import { beforeEach, describe, expect, it } from "vitest";
import type { AiAdapter, AiAdapterResult, AiTaskInput } from "../adapters/ai/types.js";
import type { FetchLike, SearchAdapter, SearchResultItem } from "../adapters/search/types.js";
import { createBochaSearchAdapter } from "../adapters/search/bocha.js";
import { createSearxngSearchAdapter } from "../adapters/search/searxng.js";
import { buildSearchAdapter, resolveSearchProviderName } from "../adapters/search/index.js";
import { SearchService, clearSearchCache } from "../modules/search/service.js";
import { buildQuestionSearchQuery } from "../modules/search/query.js";
import { AnswerAiService, MockAiAdapter } from "../modules/ai/service.js";
import type { QuestionRecord } from "../modules/collections/service.js";
import { buildTestApp, registerUser } from "./helpers.js";

const validJson = JSON.stringify({
  answer: "C",
  analysis: "红磷燃烧消耗氧气，导致试管内气压减小，活塞向左移动。",
  knowledgePoints: ["空气中氧气含量测定"],
  errorReason: "",
  solutionSteps: ["红磷燃烧消耗 O2", "冷却后压强减小", "活塞向左移动"],
});

function makeQuestion(overrides: Partial<QuestionRecord> = {}): QuestionRecord {
  return {
    id: "q1",
    collectionId: "c1",
    userId: "u1",
    sourceImageId: null,
    cropBox: null,
    questionNumber: "2",
    stem: "（25-26 九年级上·泉州·期末）为测定空气中氧气的含量，某同学将教材实验进行改进，下列有关改进实验的说法不正确的是",
    options: [{ label: "A", text: "实验前需检查装置的气密性" }],
    subject: "化学",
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

const sampleResults: SearchResultItem[] = [
  {
    title: "为测定空气中氧气的含量 改进实验 答案 解析",
    url: "https://www.jyeoo.com/chem/ques/detail/abc123",
    snippet: "答案：C。解析：红磷燃烧消耗氧气，冷却后试管内气压减小，活塞向左移动。",
    siteName: "菁优网",
    publishedAt: "2026-01-01",
  },
];

describe("搜索适配器（博查 / SearXNG）", () => {
  it("博查：请求地址/鉴权/参数正确，正确解析 name/summary/siteName", async () => {
    const calls: Array<{ url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }> = [];
    const fakeFetch: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            code: 200,
            msg: "success",
            data: {
              webPages: {
                value: [
                  {
                    name: "为测定空气中氧气的含量 解析",
                    url: "https://www.jyeoo.com/chem/ques/detail/abc123",
                    summary: "答案：C。红磷燃烧消耗氧气，压强减小，活塞向左移动。",
                    snippet: "短摘要",
                    siteName: "菁优网",
                    datePublished: "2026-01-01T00:00:00+08:00",
                  },
                  // 非法条目会被过滤
                  { name: "", url: "https://bad.example.com" },
                  { name: "无协议链接", url: "ftp://x" },
                ],
              },
            },
          });
        },
      };
    };
    const adapter = createBochaSearchAdapter({ apiKey: "sk-test-bocha", fetchImpl: fakeFetch });
    const out = await adapter.search("为测定空气中氧气的含量 答案 解析", { count: 5, timeoutMs: 3000 });

    expect(adapter.provider).toBe("bocha");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.bochaai.com/v1/web-search");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.init?.headers?.Authorization).toBe("Bearer sk-test-bocha");
    const body = JSON.parse(calls[0]!.init?.body ?? "{}") as Record<string, unknown>;
    expect(body.query).toBe("为测定空气中氧气的含量 答案 解析");
    expect(body.count).toBe(5);
    expect(body.summary).toBe(true);
    expect(body.freshness).toBe("noLimit");

    expect(out.results).toHaveLength(1);
    expect(out.results[0]!.url).toContain("jyeoo.com");
    expect(out.results[0]!.snippet).toContain("答案：C");
    expect(out.results[0]!.siteName).toBe("菁优网");
  });

  it("博查：code != 200 / 鉴权失败 / HTTP 非 2xx 抛出明确错误", async () => {
    const badCode: FetchLike = async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ code: 500, msg: "无接口调用权限", data: null });
      },
    });
    const adapter = createBochaSearchAdapter({ apiKey: "k", fetchImpl: badCode });
    await expect(adapter.search("q")).rejects.toThrow(/博查搜索失败.*无接口调用权限/);

    const authFail: FetchLike = async () => ({
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ code: "401", message: "Invalid API KEY", data: null });
      },
    });
    const adapterAuth = createBochaSearchAdapter({ apiKey: "k", fetchImpl: authFail });
    await expect(adapterAuth.search("q")).rejects.toThrow(/鉴权失败.*Invalid API KEY/);

    const httpErr: FetchLike = async () => ({ ok: false, status: 403, async text() { return "forbidden"; } });
    const adapter2 = createBochaSearchAdapter({ apiKey: "k", fetchImpl: httpErr });
    await expect(adapter2.search("q")).rejects.toThrow(/HTTP 403/);
  });

  it("SearXNG：解析 results 并映射站点名", async () => {
    const fakeFetch: FetchLike = async (url, init) => {
      expect(url).toContain("/search?q=");
      expect(url).toContain("format=json");
      expect(init?.method).toBe("GET");
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({ results: [{ title: "题目解析", url: "https://www.zuoyebang.com/x/1", content: "答案 A" }] });
        },
      };
    };
    const adapter = createSearxngSearchAdapter({ baseUrl: "http://127.0.0.1:8080/", fetchImpl: fakeFetch });
    const out = await adapter.search("化学题 答案", { count: 3 });
    expect(out.provider).toBe("searxng");
    expect(out.results[0]).toMatchObject({ title: "题目解析", snippet: "答案 A", siteName: "zuoyebang.com" });
  });

  it("Provider 解析：auto 无 Key 关闭、有 Key 用博查；显式 Provider 缺 Key 启动报错", () => {
    const base = { provider: "auto", apiKey: "", topK: 5, timeoutMs: 8000, inAnswer: true };
    expect(resolveSearchProviderName(base)).toBeNull();
    expect(buildSearchAdapter(base)).toBeNull();
    expect(resolveSearchProviderName({ ...base, apiKey: "sk-x" })).toBe("bocha");
    expect(buildSearchAdapter({ ...base, apiKey: "sk-x" })?.provider).toBe("bocha");
    expect(resolveSearchProviderName({ ...base, provider: "off", apiKey: "sk-x" })).toBeNull();
    expect(() => buildSearchAdapter({ ...base, provider: "tavily", apiKey: "" })).toThrow(/SEARCH_API_KEY/);
    expect(() => buildSearchAdapter({ ...base, provider: "searxng" })).toThrow(/SEARCH_BASE_URL/);
    expect(buildSearchAdapter({ ...base, provider: "tavily", apiKey: "tvly-x" })?.provider).toBe("tavily");
    expect(buildSearchAdapter({ ...base, provider: "serper", apiKey: "serper-x" })?.provider).toBe("serper");
    expect(buildSearchAdapter({ ...base, provider: "searxng", baseUrl: "http://127.0.0.1:8080" })?.provider).toBe("searxng");
    expect(() => resolveSearchProviderName({ ...base, provider: "nope" })).toThrow(/不支持的 SEARCH_PROVIDER/);
  });
});

describe("搜题关键词与 SearchService", () => {
  beforeEach(() => clearSearchCache());

  it("buildQuestionSearchQuery：去题号、限长、追加「答案 解析」；题干空用选项兜底；全空返回 null", () => {
    const q1 = buildQuestionSearchQuery({
      stem: "2. 为测定空气中氧气的含量，某同学将教材实验进行改进，下列有关说法不正确的是",
      options: [],
    });
    expect(q1).not.toBeNull();
    expect(q1!.startsWith("为测定")).toBe(true);
    expect(q1!.endsWith("答案 解析")).toBe(true);

    const long = buildQuestionSearchQuery({ stem: "甲乙丙丁".repeat(60), options: [] });
    expect(long!.length).toBeLessThanOrEqual(90 + " 答案 解析".length);

    const q2 = buildQuestionSearchQuery({ stem: "", options: [{ label: "A", text: "实验前需检查气密性" }] });
    expect(q2).toContain("A. 实验前需检查气密性");
    expect(buildQuestionSearchQuery({ stem: "", options: [] })).toBeNull();
    expect(buildQuestionSearchQuery({ stem: "1." })).toBeNull();
  });

  it("SearchService：相同查询命中缓存（只调一次适配器），超出条数限制", async () => {
    let calls = 0;
    let gotCount = 0;
    const adapter: SearchAdapter = {
      provider: "bocha",
      async search(query, o) {
        calls += 1;
        gotCount = o?.count ?? 0;
        return { query, provider: "bocha", results: sampleResults, summary: null, durationMs: 5 };
      },
    };
    const svc = new SearchService(adapter, { topK: 5, cacheTtlMs: 60_000 });
    expect(svc.configured).toBe(true);
    const a = await svc.search("化学题 答案 解析");
    const b = await svc.search("化学题 答案 解析");
    expect(calls).toBe(1);
    expect(gotCount).toBe(5);
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    expect(a.results).toHaveLength(1);

    const none = new SearchService(null);
    expect(none.configured).toBe(false);
    await expect(none.search("x")).rejects.toThrow(/未配置联网搜索 API/);
  });
});

describe("答案解析接入联网搜题（AnswerAiService）", () => {
  beforeEach(() => clearSearchCache());

  it("有搜索服务时：把搜题参考注入 prompt，返回 search 元信息", async () => {
    let got: AiTaskInput | null = null;
    const capture: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        got = input;
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const searchSvc = new SearchService(
      { provider: "bocha", async search(query) { return { query, provider: "bocha", results: sampleResults, summary: null, durationMs: 9 }; } },
      { topK: 5 },
    );
    const svc = new AnswerAiService({
      resolveAdapter: () => capture,
      mockAdapter: new MockAiAdapter(),
      searchService: searchSvc,
      searchTopK: 5,
    });
    const res = await svc.generateAnswerAnalysis(makeQuestion({ stem: "" }), {
      image: { mimeType: "image/jpeg", base64: "AAAA" },
    });
    expect(res.mode).toBe("real");
    expect(got!.user).toContain("【联网搜题参考】");
    expect(got!.user).toContain("菁优网");
    expect(got!.user).toContain("答案：C");
    expect(got!.system).toContain("【联网搜题参考】");
    expect(res.search?.provider).toBe("bocha");
    expect(res.search?.resultCount).toBe(1);
    expect(res.search?.query).toContain("答案 解析");
    expect(res.warnings).toEqual([]);
  });

  it("搜索失败时：降级为不联网继续解题，warnings 说明原因", async () => {
    let got: AiTaskInput | null = null;
    const capture: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        got = input;
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const searchSvc = new SearchService({
      provider: "bocha",
      async search() {
        throw new Error("搜索请求超时（8000ms）");
      },
    });
    const svc = new AnswerAiService({ resolveAdapter: () => capture, mockAdapter: new MockAiAdapter(), searchService: searchSvc });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(res.mode).toBe("real");
    expect(got!.user).not.toContain("【联网搜题参考】");
    expect(res.warnings.join("")).toContain("联网搜题暂不可用");
    expect(res.search?.error).toContain("超时");
  });

  it("无真实解析模型（mock）时不做无意义搜索", async () => {
    let called = 0;
    const searchSvc = new SearchService({
      provider: "bocha",
      async search(query) {
        called += 1;
        return { query, provider: "bocha", results: sampleResults, summary: null, durationMs: 5 };
      },
    });
    const svc = new AnswerAiService({ resolveAdapter: () => null, mockAdapter: new MockAiAdapter(), searchService: searchSvc });
    const res = await svc.generateAnswerAnalysis(makeQuestion());
    expect(res.mode).toBe("mock");
    expect(called).toBe(0);
    expect(res.search).toBeUndefined();
  });
});

describe("搜索路由 /api/v1/search 与解析路由联动", () => {
  const fakeAdapter = (items: SearchResultItem[] = sampleResults): SearchAdapter => ({
    provider: "bocha",
    async search(query, o) {
      return { query, provider: "bocha", results: items.slice(0, o?.count ?? items.length), summary: null, durationMs: 7 };
    },
  });

  it("未配置搜索 API：status.configured=false；POST /search 返回 400 明确提示；未登录 401", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, `search-off-${Math.random().toString(36).slice(2, 8)}@example.com`);
      const auth = { authorization: `Bearer ${token}` };
      const st = await app.inject({ method: "GET", url: "/api/v1/search/status", headers: auth });
      expect(st.statusCode).toBe(200);
      expect(st.json().data.configured).toBe(false);
      expect(st.json().data.provider).toBe("none");

      const denied = await app.inject({ method: "POST", url: "/api/v1/search", payload: { query: "化学题 答案" } });
      expect(denied.statusCode).toBe(401);

      const res = await app.inject({ method: "POST", url: "/api/v1/search", headers: auth, payload: { query: "化学题 答案" } });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.message).toContain("未配置联网搜索 API");
    } finally {
      await app.close();
    }
  });

  it("已配置搜索 API：POST /search 返回结构化结果；答案解析自动联网并在 prompt 中带上参考", async () => {
    const captured: AiTaskInput[] = [];
    const ai: AiAdapter = {
      name: "deepseek-main",
      model: "deepseek-chat",
      async complete(input: AiTaskInput): Promise<AiAdapterResult> {
        captured.push(input);
        return { text: validJson, provider: "deepseek-main", model: "deepseek-chat", mock: false, durationMs: 5 };
      },
    };
    const app = await buildTestApp({ aiAdapters: [ai], searchAdapter: fakeAdapter() });
    try {
      const { token } = await registerUser(app, `search-on-${Math.random().toString(36).slice(2, 8)}@example.com`);
      const auth = { authorization: `Bearer ${token}` };

      const st = await app.inject({ method: "GET", url: "/api/v1/search/status", headers: auth });
      expect(st.json().data).toMatchObject({ configured: true, provider: "bocha", inAnswer: true });

      const searchRes = await app.inject({ method: "POST", url: "/api/v1/search", headers: auth, payload: { query: "为测定空气中氧气的含量 答案", count: 3 } });
      expect(searchRes.statusCode).toBe(200);
      const sdata = searchRes.json().data;
      expect(sdata.provider).toBe("bocha");
      expect(sdata.results[0].url).toContain("jyeoo.com");
      expect(sdata.results[0].siteName).toBe("菁优网");

      // 建题 → 生成解析：应自动搜题并把参考放进 prompt
      const col = (await app.inject({ method: "POST", url: "/api/v1/collections", headers: auth, payload: { title: "化学错题集" } })).json().data;
      const q = (
        await app.inject({
          method: "POST",
          url: `/api/v1/collections/${col.id}/questions`,
          headers: auth,
          payload: {
            questionNumber: "2",
            stem: "（25-26 九年级上·泉州·期末）为测定空气中氧气的含量，某同学将教材实验进行改进，下列有关改进实验的说法不正确的是",
            options: [{ label: "A", text: "实验前需检查装置的气密性" }],
            subject: "化学",
            knowledgePoints: [],
            tags: [],
          },
        })
      ).json().data.question;

      const gen = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: {} });
      expect(gen.statusCode).toBe(200);
      const data = gen.json().data;
      expect(data.mode).toBe("real");
      expect(data.search?.provider).toBe("bocha");
      expect(data.search?.resultCount).toBe(1);
      expect(captured).toHaveLength(1);
      expect(captured[0]!.user).toContain("【联网搜题参考】");
      expect(captured[0]!.user).toContain("答案：C");
      // 传 search:false 可单次关闭联网搜题
      const gen2 = await app.inject({ method: "POST", url: `/api/v1/questions/${q.id}/ai/answer-analysis`, headers: auth, payload: { regenerate: true, search: false } });
      expect(gen2.statusCode).toBe(200);
      expect(gen2.json().data.search).toBeUndefined();
      expect(captured[1]!.user).not.toContain("【联网搜题参考】");
    } finally {
      await app.close();
    }
  });
});
