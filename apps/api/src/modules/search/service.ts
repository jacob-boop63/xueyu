import type { SearchAdapter, SearchOutput } from "../../adapters/search/types.js";

interface CacheEntry {
  exp: number;
  value: SearchOutput;
}

/** 查询结果本地缓存（同一道题反复生成/多题同题干时不重复消耗搜索额度） */
const cache = new Map<string, CacheEntry>();

/** 清空搜索缓存（测试用） */
export function clearSearchCache(): void {
  cache.clear();
}

export interface SearchServiceOptions {
  timeoutMs?: number;
  topK?: number;
  /** 缓存有效期，默认 30 分钟 */
  cacheTtlMs?: number;
  /** 缓存条数上限（超了删最早写入的），默认 200 */
  maxCache?: number;
}

/**
 * 联网搜索服务：包装 SearchAdapter，负责关键词清洗、结果条数限制、超时与本地缓存。
 * 未配置搜索 API（adapter=null）时 configured=false，调用方据此优雅跳过联网。
 */
export class SearchService {
  private readonly timeoutMs: number;
  private readonly topK: number;
  private readonly cacheTtlMs: number;
  private readonly maxCache: number;

  constructor(
    private readonly adapter: SearchAdapter | null,
    opts: SearchServiceOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.topK = opts.topK ?? 5;
    this.cacheTtlMs = opts.cacheTtlMs ?? 30 * 60 * 1000;
    this.maxCache = opts.maxCache ?? 200;
  }

  get configured(): boolean {
    return this.adapter !== null;
  }

  get provider(): string {
    return this.adapter?.provider ?? "none";
  }

  async search(rawQuery: string, opts: { count?: number } = {}): Promise<SearchOutput> {
    if (!this.adapter) {
      throw new Error("未配置联网搜索 API：请在后端 .env 设置 SEARCH_API_KEY（博查，https://open.bochaai.com 获取）或在配置中选择其他 SEARCH_PROVIDER 后重启 API");
    }
    const query = rawQuery.replace(/\s+/g, " ").trim().slice(0, 200);
    if (query.length < 2) throw new Error("搜索关键词不能为空");
    const count = Math.max(1, Math.min(10, Math.round(opts.count ?? this.topK)));
    const key = `${this.adapter.provider}|${count}|${query}`;
    const hit = cache.get(key);
    if (hit && hit.exp > Date.now()) {
      return { ...hit.value, cached: true };
    }
    const out = await this.adapter.search(query, { count, timeoutMs: this.timeoutMs });
    const value: SearchOutput = { ...out, cached: false };
    cache.set(key, { exp: Date.now() + this.cacheTtlMs, value });
    if (cache.size > this.maxCache) {
      const oldest = cache.keys().next().value;
      if (typeof oldest === "string") cache.delete(oldest);
    }
    return value;
  }
}
