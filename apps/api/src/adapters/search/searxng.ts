import type { FetchLike, SearchAdapter, SearchResultItem } from "./types.js";
import { cleanText, hostOf, requestText, safeJson } from "./http.js";

/**
 * SearXNG（自建/内部实例）适配器：无需付费 Key，质量取决于实例与上游引擎。
 * 接口：GET {baseUrl}/search?q=...&format=json&language=zh-CN
 * 要求实例 settings.yml 开启 `search.formats: [html, json]`。
 */
export function createSearxngSearchAdapter(opts: { baseUrl: string; fetchImpl?: FetchLike }): SearchAdapter {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  return {
    provider: "searxng",
    async search(query, o = {}) {
      const started = Date.now();
      const count = Math.max(1, Math.min(10, o.count ?? 5));
      const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=zh-CN&safesearch=0`;
      const res = await requestText(f, url, { method: "GET", headers: { Accept: "application/json" } }, o.timeoutMs ?? 8000);
      if (!res.ok) {
        throw new Error(`SearXNG 搜索失败（HTTP ${res.status}）：${cleanText(res.text, 160)}（请确认实例已开启 json 输出）`);
      }
      const json = safeJson(res.text) as { results?: Array<{ title?: unknown; url?: unknown; content?: unknown }> } | null;
      if (!json || typeof json !== "object") throw new Error("SearXNG 返回不是合法 JSON（请确认实例 settings 开启 format: json）");
      const results: SearchResultItem[] = (Array.isArray(json.results) ? json.results : [])
        .slice(0, count)
        .map((r) => {
          const link = String(r.url ?? "").trim();
          return {
            title: cleanText(r.title, 160),
            url: link,
            snippet: cleanText(r.content, 1200),
            siteName: hostOf(link),
            publishedAt: null,
          };
        })
        .filter((r) => r.title && /^https?:\/\//i.test(r.url));
      return { query, provider: "searxng", results, summary: null, durationMs: Date.now() - started };
    },
  };
}
