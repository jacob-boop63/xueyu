import { describe, expect, it } from "vitest";
import {
  findDuplicateReason,
  normalizeQuestionNumber,
  normalizeStem,
  stemSimilarity,
  STEM_SIMILARITY_THRESHOLD,
} from "./similarity.js";

describe("题干相似度（去重阈值 0.82）", () => {
  it("阈值常量为 0.82（用户确认）", () => {
    expect(STEM_SIMILARITY_THRESHOLD).toBe(0.82);
  });

  it("归一化：去空白/标点/全角符号/大小写", () => {
    expect(normalizeStem("已知函数 f(x)=x²+2x，求最小值。")).toBe("已知函数fx=x²+2x求最小值");
    // 数学符号（= + * /）保留，避免不同公式被当成相同
    expect(normalizeStem("x=a+b")).toBe("x=a+b");
    expect(normalizeStem("  A，B。C ")).toBe("abc");
  });

  it("同题干仅标点/空格差异 → 相似度 1", () => {
    expect(stemSimilarity("已知函数 f(x)=x²+2x，求最小值。", "已知函数  f(x)=x²+2x 求最小值")).toBe(1);
  });

  it("高度相似题干（小改数字/换行）超过阈值", () => {
    const a = "已知函数 f(x)=x²+2x，求最小值。";
    const b = "已知函数 f(x)=x²+2x, 求最小值";
    expect(stemSimilarity(a, b)).toBeGreaterThanOrEqual(0.82);
    expect(stemSimilarity(a, b)).toBeLessThanOrEqual(1);
  });

  it("完全不同题干相似度低", () => {
    const sim = stemSimilarity("已知函数 f(x)=x²+2x，求最小值。", "下列说法中正确的是（ ）");
    expect(sim).toBeLessThan(0.3);
  });

  it("空题干相似度为 0", () => {
    expect(stemSimilarity("", "任意")).toBe(0);
  });

  it("findDuplicateReason：题号+题干都相同 → number_and_stem", () => {
    const r = findDuplicateReason(
      { questionNumber: "1", stem: "已知函数 f(x)=x²+2x，求最小值。" },
      { questionNumber: "(1)", stem: "已知函数 f(x)=x²+2x 求最小值" },
    );
    expect(r).toBe("number_and_stem");
  });

  it("findDuplicateReason：仅题干相似（题号不同）→ stem", () => {
    const r = findDuplicateReason(
      { questionNumber: "1", stem: "已知函数 f(x)=x²+2x，求最小值。" },
      { questionNumber: "7", stem: "已知函数 f(x)=x²+2x 求最小值" },
    );
    expect(r).toBe("stem");
  });

  it("findDuplicateReason：题号相同但题干不同 → 不重复", () => {
    const r = findDuplicateReason(
      { questionNumber: "3", stem: "已知函数 f(x)=x²+2x，求最小值。" },
      { questionNumber: "3", stem: "下列说法中正确的是（ ）" },
    );
    expect(r).toBeNull();
  });

  it("findDuplicateReason：题号相同且题干都很短 → number", () => {
    const r = findDuplicateReason({ questionNumber: "1", stem: "" }, { questionNumber: "1", stem: "1" });
    expect(r).toBe("number");
  });

  it("normalizeQuestionNumber：圈号/第N题/括号", () => {
    expect(normalizeQuestionNumber("①")).toBe("1");
    expect(normalizeQuestionNumber("第3题")).toBe("3");
    expect(normalizeQuestionNumber("(12)")).toBe("12");
    expect(normalizeQuestionNumber("12")).toBe("12");
    expect(normalizeQuestionNumber("")).toBe("");
  });
});
