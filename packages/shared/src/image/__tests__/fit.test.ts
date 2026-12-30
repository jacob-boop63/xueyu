import { describe, expect, it } from "vitest";
import { boxToRect, cropViewLayout, deltaToNormalized, fitSize } from "../fit.js";

describe("fitSize：画布按图片宽高比适配（不留黑边）", () => {
  it("横向图片（aspect<1）受宽度约束", () => {
    expect(fitSize(300, 500, 0.5)).toEqual({ width: 300, height: 150 });
  });

  it("竖拍页受高度约束时等比缩小宽度，而不是截断高度", () => {
    // 旧实现：canvasH 被限高截断 → 容器变成 300x400 但图是 1:2 → contain 留边 → 框全错
    const s = fitSize(300, 400, 2);
    expect(s.height).toBe(400);
    expect(s.width).toBe(200);
    expect(s.width / s.height).toBeCloseTo(0.5, 2);
  });

  it("aspect 非法时按 1 处理", () => {
    expect(fitSize(200, 200, 0)).toEqual({ width: 200, height: 200 });
    expect(fitSize(200, 200, Number.NaN)).toEqual({ width: 200, height: 200 });
  });

  it("保持图片宽高比（取整误差可接受）", () => {
    const aspect = 1.414;
    const s = fitSize(328, 420, aspect);
    expect(s.height).toBeLessThanOrEqual(420);
    expect(s.width / s.height).toBeCloseTo(1 / aspect, 1);
  });
});

describe("boxToRect / deltaToNormalized", () => {
  it("归一化框映射到画布像素", () => {
    const r = boxToRect({ x: 0.1, y: 0.2, width: 0.5, height: 0.3 }, 200, 400);
    expect(r.left).toBeCloseTo(20);
    expect(r.top).toBeCloseTo(80);
    expect(r.width).toBeCloseTo(100);
    expect(r.height).toBeCloseTo(120);
  });

  it("极小框有最小可见像素", () => {
    const r = boxToRect({ x: 0, y: 0, width: 0, height: 0 }, 200, 400);
    expect(r.width).toBeGreaterThanOrEqual(2);
    expect(r.height).toBeGreaterThanOrEqual(2);
  });

  it("像素位移换算为归一化位移，除零安全", () => {
    expect(deltaToNormalized(50, 40, 200, 400)).toEqual({ dx: 0.25, dy: 0.1 });
    expect(deltaToNormalized(50, 40, 0, 0)).toEqual({ dx: 0, dy: 0 });
  });
});

describe("cropViewLayout：裁剪图预览参数", () => {
  it("取右上 1/4 区域时内层图放大 2 倍并负偏移", () => {
    const l = cropViewLayout({ x: 0.5, y: 0, width: 0.5, height: 0.5 }, 100, 1000, 2000);
    expect(l.dispW).toBeCloseTo(200);
    expect(l.dispH).toBeCloseTo(400);
    expect(l.left).toBeCloseTo(-100);
    expect(l.top).toBeCloseTo(0);
    // 外层高度 = 宽 100 × (0.5/0.5) × (2000/1000) = 200
    expect(l.height).toBe(200);
  });

  it("整页裁剪（cropBox=全图）时内层尺寸等于外层", () => {
    const l = cropViewLayout({ x: 0, y: 0, width: 1, height: 1 }, 300, 1000, 1414);
    expect(l.dispW).toBeCloseTo(300);
    expect(l.dispH).toBeCloseTo(424.2, 0);
    expect(l.left).toBe(0);
    expect(l.top).toBe(0);
    expect(l.height).toBe(424);
  });
});
