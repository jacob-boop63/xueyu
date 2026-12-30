import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * 弱网待上传队列（本地缓存）：
 * - 每张图本地压缩后先登记到队列（fileId=null 表示还没上传成功）
 * - 记录上传状态/重试次数/远程 fileId，App 重启后可恢复
 * - 队列只存元数据与本地 URI，不存图片二进制
 */
export type UploadStatus = "pending" | "uploading" | "done" | "failed";

export interface UploadTask {
  localId: string;
  /** 本地压缩后的文件 URI（已归档到「日期-学科」文件夹；旧数据可能在缓存目录） */
  localUri: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  status: UploadStatus;
  /** 上传成功后的远程文件 id */
  fileId?: string;
  /** 失败原因（展示用，不含敏感信息） */
  error?: string;
  attempts: number;
  createdAt: number;
  /** 所属拍摄批次（照片按 日期+学科 文件夹归档，用于按批清理） */
  batchId?: string;
}

const QUEUE_KEY = "xueyu.mistakes.uploadQueue.v1";

export async function loadQueue(): Promise<UploadTask[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as UploadTask[]) : [];
  } catch {
    return [];
  }
}

export async function saveQueue(tasks: UploadTask[]): Promise<void> {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(tasks));
}

export function newTaskId(): string {
  return `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
