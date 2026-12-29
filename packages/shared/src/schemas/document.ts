import { z } from "zod";

export const docScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("collection") }),
  z.object({ kind: z.literal("question"), questionId: z.string().min(1) }),
  z.object({ kind: z.literal("block"), blockId: z.string().min(1) }),
]);

export const proposeDocEditSchema = z.object({
  scope: docScopeSchema,
  instruction: z.string().trim().min(1, "请输入调节指令").max(500, "指令最多 500 字"),
});

export type ProposeDocEditInput = z.infer<typeof proposeDocEditSchema>;
