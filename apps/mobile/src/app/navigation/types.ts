import type { NavigatorScreenParams } from "@react-navigation/native";
import type { AiMode, DetectedQuestion } from "@xueyu/shared";

/**
 * 根导航参数表。
 * 说明：学习模块的页面类型在 moduleRegistry 里以 `component` 挂载；这里保留共享的根路由。
 * 后续新增学习模块时，把它的 Screen 类型并入 RootStackParamList 或单独建 Stack。
 */
export type RootStackParamList = {
  Login: undefined;
  Register: undefined;

  // ---- 学习模块：错题集（首个模块） ----
  Home: undefined;
  MistakesCapture: undefined;
  MistakesCropCorrection: { fileId: string; localUri: string };
  MistakesCollections: undefined;
  MistakesQuestionDetail: { questionId: string };
  MistakesDocumentEditor: { collectionId: string };
  MistakesExport: { collectionId: string };
  MistakesConfirm: {
    fileId: string;
    localUri: string;
    questions: DetectedQuestion[];
    rawText: string;
    /** OCR 文本块 id → 文本（按题裁剪用） */
    rawBlocks?: Record<string, string>;
    mode: AiMode;
    provider: string;
  };
};

export type RootStackParams = NavigatorScreenParams<RootStackParamList>;
