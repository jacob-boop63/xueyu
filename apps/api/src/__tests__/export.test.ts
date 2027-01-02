import { describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import sharp from "sharp";
import { buildDocxBuffer, resolveFields } from "../modules/export/docx.js";
import { cropQuestionImage } from "../modules/export/service.js";
import type { QuestionRecord } from "../modules/collections/service.js";
import { buildTestApp, makeStorage, registerUser, seedImage } from "./helpers.js";

/**
 * 最小 zip 读取器（仅测试用）：解析 docx（zip）里的 word/document.xml 文本，
 * 用来断言导出内容是否真的写进了 Word 文档，而不只是看接口返回 200。
 */
function readDocxXml(buf: Buffer): string {
  // 定位 End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是合法 zip/docx");
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error("中央目录损坏");
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLen);
    // 本地文件头
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compressedSize = buf.readUInt32LE(offset + 20);
    const method = buf.readUInt16LE(offset + 10);
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  const doc = entries.get("word/document.xml");
  if (!doc) throw new Error("docx 缺少 word/document.xml");
  return doc.toString("utf8");
}

function makeQ(overrides: Partial<QuestionRecord> = {}): QuestionRecord {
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
    answer: "最小值为 -1",
    analysis: "配方得 f(x)=(x+1)²-1。",
    knowledgePoints: ["二次函数最值"],
    errorReason: "忘记配方",
    tags: ["月考"],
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

const base = { template: "FULL" as const, collection: { title: "高二数学错题集" }, questions: [makeQ()] };

describe("docx 生成（真实 zip + document.xml 断言）", () => {
  it("FULL：包含标题/生成时间/题号题干/选项/答案/解析/知识点/错因/标签", async () => {
    const buf = await buildDocxBuffer({ ...base, template: "FULL", options: { includeErrorReason: true, includeTags: true } });
    expect(buf.subarray(0, 2).toString()).toBe("PK"); // zip 魔数
    const xml = readDocxXml(buf);
    expect(xml).toContain("高二数学错题集");
    expect(xml).toContain("生成时间");
    expect(xml).toContain("已知函数 f(x)=x²+2x，求最小值。");
    expect(xml).toContain("A. 1");
    expect(xml).toContain("最小值为 -1");
    expect(xml).toContain("配方得 f(x)=(x+1)²-1。");
    expect(xml).toContain("二次函数最值");
    expect(xml).toContain("忘记配方");
    expect(xml).toContain("月考");
  });

  it("STEM_ONLY：只有题干与选项，不含答案/解析", async () => {
    const buf = await buildDocxBuffer({ ...base, template: "STEM_ONLY" });
    const xml = readDocxXml(buf);
    expect(xml).toContain("已知函数 f(x)=x²+2x，求最小值。");
    expect(xml).toContain("A. 1");
    expect(xml).not.toContain("【答案】");
    expect(xml).not.toContain("【解析】");
  });

  it("Q_AND_ANALYSIS：含解析不含答案", async () => {
    const buf = await buildDocxBuffer({ ...base, template: "Q_AND_ANALYSIS" });
    const xml = readDocxXml(buf);
    expect(xml).toContain("【解析】");
    expect(xml).not.toContain("【答案】");
  });

  it("BY_KNOWLEDGE：按知识点分组（组标题 + 题）", async () => {
    const q2 = makeQ({ id: "q2", questionNumber: "2", stem: "下列说法正确的是（ ）。", knowledgePoints: ["常识判断"], analysis: "常识题。" });
    const buf = await buildDocxBuffer({ ...base, questions: [makeQ(), q2], template: "BY_KNOWLEDGE" });
    const xml = readDocxXml(buf);
    expect(xml).toContain("知识点：二次函数最值（1 题）");
    expect(xml).toContain("知识点：常识判断（1 题）");
    // 两个组标题都出现，且各自分组（组标题紧跟其题目）
    expect(xml.indexOf("知识点：二次函数最值（1 题）")).toBeGreaterThan(-1);
    expect(xml.indexOf("知识点：常识判断（1 题）")).toBeGreaterThan(-1);
    // 组标题之后应出现该组题目
    expect(xml.indexOf("知识点：常识判断（1 题）")).toBeLessThan(xml.indexOf("下列说法正确的是"));
  });

  it("选项开关：includeAnswer=false 时不输出答案；includeOriginalImage 无原图时不影响导出", async () => {
    const buf = await buildDocxBuffer({ ...base, template: "FULL", options: { includeAnswer: false, includeOriginalImage: true } });
    const xml = readDocxXml(buf);
    expect(xml).not.toContain("【答案】");
    expect(xml).toContain("【解析】");
  });

  it("resolveFields：STEM_ONLY 强制关闭答案/解析/知识点；Q_AND_ANALYSIS 强制关闭答案", () => {
    expect(resolveFields("STEM_ONLY", {})).toMatchObject({ answer: false, analysis: false, knowledge: false });
    expect(resolveFields("Q_AND_ANALYSIS", {})).toMatchObject({ answer: false, analysis: true });
    expect(resolveFields("FULL", {})).toMatchObject({ answer: true, analysis: true, knowledge: true });
    expect(resolveFields("FULL", { includeErrorReason: true })).toMatchObject({ errorReason: true });
  });

  it("有题目裁剪图时：只嵌入原题图（不输出 OCR 题干/选项文字），解析字段照常输出；STEM_ONLY 仅图片", async () => {
    const img = await sharp({ create: { width: 120, height: 60, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
    const q = makeQ({
      id: "q-img",
      stem: "OCR 题干文字不应出现在 Word 里",
      options: [{ label: "A", text: "选项文字不应出现" }],
      sourceImageId: "file_x",
      cropBox: { x: 0.1, y: 0.1, width: 0.8, height: 0.2 },
    });
    const questionImages = new Map([["q-img", { buffer: img, width: 120, height: 60 }]]);
    const full = await buildDocxBuffer({ template: "FULL", collection: { title: "化学错题集" }, questions: [q], options: { questionImages } });
    const fullXml = readDocxXml(full);
    expect(fullXml).toContain("<w:drawing");
    expect(fullXml).not.toContain("OCR 题干文字不应出现在 Word 里");
    expect(fullXml).not.toContain("选项文字不应出现");
    expect(fullXml).toContain("【答案】");
    expect(fullXml).toContain("【解析】");
    expect(fullXml).toContain("配方得 f(x)=(x+1)²-1。");

    const stemOnly = await buildDocxBuffer({ template: "STEM_ONLY", collection: { title: "化学错题集" }, questions: [q], options: { questionImages } });
    const stemXml = readDocxXml(stemOnly);
    expect(stemXml).toContain("<w:drawing");
    expect(stemXml).not.toContain("OCR 题干文字不应出现在 Word 里");
    expect(stemXml).not.toContain("【答案】");
    expect(stemXml).not.toContain("【解析】");
  });

  it("cropQuestionImage 按归一化裁剪框裁出原题图并返回实际宽高", async () => {
    const src = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
    const crop = await cropQuestionImage(src, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    expect(crop).not.toBeNull();
    expect(crop!.width).toBeGreaterThan(380);
    expect(crop!.width).toBeLessThan(460);
    expect(crop!.height).toBeGreaterThan(280);
    expect(crop!.height).toBeLessThan(340);
    expect(crop!.buffer.subarray(0, 2).toString("hex")).toBe("ffd8"); // JPEG
  });
});

describe("导出路由（/api/v1/collections/:id/exports）", () => {
  async function setup(app: Awaited<ReturnType<typeof buildTestApp>>) {
    const { token } = await registerUser(app, `exp-${Math.random().toString(36).slice(2, 8)}@example.com`);
    const col = (await app.inject({ method: "POST", url: "/api/v1/collections", headers: { authorization: `Bearer ${token}` }, payload: { title: "高二数学错题集" } })).json().data;
    const q = (await app.inject({
      method: "POST",
      url: `/api/v1/collections/${col.id}/questions`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        questionNumber: "1",
        stem: "已知函数 f(x)=x²+2x，求最小值。",
        options: [{ label: "A", text: "1" }, { label: "B", text: "2" }],
        answer: "最小值为 -1",
        analysis: "配方得 f(x)=(x+1)²-1。",
        knowledgePoints: ["二次函数最值"],
        errorReason: "忘记配方",
        tags: ["月考"],
      },
    })).json().data.question;
    return { token, col, q };
  }

  it("创建导出 → 201 返回 job + downloadUrl，S3 中确实存在 .docx 且内容正确", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      const storage = (app as unknown as { storageAdapter: ReturnType<typeof makeStorage> }).storageAdapter;
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/exports`,
        headers: { authorization: `Bearer ${token}` },
        payload: { template: "FULL", options: { includeErrorReason: true, includeTags: true } },
      });
      expect(res.statusCode).toBe(201);
      const { job, downloadUrl } = res.json().data;
      expect(job.status).toBe("SUCCEEDED");
      expect(job.fileId).toBeTruthy();
      expect(typeof downloadUrl).toBe("string");

      // 对象存储里应该有 exports/<userId>/<jobId>.docx，并验证是合法 docx
      const key = [...storage.objects.keys()].find((k) => k.startsWith("exports/") && k.endsWith(".docx"));
      expect(key).toBeTruthy();
      const buf = storage.objects.get(key!)!;
      expect(buf.subarray(0, 2).toString()).toBe("PK");
      const xml = readDocxXml(buf);
      expect(xml).toContain("已知函数 f(x)=x²+2x，求最小值。");
      expect(xml).toContain("【答案】");
      expect(xml).toContain("【解析】");
      expect(xml).toContain("忘记配方");
    } finally {
      await app.close();
    }
  });

  it("四种模板都能导出成功", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      for (const template of ["FULL", "STEM_ONLY", "Q_AND_ANALYSIS", "BY_KNOWLEDGE"]) {
        const res = await app.inject({
          method: "POST",
          url: `/api/v1/collections/${col.id}/exports`,
          headers: { authorization: `Bearer ${token}` },
          payload: { template, options: {} },
        });
        expect(res.statusCode).toBe(201);
        expect(res.json().data.job.status).toBe("SUCCEEDED");
      }
      const list = await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/exports`, headers: { authorization: `Bearer ${token}` } });
      expect(list.json().data).toHaveLength(4);
    } finally {
      await app.close();
    }
  });

  it("下载链接需归属校验：他人任务 404，未登录 401", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      const created = (await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/exports`, headers: { authorization: `Bearer ${token}` }, payload: { template: "FULL", options: {} } })).json().data;
      const other = await registerUser(app, `exp2-${Math.random().toString(36).slice(2, 8)}@example.com`);
      const denied = await app.inject({ method: "GET", url: `/api/v1/exports/${created.job.id}/download`, headers: { authorization: `Bearer ${other.token}` } });
      expect(denied.statusCode).toBe(404);
      const unauth = await app.inject({ method: "GET", url: `/api/v1/exports/${created.job.id}/download` });
      expect(unauth.statusCode).toBe(401);
      const ok = await app.inject({ method: "GET", url: `/api/v1/exports/${created.job.id}/download`, headers: { authorization: `Bearer ${token}` } });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data.url).toContain("storage.test");
    } finally {
      await app.close();
    }
  });

  it("非法模板返回 400", async () => {
    const app = await buildTestApp();
    try {
      const { token, col } = await setup(app);
      const res = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/exports`, headers: { authorization: `Bearer ${token}` }, payload: { template: "NOPE", options: {} } });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  void seedImage;
});
