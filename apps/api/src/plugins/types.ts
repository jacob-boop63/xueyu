import type { AppConfig } from "../config/env.js";
import type { AuthUserStore } from "../modules/auth/store.types.js";
import type { StorageAdapter } from "../adapters/storage/types.js";
import type { FileStore } from "../modules/files/service.js";
import type { DbLike } from "../lib/prisma.js";
import type { OcrAdapter } from "../adapters/ocr/types.js";
import type { QuestionStore } from "../modules/collections/service.js";
import type { AiAdapter } from "../adapters/ai/types.js";
import type { ExportJobStore } from "../modules/export/service.js";
import type { SearchAdapter } from "../adapters/search/types.js";

declare module "fastify" {
  interface FastifyInstance {
    config: AppConfig;
    /** 进程启动时间戳（ms），用于 /health 计算 uptime */
    appStartedAt: number;
    /** 可注入：用户存储（测试用内存实现；默认走 Prisma） */
    authUserStore?: AuthUserStore;
    /** 可注入：对象存储适配器（默认按配置构造 S3 适配器） */
    storageAdapter?: StorageAdapter;
    /** 可注入：文件元数据存储（默认 Prisma） */
    fileStore?: FileStore;
    /** "memory" 时使用内存文件存储（无 DB 冒烟/测试用） */
    fileStoreMode?: "memory" | "prisma";
    /** 可注入：数据库客户端（无 DB 冒烟/测试用桩） */
    dbClient?: DbLike;
    /** 数据库是否为真实连接（false 时 /health 标记 database=skipped） */
    dbReal?: boolean;
    /** 可注入：OCR 适配器列表（测试/无 Key 冒烟用） */
    ocrAdapters?: OcrAdapter[];
    /** 可注入：错题集/题目存储（测试/无 DB 冒烟用；默认 Prisma） */
    questionStore?: QuestionStore;
    /** "memory" 时错题集存储用内存实现（无 DB 冒烟/测试） */
    questionStoreMode?: "memory" | "prisma";
    /** 可注入：AI 适配器列表（测试/无 Key 冒烟用） */
    aiAdapters?: AiAdapter[];
    /** 可注入：导出任务存储（测试/无 DB 冒烟用；默认 Prisma） */
    exportJobStore?: ExportJobStore;
    /** 可注入：联网搜索适配器（测试/无 Key 冒烟用；null=显式关闭；未注入时按配置构建） */
    searchAdapter?: SearchAdapter | null;
  }
}

export {};
