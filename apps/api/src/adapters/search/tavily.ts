import type { FetchLike, SearchAdapter, SearchResultItem } from "./types.js";
import { cleanText, hostOf, requestText, safeJson } from "./http.js";

/**
 * Tavily Search API 适配器（面向 AI 的搜索，含 answer 摘要）。
 * 接口：POST https://api.tavily.com/search
 *   Body: { api_key, query, max_results, search_depth: "basic", include_answer: true }
 *   返回：{ answer?, results: [{ title, url, content, score }] }
 */
export function createTavilySearchAdapter(opts: { apiKey: string; baseUrl?: string; fetchImpl?: FetchLike }): SearchAdapter {
  const base = (opts.baseUrl || "https://api.tavily.com").replace(/\/+$/, "");
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  return {
    provider: "tavily",
    async search(query, o = {}) {
      const started = Date.now();
      const count = Math.max(1, Math.min(10, o.count ?? 5));
      const res = await requestText(
        f,
        `${base}/search`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({
            api_key: opts.apiKey,
            query,
            max_results: count,
            search_depth: "basic",
            include_answer: true,
            include_raw_content: false,
          }),
        },
        o.timeoutMs ?? 8000,
      );
      if (!res.ok) throw new Error(`Tavily 搜索失败（HTTP ${res.status}）：${cleanText(res.text, 160)}`);
      const json = safeJson(res.text) as { answer?: unknown; results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> } | null;
      if (!json || typeof json !== "object") throw new Error("Tavily 搜索返回不是合法 JSON");
      const results: SearchResultItem[] = (Array.isArray(json.results) ? json.results : [])
        .map((r) => {
          const url = String(r.url ?? "").trim();
          return {
            title: cleanText(r.title, 160),
            url,
            snippet: cleanText(r.content, 1200),
            siteName: hostOf(url),
            publishedAt: null,
          };
        })
        .filter((r) => r.title && /^https?:\/\//i.test(r.url));
      const summary = typeof json.answer === "string" && json.answer.trim() ? cleanText(json.answer, 800) : null;
      return { query, provider: "tavily", results, summary, durationMs: Date.now() - started };
    },
  };
}
