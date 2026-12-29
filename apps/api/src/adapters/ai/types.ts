import type { AnswerAnalysis } from "@xueyu/shared";
import type { AiTaskType } from "@xueyu/shared";

/** AI 适配器输入：单次任务的最小上下文（不携带用户身份信息，符合数据最小化） */
export interface AiTaskInput {
  taskType: AiTaskType;
  /** 系统提示（固定模板 + JSON 结构要求） */
  system: string;
  /** 用户内容（题目文本 / 文档片段），不含邮箱、手机号等 PII */
  user: string;
  /** 期望的 JSON 结构描述（用于校验与提示） */
  jsonSchemaHint: string;
  /** 任务类型对应的 Provider 选择（answer / doc_edit） */
  task?: "answer" | "doc_edit";
}

export interface AiAdapterResult {
  /** 模型原始文本输出（JSON 字符串；mock 返回固定结构） */
  text: string;
  provider: string;
  model: string;
  mock: boolean;
  durationMs: number;
  /** 是否命中缓存（由上层设置，适配器恒 false） */
  cached?: boolean;
}

/** AI 适配器接口：OpenAI 兼容（DeepSeek 官方兼容）与 Mock 共用 */
export interface AiAdapter {
  readonly name: string;
  readonly model: string;
  complete(input: AiTaskInput): Promise<AiAdapterResult>;
}

/** 结构化解析结果（Zod 校验前/后的统一形状） */
export type AnswerAnalysisJson = AnswerAnalysis;
