import { describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildTestApp, registerUser, seedImage } from "./helpers.js";

async function createCollection(app: FastifyInstance, token: string, title = "高二数学错题集") {
  const res = await app.inject({ method: "POST", url: "/api/v1/collections", headers: { authorization: `Bearer ${token}` }, payload: { title, subject: "数学" } });
  expect(res.statusCode).toBe(201);
  return res.json().data as { id: string; title: string; subject: string; version: number };
}

function saveBody(overrides: Record<string, unknown> = {}) {
  return {
    questionNumber: "1",
    stem: "已知函数 f(x)=x²+2x，求最小值。",
    options: [{ label: "A", text: "1" }, { label: "B", text: "2" }],
    knowledgePoints: ["二次函数"],
    tags: ["月考"],
    ...overrides,
  };
}

describe("错题集 / 题目（阶段 4，内存存储无 DB）", () => {
  it("创建/列出/更新/删除错题集，越权访问 404", async () => {
    const app = await buildTestApp();
    try {
      const alice = await registerUser(app, "col-a@example.com");
      const bob = await registerUser(app, "col-b@example.com");

      const col = await createCollection(app, alice.token);
      expect(col.version).toBe(1);

      const list = await app.inject({ method: "GET", url: "/api/v1/collections", headers: { authorization: `Bearer ${alice.token}` } });
      expect(list.json().data).toHaveLength(1);
      expect(list.json().data[0].questionCount).toBe(0);

      const renamed = await app.inject({
        method: "PATCH",
        url: `/api/v1/collections/${col.id}`,
        headers: { authorization: `Bearer ${alice.token}` },
        payload: { title: "高一数学错题集" },
      });
      expect(renamed.json().data.title).toBe("高一数学错题集");

      // 越权：bob 看不到 alice 的集合
      const forbidden = await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}`, headers: { authorization: `Bearer ${bob.token}` } });
      expect(forbidden.statusCode).toBe(404);

      const del = await app.inject({ method: "DELETE", url: `/api/v1/collections/${col.id}`, headers: { authorization: `Bearer ${alice.token}` } });
      expect(del.statusCode).toBe(204);
    } finally {
      await app.close();
    }
  });

  it("确认保存题目（带裁剪框/原图），默认 status=CONFIRMED / mastery=NEW", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-save@example.com");
      const col = await createCollection(app, token);
      const fileId = await seedImage(app, token);

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/questions`,
        headers: { authorization: `Bearer ${token}` },
        payload: saveBody({ cropBox: { x: 0.05, y: 0.1, width: 0.9, height: 0.2 }, sourceImageId: fileId, rawOcrText: "1. 已知函数..." }),
      });
      expect(res.statusCode).toBe(201);
      const q = res.json().data.question;
      expect(q.status).toBe("CONFIRMED");
      expect(q.masteryStatus).toBe("NEW");
      expect(q.cropBox).toEqual({ x: 0.05, y: 0.1, width: 0.9, height: 0.2 });
      expect(q.sourceImageId).toBe(fileId);
      expect(q.options).toHaveLength(2);
      expect(q.userId).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("去重：题干相似度 >= 0.82 命中返回 409 DUPLICATE_QUESTION；force 后可保存", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-dup@example.com");
      const col = await createCollection(app, token);
      const first = await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody() });
      expect(first.statusCode).toBe(201);

      // 同题干（只差标点/空格）→ 命中重复
      const dup = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/questions`,
        headers: { authorization: `Bearer ${token}` },
        payload: saveBody({ questionNumber: "7", stem: "已知函数 f(x)=x²+2x 求最小值" }),
      });
      expect(dup.statusCode).toBe(409);
      const err = dup.json().error;
      expect(err.code).toBe("DUPLICATE_QUESTION");
      expect(err.details.duplicates).toHaveLength(1);
      expect(err.details.duplicates[0].similarity).toBeGreaterThanOrEqual(0.82);
      expect(err.details.duplicates[0].reason).toBe("stem");

      // force=true → 仍然保存，并返回 duplicates 提示
      const forced = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/questions`,
        headers: { authorization: `Bearer ${token}` },
        payload: saveBody({ questionNumber: "7", stem: "已知函数 f(x)=x²+2x 求最小值", force: true }),
      });
      expect(forced.statusCode).toBe(201);
      expect(forced.json().data.duplicates).toHaveLength(1);

      // 列表里 2 道题
      const list = await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` } });
      expect(list.json().data).toHaveLength(2);
    } finally {
      await app.close();
    }
  });

  it("去重：题干不同即使题号相同也不拦截", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-dup2@example.com");
      const col = await createCollection(app, token);
      await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody() });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/collections/${col.id}/questions`,
        headers: { authorization: `Bearer ${token}` },
        payload: saveBody({ questionNumber: "1", stem: "下列说法中正确的是（ ）" }),
      });
      expect(res.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("合并重复题：保留目标题、补齐字段、标签/知识点并集，来源题删除", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-merge@example.com");
      const col = await createCollection(app, token);
      const t1 = (await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody({ stem: "已知函数 f(x)=x²+2x，求最小值。", tags: ["月考"], answer: null }) })).json().data.question;
      const t2 = (await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody({ stem: "已知函数 f(x)=x²+2x 求最小值", tags: ["期中"], answer: "-1", knowledgePoints: ["二次函数", "配方法"], force: true }) })).json().data.question;

      const merged = await app.inject({
        method: "POST",
        url: `/api/v1/questions/${t1.id}/merge`,
        headers: { authorization: `Bearer ${token}` },
        payload: { sourceQuestionId: t2.id },
      });
      expect(merged.statusCode).toBe(200);
      const m = merged.json().data;
      expect(m.id).toBe(t1.id);
      expect(m.answer).toBe("-1"); // 目标题缺失的字段用来源题补齐
      expect(m.tags).toEqual(["月考", "期中"]);
      expect(m.knowledgePoints).toEqual(["二次函数", "配方法"]);

      // 来源题已被删除
      const gone = await app.inject({ method: "GET", url: `/api/v1/questions/${t2.id}`, headers: { authorization: `Bearer ${token}` } });
      expect(gone.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("更新掌握状态/标签，删除题目", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-upd@example.com");
      const col = await createCollection(app, token);
      const q = (await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody() })).json().data.question;

      const upd = await app.inject({
        method: "PATCH",
        url: `/api/v1/questions/${q.id}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { masteryStatus: "MASTERED", tags: ["已掌握"], errorReason: "计算错误" },
      });
      expect(upd.statusCode).toBe(200);
      expect(upd.json().data.masteryStatus).toBe("MASTERED");
      expect(upd.json().data.errorReason).toBe("计算错误");

      const del = await app.inject({ method: "DELETE", url: `/api/v1/questions/${q.id}`, headers: { authorization: `Bearer ${token}` } });
      expect(del.statusCode).toBe(204);
      const list = await app.inject({ method: "GET", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` } });
      expect(list.json().data).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it("云端同步：pull 返回集合与题目；push 按 LWW 接受更新的修改、忽略更旧的", async () => {
    const app = await buildTestApp();
    try {
      const { token } = await registerUser(app, "q-sync@example.com");
      const col = await createCollection(app, token);
      const q = (await app.inject({ method: "POST", url: `/api/v1/collections/${col.id}/questions`, headers: { authorization: `Bearer ${token}` }, payload: saveBody() })).json().data.question;

      const pull = await app.inject({ method: "GET", url: "/api/v1/sync/pull", headers: { authorization: `Bearer ${token}` } });
      expect(pull.statusCode).toBe(200);
      const pulled = pull.json().data;
      expect(pulled.collections).toHaveLength(1);
      expect(pulled.questions).toHaveLength(1);
      expect(pulled.serverTime).toBeDefined();

      // 用「未来时间」推送更新 → 应被接受
      const future = new Date(Date.now() + 60_000).toISOString();
      const push = await app.inject({
        method: "POST",
        url: "/api/v1/sync/push",
        headers: { authorization: `Bearer ${token}` },
        payload: { collectionId: col.id, items: [{ clientId: q.id, updatedAt: future, payload: { masteryStatus: "WRONG", errorReason: "概念不清" } }] },
      });
      expect(push.statusCode).toBe(200);
      expect(push.json().data.applied).toBe(1);

      // 用「过去时间」推送 → 应被忽略（保留服务端）
      const past = new Date(Date.now() - 60_000).toISOString();
      const stale = await app.inject({
        method: "POST",
        url: "/api/v1/sync/push",
        headers: { authorization: `Bearer ${token}` },
        payload: { collectionId: col.id, items: [{ clientId: q.id, updatedAt: past, payload: { masteryStatus: "MASTERED" } }] },
      });
      expect(stale.json().data.applied).toBe(0);
      expect(stale.json().data.conflicts).toHaveLength(1);

      const after = await app.inject({ method: "GET", url: `/api/v1/questions/${q.id}`, headers: { authorization: `Bearer ${token}` } });
      expect(after.json().data.masteryStatus).toBe("WRONG");
      expect(after.json().data.errorReason).toBe("概念不清");
    } finally {
      await app.close();
    }
  });

  it("未登录访问错题集接口返回 401", async () => {
    const app = await buildTestApp();
    try {
      const res = await app.inject({ method: "GET", url: "/api/v1/collections" });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});
