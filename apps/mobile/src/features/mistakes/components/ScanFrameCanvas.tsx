import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import {
  boxToRect,
  deltaToNormalized,
  fitSize,
  moveBox,
  resizeBoxByHandle,
  type NormalizedBox,
} from "@xueyu/shared";
import { AppText } from "../../../shared/components/Theme.js";
import { colors, radius, spacing } from "../../../shared/theme.js";

/**
 * 扫描增强图 + 题目框画布（多页审核页 / 框选校正页共用）。
 *
 * 关键修复（「拍两张图后框位置完全错」）：
 * 1) 画布尺寸按图片真实宽高比用 fitSize 计算（fitSize(maxW, maxH, aspect)），
 *    <Image> 直接以该像素尺寸铺满 —— 不再用 resizeMode="contain" 在固定高度容器里留黑边；
 *    因此「归一化 bbox × 画布宽高」与图片像素一一对应，框不会整体偏移。
 * 2) 拖拽/缩放用「按下时的起始框 + 累计位移」计算（修复旧实现累计位移重复叠加导致框飞走的问题）。
 * 3) 图片未就绪（imageUri=null）时不画框，只显示加载占位，避免用坐标系不同的原图垫底造成错位。
 */

export interface ScanCanvasBox {
  id: string;
  bbox: NormalizedBox;
  /** 框上的标签（题号） */
  label: string;
  /** 附加标记（如 "跨页"） */
  tag?: string;
}

export interface ScanFrameCanvasProps {
  /** 扫描增强（锐化/去手写/裁切）后的图片 URI；未就绪传 null */
  imageUri: string | null;
  /** 已知的图片自然宽高（扫描接口返回；onLoad 后以实际为准） */
  naturalWidth?: number | null;
  naturalHeight?: number | null;
  boxes: ScanCanvasBox[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 拖动/缩放后回传新 bbox（已约束在 0~1 内） */
  onChangeBox: (id: string, bbox: NormalizedBox) => void;
  maxWidth: number;
  maxHeight: number;
  /** 是否允许拖拽/缩放（只读模式只能点选） */
  editable?: boolean;
  /** 处理中遮罩（扫描/识别中） */
  busy?: boolean;
  busyText?: string;
  /** 点图片空白处（如打开扫描大图预览） */
  onPressImage?: () => void;
  /** 图片 onLoad 得到真实自然尺寸 */
  onNaturalSize?: (width: number, height: number) => void;
}

/** 单个可拖拽/缩放的题目框（每个框一个组件实例，保证 PanResponder hooks 合法） */
function EditableBox({
  box,
  canvasW,
  canvasH,
  selected,
  editable,
  onSelect,
  onChange,
}: {
  box: ScanCanvasBox;
  canvasW: number;
  canvasH: number;
  selected: boolean;
  editable: boolean;
  onSelect: (id: string) => void;
  onChange: (id: string, bbox: NormalizedBox) => void;
}) {
  const rect = boxToRect(box.bbox, canvasW, canvasH);
  const startRef = useRef<{ mode: "move" | "se"; box: NormalizedBox } | null>(null);
  const latest = useRef({ id: box.id, bbox: box.bbox, canvasW, canvasH, onSelect, onChange });
  latest.current = { id: box.id, bbox: box.bbox, canvasW, canvasH, onSelect, onChange };

  const moveResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => editable,
        onMoveShouldSetPanResponder: () => editable,
        onPanResponderGrant: () => {
          latest.current.onSelect(latest.current.id);
          startRef.current = { mode: "move", box: latest.current.bbox };
        },
        onPanResponderMove: (_e, g) => {
          const s = startRef.current;
          if (!s || s.mode !== "move") return;
          const d = deltaToNormalized(g.dx, g.dy, latest.current.canvasW, latest.current.canvasH);
          latest.current.onChange(latest.current.id, moveBox(s.box, d.dx, d.dy));
        },
        onPanResponderRelease: () => {
          startRef.current = null;
        },
        onPanResponderTerminate: () => {
          startRef.current = null;
        },
      }),
    [editable],
  );

  const resizeResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => editable,
        onMoveShouldSetPanResponder: () => editable,
        onPanResponderGrant: () => {
          latest.current.onSelect(latest.current.id);
          startRef.current = { mode: "se", box: latest.current.bbox };
        },
        onPanResponderMove: (_e, g) => {
          const s = startRef.current;
          if (!s || s.mode !== "se") return;
          const d = deltaToNormalized(g.dx, g.dy, latest.current.canvasW, latest.current.canvasH);
          latest.current.onChange(latest.current.id, resizeBoxByHandle(s.box, "se", d.dx, d.dy));
        },
        onPanResponderRelease: () => {
          startRef.current = null;
        },
        onPanResponderTerminate: () => {
          startRef.current = null;
        },
      }),
    [editable],
  );

  const labelInside = rect.top < 20;
  const labelText = box.tag ? `${box.label} · ${box.tag}` : box.label;
  const boxVisual = {
    borderColor: selected ? colors.primary : colors.warning,
    backgroundColor: selected ? "rgba(47,107,255,0.14)" : "rgba(245,158,11,0.10)",
  };
  const labelNode = (
    <View
      style={[
        styles.boxLabel,
        {
          backgroundColor: selected ? colors.primary : colors.warning,
          ...(labelInside ? { top: 0, left: 0 } : { top: -18, left: -2 }),
        },
      ]}
    >
      <AppText variant="caption" color="#fff" numberOfLines={1}>
        {labelText}
      </AppText>
    </View>
  );

  // 未选中（或只读）：只用 Pressable 处理「轻点选中」，不拦截拖动 —— 手指落在框上仍可顺畅滚动页面
  if (!editable || !selected) {
    return (
      <Pressable
        onPress={() => onSelect(box.id)}
        style={[
          styles.box,
          boxVisual,
          { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        ]}
      >
        {labelNode}
      </Pressable>
    );
  }

  // 选中后：拖动框体移动 + 拖右下角圆点缩放（此时触摸被框接管，优先调整框）
  return (
    <>
      <View
        {...moveResponder.panHandlers}
        style={[
          styles.box,
          boxVisual,
          { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        ]}
      >
        {labelNode}
      </View>
      <View
        {...resizeResponder.panHandlers}
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
        style={[styles.handle, { left: rect.left + rect.width - 14, top: rect.top + rect.height - 14 }]}
      />
    </>
  );
}

export function ScanFrameCanvas({
  imageUri,
  naturalWidth,
  naturalHeight,
  boxes,
  selectedId,
  onSelect,
  onChangeBox,
  maxWidth,
  maxHeight,
  editable = true,
  busy = false,
  busyText,
  onPressImage,
  onNaturalSize,
}: ScanFrameCanvasProps) {
  const [nat, setNat] = useState<{ w: number; h: number } | null>(() =>
    naturalWidth && naturalHeight ? { w: naturalWidth, h: naturalHeight } : null,
  );

  // 外部换了页/换了图（或扫描接口给了新尺寸）时同步自然尺寸
  useEffect(() => {
    if (naturalWidth && naturalHeight) setNat({ w: naturalWidth, h: naturalHeight });
  }, [naturalWidth, naturalHeight, imageUri]);

  // 换图后旧自然尺寸作废，等新图 onLoad 回填（避免上一页比例套到新页）
  useEffect(() => {
    if (!imageUri) setNat(null);
  }, [imageUri]);

  const aspect = nat ? nat.h / nat.w : 0.72;
  const canvas = useMemo(() => fitSize(maxWidth, maxHeight, aspect), [maxWidth, maxHeight, aspect]);

  const showImage = imageUri != null && !busy;
  return (
    <View style={[styles.wrap, { width: canvas.width }]}>
      <View style={[styles.canvas, { width: canvas.width, height: canvas.height }]}>
        {showImage ? (
          <>
            <Pressable onPress={onPressImage} style={{ width: canvas.width, height: canvas.height }}>
              <Image
                source={{ uri: imageUri }}
                style={{ width: canvas.width, height: canvas.height }}
                resizeMode="cover"
                onLoad={(e) => {
                  const w = e.nativeEvent.source?.width;
                  const h = e.nativeEvent.source?.height;
                  if (w && h) {
                    setNat({ w, h });
                    onNaturalSize?.(w, h);
                  }
                }}
              />
            </Pressable>
            {boxes.map((b) => (
              <EditableBox
                key={b.id}
                box={b}
                canvasW={canvas.width}
                canvasH={canvas.height}
                selected={b.id === selectedId}
                editable={editable}
                onSelect={onSelect}
                onChange={onChangeBox}
              />
            ))}
          </>
        ) : null}
        {!showImage || busy ? (
          <View style={styles.mask}>
            <ActivityIndicator color="#fff" />
            {busyText ? (
              <AppText variant="caption" color="#fff" style={{ marginTop: spacing.sm, textAlign: "center" }}>
                {busyText}
              </AppText>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "center", marginBottom: spacing.md },
  canvas: {
    backgroundColor: "#111827",
    borderRadius: radius.md,
    overflow: "hidden",
  },
  mask: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: colors.mask,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
  },
  box: { position: "absolute", borderWidth: 2, borderRadius: 4 },
  boxLabel: {
    position: "absolute",
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 4,
    maxWidth: 150,
  },
  handle: {
    position: "absolute",
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    borderWidth: 3,
    borderColor: "#fff",
  },
});
