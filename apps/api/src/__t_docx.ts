import fs from "node:fs";
import { buildDocxBuffer } from "./modules/export/docx.js";
const now = new Date();
const q = (n: number, stem: string, kps: string[], answer: string, analysis: string) => ({
  id: `q${n}`, collectionId: "c", userId: "u", sourceImageId: null, cropBox: null, questionNumber: String(n), stem,
  options: [{ label: "A", text: "1" }, { label: "B", text: "2" }], subject: "数学", questionType: "single_choice",
  answer, analysis, knowledgePoints: kps, errorReason: "粗心", tags: ["月考"], rawOcrText: null,
  status: "CONFIRMED" as const, masteryStatus: "NEW" as const, aiGenerated: false, aiModel: null, aiGeneratedAt: null, createdAt: now, updatedAt: now,
});
const questions = [q(1, "已知函数 f(x)=x²+2x，求最小值。", ["二次函数最值"], "最小值为 -1", "配方得 f(x)=(x+1)²-1。"), q(2, "下列说法正确的是（ ）。", ["常识判断"], "B", "水往低处流。")];
fs.mkdirSync("tmp", { recursive: true });
for (const t of ["FULL", "STEM_ONLY", "Q_AND_ANALYSIS", "BY_KNOWLEDGE"] as const) {
  const buf = await buildDocxBuffer({ template: t, collection: { title: "高二数学错题集" }, questions, options: { includeErrorReason: true, includeTags: true } });
  const f = `tmp/export-${t}.docx`;
  fs.writeFileSync(f, buf);
  console.log(f, buf.byteLength, "bytes");
}
