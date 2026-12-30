import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { cropViewLayout, type NormalizedBox } from "@xueyu/shared";
import { colors, radius as radiusToken } from "../../../shared/theme.js";
import { getFileUrlCached } from "../api/mistakesApi.js";

/**
 * 题目裁剪图（「题目以扫描增强图为准，而不是纯文本」的核心展示组件）。
 *
 * 来源：题目保存时记录了 sourceImageId（扫描锐化+去手写后的整页图）与 cropBox（题目框，归一化）。
 * 这里把扫描图按 cropBox 裁剪后直接显示：
 *   - 外层容器 overflow:hidden，内层整图放大并向左上偏移（cropViewLayout 计算），
 *     所以任何宽高比都能精确显示题目区域，图像/几何图/公式等材料不会丢。
 *   - 签名 URL 走 getFileUrlCached 缓存（同一扫描图只签一次，240s 复用）。
 *   - thumbSize 模式：取裁剪区域中心的正方形做列表缩略图。
 */

export interface QuestionCropImageProps {
  /** 扫描增强图 fileId（与 cropBox 搭配）；不传 imageUri 时内部会自动换取签名 URL */
  sourceImageId?: string | null;
  /** 题目框（归一化坐标，相对 sourceImageId 对应图片） */
  cropBox?: NormalizedBox | null;
  /** 已知签名 URL（优先；比如列表页已经拿到了当前页的 URL） */
  imageUri?: string | null;
  style?: StyleProp<ViewStyle>;
  borderRadius?: number;
  /** 图片尚未加载/尺寸未知时的占位高度 */
  placeholderHeight?: number;
  /** 方形缩略图边长（列表卡片用；显示裁剪区域中心的正方形区域） */
  thumbSize?: number;
  /** 长题图限制最大高度：按比例整体缩小完整显示（不裁掉内容） */
  maxHeight?: number;
}

const FULL_BOX: NormalizedBox = { x: 0, y: 0, width: 1, height: 1 };

/** 以裁剪区域中心取一个像素意义上的正方形框（归一化返回），用于方形缩略图 */
function centerSquareBox(box: NormalizedBox, imgW: number, imgH: number): NormalizedBox {
  const cx = (box.x + box.width / 2) * imgW;
  const cy = (box.y + box.height / 2) * imgH;
  const cw = Math.max(1, box.width * imgW);
  const ch = Math.max(1, box.height * imgH);
  const side = Math.max(1, Math.min(cw, ch));
  const x = Math.max(0, Math.min(imgW - side, cx - side / 2)) / imgW;
  const y = Math.max(0, Math.min(imgH - side, cy - side / 2)) / imgH;
  return { x, y, width: Math.min(1, side / imgW), height: Math.min(1, side / imgH) };
}

export function QuestionCropImage({
  sourceImageId,
  cropBox,
  imageUri,
  style,
  borderRadius = radiusToken.sm,
  placeholderHeight = 120,
  thumbSize,
  maxHeight,
}: QuestionCropImageProps) {
  const [uri, setUri] = useState<string | null>(imageUri ?? null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [boxW, setBoxW] = useState(0);
  const [failed, setFailed] = useState(false);

  // 解析签名 URL：外部给了 imageUri 直接用；否则按 sourceImageId 取（带缓存）
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    setNat(null);
    if (imageUri) {
      setUri(imageUri);
      return () => {
        cancelled = true;
      };
    }
    if (!sourceImageId) {
      setUri(null);
      return () => {
        cancelled = true;
      };
    }
    setUri(null);
    (async () => {
      try {
        const url = await getFileUrlCached(sourceImageId);
        if (!cancelled) setUri(url);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [imageUri, sourceImageId]);

  const crop = cropBox ?? FULL_BOX;
  const hasPicture = Boolean(uri) && nat != null;

  const layout = useMemo(() => {
    if (!nat) return null;
    const sampleW = thumbSize ?? (boxW > 0 ? boxW : 0);
    if (sampleW <= 0) return null;
    const box = thumbSize ? centerSquareBox(crop, nat.w, nat.h) : crop;
    const l = cropViewLayout(box, sampleW, nat.w, nat.h);
    const rawH = thumbSize ? thumbSize : l.height;
    // 长题图限制最大高度：整体等比缩小（居中），不裁内容
    const scale = maxHeight && rawH > maxHeight ? maxHeight / rawH : 1;
    return {
      width: sampleW * scale,
      height: rawH * scale,
      dispW: l.dispW * scale,
      dispH: l.dispH * scale,
      left: l.left * scale,
      top: l.top * scale,
    };
  }, [nat, crop, boxW, thumbSize, maxHeight]);

  if (!sourceImageId && !imageUri) return null;

  const onLayout = (e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    if (w > 0 && w !== boxW) setBoxW(w);
  };

  const showImg = hasPicture && layout != null;

  return (
    <View
      style={[thumbSize ? { width: thumbSize, height: thumbSize } : { width: "100%" }, style]}
      onLayout={thumbSize ? undefined : onLayout}
    >
      {showImg ? (
        <View
          style={{
            width: layout.width,
            height: layout.height,
            borderRadius,
            overflow: "hidden",
            backgroundColor: "#F1F3F5",
            alignSelf: "center",
          }}
        >
          <Image
            source={{ uri: uri! }}
            style={{
              position: "absolute",
              left: layout.left,
              top: layout.top,
              width: layout.dispW,
              height: layout.dispH,
            }}
            onLoad={(e) => {
              const w = e.nativeEvent.source?.width;
              const h = e.nativeEvent.source?.height;
              if (w && h) setNat({ w, h });
            }}
          />
        </View>
      ) : (
        <View
          style={{
            width: thumbSize ?? "100%",
            height: thumbSize ?? placeholderHeight,
            borderRadius,
            backgroundColor: "#EEF0F3",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {!failed && uri == null ? <ActivityIndicator size="small" color={colors.textTertiary} /> : null}
          {uri != null && !nat ? (
            // 图片下载中：隐藏的 1px 图片用于拿到自然宽高并触发加载
            <Image
              source={{ uri }}
              style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
              onLoad={(e) => {
                const w = e.nativeEvent.source?.width;
                const h = e.nativeEvent.source?.height;
                if (w && h) setNat({ w, h });
              }}
            />
          ) : null}
        </View>
      )}
    </View>
  );
}
