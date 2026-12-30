import { useCallback, useEffect, useRef, useState } from "react";
import { loadQueue, newTaskId, saveQueue, type UploadTask } from "../../../shared/storage/uploadQueue.js";
import { ApiError } from "../../../shared/api/client.js";
import { compressImage, uploadCompressedImage } from "./uploadFlow.js";
import { storePhotoToBatch, type PhotoBatch } from "./photoStore.js";

/**
 * 弱网上传队列（本地缓存 + 进度 + 失败重试）：
 * 流程：本地压缩 → 登记本地任务 → 预签名 → PUT 直传（带进度）→ confirm → 标记 done
 * 失败/断网：任务保留在本地队列（status=failed/pending），可单张重试或全部重试；App 重启后自动恢复。
 */
export interface UploadItem extends UploadTask {
  /** 上传进度 0~1（仅 uploading 时有效） */
  progress: number;
}

export function useUploadQueue() {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [restored, setRestored] = useState(false);
  const itemsRef = useRef<UploadItem[]>([]);
  itemsRef.current = items;

  /** 同步更新 state 与 ref（保证连续操作时能读到最新队列） */
  const commit = useCallback((updater: (prev: UploadItem[]) => UploadItem[]) => {
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
    const plain: UploadTask[] = next.map(({ progress: _p, ...rest }) => rest);
    void saveQueue(plain).catch(() => undefined);
    return next;
  }, []);

  // 启动恢复本地队列
  useEffect(() => {
    (async () => {
      const saved = await loadQueue();
      const restoredItems: UploadItem[] = saved.map((t) => ({
        ...t,
        // 上次进程被杀时还处于 uploading 的任务，重启后视为 pending 待重试
        status: t.status === "uploading" ? "pending" : t.status,
        progress: t.status === "done" ? 1 : 0,
      }));
      itemsRef.current = restoredItems;
      setItems(restoredItems);
      setRestored(true);
    })();
  }, []);

  /**
   * 把一张图片加入队列（自动压缩 → 复制进「日期-学科」批次文件夹 → 登记待上传）；返回 localId。
   * @param opts.batch 当前拍摄批次：提供后会把这批照片归档到 文档/学屿/错题照片/<日期>-<学科>/
   */
  const enqueue = useCallback(
    async (
      uri: string,
      width?: number,
      height?: number,
      exif?: Record<string, unknown> | null,
      opts?: { batch?: PhotoBatch },
    ): Promise<string> => {
      const localId = newTaskId();
      const compressed = await compressImage(uri, width, height, exif);
      // 归档到批次文件夹（日期+学科）；失败时不阻断上传（退回临时压缩图 uri）
      const storedUri = opts?.batch ? await storePhotoToBatch(opts.batch, compressed.uri) : compressed.uri;
      const task: UploadItem = {
        localId,
        localUri: storedUri,
        mimeType: compressed.mimeType,
        size: compressed.size,
        width: compressed.width || undefined,
        height: compressed.height || undefined,
        status: "pending",
        attempts: 0,
        createdAt: Date.now(),
        progress: 0,
        ...(opts?.batch ? { batchId: opts.batch.id } : {}),
      };
      commit((prev) => [...prev, task]);
      return localId;
    },
    [commit],
  );

  /** 上传单个任务（可重试）；返回是否成功 */
  const uploadOne = useCallback(
    async (localId: string): Promise<boolean> => {
      const task = itemsRef.current.find((t) => t.localId === localId);
      if (!task) return false;
      if (task.status === "done") return true;

      commit((prev) =>
        prev.map((it) =>
          it.localId === localId
            ? { ...it, status: "uploading", error: undefined, progress: 0, attempts: it.attempts + 1 }
            : it,
        ),
      );

      try {
        const fileId = await uploadCompressedImage(task, (ratio) => {
          commit((prev) => prev.map((it) => (it.localId === localId ? { ...it, progress: ratio } : it)));
        });
        commit((prev) =>
          prev.map((it) =>
            it.localId === localId ? { ...it, status: "done", fileId, progress: 1, error: undefined } : it,
          ),
        );
        return true;
      } catch (e) {
        const message =
          e instanceof ApiError
            ? e.retryable
              ? `${e.message}（可重试）`
              : e.message
            : e instanceof Error
              ? e.message
              : "上传失败";
        commit((prev) =>
          prev.map((it) =>
            it.localId === localId ? { ...it, status: "failed", error: message, progress: 0 } : it,
          ),
        );
        return false;
      }
    },
    [commit],
  );

  /** 顺序上传全部未完成任务（弱网下避免并发争抢） */
  const uploadAllPending = useCallback(async () => {
    const pending = itemsRef.current.filter((t) => t.status === "pending" || t.status === "failed");
    for (const t of pending) {
      await uploadOne(t.localId);
    }
  }, [uploadOne]);

  const retry = useCallback((localId: string) => uploadOne(localId), [uploadOne]);

  const remove = useCallback(
    (localId: string) => {
      commit((prev) => prev.filter((t) => t.localId !== localId));
    },
    [commit],
  );

  /** 清理已完成的本地任务（云端 fileId 由阶段 4 的题目保存流程使用） */
  const clearDone = useCallback(() => {
    commit((prev) => prev.filter((t) => t.status !== "done"));
  }, [commit]);

  /** 清空全部队列（切换批次/学科、离开拍摄流程时用） */
  const clearAll = useCallback(() => {
    commit(() => []);
  }, [commit]);

  /** 读取某个任务的最新状态（同步，从 ref 取；上传成功后立刻拿 fileId 用） */
  const getItem = useCallback((localId: string): UploadItem | undefined => {
    return itemsRef.current.find((t) => t.localId === localId);
  }, []);

  return { items, restored, enqueue, uploadOne, uploadAllPending, retry, remove, clearDone, clearAll, getItem };
}
