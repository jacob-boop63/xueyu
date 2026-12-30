import Constants from "expo-constants";
import { Linking } from "react-native";

/**
 * 联网更新通道：GitHub Releases。
 * CI（.github/workflows/build-android.yml）每次成功出包后，会把最新的
 * xueyu-android.apk 发布到 tag=android-v<version> 的 latest Release；
 * App 这里匿名查询 releases/latest，比较版本号，提示用户下载覆盖安装。
 *
 * 注意：
 * - 仓库必须是 Public（匿名请求 GitHub API 才能读到 release；私有仓库会返回 404）
 * - 安装包不在 App 内静默安装（Android 需要用户确认），点「去下载安装」会用系统浏览器
 *   打开 APK 下载链接，下载完点一下即可覆盖安装（数据保留）。
 */
const REPO = "jacob-boop63/xueyu";
const RELEASES_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;

/** 当前 App 版本（来自 app.json 的 version，构建时内联进 JS） */
export const CURRENT_VERSION: string = Constants.expoConfig?.version ?? "0.1.0";

export interface UpdateInfo {
  version: string;
  notes: string;
  /** APK 直链（浏览器下载） */
  downloadUrl: string;
  /** Release 页面地址（备用） */
  htmlUrl: string;
}

export interface UpdateCheckResult {
  info: UpdateInfo | null;
  /** 检查失败原因（网络/仓库未公开/无安装包）；已是最新版本时为 undefined */
  error?: string;
}

/** 语义化版本比较：latest 是否比 current 新（只比较 主.次.修订） */
export function isNewerVersion(latest: string, current: string): boolean {
  const parse = (v: string): number[] =>
    v
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .slice(0, 3)
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** 查询最新版本。任何网络/接口错误都返回 error 文案，不抛异常。 */
export async function checkForUpdate(timeoutMs = 8000): Promise<UpdateCheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(RELEASES_LATEST, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (res.status === 404) {
      return { info: null, error: "更新通道不可用：仓库尚未公开，或还没有发布过安装包" };
    }
    if (!res.ok) {
      return {
        info: null,
        error: res.status === 403 ? "更新检查过于频繁，请稍后再试" : `检查更新失败（HTTP ${res.status}）`,
      };
    }
    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    const version = String(data.tag_name ?? "")
      .replace(/^android-v/i, "")
      .replace(/^v/i, "");
    const apk = (data.assets ?? []).find((a) => (a.name ?? "").endsWith(".apk") && a.browser_download_url);
    if (!version || !apk?.browser_download_url) {
      return { info: null, error: "最新发布里没有找到 APK 安装包" };
    }
    if (!isNewerVersion(version, CURRENT_VERSION)) return { info: null };
    return {
      info: {
        version,
        notes: data.body ?? data.name ?? "",
        downloadUrl: apk.browser_download_url,
        htmlUrl: data.html_url ?? "",
      },
    };
  } catch {
    return { info: null, error: "网络不可用，暂时无法检查更新" };
  } finally {
    clearTimeout(timer);
  }
}

/** 用系统浏览器打开 APK 下载链接（下载完成点击安装即可覆盖升级） */
export function openUpdateDownload(url: string): Promise<void> {
  return Linking.openURL(url);
}
