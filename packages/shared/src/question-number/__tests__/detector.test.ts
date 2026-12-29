import { describe, expect, it } from "vitest";
import {
  detectQuestionsFromBlocks,
  detectQuestionsFromText,
  formatQuestionNumber,
  matchQuestionNumber,
} from "../detector.js";
import type { OcrBlock } from "../../types/geometry.js";

/** 构造一个文本块（默认整行高度 0.05） */
function blk(id: string, text: string, y: number, x = 0.05, h = 0.05): OcrBlock {
  return { id, text, bbox: { x, y, width: 0.9, height: h }, confidence: 0.95 };
}

describe("matchQuestionNumber — 多格式题号", () => {
  it.each([
    ["1. 已知函数 f(x)", "1", "arabic_dot"],
    ["2、下列说法正确的是", "2", "arabic_dot"],
    ["12．求下列函数的定义域", "12", "arabic_dot"],
    ["3: 计算下列各式", "3", "arabic_dot"],
    ["4) 解方程", "4", "arabic_dot"],
    ["(1) 求函数的单调区间", "1", "arabic_paren"],
    ["（2）证明：a²+b²≥2ab", "2", "arabic_paren"],
    ["[3] 若 x>0，则…", "3", "arabic_bracket"],
    ["① 正弦定理", "①", "circled"],
    ["⑩ 向量共线", "⑩", "circled"],
    ["一、选择题", "一", "chinese"],
    ["二. 填空题", "二", "chinese"],
    ["第1题 已知集合 A={1,2}", "第1题", "di"],
    ["第 3 题：求极限", "第3题", "di"],
    ["2 已知 x=1", "2", "arabic"],
  ])("识别 %s → 题号 %s (%s)", (line, num, style) => {
    const hit = matchQuestionNumber(line);
    expect(hit).not.toBeNull();
    expect(hit?.number).toBe(num);
    expect(hit?.style).toBe(style);
  });

  it("不把选项 A. / (B) 当题号", () => {
    expect(matchQuestionNumber("A. 选项内容")).toBeNull();
    expect(matchQuestionNumber("(B) 选项内容")).toBeNull();
    expect(matchQuestionNumber("B、选项内容")).toBeNull();
  });

  it("不把小数与年份当题号", () => {
    expect(matchQuestionNumber("1.5 是小数")).toBeNull();
    expect(matchQuestionNumber("2024. 北京卷")).toBeNull();
  });

  it("不把普通正文句首汉字当题号", () => {
    expect(matchQuestionNumber("已知函数在区间上单调递增")).toBeNull();
  });
});

describe("detectQuestionsFromBlocks — 按坐标+题号切题", () => {
  const blocks: OcrBlock[] = [
    blk("b0", "学屿 错题集 2026", 0.02), // 页眉：题号前文本忽略
    blk("b1", "1. 已知函数 f(x)=x²+2x，求最小值。", 0.1),
    blk("b2", "A. -1   B. 0   C. 1   D. 2", 0.16),
    blk("b3", "2. 下列说法正确的是", 0.3),
    blk("b4", "A. 地球是方的", 0.36),
    blk("b5", "(3) 若 a+b=3，则 ab 的最大值为___", 0.5),
    blk("b6", "① 正弦定理的内容是什么？", 0.7),
  ];

  it("按题号切出 4 道候选并生成合并外接框", () => {
    const out = detectQuestionsFromBlocks(blocks);
    expect(out.map((q) => q.questionNumber)).toEqual(["1", "2", "3", "①"]);

    // 第 1 题应包含题号块 + 选项块，外接框覆盖 0.1~0.21
    const q1 = out[0]!;
    expect(q1.blockIds).toEqual(["b1", "b2"]);
    expect(q1.bbox.y).toBeCloseTo(0.1, 5);
    expect(q1.bbox.y + q1.bbox.height).toBeCloseTo(0.21, 5);

    // 第 3 题是 (3) 风格
    expect(out[2]!.style).toBe("arabic_paren");
  });

  it("乱序输入仍按阅读顺序切题", () => {
    const shuffled = [blocks[3]!, blocks[0]!, blocks[5]!, blocks[1]!];
    const out = detectQuestionsFromBlocks(shuffled);
    expect(out.map((q) => q.questionNumber)).toEqual(["1", "2", "3"]);
  });

  it("整页没有题号时兜底返回整页候选，不返回空数组", () => {
    const noNumber = [blk("x1", "这是一段没有题号的内容", 0.1), blk("x2", "继续下一行", 0.2)];
    const out = detectQuestionsFromBlocks(noNumber);
    expect(out).toHaveLength(1);
    expect(out[0]!.confidence).toBeLessThan(0.5);
    expect(out[0]!.questionNumber).toBe("");
  });

  it("空输入返回空数组", () => {
    expect(detectQuestionsFromBlocks([])).toEqual([]);
  });
});

describe("detectQuestionsFromText — 无坐标降级", () => {
  it("按行首题号切分", () => {
    const text = "1. 第一题\n续行内容\n2、第二题\n（3）第三题";
    const out = detectQuestionsFromText(text);
    expect(out.map((q) => q.questionNumber)).toEqual(["1", "2", "3"]);
  });
});

describe("formatQuestionNumber — 统一题号格式", () => {
  it("阿拉伯数字转各风格", () => {
    expect(formatQuestionNumber("3", "arabic_dot")).toBe("3.");
    expect(formatQuestionNumber("3", "arabic_paren")).toBe("(3)");
    expect(formatQuestionNumber("3", "circled")).toBe("③");
    expect(formatQuestionNumber("3", "chinese")).toBe("三、");
    expect(formatQuestionNumber("3", "di")).toBe("第三题");
    expect(formatQuestionNumber("12", "chinese")).toBe("十二、");
  });
});
