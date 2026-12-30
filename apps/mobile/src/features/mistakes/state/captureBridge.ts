/**
 * 相机页 → 拍摄页 的一次性数据桥：
 * ScanCameraScreen 连拍完成后把照片列表放到这里并返回上一页，CaptureScreen 获得焦点时取走并进入上传/识别流程。
 * （避免把不可序列化的回调/大数组塞进导航参数。）
 */
export interface CapturedShot {
  uri: string;
  width?: number;
  height?: number;
  exif?: Record<string, unknown> | null;
}

let pending: CapturedShot[] | null = null;

export function setPendingShots(shots: CapturedShot[]): void {
  pending = shots.length > 0 ? shots : null;
}

export function takePendingShots(): CapturedShot[] | null {
  const p = pending;
  pending = null;
  return p;
}

/** 扫描预览页「重拍这张」：把要移除的 localId 交给拍摄页（返回后移除该张并重新打开相机） */
let retakeLocalId: string | null = null;

export function setRetakeRequest(localId: string): void {
  retakeLocalId = localId;
}

export function takeRetakeRequest(): string | null {
  const id = retakeLocalId;
  retakeLocalId = null;
  return id;
}
