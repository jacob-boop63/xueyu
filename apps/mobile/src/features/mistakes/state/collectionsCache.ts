import AsyncStorage from "@react-native-async-storage/async-storage";
import type { CollectionSummary, Question } from "@xueyu/shared";

/**
 * 错题集本地缓存（离线可读 + 弱网兜底）：
 * - 缓存「集合列表」与「集合详情（含题目）」
 * - 只存服务端返回的 JSON，不存图片二进制；登录后由云端同步刷新
 */
const LIST_KEY = "xueyu.collections.list.v1";
const detailKey = (id: string) => `xueyu.collections.detail.v1.${id}`;

export async function loadCachedCollections(): Promise<Array<CollectionSummary & { questionCount: number }>> {
  try {
    const raw = await AsyncStorage.getItem(LIST_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function saveCachedCollections(list: Array<CollectionSummary & { questionCount: number }>): Promise<void> {
  await AsyncStorage.setItem(LIST_KEY, JSON.stringify(list));
}

export interface CachedCollectionDetail extends CollectionSummary {
  version?: number;
  questions: Question[];
}

export async function loadCachedCollection(id: string): Promise<CachedCollectionDetail | null> {
  try {
    const raw = await AsyncStorage.getItem(detailKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function saveCachedCollection(detail: CachedCollectionDetail): Promise<void> {
  await AsyncStorage.setItem(detailKey(detail.id), JSON.stringify(detail));
}

export async function clearCollectionCache(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter((k) => k === LIST_KEY || k.startsWith("xueyu.collections.detail.v1."));
    for (const k of mine) await AsyncStorage.removeItem(k);
  } catch {
    // 忽略
  }
}
