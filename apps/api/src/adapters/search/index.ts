import type { AppConfig } from "../../config/env.js";
import type { FetchLike, SearchAdapter } from "./types.js";
import { createBochaSearchAdapter } from "./bocha.js";
import { createTavilySearchAdapter } from "./tavily.js";
import { createSerperSearchAdapter } from "./serper.js";
import { createSearxngSearchAdapter } from "./searxng.js";

export * from "./types.js";

export type SearchProviderName = "bocha" | "tavily" | "serper" | "searxng";

/**
 * 解析当前应启用的搜索 Provider：
 * - SEARCH_PROVIDER=auto（默认）：配置了 SEARCH_API_KEY → bocha；否则视为未启用（null）
 * - off/none：关闭
 * - bocha / tavily / serper / searxng：显式指定
 */
export function resolveSearchProviderName(search: AppConfig["search"]): SearchProviderName | null {
  const p = (search.provider || "auto").trim().toLowerCase();
  if (p === "off" || p === "none") return null;
  if (p === "auto") return search.apiKey.trim() ? "bocha" : null;
  if (p === "bocha" || p === "tavily" || p === "serper" || p === "searxng") return p;
  throw new Error(`不支持的 SEARCH_PROVIDER：${search.provider}（可选 auto / bocha / tavily / serper / searxng / off）`);
}

/** 按配置构建搜索适配器；未配置返回 null；显式指定但缺 Key/地址时抛出明确错误（启动即失败） */
export function buildSearchAdapter(search: AppConfig["search"], deps: { fetchImpl?: FetchLike } = {}): SearchAdapter | null {
  const name = resolveSearchProviderName(search);
  if (!name) return null;
  const key = search.apiKey.trim();
  const baseUrl = search.baseUrl?.trim() || undefined;
  if (name === "searxng") {
    if (!baseUrl) throw new Error("SEARCH_PROVIDER=searxng 需要设置 SEARCH_BASE_URL（如 http://127.0.0.1:8080）");
    return createSearxngSearchAdapter({ baseUrl, fetchImpl: deps.fetchImpl });
  }
  if (!key) throw new Error(`SEARCH_PROVIDER=${name} 需要设置 SEARCH_API_KEY`);
  switch (name) {
    case "bocha":
      return createBochaSearchAdapter({ apiKey: key, baseUrl, fetchImpl: deps.fetchImpl });
    case "tavily":
      return createTavilySearchAdapter({ apiKey: key, baseUrl, fetchImpl: deps.fetchImpl });
    case "serper":
      return createSerperSearchAdapter({ apiKey: key, baseUrl, fetchImpl: deps.fetchImpl });
  }
}
