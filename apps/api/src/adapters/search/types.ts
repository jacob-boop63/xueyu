/** 联网搜索适配器接口（博查 / Tavily / Serper / SearXNG 共用） */

export interface SearchResultItem {
  title: string;
  url: string;
  /** 摘要/片段（优先使用搜索服务返回的长摘要，如博查 summary） */
  snippet: string;
  siteName?: string | null;
  publishedAt?: string | null;
}

export interface SearchOutput {
  query: string;
  provider: string;
  results: SearchResultItem[];
  /** 搜索服务直接给出的答案摘要（如 Tavily answer / Serper answerBox），没有则 null */
  summary?: string | null;
  durationMs: number;
  /** 是否命中本地缓存（重复查询不重复消耗 API 额度） */
  cached?: boolean;
}

export interface SearchAdapter {
  /** Provider 名称：bocha / tavily / serper / searxng */
  readonly provider: string;
  search(query: string, opts?: { count?: number; timeoutMs?: number }): Promise<SearchOutput>;
}

/** 最小 fetch 形状（便于单测注入假 fetch，避免真实联网） */
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
