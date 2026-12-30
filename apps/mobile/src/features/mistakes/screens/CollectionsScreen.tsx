import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { CollectionSummary, MasteryStatus, Question } from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import {
  deleteQuestionApi,
  getCollectionApi,
  listCollectionsApi,
  pullSyncApi,
  pushSyncApi,
  updateQuestionApi,
  type CollectionDetail,
} from "../api/collectionsApi.js";
import { enqueueChange, loadPendingChanges, removePendingChanges } from "../state/pendingQueue.js";
import {
  loadCachedCollection,
  loadCachedCollections,
  saveCachedCollection,
  saveCachedCollections,
} from "../state/collectionsCache.js";
import { QuestionCropImage } from "../components/QuestionCropImage.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesCollections">;

/** 掌握状态展示名（Record<MasteryStatus, string>，避免 noUncheckedIndexedAccess 报 undefined） */
const masteryLabel = (m: MasteryStatus | undefined): string => {
  const labels: Record<MasteryStatus, string> = {
    UNKNOWN: "未标记",
    NEW: "新错题",
    WRONG: "未掌握",
    MASTERED: "已掌握",
  };
  if (!m) return "未标记";
  return labels[m] ?? m;
};

/** 题目分组：按知识点 / 按掌握状态 */
type GroupBy = "none" | "knowledge" | "mastery";
type SortBy = "created" | "number";

/**
 * 错题集列表页（阶段 4）：
 * - 在线优先：先展示本地缓存 → 再拉云端刷新
 * - 下拉刷新会调用 /sync/pull 做增量同步
 * - 分组（知识点/掌握状态）、排序、掌握状态切换、删除题目
 */
export function CollectionsScreen({ navigation }: Props) {
  const [collections, setCollections] = useState<Array<CollectionSummary & { questionCount: number }>>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [groupBy, setGroupBy] = useState<GroupBy>("none");
  const [sortBy, setSortBy] = useState<SortBy>("created");
  /** 最近一次加载的集合详情（用于离线修改后刷新本地缓存） */
  const cachedDetailRef = useRef<CollectionDetail | null>(null);

  /** 加载：先用缓存渲染，再请求云端 */
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    // 1) 本地缓存
    const cachedList = await loadCachedCollections();
    if (cachedList.length > 0) {
      setCollections(cachedList);
      const firstId = activeId ?? cachedList[0]?.id ?? null;
      if (firstId) {
        setActiveId(firstId);
        const cachedDetail = await loadCachedCollection(firstId);
        if (cachedDetail?.questions) setQuestions(cachedDetail.questions);
      }
    }
    // 2) 云端
    try {
      const list = await listCollectionsApi();
      const mapped = list.map((c) => ({ ...c, questionCount: c.questionCount ?? 0 }));
      setCollections(mapped);
      await saveCachedCollections(mapped);
      const nextActive = activeId && mapped.some((c) => c.id === activeId) ? activeId : mapped[0]?.id ?? null;
      setActiveId(nextActive);
      if (nextActive) {
        const detail = await getCollectionApi(nextActive);
        cachedDetailRef.current = detail;
        setQuestions(detail.questions);
        await saveCachedCollection({ ...detail });
      } else {
        setQuestions([]);
      }
    } catch (e) {
      if (cachedList.length === 0) {
        setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "加载失败，请重试");
      } else {
        setSyncNote("当前展示本地缓存，联网后下拉可同步");
      }
    } finally {
      setLoading(false);
    }
  }, [activeId]);

  useEffect(() => {
    void load();
    // 只在首次挂载时加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 推送离线待同步修改（/sync/push）；返回成功推送条数 */
  const flushPending = useCallback(async (): Promise<number> => {
    const pending = await loadPendingChanges();
    if (pending.length === 0) return 0;
    // 按集合分组推送
    const byCol = new Map<string, typeof pending>();
    for (const c of pending) {
      if (c.kind !== "update") continue;
      const arr = byCol.get(c.collectionId) ?? [];
      arr.push(c);
      byCol.set(c.collectionId, arr);
    }
    const doneIds: string[] = [];
    for (const [colId, items] of byCol) {
      try {
        await pushSyncApi(colId, items.map((c) => ({ clientId: c.questionId, updatedAt: c.updatedAt, payload: c.payload })));
        doneIds.push(...items.map((c) => c.id));
      } catch {
        // 单个集合推送失败，保留其队列待下次重试
      }
    }
    // 删除类变更暂不自动推送（避免离线删除误同步），保留队列并提示
    const remaining = await removePendingChanges(doneIds);
    return remaining.filter((c) => c.kind === "update").length === 0 ? doneIds.length : doneIds.length;
  }, []);

  /** 下拉刷新：先推送离线修改 → 再 pull 增量 → 重载当前集合 */
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const pushed = await flushPending();
      await pullSyncApi();
      await load(true);
      setSyncNote(pushed > 0 ? `已推送 ${pushed} 条本地修改并同步云端` : "已与云端同步");
    } catch {
      setSyncNote("同步失败（离线），已保留本地数据与待同步修改");
    } finally {
      setRefreshing(false);
    }
  }, [load, flushPending]);

  const selectCollection = useCallback(async (id: string) => {
    setActiveId(id);
    setError(null);
    const cached = await loadCachedCollection(id);
    if (cached?.questions) setQuestions(cached.questions);
    try {
      const detail = await getCollectionApi(id);
      cachedDetailRef.current = detail;
      setQuestions(detail.questions);
      await saveCachedCollection({ ...detail });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "加载错题集失败");
    }
  }, []);

  const changeMastery = useCallback(async (q: Question, next: MasteryStatus) => {
    // 先本地更新（乐观）
    setQuestions((prev) => prev.map((x) => (x.id === q.id ? { ...x, masteryStatus: next } : x)));
    try {
      await updateQuestionApi(q.id, { masteryStatus: next });
    } catch {
      // 离线：保留本地新状态 + 入待同步队列（回到在线时下拉刷新自动推送）
      const changedAt = new Date().toISOString();
      await enqueueChange({
        collectionId: q.collectionId,
        questionId: q.id,
        updatedAt: changedAt,
        payload: { masteryStatus: next },
        kind: "update",
      });
      setSyncNote("离线：掌握状态已暂存本地，联网后下拉刷新会自动同步");
      // 更新本地缓存以便重启后仍看到离线状态
      setQuestions((prev) => {
        const nextList = prev.map((x) => (x.id === q.id ? { ...x, masteryStatus: next, updatedAt: changedAt } : x));
        if (activeId) void saveCachedCollection({ ...(cachedDetailRef.current ?? { id: activeId, title: "", subject: null, questionCount: nextList.length, updatedAt: changedAt }), questions: nextList });
        return nextList;
      });
    }
  }, [activeId]);

  const removeQuestion = useCallback((q: Question) => {
    Alert.alert("删除错题", `确定删除「${(q.stem || q.questionNumber || "未命名").slice(0, 20)}」吗？`, [
      { text: "取消", style: "cancel" },
      {
        text: "删除",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await deleteQuestionApi(q.id);
              setQuestions((prev) => prev.filter((x) => x.id !== q.id));
            } catch {
              Alert.alert("删除失败", "网络不可用或服务异常，请稍后重试。");
            }
          })();
        },
      },
    ]);
  }, []);

  // ---- 分组与排序 ----
  const sorted = [...questions].sort((a, b) => {
    if (sortBy === "number") return (a.questionNumber || "").localeCompare(b.questionNumber || "", "zh", { numeric: true });
    return a.createdAt < b.createdAt ? 1 : -1;
  });

  const groups: Array<{ key: string; title: string; items: Question[] }> = (() => {
    if (groupBy === "none") return [{ key: "all", title: "全部题目", items: sorted }];
    const map = new Map<string, Question[]>();
    for (const q of sorted) {
      const keys =
        groupBy === "mastery"
          ? [masteryLabel(q.masteryStatus)]
          : q.knowledgePoints.length > 0
            ? q.knowledgePoints
            : ["未分类"];
      for (const k of keys) {
        const arr = map.get(k) ?? [];
        arr.push(q);
        map.set(k, arr);
      }
    }
    return [...map.entries()].map(([key, items]) => ({ key, title: key, items }));
  })();

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
      >
        {error ? <ErrorBanner message={error} onRetry={() => void load()} /> : null}
        {syncNote ? <AppText variant="caption" color={colors.textSecondary} style={{ marginBottom: spacing.sm }}>{syncNote}</AppText> : null}

        {/* 错题集切换 */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: spacing.md }}>
          {collections.map((c) => (
            <Pressable key={c.id} onPress={() => void selectCollection(c.id)} style={[styles.colTab, c.id === activeId ? styles.colTabOn : null]}>
              <AppText variant="caption" color={c.id === activeId ? "#fff" : colors.text}>
                {`${c.title} (${c.questionCount})`}
              </AppText>
            </Pressable>
          ))}
        </ScrollView>

        {activeId ? (
          <View style={{ flexDirection: "row", gap: spacing.sm, marginBottom: spacing.md }}>
            <PrimaryButton
              title="AI 文档调节"
              variant="ghost"
              onPress={() => navigation.navigate("MistakesDocumentEditor", { collectionId: activeId })}
              style={{ flex: 1 }}
            />
            <PrimaryButton
              title="导出 Word"
              variant="ghost"
              onPress={() => navigation.navigate("MistakesExport", { collectionId: activeId })}
              style={{ flex: 1 }}
            />
          </View>
        ) : null}

        {/* 工具条：分组 / 排序 / 新建 */}
        <View style={styles.toolbar}>
          <Pressable style={[styles.toolBtn, groupBy === "none" ? styles.toolOn : null]} onPress={() => setGroupBy("none")}>
            <AppText variant="caption" color={groupBy === "none" ? "#fff" : colors.text}>不分组</AppText>
          </Pressable>
          <Pressable style={[styles.toolBtn, groupBy === "knowledge" ? styles.toolOn : null]} onPress={() => setGroupBy("knowledge")}>
            <AppText variant="caption" color={groupBy === "knowledge" ? "#fff" : colors.text}>按知识点</AppText>
          </Pressable>
          <Pressable style={[styles.toolBtn, groupBy === "mastery" ? styles.toolOn : null]} onPress={() => setGroupBy("mastery")}>
            <AppText variant="caption" color={groupBy === "mastery" ? "#fff" : colors.text}>按掌握</AppText>
          </Pressable>
          <Pressable style={[styles.toolBtn, sortBy === "number" ? styles.toolOn : null]} onPress={() => setSortBy(sortBy === "number" ? "created" : "number")}>
            <AppText variant="caption" color={sortBy === "number" ? "#fff" : colors.text}>{sortBy === "number" ? "按题号" : "按时间"}</AppText>
          </Pressable>
        </View>

        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={colors.primary} />
            <AppText variant="caption" style={{ marginTop: spacing.sm }}>加载中...</AppText>
          </View>
        ) : questions.length === 0 ? (
          <View style={styles.empty}>
            <AppText variant="subtitle">还没有错题</AppText>
            <AppText variant="caption" style={{ marginTop: spacing.sm, textAlign: "center" }}>
              拍下或选择错题图片，识别校正后保存到这里。
            </AppText>
            <PrimaryButton title="去拍错题" onPress={() => navigation.navigate("MistakesCapture")} style={{ marginTop: spacing.lg, alignSelf: "center", paddingHorizontal: spacing.xl }} />
          </View>
        ) : (
          groups.map((g) => (
            <View key={g.key} style={{ marginBottom: spacing.md }}>
              {groupBy !== "none" ? (
                <AppText variant="subtitle" style={{ marginBottom: spacing.sm }}>{`${g.title}（${g.items.length}）`}</AppText>
              ) : null}
              {g.items.map((q) => (
                <Pressable key={q.id} style={styles.qCard} onPress={() => navigation.navigate("MistakesQuestionDetail", { questionId: q.id })}>
                  {q.sourceImageId && q.cropBox ? (
                    <View style={styles.qThumbRow}>
                      <QuestionCropImage
                        sourceImageId={q.sourceImageId}
                        cropBox={q.cropBox}
                        thumbSize={64}
                        borderRadius={radius.sm}
                      />
                      <View style={{ flex: 1 }}>
                        <AppText variant="body" numberOfLines={3}>
                          {`${q.questionNumber ? `${q.questionNumber} ` : ""}${q.stem || "（图片题目）"}`}
                        </AppText>
                      </View>
                    </View>
                  ) : (
                    <AppText variant="body" numberOfLines={3}>
                      {`${q.questionNumber ? `${q.questionNumber} ` : ""}${q.stem || "（无题干）"}`}
                    </AppText>
                  )}
                  {q.options.length > 0 ? (
                    <AppText variant="caption" numberOfLines={2} style={{ marginTop: spacing.xs }}>
                      {q.options.map((o) => (typeof o === "string" ? o : `${o.label}. ${o.text}`)).join("  ")}
                    </AppText>
                  ) : null}
                  <View style={styles.metaRow}>
                    {q.subject ? <AppText variant="caption" style={styles.metaChip}>{q.subject}</AppText> : null}
                    {q.knowledgePoints.map((k) => (
                      <AppText key={k} variant="caption" style={styles.metaChip}>{k}</AppText>
                    ))}
                    <AppText variant="caption" style={styles.metaChip}>{masteryLabel(q.masteryStatus)}</AppText>
                  </View>
                  <View style={styles.qActions}>
                    <Pressable
                      onPress={() => void changeMastery(q, q.masteryStatus === "MASTERED" ? "WRONG" : q.masteryStatus === "WRONG" ? "MASTERED" : "WRONG")}
                      style={styles.linkBtn}
                    >
                      <AppText variant="caption" color={colors.primary}>
                        {q.masteryStatus === "MASTERED" ? "标记为未掌握" : "标记为掌握"}
                      </AppText>
                    </Pressable>
                    <Pressable onPress={() => removeQuestion(q)} style={styles.linkBtn}>
                      <AppText variant="caption" color={colors.danger}>删除</AppText>
                    </Pressable>
                  </View>
                </Pressable>
              ))}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  colTab: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, marginRight: spacing.sm },
  colTabOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  toolbar: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md },
  toolBtn: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  toolOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  loading: { paddingVertical: 60, alignItems: "center" },
  empty: { paddingVertical: 60, alignItems: "center", paddingHorizontal: spacing.xl },
  qCard: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.sm },
  qThumbRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  metaRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginTop: spacing.sm },
  metaChip: { backgroundColor: colors.bg, borderRadius: radius.sm, paddingHorizontal: 6, paddingVertical: 2, color: colors.textSecondary },
  qActions: { flexDirection: "row", justifyContent: "flex-end", gap: spacing.lg, marginTop: spacing.sm },
  linkBtn: { paddingVertical: spacing.xs },
});
