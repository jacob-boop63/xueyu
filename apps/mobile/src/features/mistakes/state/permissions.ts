import * as ImagePicker from "expo-image-picker";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert } from "react-native";

/**
 * 首次使用权限说明（相机 / 相册 / 文件）。
 * - 第一次进入拍摄页时弹窗说明用途（持久化标记到 AsyncStorage，只弹一次）
 * - 再触发系统授权；拒绝时给出明确指引（可改用相册或去系统设置开启）
 */
const EXPLAINED_KEY = "xueyu.mistakes.permissionExplained.v1";

export async function ensureCameraPermission(): Promise<boolean> {
  const current = await ImagePicker.getCameraPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) {
    Alert.alert("需要相机权限", "你已拒绝相机权限，请到系统设置中开启后重试。");
    return false;
  }
  const res = await ImagePicker.requestCameraPermissionsAsync();
  if (!res.granted) {
    Alert.alert("未获得相机权限", "无法拍照。你可以改用「从相册选择」上传已有图片。");
  }
  return res.granted;
}

export async function ensureMediaLibraryPermission(): Promise<boolean> {
  const current = await ImagePicker.getMediaLibraryPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) {
    Alert.alert("需要相册权限", "你已拒绝相册权限，请到系统设置中开启后重试。");
    return false;
  }
  const res = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!res.granted) {
    Alert.alert("未获得相册权限", "无法选择图片。请在系统设置中开启相册权限后重试。");
  }
  return res.granted;
}

/** 首次进入拍摄页的用途说明（只弹一次） */
export async function explainPermissionsOnce(): Promise<void> {
  try {
    const seen = await AsyncStorage.getItem(EXPLAINED_KEY);
    if (seen === "1") return;
    await AsyncStorage.setItem(EXPLAINED_KEY, "1");
  } catch {
    // 存储失败不阻断
  }
  Alert.alert(
    "学屿需要以下权限",
    "· 相机：拍摄错题照片\n· 相册：多选已有错题图片\n· 文件：导入题图片文件（按需）\n\n图片仅用于识别错题并保存到你的账号，不会对外公开。",
    [{ text: "知道了" }],
  );
}
