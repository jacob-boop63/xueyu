// Expo 默认 Metro 配置；monorepo 下需监听 workspace 根目录与 packages/shared
const path = require("path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = true;

/**
 * 源码里用了 NodeNext 风格的相对导入（`./Foo.js` 实际指向 `./Foo.ts(x)`），
 * tsconfig 能识别，但 Metro 不会自动把 `.js` 映射到 `.ts/.tsx`，打包会报
 * "Unable to resolve module ./xxx.js"。这里做兼容：
 * 相对路径且以 .js 结尾时，先按原名解析（真实 .js 文件），失败再去掉后缀按
 * sourceExts（ts/tsx/js/jsx…）解析。
 */
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.startsWith(".") && moduleName.endsWith(".js")) {
    try {
      return context.resolveRequest(context, moduleName, platform);
    } catch {
      return context.resolveRequest(context, moduleName.slice(0, -3), platform);
    }
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
