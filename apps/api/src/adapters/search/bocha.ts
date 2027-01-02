import type { FetchLike, SearchAdapter, SearchOutput, SearchResultItem } from "./types.js";
import { cleanText, requestText, safeJson } from "./http.js";

/**
 * 博查 AI 搜索（Bocha Web Search API）适配器。
 * 官网：https://open.bochaai.com （注册领 API Key；DeepSeek 官方联网搜索供应方，中文题库/教育站覆盖好）
 * 接口：POST https://api.bochaai.com/v1/web-search
 *   Headers: Authorization: Bearer <key>, Content-Type: application/json
 *   Body: { query, freshness: "noLimit", summary: true, count }
 *   返回：{ code: 200, data: { webPages: { value: [{ name, url, summary, snippet, siteName, datePublished, ... }] } } }
 */
export interface BochaSearchOptions {
  apiKey: string;
  /** 默认 https://api.bochaai.com */
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

interface BochaPage {
  name?: unknown;
  url?: unknown;
  summary?: unknown;
  snippet?: unknown;
  siteName?: unknown;
  datePublished?: unknown;
  dateLastCrawled?: unknown;
}
interface BochaResponse {
  code?: unknown;
  msg?: unknown;
  message?: unknown;
  data?: { webPages?: { value?: BochaPage[] } };
}

export function createBochaSearchAdapter(opts: BochaSearchOptions): SearchAdapter {
  const base = (opts.baseUrl || "https://api.bochaai.com").replace(/\/+$/, "");
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  return {
    provider: "bocha",
    async search(query, o = {}) {
      const started = Date.now();
      const count = Math.max(1, Math.min(50, o.count ?? 8));
      const res = await requestText(
        f,
        `${base}/v1/web-search`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ query, freshness: "noLimit", summary: true, count }),
        },
        o.timeoutMs ?? 8000,
      );
      if (!res.ok) {
        const errJson = safeJson(res.text) as { msg?: unknown; message?: unknown } | null;
        const detail = cleanText(errJson?.msg ?? errJson?.message ?? res.text, 160);
        throw new Error(
          res.status === 401
            ? `博查搜索鉴权失败（请检查 SEARCH_API_KEY 是否有效）：${detail}`
            : `博查搜索失败（HTTP ${res.status}）：${detail}`,
        );
      }
      const json = safeJson(res.text) as BochaResponse | null;
      if (!json || typeof json !== "object") throw new Error("博查搜索返回不是合法 JSON");
      const code = Number(json.code);
      if (code !== 200 || !json.data) {
        const detail = cleanText(json.msg ?? json.message ?? "未知错误", 160);
        throw new Error(
          code === 401
            ? `博查搜索鉴权失败（请检查 SEARCH_API_KEY 是否有效）：${detail}`
            : `博查搜索失败：${detail}`,
        );
      }
      const pages = Array.isArray(json.data?.webPages?.value) ? json.data.webPages.value : [];
      const results: SearchResultItem[] = pages
        .map((p) => {
          const url = String(p.url ?? "").trim();
          const published = p.datePublished ?? p.dateLastCrawled;
          return {
            title: cleanText(p.name, 160),
            url,
            // 优先长摘要 summary（更接近题目解析），没有再用 snippet
            snippet: cleanText(p.summary || p.snippet, 1200),
            siteName: p.siteName ? cleanText(p.siteName, 60) : null,
            publishedAt: published ? cleanText(published, 40) : null,
          };
        })
        .filter((r) => r.title && /^https?:\/\//i.test(r.url));
      const out: SearchOutput = { query, provider: "bocha", results, summary: null, durationMs: Date.now() - started };
      return out;
    },
  };
}
