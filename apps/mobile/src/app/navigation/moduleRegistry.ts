/**
 * 移动端学习模块注册表（扩展点）。
 *
 * 新增学习模块（背单词/学习计划/笔记/考试复习…）：
 *   1. 在 src/features/<module>/ 下实现 screens
 *   2. 在 MODULE_REGISTRY 追加一项 { id, title, routes: [{ name, title, headerShown }] }
 *   3. 在 RootNavigator 的 SCREEN_COMPONENTS 里补上 路由名 → 组件 的映射
 * 这样导航骨架（RootNavigator）不需要改结构，只加注册项。
 *
 * 注意：这里只注册「已实现」的模块，不提前堆空页面。
 */
export interface ModuleRouteMeta {
  id: string;
  title: string;
  /** 需要挂载的路由名（与 RootStackParamList 对应） */
  routes: Array<{ name: string; title: string; headerShown?: boolean }>;
}

export const MODULE_REGISTRY: ModuleRouteMeta[] = [
  {
    id: "mistakes",
    title: "错题集",
    routes: [
      { name: "Home", title: "学屿 · 错题集" },
      { name: "MistakesCapture", title: "拍照 / 选图上传", headerShown: false },
      { name: "MistakesScanCamera", title: "扫描拍摄", headerShown: false },
      { name: "MistakesScanPreview", title: "扫描预览" },
      { name: "MistakesCropCorrection", title: "框选校正" },
      { name: "MistakesMultiPage", title: "多页合并识别" },
      { name: "MistakesConfirm", title: "确认题目" },
      { name: "MistakesCollections", title: "错题集" },
      { name: "MistakesQuestionDetail", title: "题目详情" },
      { name: "MistakesDocumentEditor", title: "文档调节" },
      { name: "MistakesExport", title: "导出 Word" },
    ],
  },
];

export function getRegisteredRouteNames(): string[] {
  return MODULE_REGISTRY.flatMap((m) => m.routes.map((r) => r.name));
}
