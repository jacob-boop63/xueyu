import type { FetchLike, SearchAdapter, SearchResultItem } from "./types.js";
import { cleanText, hostOf, requestText, safeJson } from "./http.js";

/**
 * Serper.dev（Google SERP）适配器。
 * 接口：POST https://google.serper.dev/search
 *   Headers: X-API-KEY: <key>, Content-Type: application/json
 *   Body: { q, gl: "cn", hl: "zh-cn", num }
 *   返回：{ organic: [{ title, link, snippet }], answerBox?, knowledgeGraph? }
 */
export function createSerperSearchAdapter(opts: { apiKey: string; baseUrl?: string; fetchImpl?: FetchLike }): SearchAdapter {
  const base = (opts.baseUrl || "https://google.serper.dev").replace(/\/+$/, "");
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  return {
    provider: "serper",
    async search(query, o = {}) {
      const started = Date.now();
      const count = Math.max(1, Math.min(10, o.count ?? 5));
      const res = await requestText(
        f,
        `${base}/search`,
        {
          method: "POST",
          headers: { "X-API-KEY": opts.apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({ q: query, gl: "cn", hl: "zh-cn", num: count }),
        },
        o.timeoutMs ?? 8000,
      );
      if (!res.ok) throw new Error(`Serper 搜索失败（HTTP ${res.status}）：${cleanText(res.text, 160)}`);
      const json = safeJson(res.text) as {
        organic?: Array<{ title?: unknown; link?: unknown; snippet?: unknown }>;
        answerBox?: { answer?: unknown; snippet?: unknown };
        knowledgeGraph?: { description?: unknown };
      } | null;
      if (!json || typeof json !== "object") throw new Error("Serper 搜索返回不是合法 JSON");
      const results: SearchResultItem[] = (Array.isArray(json.organic) ? json.organic : [])
        .slice(0, count)
        .map((r) => {
          const url = String(r.link ?? "").trim();
          return {
            title: cleanText(r.title, 160),
            url,
            snippet: cleanText(r.snippet, 1200),
            siteName: hostOf(url),
            publishedAt: null,
          };
        })
        .filter((r) => r.title && /^https?:\/\//i.test(r.url));
      const boxText = json.answerBox?.answer ?? json.answerBox?.snippet ?? json.knowledgeGraph?.description;
      const summary = typeof boxText === "string" && boxText.trim() ? cleanText(boxText, 800) : null;
      return { query, provider: "serper", results, summary, durationMs: Date.now() - started };
    },
  };
}
