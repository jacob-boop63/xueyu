import AsyncStorage from "@react-native-async-storage/async-storage";
import { Directory, File, Paths } from "expo-file-system";
import { logEvent } from "../../../shared/debug/devLog.js";

/**
 * 拍摄批次与本地照片归档：
 * - 每批照片存到手机沙盒 `文档/学屿/错题照片/<日期>-<学科>/photo-*.jpg`（文件夹名 = 日期+学科，如 2026-12-30-化学）
 * - 「整理成错题集」后保留文件夹（markBatchSaved）；如果这批照片没整理成错题集（用户退出/换学科/放弃），
 *   离开流程时直接删除这批文件（文件夹空了也会被删掉）
 * - 同一天同一学科多次拍摄复用同一个文件夹，不覆盖已有照片
 * - 拍照页只展示当前批次的照片（不再把历史所有照片堆在列表里）
 */

export const PHOTO_SUBJECTS = ["数学", "语文", "英语", "物理", "化学", "生物", "历史", "地理", "政治", "其他"] as const;

export interface PhotoBatch {
  id: string;
  /** 文件夹名：日期+学科 */
  folderName: string;
  subject: string;
  /** YYYY-MM-DD */
  date: string;
  createdAt: number;
  /** 是否已整理进错题集（false → 离开流程时删除这批照片） */
  saved: boolean;
  /** 本批存入文件夹的文件 uri 列表（用于仅删除本批，不误删同日同科已归集的历史照片） */
  files: string[];
}

const BATCH_KEY = "xueyu.photoBatch.v1";
const LAST_SUBJECT_KEY = "xueyu.lastSubject.v1";

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function todayStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function safeSegment(s: string): string {
  const cleaned = s.replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 12);
  return cleaned || "其他";
}

/** 文件夹名规则：日期+学科（如 2026-12-30-化学） */
export function batchFolderName(date: string, subject: string): string {
  return `${date}-${safeSegment(subject)}`;
}

function rootDir(): Directory {
  return new Directory(Paths.document, "学屿", "错题照片");
}

function ensureDir(dir: Directory): boolean {
  try {
    if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
    return true;
  } catch (e) {
    logEvent("photo_dir_fail", { message: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

export async function loadBatch(): Promise<PhotoBatch | null> {
  try {
    const raw = await AsyncStorage.getItem(BATCH_KEY);
    if (!raw) return null;
    const b = JSON.parse(raw) as PhotoBatch;
    return b && typeof b.folderName === "string" ? { ...b, files: Array.isArray(b.files) ? b.files : [] } : null;
  } catch {
    return null;
  }
}

export async function saveBatch(b: PhotoBatch | null): Promise<void> {
  try {
    if (b) await AsyncStorage.setItem(BATCH_KEY, JSON.stringify(b));
    else await AsyncStorage.removeItem(BATCH_KEY);
  } catch {
    // ignore
  }
}

export async function loadLastSubject(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(LAST_SUBJECT_KEY)) ?? "数学";
  } catch {
    return "数学";
  }
}

export async function saveLastSubject(subject: string): Promise<void> {
  try {
    await AsyncStorage.setItem(LAST_SUBJECT_KEY, subject);
  } catch {
    // ignore
  }
}

/**
 * 开始（或沿用）今天 + 该学科的照片批次：
 * - 现有批次未保存且文件夹名相同 → 沿用；
 * - 否则新建批次（若之前有未保存的旧批次 → 先删除它的照片，避免残留）。
 */
export async function beginBatch(subject: string): Promise<PhotoBatch> {
  const date = todayStr();
  const folderName = batchFolderName(date, subject);
  const existing = await loadBatch();
  if (existing) {
    if (existing.folderName === folderName && !existing.saved) return existing;
    await discardBatchIfUnsaved();
  }
  const dir = new Directory(rootDir(), folderName);
  ensureDir(dir);
  const batch: PhotoBatch = {
    id: `pb_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    folderName,
    subject,
    date,
    createdAt: Date.now(),
    saved: false,
    files: [],
  };
  await saveBatch(batch);
  await saveLastSubject(subject);
  logEvent("batch_begin", { folderName, subject });
  return batch;
}

/** 把一张压缩后的图片存进批次文件夹（日期-学科），返回持久化后的 uri（失败时退回原 uri，不阻断上传） */
export async function storePhotoToBatch(batch: PhotoBatch, srcUri: string): Promise<string> {
  try {
    const dir = new Directory(rootDir(), batch.folderName);
    if (!ensureDir(dir)) return srcUri;
    const dest = new File(dir, `photo-${Date.now()}-${batch.files.length + 1}.jpg`);
    await new File(srcUri).copy(dest);
    batch.files.push(dest.uri);
    await saveBatch(batch);
    return dest.uri;
  } catch (e) {
    logEvent("photo_store_fail", { message: e instanceof Error ? e.message : String(e) });
    return srcUri;
  }
}

/** 标记当前批次已整理成错题集：保留照片文件夹 */
export async function markBatchSaved(): Promise<void> {
  const b = await loadBatch();
  if (!b) return;
  if (!b.saved) {
    b.saved = true;
    await saveBatch(b);
    logEvent("batch_saved", { folderName: b.folderName, files: b.files.length });
  }
}

/**
 * 如果当前批次没有整理成错题集 → 直接删除这批照片（文件夹空了也删文件夹）并清除批次记录。
 * 返回是否真的删除了文件。
 */
export async function discardBatchIfUnsaved(): Promise<{ deleted: boolean; folderName?: string; files?: number }> {
  const b = await loadBatch();
  if (!b) return { deleted: false };
  if (b.saved) {
    // 已归集：保留文件夹，只清掉「当前批次」指针
    await saveBatch(null);
    return { deleted: false, folderName: b.folderName };
  }
  let removed = 0;
  for (const uri of b.files) {
    try {
      const f = new File(uri);
      if (f.exists) {
        f.delete();
        removed += 1;
      }
    } catch {
      // ignore single file failure
    }
  }
  // 文件夹空了就一起删掉（不留空目录）
  try {
    const dir = new Directory(rootDir(), b.folderName);
    if (dir.exists) {
      const left = dir.list();
      if (left.length === 0) dir.delete();
    }
  } catch {
    // ignore
  }
  await saveBatch(null);
  logEvent("batch_discarded", { folderName: b.folderName, removed, total: b.files.length });
  return { deleted: true, folderName: b.folderName, files: removed };
}

/** 删除单个照片文件（用户在列表里移除某张时） */
export async function deletePhotoFile(uri: string): Promise<void> {
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // ignore
  }
}
