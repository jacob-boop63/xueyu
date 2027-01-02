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
  /** 应用内扫描相机（全屏取景 + 连续连拍）；完成后把照片交回拍摄页自动上传并进入处理 */
  MistakesScanCamera: { subject?: string };
  /** 扫描预览（单张）：智能增强/仅裁边/原图对比、左转、重拍、下一步标框 */
  MistakesScanPreview: { fileId: string; localUri: string; localId?: string; subject?: string };
  /** 框选校正：preScanned=true 时直接使用传入的扫描增强图（来自扫描预览），不再重复扫描 */
  MistakesCropCorrection: { fileId: string; localUri: string; preScanned?: boolean; subject?: string };
  /** 多页连排：按拍摄/选择顺序传入多张已上传的页面（第 1 页在前） */
  MistakesMultiPage: { pages: Array<{ fileId: string; localUri: string }>; subject?: string };
  MistakesCollections: undefined;
  /** 确认保存全部题目后：自动让 DeepSeek 看图解析并生成「原题文档 + 解析文档」 */
  MistakesStudyDocs: { collectionId: string; questionIds: string[] };
  MistakesQuestionDetail: { questionId: string };
  MistakesExport: { collectionId: string };
  MistakesConfirm: {
    fileId: string;
    localUri: string;
    questions: DetectedQuestion[];
    rawText: string;
    /** OCR 文本块 id → 文本（按题裁剪用；多页时键为 `${pageIndex}:${blockId}`） */
    rawBlocks?: Record<string, string>;
    /**
     * 多页合并确认用：每道题可能来自不同页 → 覆盖该题所用的图片。
     * key = question.id；没有对应条目时退回顶层的 fileId/localUri。
     */
    questionMedia?: Record<string, { fileId: string; localUri: string }>;
    mode: AiMode;
    provider: string;
    /** 拍摄页选的学科（默认带入确认页） */
    subject?: string;
  };
};

export type RootStackParams = NavigatorScreenParams<RootStackParamList>;
