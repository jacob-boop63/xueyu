import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeDevLog } from "../../lib/devlog.js";
import { buildSearchAdapter } from "../../adapters/search/index.js";
import type { SearchAdapter } from "../../adapters/search/types.js";
import { SearchService } from "./service.js";

const searchSchema = z.object({
  query: z.string().trim().min(2, "搜索关键词至少 2 个字").max(300, "搜索关键词过长"),
  count: z.coerce.number().int().min(1).max(10).optional(),
});

/**
 * 联网搜题库路由（/api/v1/search）。
 * - GET  /search/status  查询当前是否已配置搜索 API（provider / topK / 是否在解析时自动联网）
 * - POST /search         直接搜索题库，返回结构化结果（标题/链接/摘要/站点）
 * 说明：GET /search/status 与 POST /search 都需要登录；Key 只在服务端使用，绝不返回客户端。
 */
export async function searchRoutes(app: FastifyInstance): Promise<void> {
  const adapter: SearchAdapter | null =
    app.searchAdapter !== undefined ? app.searchAdapter : buildSearchAdapter(app.config.search);
  const service = new SearchService(adapter, {
    timeoutMs: app.config.search.timeoutMs,
    topK: app.config.search.topK,
  });
  const auth = { preHandler: [app.authenticate] };

  app.get("/search/status", auth, async () => ({
    data: {
      configured: service.configured,
      provider: service.provider,
      topK: app.config.search.topK,
      timeoutMs: app.config.search.timeoutMs,
      inAnswer: app.config.search.inAnswer,
    },
  }));

  app.post("/search", auth, async (request) => {
    const body = searchSchema.parse(request.body ?? {});
    if (!service.configured) {
      throw AppError.badRequest(
        "未配置联网搜索 API：请在后端 .env 设置 SEARCH_API_KEY（博查，https://open.bochaai.com 获取）后重启 API；也可用 SEARCH_PROVIDER=tavily/serper/searxng",
      );
    }
    try {
      const out = await service.search(body.query, { count: body.count });
      writeDevLog(app.config, "server", {
        kind: "web_search",
        provider: out.provider,
        query: out.query,
        count: out.results.length,
        cached: out.cached,
        ms: out.durationMs,
        top: out.results.slice(0, 3).map((r) => ({ title: r.title.slice(0, 80), url: r.url })),
      });
      return { data: out };
    } catch (e) {
      throw AppError.upstream(e instanceof Error ? e.message : "联网搜索失败，请稍后重试");
    }
  });
}
