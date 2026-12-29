import { describe, expect, it } from "vitest";
import { parseOcrJson } from "../adapters/ocr/openai-compatible.js";
import { createOcrService } from "../modules/ocr/service.js";
import type { OcrAdapter, OcrInput, OcrAdapterResult } from "../adapters/ocr/types.js";
import { buildTestApp, registerUser, seedImage } from "./helpers.js";

const input: OcrInput = { buffer: Buffer.from("img"), mimeType: "image/png", width: 1000, height: 800 };

describe("parseOcrJson — 兼容多种模型输出", () => {
  it("解析 blocks 数组 + 百分比 bbox", () => {
    const out = parseOcrJson(
      JSON.stringify({
        blocks: [
          { text: "1. 已知函数", bbox: [10, 20, 90, 30], confidence: 0.98 },
          { text: "A. 1 B. 2", bbox: [10, 32, 80, 38] },
        ],
      }),
    );
    expect(out.blocks).toHaveLength(2);
    expect(out.blocks[0]!.bbox.x).toBeCloseTo(0.1, 5);
    expect(out.blocks[0]!.bbox.y).toBeCloseTo(0.2, 5);
    expect(out.blocks[0]!.bbox.width).toBeCloseTo(0.8, 5);
    expect(out.blocks[0]!.bbox.height).toBeCloseTo(0.1, 5);
    expect(out.blocks[0]!.confidence).toBeCloseTo(0.98, 5);
  });

  it("兼容 {x,y,width,height} 与 [x0,y0,x1,y1] 两种 bbox 写法", () => {
    const out = parseOcrJson(
      JSON.stringify([
        { text: "甲", bbox: { x: 50, y: 50, width: 20, height: 10 } },
        { text: "乙", bbox: [0.1, 0.2, 0.3, 0.4] },
      ]),
    );
    expect(out.blocks).toHaveLength(2);
    expect(out.blocks[0]!.bbox.width).toBeCloseTo(0.2, 5);
    expect(out.blocks[1]!.bbox.x).toBeCloseTo(0.1, 5);
    expect(out.blocks[1]!.bbox.height).toBeCloseTo(0.2, 5);
  });

  it("兼容 Markdown 代码块包裹与纯数组", () => {
    const out = parseOcrJson('```json\n[{"text":"1. 题目","bbox":[0,0,100,10]}]\n```');
    expect(out.blocks).toHaveLength(1);
    expect(out.blocks[0]!.text).toBe("1. 题目");
  });

  it("非法/空内容返回空数组，不抛异常", () => {
    expect(parseOcrJson("").blocks).toEqual([]);
    expect(parseOcrJson("not json at all").blocks).toEqual([]);
    expect(parseOcrJson('{"blocks":[]}').blocks).toEqual([]);
    // 缺 bbox 的块被丢弃
    expect(parseOcrJson('{"blocks":[{"text":"无坐标"}]}').blocks).toEqual([]);
  });
});

describe("OcrService — 重试 / 降级 / 题号检测", () => {
  const okAdapter = (name: string, blocks: OcrAdapterResult["blocks"]): OcrAdapter => ({
    name,
    async recognize(): Promise<OcrAdapterResult> {
      return { blocks, rawText: "", provider: name, mock: false, durationMs: 5, warnings: [] };
    },
  });

  it("真实 Provider 成功：mode=real，text 块被题号检测成候选", async () => {
    const svc = createOcrService([
      okAdapter("qwen-ocr", [
        { id: "b1", text: "1. 第一题", bbox: { x: 0.05, y: 0.1, width: 0.8, height: 0.05 } },
        { id: "b2", text: "(2) 第二题", bbox: { x: 0.05, y: 0.3, width: 0.8, height: 0.05 } },
        { id: "b3", text: "① 第三题", bbox: { x: 0.05, y: 0.5, width: 0.8, height: 0.05 } },
      ]),
    ]);
    const res = await svc.recognize({ fileId: "f1", input });
    expect(res.mode).toBe("real");
    expect(res.provider).toBe("qwen-ocr");
    expect(res.detectedQuestions.map((q) => q.questionNumber)).toEqual(["1", "2", "①"]);
    expect(res.detectedQuestions[0]!.bbox.width).toBeCloseTo(0.8, 5);
  });

  it("Provider 首次失败：重试一次成功", async () => {
    let calls = 0;
    const flaky: OcrAdapter = {
      name: "flaky",
      async recognize() {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("timeout"), { name: "AbortError" });
        return { blocks: [{ id: "b1", text: "1. 恢复成功", bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } }], rawText: "", provider: "flaky", mock: false, durationMs: 3, warnings: [] };
      },
    };
    const svc = createOcrService([flaky]);
    const res = await svc.recognize({ fileId: "f1", input, retries: 1 });
    expect(calls).toBe(2);
    expect(res.mode).toBe("real");
    expect(res.detectedQuestions[0]!.questionNumber).toBe("1");
  });

  it("Provider 持续失败：降级 Mock 并明确 warnings（不冒充真实）", async () => {
    const broken: OcrAdapter = {
      name: "qwen-ocr",
      async recognize() {
        throw Object.assign(new Error("rate limited"), { status: 429 });
      },
    };
    const svc = createOcrService([broken]);
    const res = await svc.recognize({ fileId: "f1", input, retries: 0 });
    expect(res.mode).toBe("mock");
    expect(res.provider).toBe("mock");
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings[0]).toContain("回退为模拟结果");
    expect(res.warnings[0]).toContain("HTTP 429");
    // mock 结果中的文本带「模拟结果」标记
    expect(res.rawText).toContain("模拟结果");
  });

  it("指定 providerName 可选择多组配置中的某一个", async () => {
    const a = okAdapter("qwen-ocr", [{ id: "b1", text: "1. 来自千问", bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } }]);
    const b = okAdapter("glm-4v", [{ id: "b1", text: "1. 来自智谱", bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.1 } }]);
    const svc = createOcrService([a, b]);
    const res = await svc.recognize({ fileId: "f1", input, providerName: "glm-4v", retries: 0 });
    expect(res.provider).toBe("glm-4v");
    expect(res.rawText).toContain("来自智谱");
  });

  it("region 只返回区域内文本块并只在其中检测题号", async () => {
    const adapter = okAdapter("qwen-ocr", [
      { id: "b1", text: "1. 上半部分题目", bbox: { x: 0.05, y: 0.05, width: 0.8, height: 0.1 } },
      { id: "b2", text: "2. 下半部分题目", bbox: { x: 0.05, y: 0.5, width: 0.8, height: 0.1 } },
    ]);
    const svc = createOcrService([adapter]);
    const res = await svc.recognize({ fileId: "f1", input, region: { x: 0, y: 0.4, width: 1, height: 0.5 }, retries: 0 });
    expect(res.blocks.map((b) => b.id)).toEqual(["b2"]);
    expect(res.detectedQuestions.map((q) => q.questionNumber)).toEqual(["2"]);
  });
});

describe("OCR 模块路由（注入 Mock，无 Key 可跑通）", () => {
  it("POST /ocr/recognize：上传图片 → mock 识别 → 返回文本块+候选裁剪框+标注", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "ocr1@example.com");
      const fileId = await seedImage(app, token);

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/ocr/recognize",
        headers: { authorization: `Bearer ${token}` },
        payload: { fileId },
      });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.mode).toBe("mock");
      expect(data.provider).toBe("mock");
      expect(data.fileId).toBe(fileId);
      expect(data.blocks.length).toBeGreaterThan(0);
      expect(data.rawText).toContain("模拟结果");
      expect(data.detectedQuestions.length).toBeGreaterThan(0);
      expect(data.detectedQuestions[0].questionNumber).toBe("1");
      expect(data.detectedQuestions[1].questionNumber).toBe("2");
      expect(data.detectedQuestions[2].questionNumber).toBe("3");
      expect(data.detectedQuestions[2].style).toBe("arabic_paren");
      expect(data.warnings.join("")).toContain("模拟结果");
      // 确认没有把图片 base64 或密钥带进响应
      expect(JSON.stringify(data)).not.toContain("base64");
    } finally {
      await app.close();
    }
  });

  it("越权识别他人文件返回 404", async () => {
    const app = await buildTestApp();
    try {
      const a = await registerUser(app, "ocra@example.com");
      const b = await registerUser(app, "ocrb@example.com");
      const fileId = await seedImage(app, a.token);
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/ocr/recognize",
        headers: { authorization: `Bearer ${b.token}` },
        payload: { fileId },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe("NOT_FOUND");
    } finally {
      await app.close();
    }
  });

  it("未登录调用 OCR 返回 401", async () => {
    const app = await buildTestApp();
    try {
      const res = await app.inject({ method: "POST", url: "/api/v1/ocr/recognize", payload: { fileId: "x" } });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("POST /ocr/detect-questions：纯算法检测，不触网", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "ocr2@example.com");
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/ocr/detect-questions",
        headers: { authorization: `Bearer ${token}` },
        payload: {
          blocks: [
            { id: "a", text: "一、选择题", bbox: { x: 0.05, y: 0.05, width: 0.5, height: 0.05 } },
            { id: "b", text: "1. 已知 x>0", bbox: { x: 0.05, y: 0.1, width: 0.8, height: 0.05 } },
            { id: "c", text: "第2题 求极限", bbox: { x: 0.05, y: 0.3, width: 0.8, height: 0.05 } },
          ],
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.map((q: { questionNumber: string }) => q.questionNumber)).toEqual(["一", "1", "第2题"]);
    } finally {
      await app.close();
    }
  });
});
