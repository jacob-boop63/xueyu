import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * 离线待同步队列（阶段 8 弱网离线修改）：
 * - 离线时对题目的修改（掌握状态/题干/删除）先入队并立即改本地缓存
 * - 回到在线（下拉刷新 / 进入列表）时把队列推送到 /sync/push，成功后清除
 * - 失败保留队列，下次重试；持久化在 AsyncStorage，App 重启不丢
 */
export interface PendingChange {
  id: string;
  collectionId: string;
  questionId: string;
  updatedAt: string;
  payload: Record<string, unknown>;
  /** 操作类型：update | delete（delete 暂不自动推送，标记后由用户手动确认） */
  kind: "update" | "delete";
}

const KEY = "xueyu.sync.pending.v1";

export async function loadPendingChanges(): Promise<PendingChange[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PendingChange[]) : [];
  } catch {
    return [];
  }
}

export async function savePendingChanges(items: PendingChange[]): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(items));
}

export async function enqueueChange(change: Omit<PendingChange, "id">): Promise<PendingChange[]> {
  const list = await loadPendingChanges();
  // 同一题同一字段的多次修改只保留最后一次（按 questionId 合并：后到覆盖）
  const filtered = list.filter((c) => !(c.questionId === change.questionId && c.collectionId === change.collectionId));
  const next = [...filtered, { ...change, id: `pc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}` }];
  await savePendingChanges(next);
  return next;
}

export async function removePendingChanges(ids: string[]): Promise<PendingChange[]> {
  const list = await loadPendingChanges();
  const set = new Set(ids);
  const next = list.filter((c) => !set.has(c.id));
  await savePendingChanges(next);
  return next;
}
