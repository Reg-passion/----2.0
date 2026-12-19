/**
 * 连线几何 —— 贝塞尔曲线
 *
 * 移植自原版脑图台.html 的 linkD / linkEnds / edgePoint。
 * 数学公式没变，改成纯函数 + 显式输入输出（原版依赖 DOM 上的 pcOX/pcOY 全局量）。
 *
 * 连线样式：三次贝塞尔，控制点在水平中点。
 *   M p1
 *   C (mx, p1.y) (mx, p2.y) p2
 */

import type { Point } from "../../../core/src/model/db.ts";

/** 节点在画布上的矩形框（内容坐标） */
export interface NodeBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 求「从矩形中心射向目标点」的射线与矩形边的交点
 *
 * 用于让连线停在卡片边缘而不是中心——线不会穿过卡片文字。
 *
 * @param cx 卡片中心 x
 * @param cy 卡片中心 y
 * @param w  卡片宽
 * @param h  卡片高
 * @param tx 目标点 x
 * @param ty 目标点 y
 */
export function edgePoint(
  cx: number,
  cy: number,
  w: number,
  h: number,
  tx: number,
  ty: number,
): Point {
  const dx = tx - cx;
  const dy = ty - cy;

  // 目标就在中心：退回中心点（避免除零）
  if (dx === 0 && dy === 0) return { x: cx, y: cy };

  const hw = w / 2;
  const hh = h / 2;

  // 参数 s：沿射线走多远才碰到边框
  const sx = dx === 0 ? Infinity : hw / Math.abs(dx);
  const sy = dy === 0 ? Infinity : hh / Math.abs(dy);
  const s = Math.min(sx, sy);

  return { x: cx + dx * s, y: cy + dy * s };
}

/** 两个节点中心之间的两个端点（各自卡片的边缘） */
export function linkEnds(a: NodeBox, b: NodeBox): { p1: Point; p2: Point } {
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;

  return {
    p1: edgePoint(acx, acy, a.w, a.h, bcx, bcy),
    p2: edgePoint(bcx, bcy, b.w, b.h, acx, acy),
  };
}

/**
 * 生成 SVG path 的 d 属性
 *
 * ★ 与原版一样的控制点算法：mx = (p1.x + p2.x) / 2，形成水平出入的曲线。
 * 父子改成上下排列（纵向那一档）后按这个画法，线会先横着甩出去再绕回来，
 * 所以纵向占主导时把控制点换成上下出入。
 */
function linkControls(p1: Point, p2: Point): { c1: Point; c2: Point } {
  if (Math.abs(p2.y - p1.y) > Math.abs(p2.x - p1.x)) {
    const my = (p1.y + p2.y) / 2;
    return { c1: { x: p1.x, y: my }, c2: { x: p2.x, y: my } };
  }
  const mx = (p1.x + p2.x) / 2;
  return { c1: { x: mx, y: p1.y }, c2: { x: mx, y: p2.y } };
}

export function linkPathD(a: NodeBox, b: NodeBox): string {
  const { p1, p2 } = linkEnds(a, b);
  const head = `M${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  const tail = `${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  const { c1, c2 } = linkControls(p1, p2);
  return (
    head +
    ` C${c1.x.toFixed(1)} ${c1.y.toFixed(1)}` +
    ` ${c2.x.toFixed(1)} ${c2.y.toFixed(1)}` +
    ` ${tail}`
  );
}

/** 连线中点（标签挂这里） */
export function linkMid(a: NodeBox, b: NodeBox): Point {
  const { p1, p2 } = linkEnds(a, b);
  return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
}

/**
 * 曲线在中点处的走向（度）
 *
 * 用于让标签沿线的方向躺平。超过 ±90° 时翻转，避免字倒着写。
 */
// 只给测试用：生产连线走 linkPathD / linkMid
export function linkAngle(p1: Point, p2: Point): number {
  let deg = (Math.atan2(2 * (p2.y - p1.y), p2.x - p1.x) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg < -90) deg += 180;
  return deg;
}

/** 曲线中点处的切线方向（按实际控制点算，横排 / 竖排两条分支都对） */
function linkTangentAngle(a: NodeBox, b: NodeBox): number {
  const { p1, p2 } = linkEnds(a, b);
  const { c1, c2 } = linkControls(p1, p2);
  // B'(0.5) 方向 ∝ (c2-c1)+(p2-p1)
  const dx = c2.x - c1.x + (p2.x - p1.x);
  const dy = c2.y - c1.y + (p2.y - p1.y);
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg > 90) deg -= 180;
  else if (deg < -90) deg += 180;
  return deg;
}

/** 标签与线的间隙（像素） */
export const LABEL_GAP = 6;

/**
 * 计算标签的摆放位置
 *
 * 把标签整块垂直于线抬到线的上方（字多字少都分离）。
 * 返回标签中心点坐标 + 旋转角度。
 */
export function labelPlacement(
  a: NodeBox,
  b: NodeBox,
  labelHeight: number,
): { x: number; y: number; angle: number } {
  const m = linkMid(a, b);
  const angle = linkTangentAngle(a, b);
  const rad = (angle * Math.PI) / 180;

  // 线的法线，指向屏幕上方
  const nx = Math.sin(rad);
  const ny = -Math.cos(rad);

  const offset = LABEL_GAP + labelHeight / 2;

  return {
    x: m.x + nx * offset,
    y: m.y + ny * offset,
    angle,
  };
}

/**
 * 连线的 d：有一端拿不到盒子就返回空串（这根线不画）
 *
 * ★ 为什么单独拎一个函数出来：
 *   旧写法是「拿不到盒子就直接 return」，path 上留着上一帧的 d ——
 *   那条线会挂在已经不存在的卡片旁边，闪一帧才消失。
 *   这里把「缺盒子 → 空 d」写进返回值，调用方只能照着写，
 *   不会再出现「忘了清上一帧的 d」这种漏网。
 */
export function linkPathDOrEmpty(a: NodeBox | undefined, b: NodeBox | undefined): string {
  if (!a || !b) return "";
  return linkPathD(a, b);
}

