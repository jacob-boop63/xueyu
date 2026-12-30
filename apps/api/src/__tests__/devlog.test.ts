import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readDevLogTail, resolveDevLogDir, writeDevLogEntries } from "../lib/devlog.js";

describe("开发者日志通道 devlog（调试用 JSONL）", () => {
  it("未配置目录时为禁用（不落盘）", async () => {
    expect(resolveDevLogDir({ devLogDir: null })).toBeNull();
    await writeDevLogEntries({ devLogDir: null }, "server", [{ kind: "x" }]); // 不抛错
    const res = await readDevLogTail({ devLogDir: null });
    expect(res.entries).toEqual([]);
    expect(res.dir).toBeNull();
  });

  it("写入 server/client 日志后可按 source 过滤、按 ts 排序并取尾部 limit 条", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "xueyu-devlog-"));
    try {
      const cfg = { devLogDir: dir };
      await writeDevLogEntries(cfg, "server", [
        { ts: "2026-12-30T10:00:00.000Z", kind: "ocr_page", blocks: [{ text: "1. 题目" }] },
        { ts: "2026-12-30T10:00:02.000Z", kind: "ocr_merged", merged: [] },
      ]);
      await writeDevLogEntries(cfg, "client", [
        { ts: "2026-12-30T10:00:01.000Z", kind: "camera_shot", data: { index: 1 } },
        { ts: "2026-12-30T10:00:03.000Z", kind: "api", data: { path: "/api/v1/ocr/recognize-pages" } },
      ]);

      const all = await readDevLogTail(cfg, { limit: 10 });
      expect(all.entries.map((e) => e.kind)).toEqual(["ocr_page", "camera_shot", "ocr_merged", "api"]);

      const server = await readDevLogTail(cfg, { source: "server", limit: 1 });
      expect(server.entries).toHaveLength(1);
      expect(server.entries[0]!.kind).toBe("ocr_merged");
      expect(server.files.some((f) => f.startsWith("server-"))).toBe(true);

      const client = await readDevLogTail(cfg, { source: "client" });
      expect(client.entries.every((e) => e.source === "client")).toBe(true);
      expect(client.entries).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
