import type { OcrBlock } from "@xueyu/shared";
import type { OcrAdapter, OcrInput, OcrAdapterResult } from "./types.js";

/**
 * Mock OCR 适配器（明确标注「模拟结果」，绝不冒充真实识别）。
 * 用途：无 OCR API Key 时跑通全链路（上传 → OCR → 题号检测 → 框选校正 → 编辑确认）。
 * 行为：返回固定结构的示例文本块，坐标按图片尺寸归一化；rawText 带「[模拟结果]」前缀，
 *       blocks 的 text 也标明是示例，避免被当成真实题目内容。
 */
export class MockOcrAdapter implements OcrAdapter {
  readonly name = "mock";

  async recognize(input: OcrInput): Promise<OcrAdapterResult> {
    const started = Date.now();
    // 模拟一点耗时，让前端 loading 状态可见
    await delay(120);

    const blocks: OcrBlock[] = [
      {
        id: "m1",
        text: "1. 【模拟结果】已知函数 f(x)=x²-2x+3，求其最小值。",
        bbox: { x: 0.06, y: 0.1, width: 0.86, height: 0.06 },
        confidence: 0.99,
        handwritten: false,
      },
      {
        id: "m2",
        text: "A. 1    B. 2    C. 3    D. 4",
        bbox: { x: 0.1, y: 0.17, width: 0.8, height: 0.05 },
        confidence: 0.98,
      },
      {
        id: "m3",
        text: "2. 【模拟结果】下列说法正确的是（  ）",
        bbox: { x: 0.06, y: 0.3, width: 0.86, height: 0.06 },
        confidence: 0.98,
      },
      {
        id: "m4",
        text: "(3) 【模拟结果】若 a+b=3，则 ab 的最大值为______。",
        bbox: { x: 0.06, y: 0.46, width: 0.86, height: 0.06 },
        confidence: 0.97,
      },
    ];

    const rawText = blocks.map((b) => b.text).join("\n");
    return {
      blocks,
      rawText,
      provider: this.name,
      mock: true,
      durationMs: Date.now() - started,
      warnings: ["当前为模拟结果（未配置 OCR Provider，识别结果不代表真实图片内容）"],
      // 图片尺寸仅用于坐标基准，mock 不需要
      ...(input.width ? {} : {}),
    };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
