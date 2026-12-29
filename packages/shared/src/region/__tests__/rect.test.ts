import { describe, expect, it } from "vitest";
import {
  constrainBox,
  createBox,
  hitTest,
  mergeRegions,
  moveBox,
  resizeBoxByHandle,
  type EditableQuestionRegion,
} from "../rect.js";

describe("裁剪框编辑纯函数", () => {
  const box = { x: 0.2, y: 0.3, width: 0.4, height: 0.2 };

  it("moveBox 在边界内移动，不越界不改大小", () => {
    expect(moveBox(box, 0.1, -0.1)).toEqual({ x: expect.closeTo(0.3, 10), y: expect.closeTo(0.2, 10), width: 0.4, height: 0.2 });
    expect(moveBox(box, 5, 5)).toEqual({ x: 0.6, y: 0.8, width: 0.4, height: 0.2 });
    expect(moveBox(box, -5, -5)).toEqual({ x: 0, y: 0, width: 0.4, height: 0.2 });
  });

  it("resizeBoxByHandle 拖右下角放大/缩小，且不溢出、不倒置", () => {
    expect(resizeBoxByHandle(box, "se", 0.1, 0.1)).toEqual({ x: 0.2, y: 0.3, width: 0.5, height: expect.closeTo(0.3, 10) });
    // 拖过头：贴边
    const big = resizeBoxByHandle(box, "se", 5, 5);
    expect(big.x + big.width).toBeCloseTo(1, 6);
    expect(big.y + big.height).toBeCloseTo(1, 6);
    // 缩到负：最小尺寸 + 锚点不漂移
    const tiny = resizeBoxByHandle(box, "se", -5, -5);
    expect(tiny.x).toBe(0.2);
    expect(tiny.width).toBeGreaterThan(0);
    // 拖左上角
    expect(resizeBoxByHandle(box, "nw", 0.05, 0.05)).toMatchObject({
      x: expect.closeTo(0.25, 10),
      y: expect.closeTo(0.35, 10),
      width: expect.closeTo(0.35, 10),
      height: expect.closeTo(0.15, 10),
    });
  });

  it("createBox 居中生成且在界内", () => {
    const b = createBox(0.5, 0.5, 0.6, 0.2);
    expect(b.x).toBeCloseTo(0.2, 6);
    expect(b.y).toBeCloseTo(0.4, 6);
    expect(constrainBox(b)).toEqual(b);
  });

  it("mergeRegions 取外接框、合并 blockIds、题号保留第一个", () => {
    const a: EditableQuestionRegion = {
      id: "a",
      questionNumber: "1",
      style: "arabic_dot",
      bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
      confidence: 0.9,
      blockIds: ["b1"],
    };
    const b: EditableQuestionRegion = {
      id: "b",
      questionNumber: "",
      style: "unknown",
      bbox: { x: 0.4, y: 0.3, width: 0.3, height: 0.2 },
      confidence: 0.8,
      blockIds: ["b2", "b1"],
    };
    const m = mergeRegions(a, b);
    expect(m.id).toBe("a");
    expect(m.questionNumber).toBe("1");
    expect(m.bbox).toMatchObject({ x: 0.1, y: 0.1 });
    expect(m.bbox.x + m.bbox.width).toBeCloseTo(0.7, 6);
    expect(m.bbox.y + m.bbox.height).toBeCloseTo(0.5, 6);
    expect(m.blockIds).toEqual(["b1", "b2"]);
    expect(m.edited).toBe(true);
  });

  it("hitTest 判断点是否在框内", () => {
    expect(hitTest(box, 0.3, 0.4)).toBe(true);
    expect(hitTest(box, 0.7, 0.4)).toBe(false);
  });
});
