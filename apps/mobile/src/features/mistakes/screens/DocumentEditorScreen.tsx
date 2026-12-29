import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { DocScope, DocVersionItem } from "@xueyu/shared";
import { AppText, ErrorBanner, PrimaryButton } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";
import { ApiError } from "../../../shared/api/client.js";
import {
  applyDocEditApi,
  getDocApi,
  listDocVersionsApi,
  proposeDocEditApi,
  redoDocEditApi,
  undoDocEditApi,
  type DocProposal,
  type DocView,
} from "../api/documentsApi.js";
import type { RootStackParamList } from "../../../app/navigation/types.js";

type Props = NativeStackScreenProps<RootStackParamList, "MistakesDocumentEditor">;

const QUICK_INSTRUCTIONS = ["把解析改简洁", "按知识点分组", "统一题号格式", "去掉答案只保留题干"];

/**
 * 在线 AI 文档调节页（阶段 6）：
 * 1. 展示整份错题集文档（标题 + 各题字段块）
 * 2. 选择作用域：整份错题集 / 某道题 / 某个段落（块）
 * 3. 输入指令（或点快捷指令）→ 生成建议 → **展示 diff 预览（前/后）**
 * 4. 用户点「确认应用」后才生效（后端 apply）；也可「放弃」
 * 5. 右侧/下方「版本记录」列出每次 AI 调节，可「撤销 / 重做」
 *
 * 原则：AI 绝不无确认覆盖用户内容 —— 未点确认前，文档与题目数据都不变。
 */
export function DocumentEditorScreen({ route }: Props) {
  const { collectionId } = route.params;

  const [doc, setDoc] = useState<DocView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 作用域
  const [scopeKind, setScopeKind] = useState<DocScope["kind"]>("collection");
  const [scopeQuestionId, setScopeQuestionId] = useState<string | null>(null);
  const [scopeBlockId, setScopeBlockId] = useState<string | null>(null);

  // 指令
  const [instruction, setInstruction] = useState("");
  const [proposing, setProposing] = useState(false);
  const [proposal, setProposal] = useState<DocProposal | null>(null);
  const [proposeError, setProposeError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  // 版本
  const [versions, setVersions] = useState<DocVersionItem[]>([]);
  const [busyLogId, setBusyLogId] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadDoc = useCallback(async () => {
    try {
      const d = await getDocApi(collectionId);
      setDoc(d);
      return d;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "加载文档失败");
      return null;
    }
  }, [collectionId]);

  const loadVersions = useCallback(async () => {
    try {
      setVersions(await listDocVersionsApi(collectionId));
    } catch {
      // 版本列表失败不阻断主流程
    }
  }, [collectionId]);

  useEffect(() => {
    (async () => {
      setLoading(true);
      await loadDoc();
      await loadVersions();
      setLoading(false);
    })();
  }, [loadDoc, loadVersions]);

  // 从文档块里挑出题目（用于「某道题」作用域）
  const questionGroups = React.useMemo(() => {
    const map = new Map<string, Array<{ id: string; label: string; content: string }>>();
    for (const b of doc?.view ?? []) {
      const m = /^q:([^:]+):/.exec(b.id);
      if (!m) continue;
      const arr = map.get(m[1]!) ?? [];
      arr.push(b);
      map.set(m[1]!, arr);
    }
    return [...map.entries()].map(([questionId, blocks], i) => ({
      questionId,
      title: `第 ${i + 1} 题`,
      blocks,
    }));
  }, [doc]);

  const currentScope = (): DocScope => {
    if (scopeKind === "question" && scopeQuestionId) return { kind: "question", questionId: scopeQuestionId };
    if (scopeKind === "block" && scopeBlockId) return { kind: "block", blockId: scopeBlockId };
    return { kind: "collection" };
  };

  const onPropose = useCallback(
    async (text?: string) => {
      const ins = (text ?? instruction).trim();
      if (!ins) {
        setProposeError("请输入调节指令");
        return;
      }
      setProposeError(null);
      setSuccessMsg(null);
      setProposing(true);
      try {
        const p = await proposeDocEditApi(collectionId, currentScope(), ins);
        setProposal(p);
      } catch (e) {
        setProposeError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "生成建议失败，请重试");
      } finally {
        setProposing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [collectionId, instruction, scopeKind, scopeQuestionId, scopeBlockId],
  );

  const onApply = useCallback(async () => {
    if (!proposal) return;
    setApplying(true);
    setProposeError(null);
    try {
      await applyDocEditApi(collectionId, proposal.logId);
      setSuccessMsg("已应用修改");
      setProposal(null);
      await loadDoc();
      await loadVersions();
    } catch (e) {
      setProposeError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "应用失败，请重试");
    } finally {
      setApplying(false);
    }
  }, [proposal, collectionId, loadDoc, loadVersions]);

  const onUndo = useCallback(
    async (logId: string) => {
      setBusyLogId(logId);
      setSuccessMsg(null);
      try {
        await undoDocEditApi(collectionId, logId);
        setSuccessMsg("已撤销");
        await loadDoc();
        await loadVersions();
      } catch (e) {
        Alert.alert("撤销失败", e instanceof ApiError ? e.message : "请稍后重试");
      } finally {
        setBusyLogId(null);
      }
    },
    [collectionId, loadDoc, loadVersions],
  );

  const onRedo = useCallback(
    async (logId: string) => {
      setBusyLogId(logId);
      setSuccessMsg(null);
      try {
        await redoDocEditApi(collectionId, logId);
        setSuccessMsg("已重做");
        await loadDoc();
        await loadVersions();
      } catch (e) {
        Alert.alert("重做失败", e instanceof ApiError ? e.message : "请稍后重试");
      } finally {
        setBusyLogId(null);
      }
    },
    [collectionId, loadDoc, loadVersions],
  );

  if (loading) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.primary} />
        <AppText variant="caption" style={{ marginTop: spacing.sm }}>加载文档...</AppText>
      </SafeAreaView>
    );
  }

  const selectedScopeBlocks = (() => {
    if (scopeKind === "question" && scopeQuestionId) return questionGroups.find((g) => g.questionId === scopeQuestionId)?.blocks ?? [];
    if (scopeKind === "block" && scopeBlockId) return (doc?.view ?? []).filter((b) => b.id === scopeBlockId);
    return doc?.view ?? [];
  })();

  return (
    <SafeAreaView style={styles.flex} edges={["bottom"]}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {error ? <ErrorBanner message={error} onRetry={() => void loadDoc()} /> : null}
        {successMsg ? (
          <View style={styles.toast}>
            <AppText variant="caption" color={colors.success}>{successMsg}</AppText>
          </View>
        ) : null}

        <AppText variant="title">{doc?.title ?? "错题集文档"}</AppText>
        <AppText variant="caption" style={{ marginBottom: spacing.md }}>
          版本 v{doc?.version ?? "-"} · 共 {doc?.blocks.length ?? 0} 个块 · 修改需确认后才生效
        </AppText>

        {/* 作用域选择 */}
        <View style={styles.card}>
          <AppText variant="caption">作用范围</AppText>
          <View style={styles.chips}>
            <Pressable style={[styles.chip, scopeKind === "collection" ? styles.chipOn : null]} onPress={() => setScopeKind("collection")}>
              <AppText variant="caption" color={scopeKind === "collection" ? "#fff" : colors.text}>整份错题集</AppText>
            </Pressable>
            <Pressable
              style={[styles.chip, scopeKind === "question" ? styles.chipOn : null]}
              onPress={() => {
                setScopeKind("question");
                if (!scopeQuestionId && questionGroups[0]) setScopeQuestionId(questionGroups[0].questionId);
              }}
            >
              <AppText variant="caption" color={scopeKind === "question" ? "#fff" : colors.text}>某道题</AppText>
            </Pressable>
            <Pressable
              style={[styles.chip, scopeKind === "block" ? styles.chipOn : null]}
              onPress={() => {
                setScopeKind("block");
                if (!scopeBlockId && doc?.view[0]) setScopeBlockId(doc.view[0].id);
              }}
            >
              <AppText variant="caption" color={scopeKind === "block" ? "#fff" : colors.text}>某段落（块）</AppText>
            </Pressable>
          </View>

          {scopeKind === "question" ? (
            <View style={styles.chips}>
              {questionGroups.map((g) => (
                <Pressable
                  key={g.questionId}
                  style={[styles.chipSmall, scopeQuestionId === g.questionId ? styles.chipOn : null]}
                  onPress={() => setScopeQuestionId(g.questionId)}
                >
                  <AppText variant="caption" color={scopeQuestionId === g.questionId ? "#fff" : colors.text}>{g.title}</AppText>
                </Pressable>
              ))}
            </View>
          ) : null}

          {scopeKind === "block" ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: spacing.xs }}>
              {(doc?.view ?? []).map((b) => (
                <Pressable
                  key={b.id}
                  style={[styles.chipSmall, scopeBlockId === b.id ? styles.chipOn : null, { marginRight: spacing.xs }]}
                  onPress={() => setScopeBlockId(b.id)}
                >
                  <AppText variant="caption" color={scopeBlockId === b.id ? "#fff" : colors.text} numberOfLines={1}>
                    {`${b.label}: ${b.content.slice(0, 10) || "空"}`}
                  </AppText>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: spacing.xs }}>
            将修改 {selectedScopeBlocks.length} 个块
          </AppText>
        </View>

        {/* 指令输入 */}
        <View style={styles.card}>
          <AppText variant="caption">调节指令</AppText>
          <TextInput
            style={styles.input}
            multiline
            value={instruction}
            onChangeText={setInstruction}
            placeholder="例如：把解析改简洁 / 按知识点分组 / 统一题号格式 / 标题改成高二数学错题集"
          />
          <View style={styles.chips}>
            {QUICK_INSTRUCTIONS.map((q) => (
              <Pressable key={q} style={styles.chipSmall} onPress={() => void onPropose(q)}>
                <AppText variant="caption" color={colors.primary}>{q}</AppText>
              </Pressable>
            ))}
          </View>
          <PrimaryButton title={proposing ? "AI 生成建议中..." : "生成修改建议（先预览）"} onPress={() => void onPropose()} loading={proposing} />
          {proposeError ? <ErrorBanner message={proposeError} /> : null}
        </View>

        {/* diff 预览 */}
        {proposal ? (
          <View style={styles.proposalCard}>
            <View style={[styles.modeBanner, proposal.mode === "mock" ? styles.modeMock : styles.modeReal]}>
              <AppText variant="caption" color={proposal.mode === "mock" ? "#92400E" : "#065F46"}>
                {proposal.mode === "mock"
                  ? `本地规则/模拟结果（${proposal.provider}）— 未调用真实模型，请仔细核对`
                  : `AI 建议 · ${proposal.provider}（确认后才会应用）`}
              </AppText>
              {proposal.warnings.length > 0 ? (
                <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }}>
                  {proposal.warnings[0]}
                </AppText>
              ) : null}
            </View>
            <AppText variant="subtitle">{proposal.summary}</AppText>

            {proposal.diff.length === 0 ? (
              <AppText variant="caption" style={{ marginTop: spacing.sm }}>没有产生任何修改（指令未识别或内容已满足）</AppText>
            ) : (
              proposal.diff.map((d, i) => (
                <View key={`${d.blockId}_${i}`} style={styles.diffItem}>
                  <AppText variant="caption" color={colors.textSecondary}>{`${d.label} · ${d.blockId}`}</AppText>
                  <View style={styles.diffRow}>
                    <AppText variant="caption" color={colors.danger} style={styles.diffTag}>- 改前</AppText>
                    <AppText variant="body" style={styles.diffText}>{d.before || "（空）"}</AppText>
                  </View>
                  <View style={styles.diffRow}>
                    <AppText variant="caption" color={colors.success} style={styles.diffTag}>+ 改后</AppText>
                    <AppText variant="body" style={styles.diffText}>{d.after || "（空）"}</AppText>
                  </View>
                </View>
              ))
            )}

            <View style={styles.row}>
              <PrimaryButton
                title={applying ? "应用中..." : "确认应用"}
                onPress={() => void onApply()}
                loading={applying}
                disabled={proposal.diff.length === 0}
                style={styles.halfBtn}
              />
              <PrimaryButton title="放弃" variant="ghost" onPress={() => setProposal(null)} style={styles.halfBtn} />
            </View>
          </View>
        ) : null}

        {/* 文档块预览 */}
        <AppText variant="subtitle" style={{ marginTop: spacing.lg, marginBottom: spacing.sm }}>文档内容</AppText>
        {(doc?.view ?? []).map((b) => (
          <View key={b.id} style={styles.blockCard}>
            <AppText variant="caption" color={colors.textSecondary}>{`${b.label} · ${b.id}`}</AppText>
            <AppText variant="body" style={{ marginTop: 2 }}>{b.content || "（空）"}</AppText>
          </View>
        ))}

        {/* 版本记录 */}
        <AppText variant="subtitle" style={{ marginTop: spacing.lg, marginBottom: spacing.sm }}>AI 调节版本（可撤销/重做）</AppText>
        {versions.length === 0 ? (
          <AppText variant="caption">还没有调节记录</AppText>
        ) : (
          versions
            .slice()
            .reverse()
            .map((v) => {
              const scopeText = typeof v.scope === "string" && v.scope.startsWith("question:")
                ? "某题"
                : typeof v.scope === "string" && v.scope.startsWith("block:")
                  ? "某段"
                  : "整份";
              return (
                <View key={v.logId} style={styles.versionCard}>
                  <AppText variant="body">{v.instruction}</AppText>
                  <AppText variant="caption" color={colors.textSecondary}>
                    {`${scopeText} · v${v.baseVersion} · ${v.applied ? (v.undone ? "已撤销" : "已应用") : v.undone ? "已撤销" : "未应用"}`}
                  </AppText>
                  <View style={styles.row}>
                    {v.applied && !v.undone ? (
                      <PrimaryButton
                        title={busyLogId === v.logId ? "..." : "撤销"}
                        variant="ghost"
                        style={styles.halfBtn}
                        onPress={() => void onUndo(v.logId)}
                        loading={busyLogId === v.logId}
                      />
                    ) : v.undone ? (
                      <PrimaryButton
                        title={busyLogId === v.logId ? "..." : "重做"}
                        variant="ghost"
                        style={styles.halfBtn}
                        onPress={() => void onRedo(v.logId)}
                        loading={busyLogId === v.logId}
                      />
                    ) : (
                      <AppText variant="caption" color={colors.textTertiary}>未应用的记录不能撤销</AppText>
                    )}
                  </View>
                </View>
              );
            })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
  container: { padding: spacing.lg, paddingBottom: spacing.xxl },
  card: { backgroundColor: colors.surface, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  toast: { backgroundColor: "#D1FAE5", borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs, marginBottom: spacing.xs },
  chip: { paddingHorizontal: spacing.md, paddingVertical: 6, borderRadius: radius.full, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipSmall: { paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radius.sm, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.border },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    minHeight: 64,
    fontSize: 16,
    color: colors.text,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
    textAlignVertical: "top",
  },
  proposalCard: { backgroundColor: "#F0F4FF", borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  modeBanner: { borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm },
  modeMock: { backgroundColor: "#FEF3C7" },
  modeReal: { backgroundColor: "#D1FAE5" },
  diffItem: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.md, marginTop: spacing.sm },
  diffRow: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xs },
  diffTag: { width: 48, fontWeight: "600" },
  diffText: { flex: 1 },
  blockCard: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm },
  versionCard: { backgroundColor: colors.surface, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.sm, gap: 4 },
  row: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.sm },
  halfBtn: { flex: 1, minHeight: 42, paddingHorizontal: spacing.sm },
});
