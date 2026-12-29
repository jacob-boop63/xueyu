import {
  AlignmentType,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  TextRun,
} from "docx";
import type { ExportTemplate, QuestionOption } from "@xueyu/shared";
import type { CollectionRecord, QuestionRecord } from "../collections/service.js";

/**
 * Word（.docx）导出文档生成（纯函数，可单测）。
 *
 * 模板：
 * - FULL            题目 + 答案 + 解析
 * - STEM_ONLY       仅题目
 * - Q_AND_ANALYSIS  题目 + 解析（不含答案）
 * - BY_KNOWLEDGE    按知识点分组（组内小标题 + 每题内容）
 *
 * 选项（options）：
 * - includeAnswer / includeAnalysis / includeOriginalImage / includeKnowledgePoints / includeErrorReason / includeTags
 *   其中模板会强制「必须包含」的字段（如 FULL 一定含答案），其余按选项开关。
 */

export interface ExportOptions {
  includeAnswer?: boolean;
  includeAnalysis?: boolean;
  includeOriginalImage?: boolean;
  includeKnowledgePoints?: boolean;
  includeErrorReason?: boolean;
  includeTags?: boolean;
  /** 导出文档标题（缺省用集合标题） */
  title?: string;
  /** 生成时间（ISO），缺省 now */
  generatedAt?: string;
  /** 原图字节（按 sourceImageId 提供；没有原图则跳过图片） */
  images?: Map<string, { buffer: Buffer; width: number; height: number }>;
}

export interface BuildDocxInput {
  template: ExportTemplate;
  collection: Pick<CollectionRecord, "title">;
  questions: QuestionRecord[];
  options?: ExportOptions;
}

function optionText(o: QuestionOption): string {
  return typeof o === "string" ? o : `${o.label}. ${o.text}`;
}

function fmtTime(iso: string): string {
  // 本地化到分钟：2026-12-29 23:10
  try {
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return iso;
  }
}

/** 需要展示的字段集合（按模板 + 选项计算） */
export function resolveFields(template: ExportTemplate, opt: ExportOptions): {
  answer: boolean;
  analysis: boolean;
  image: boolean;
  knowledge: boolean;
  errorReason: boolean;
  tags: boolean;
} {
  const base = {
    answer: opt.includeAnswer !== false,
    analysis: opt.includeAnalysis !== false,
    image: opt.includeOriginalImage === true,
    knowledge: opt.includeKnowledgePoints !== false,
    errorReason: opt.includeErrorReason === true,
    tags: opt.includeTags === true,
  };
  switch (template) {
    case "STEM_ONLY":
      return { ...base, answer: false, analysis: false, knowledge: false, errorReason: false, tags: false, image: base.image };
    case "Q_AND_ANALYSIS":
      return { ...base, answer: false };
    case "BY_KNOWLEDGE":
    case "FULL":
    default:
      return base;
  }
}

/** 构建 docx Document 对象 */
export function buildDocxDocument(input: BuildDocxInput): Document {
  const opt = input.options ?? {};
  const template = input.template;
  const fields = resolveFields(template, opt);
  const title = opt.title?.trim() || input.collection.title || "错题集";
  const generatedAt = opt.generatedAt ?? new Date().toISOString();
  const images = opt.images ?? new Map();

  const children: Array<Paragraph> = [];

  // 文档标题
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: title, bold: true, size: 36 })],
    }),
  );
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: `生成时间：${fmtTime(generatedAt)}`, color: "888888", size: 18 })],
    }),
  );
  children.push(new Paragraph({ children: [] }));

  const renderQuestion = (q: QuestionRecord, numberLabel: string) => {
    // 题干
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        children: [new TextRun({ text: `${numberLabel}${q.stem || "（无题干）"}`, bold: true, size: 24 })],
      }),
    );
    // 选项
    if (q.options.length > 0) {
      q.options.forEach((o) => {
        children.push(new Paragraph({ indent: { left: 360 }, children: [new TextRun({ text: optionText(o), size: 22 })] }));
      });
    }
    // 原图
    if (fields.image && q.sourceImageId) {
      const img = images.get(q.sourceImageId);
      if (img) {
        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                data: img.buffer,
                transformation: {
                  width: Math.min(420, img.width || 420),
                  height: Math.round(Math.min(420, img.width || 420) * ((img.height || 300) / (img.width || 420))),
                },
              } as never),
            ],
          }),
        );
      }
    }
    if (fields.answer && q.answer) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: "【答案】", bold: true }), new TextRun({ text: q.answer })],
        }),
      );
    }
    if (fields.analysis && q.analysis) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: "【解析】", bold: true }), new TextRun({ text: q.analysis })],
        }),
      );
    }
    if (fields.knowledge && q.knowledgePoints.length > 0) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: "【知识点】", bold: true }), new TextRun({ text: q.knowledgePoints.join("、") })],
        }),
      );
    }
    if (fields.errorReason && q.errorReason) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: "【错因】", bold: true }), new TextRun({ text: q.errorReason })],
        }),
      );
    }
    if (fields.tags && q.tags.length > 0) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: "【标签】", bold: true }), new TextRun({ text: q.tags.join("、") })],
        }),
      );
    }
    children.push(new Paragraph({ children: [] })); // 题间空行
  };

  if (template === "BY_KNOWLEDGE") {
    // 按第一知识点分组（多知识点的题出现在每个组里，便于复习）
    const groups = new Map<string, QuestionRecord[]>();
    for (const q of input.questions) {
      const kps = q.knowledgePoints.length > 0 ? q.knowledgePoints : ["未分类"];
      for (const kp of kps) {
        const arr = groups.get(kp) ?? [];
        arr.push(q);
        groups.set(kp, arr);
      }
    }
    const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh"));
    for (const [kp, qs] of sorted) {
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_2,
          children: [new TextRun({ text: `知识点：${kp}（${qs.length} 题）`, bold: true, size: 28 })],
        }),
      );
      qs.forEach((q, i) => renderQuestion(q, `${q.questionNumber || i + 1}. `));
    }
  } else {
    input.questions.forEach((q, i) => renderQuestion(q, `${q.questionNumber || i + 1}. `));
  }

  return new Document({
    creator: "学屿 XueYu",
    title,
    description: "由 学屿（XueYu）错题集导出",
    styles: {
      default: {
        document: { run: { font: "Microsoft YaHei", size: 22 } },
      },
    },
    sections: [{ properties: {}, children }],
  });
}

/** 生成 .docx 二进制（Buffer） */
export async function buildDocxBuffer(input: BuildDocxInput): Promise<Buffer> {
  const doc = buildDocxDocument(input);
  const out = await Packer.toBuffer(doc);
  return Buffer.from(out);
}
