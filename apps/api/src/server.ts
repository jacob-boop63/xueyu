import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";

/**
 * 进程入口：加载配置 → 构建应用 → 监听端口 → 优雅退出。
 */
async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    // 配置错误直接退出，不带着错误配置启动
    console.error("[学屿] 配置加载失败:", err instanceof Error ? err.message : err);
    process.exit(1);
  }

  const app = await buildApp({ config });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "收到退出信号，正在关闭服务");
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "关闭服务失败");
      process.exit(1);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error({ err }, "启动监听失败");
    process.exit(1);
  }
}

void main();
