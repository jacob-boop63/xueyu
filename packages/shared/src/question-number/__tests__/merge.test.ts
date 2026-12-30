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

  it("首页第一个题号之前的页眉/说明文字被忽略，不并进任何题；「一、选择题」是章节标题不算题", () => {
    const blocks = [
      B("h1", "高二数学错题练习卷", 0.02),
      B("h2", "一、选择题（每题 5 分）", 0.04),
      B("q1", "1. 已知集合 A={1,2}，则……", 0.1),
      B("q2", "2. 下列函数中为奇函数的是", 0.25),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    // 「一、选择题（每题5分）」是章节标题：不开启题目也不进任何题
    expect(merged.map((q) => q.questionNumber)).toEqual(["1", "2"]);
    const ids = merged.flatMap((q) => q.blocks.map((b) => b.blockId));
    expect(ids).not.toContain("h1");
    expect(ids).not.toContain("h2");
  });

  it("手写答案字母前缀（「D 1、」「C 4、」）不遮挡题号识别", () => {
    const blocks = [
      B("b1", "D 1、（25-26 九年级上·莆田·期末）《天工开物》……化学变化的是", 0.1),
      B("b2", "A. 机杼织布    B. 粉碎矿石", 0.16),
      B("b3", "C 4、（26-27 九年级上·泉州·期中）化学兴趣小组设计 V 形管……", 0.4),
      B("b4", "下列关于该实验的说法不正确的是", 0.45),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    expect(merged.map((q) => q.questionNumber)).toEqual(["1", "4"]);
    expect(merged[1]!.blocks.map((b) => b.blockId)).toEqual(["b3", "b4"]);
  });

  it("图表刻度/手写分数等裸数字块、页码页脚不当作题号也不进任何题目框", () => {
    const blocks = [
      B("q2", "2、（25-26 九年级上·泉州·期末）下列说法正确的是", 0.1),
      B("d1", "30", 0.3, 0.8),
      B("d2", "0 3 6 9 12 15 18 21 24", 0.32),
      B("d3", "25 35 45 55 65", 0.34),
      B("d4", "0.05%", 0.36, 0.4),
      B("q3", "3、（25-26 九年级上·莆田·期末）下列说法错误的是", 0.5),
      B("f1", "试卷第2页（共30页）", 0.97, 0.4),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    expect(merged.map((q) => q.questionNumber)).toEqual(["2", "3"]);
    const allIds = merged.flatMap((q) => q.blocks.map((b) => b.blockId));
    // 噪声块（刻度/分数/页码）完全剔除
    for (const noise of ["d1", "d2", "d3", "d4", "f1"]) expect(allIds).not.toContain(noise);
    // 题目 2 的框不会因底部页码被撑高
    expect(merged[0]!.pageBoxes[0]!.bbox.y + merged[0]!.pageBoxes[0]!.bbox.height).toBeLessThan(0.5);
  });

  it("章节标题「一、物质的变化和性质」「二、空气」不算题，真正的题目从 1、2、… 开始", () => {
    const blocks = [
      B("h1", "一、物质的变化和性质", 0.1),
      B("q1", "1、（25-26 九年级上·莆田·期末）《天工开物》……化学变化的是", 0.15),
      B("h2", "二、空气", 0.28),
      B("q2", "2、（25-26 九年级上·泉州·期末）……下列说法正确的是", 0.33),
    ];
    const merged = mergeQuestionsAcrossPages([{ pageIndex: 0, blocks }]);
    expect(merged.map((q) => q.questionNumber)).toEqual(["1", "2"]);
    const ids = merged.flatMap((q) => q.blocks.map((b) => b.blockId));
    expect(ids).not.toContain("h1");
    expect(ids).not.toContain("h2");
  });

  it("跨页：下一页开头只有很薄一段（≤28% 页高）才并入上一题；一大段开头单独成无号题", () => {
    // 小尾巴：第二页开头只有两行选项（y 0.01~0.06）→ 并入第 4 题
    const p0 = [B("a1", "4、（26-27 九年级上·泉州·期中）化学兴趣小组……不正确的是", 0.95)];
    const p1Small = [B("b1", "A. 该装置更环保", 0.01), B("b2", "B. 白磷燃烧产生大量白烟", 0.04)];
    const mergedSmall = mergeQuestionsAcrossPages([
      { pageIndex: 0, blocks: p0 },
      { pageIndex: 1, blocks: p1Small },
    ]);
    expect(mergedSmall).toHaveLength(1);
    expect(mergedSmall[0]!.questionNumber).toBe("4");
    expect(mergedSmall[0]!.continued).toBe(true);
    expect(mergedSmall[0]!.pages).toEqual([0, 1]);

    // 大段开头：第二页开头半页内容（y 0.05~0.45，无顶级题号）→ 不并入第 6 题，单独成无号题
    const p2 = [
      B("c1", "6、（26-27 九年级上·福州·期中）某同学改进的测定空气中氧气含量的装置……", 0.43),
    ];
    const p3Large = [
      B("d1", "催化剂。用图 1 装置对比两者的催化效果……", 0.05),
      B("d2", "温度传感器", 0.1),
      B("d3", "图 1", 0.2),
      B("d4", "A. 气球中的气体能使带火星的木条复燃", 0.35),
      B("d5", "B. 过氧化氢分解会吸收热量", 0.42),
      B("d6", "9、（25-26 九年级上·泉州·期末）某中学……下列说法正确的是", 0.55),
    ];
    const mergedLarge = mergeQuestionsAcrossPages([
      { pageIndex: 0, blocks: p2 },
      { pageIndex: 1, blocks: p3Large },
    ]);
    expect(mergedLarge.map((q) => q.questionNumber)).toEqual(["6", "", "9"]);
    // 第 6 题不跨页（不再被半页内容撑大）
    expect(mergedLarge[0]!.pages).toEqual([0]);
    expect(mergedLarge[0]!.continued).toBe(false);
    // 中间的大段单独成无号题，包含 d1~d5
    expect(mergedLarge[1]!.blocks.map((b) => b.blockId)).toEqual(["d1", "d2", "d3", "d4", "d5"]);
    expect(mergedLarge[2]!.questionNumber).toBe("9");
  });

  it("空输入返回空数组", () => {
    expect(mergeQuestionsAcrossPages([])).toEqual([]);
    expect(mergeQuestionsAcrossPages([{ pageIndex: 0, blocks: [] }])).toEqual([]);
  });
});
