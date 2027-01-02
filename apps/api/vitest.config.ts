import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // 每个测试会起内存版 Fastify 并做 bcrypt/图片处理，本机并行跑时偶发超过默认 5s；放宽到 20s 避免抖动
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
