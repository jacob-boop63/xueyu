import { describe, expect, it } from "vitest";
import type { OcrBlock } from "../../types/geometry.js";
import { mergeQuestionsAcrossPages } from "../merge.js";

const B = (id: string, text: string, y: number, x = 0.1): OcrBlock => ({
  id,
  text,
  bbox: { x, y, width: 0.8, height: 0.05 },
  confidence: 0.95,
});

describe("多级题号 + 多页合并 mergeQuestionsAcrossPages", () => {
  it("单页多级题号：只有 1. 开启新题，(1)① 归为子题", () => {
    const blocks = [
      B("b1", "1. 已知函数 f(x)=x²+2x，求最小值。", 0.05),
      B("b2", "(1) 求 f(x) 的导数；", 0.12),
      B("b3", "A. 1    B. 2    C. 3", 0.18),
      B("b4", "① 当 x∈[0,2] 时求最值", 0.24),
      B("b5", "(2) 画出 f(x) 的图像", 0.30),
      B("b6", "2. 下列说法正确的是（ ）。", 0.45),
      B("b7", "(1) 地球是方的", 0.52),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    expect(merged).toHaveLength(2);

    const q1 = merged[0]!;
    expect(q1.questionNumber).toBe("1");
    expect(q1.level).toBe(1);
    expect(q1.pages).toEqual([0]);
    expect(q1.continued).toBe(false);
    expect(q1.blocks.map((b) => b.blockId)).toEqual(["b1", "b2", "b3", "b4", "b5"]);
    expect(q1.subQuestions.map((s) => s.number)).toEqual(["1", "①", "2"]);
    // 选项块（无题号）作为 stem 留在题内
    expect(q1.blocks.find((b) => b.blockId === "b3")!.role).toBe("stem");
    expect(q1.pageBoxes).toHaveLength(1);
    // 裁剪框并集应覆盖 b1~b5（y: 0.05 ~ 0.35）
    expect(q1.pageBoxes[0]!.bbox.y).toBeCloseTo(0.05, 5);
    expect(q1.pageBoxes[0]!.bbox.y + q1.pageBoxes[0]!.bbox.height).toBeCloseTo(0.35, 5);

    const q2 = merged[1]!;
    expect(q2.questionNumber).toBe("2");
    expect(q2.blocks.map((b) => b.blockId)).toEqual(["b6", "b7"]);
    expect(q2.subQuestions.map((s) => s.number)).toEqual(["1"]);
  });

  it("两页连排：第二页开头的子题/无题号续行自动并入上一页最后一题（跨页合并）", () => {
    const page0 = [
      B("a1", "1. 已知数列 {aₙ} 满足 a₁=1。", 0.05),
      B("a2", "(1) 求 a₂ 的值；", 0.12),
      B("a3", "(2) 求通项公式。", 0.20),
    ];
    const page1 = [
      B("b1", "① 若 bₙ = aₙ+1，求证 bₙ 是等比数列。", 0.04),
      B("b2", "续：已知 b₁ = 2，公比为 2。", 0.11),
      B("b3", "2. 下列说法正确的是（ ）。", 0.30),
      B("b4", "(1) 地球是方的", 0.38),
    ];
    const merged = mergeQuestionsAcrossPages([
      { pageIndex: 0, blocks: page0 },
      { pageIndex: 1, blocks: page1 },
    ]);
    expect(merged).toHaveLength(2);

    const q1 = merged[0]!;
    expect(q1.questionNumber).toBe("1");
    expect(q1.continued).toBe(true);
    expect(q1.pages).toEqual([0, 1]);
    expect(q1.blocks.map((b) => b.key)).toEqual(["0:a1", "0:a2", "0:a3", "1:b1", "1:b2"]);
    expect(q1.subQuestions.map((s) => s.number)).toEqual(["1", "2", "①"]);
    expect(q1.pageBoxes.map((p) => p.pageIndex)).toEqual([0, 1]);
    expect(q1.pageBoxes[1]!.bbox.y).toBeCloseTo(0.04, 5);
    expect(q1.pageBoxes[1]!.bbox.y + q1.pageBoxes[1]!.bbox.height).toBeCloseTo(0.16, 5);

    const q2 = merged[1]!;
    expect(q2.questionNumber).toBe("2");
    expect(q2.pages).toEqual([1]);
    expect(q2.continued).toBe(false);
    expect(q2.blocks.map((b) => b.key)).toEqual(["1:b3", "1:b4"]);
  });

  it("整页没有任何题号时：若前面已有题目则整页续接；否则整页兜底为一题", () => {
    const p0 = [B("a1", "1. 读图回答问题。", 0.05)];
    const p1 = [B("b1", "图一展示了某地的气候资料。", 0.1), B("b2", "请说明其成因。", 0.18)];
    const merged = mergeQuestionsAcrossPages([
      { pageIndex: 0, blocks: p0 },
      { pageIndex: 1, blocks: p1 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.pages).toEqual([0, 1]);
    expect(merged[0]!.continued).toBe(true);
    expect(merged[0]!.blocks.map((b) => b.blockId)).toEqual(["a1", "b1", "b2"]);

    // 首页整页无题号 → 兜底一题
    const only = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks: p1 }]);
    expect(only).toHaveLength(1);
    expect(only[0]!.questionNumber).toBe("");
    expect(only[0]!.blocks).toHaveLength(2);
  });

  it("文档里只有子级题号 (1)(2) 时自动提升为顶级题，各自成为一题", () => {
    const blocks = [B("c1", "(1) 第一小题内容", 0.05), B("c2", "(2) 第二小题内容", 0.2)];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    expect(merged).toHaveLength(2);
    expect(merged.map((q) => q.questionNumber)).toEqual(["1", "2"]);
    expect(merged.every((q) => q.level === 1)).toBe(true);
  });

  it("首页第一个题号之前的页眉/说明文字被忽略，不并进任何题", () => {
    const blocks = [
      B("h1", "高二数学错题练习卷", 0.02),
      B("h2", "一、选择题（每题 5 分）", 0.04),
      B("q1", "1. 已知集合 A={1,2}，则……", 0.1),
      B("q2", "2. 下列函数中为奇函数的是", 0.25),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    // 「一、选择题」是顶级题号，会开启一题；其后 1.、2. 又是顶级题号 → 各自成题
    expect(merged.map((q) => q.questionNumber)).toEqual(["一", "1", "2"]);
    expect(merged[0]!.blocks.map((b) => b.blockId)).toEqual(["h2"]);
    // 页眉 h1 被忽略
    expect(merged.flatMap((q) => q.blocks.map((b) => b.blockId))).not.toContain("h1");
  });

  it("空输入返回空数组", () => {
    expect(mergeQuestionsAcrossPages([])).toEqual([]);
    expect(mergeQuestionsAcrossPages([{ pageIndex: 0, blocks: [] }])).toEqual([]);
  });
});
