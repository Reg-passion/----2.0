/**
 * 导图遮字
 *
 * 复习模式下把导图上的节点文字遮住，逼用户回忆结构。
 * 这是「导图是记忆线索」这个定位的核心交互。
 *
 * ★ 与原版的差异：
 *   原版的遮字（遮字抽背）很复杂：有 quizOn / masked / maskByFile / maskKey 一堆状态，
 *   还要按图（subj|cur|curFile）分别记录进度。
 *   2.0 的用户明确说「不要进度记录」，所以这里只保留最核心的：
 *     - 哪些节点被揭示
 *     - 一键全遮 / 全显
 *   不持久化（每次进复习模式都是全新的开始）。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "../graph/adjacency.ts";
import { findAllDescendants } from "../graph/descendants.ts";

/** 遮字状态 */
export interface MaskState {
  /** 已揭示的节点 id */
  revealed: Set<string>;
  /** 是否全部遮住（总开关） */
  active: boolean;
}

export function createMaskState(): MaskState {
  return { revealed: new Set(), active: false };
}

/** 打开遮字：清空揭示记录 */
export function activateMask(state: MaskState): void {
  state.active = true;
  state.revealed.clear();
}

/** 关闭遮字：全部显示 */
export function deactivateMask(state: MaskState): void {
  state.active = false;
  state.revealed.clear();
}

/** 揭示单个节点 */
export function revealNode(state: MaskState, nodeId: string): void {
  state.revealed.add(nodeId);
}

/** 隐藏单个节点（重新遮住） */
export function hideNode(state: MaskState, nodeId: string): void {
  state.revealed.delete(nodeId);
}

/** 切换单个节点 */
export function toggleNode(state: MaskState, nodeId: string): void {
  if (state.revealed.has(nodeId)) state.revealed.delete(nodeId);
  else state.revealed.add(nodeId);
}

/**
 * 揭示某个节点的整支（含自己）
 *
 * 用于「长按揭示整支」——用户想不起某一支的时候，一次看全。
 */
export function revealBranch(state: MaskState, map: MapDoc, nodeId: string): void {
  state.revealed.add(nodeId);
  for (const id of findAllDescendants(map, nodeId)) {
    state.revealed.add(id);
  }
}

/** 全部揭示 */
export function revealAll(state: MaskState, map: MapDoc): void {
  for (const n of map.nodes) state.revealed.add(n.id);
}

/** 全部遮住 */
export function hideAll(state: MaskState): void {
  state.revealed.clear();
}

/**
 * 判断某个节点现在是否可见（未被遮）
 *
 * 规则：
 *   - 遮字没开启 → 永远可见
 *   - 中心卡（raw）→ 永远可见（原版规则：中心主题永远露着，它是「题干」）
 *   - 其它 → 看 revealed 集合
 */
export function isNodeVisible(state: MaskState, node: Node): boolean {
  if (!state.active) return true;
  if (node.raw) return true; // 中心卡永远露着
  return state.revealed.has(node.id);
}

/**
 * 计算每个节点的显示状态
 *
 * 返回 Map<nodeId, 'visible' | 'masked'>，供渲染层使用。
 */
export function computeMaskMap(state: MaskState, map: MapDoc, centerId: string | null): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const n of map.nodes) {
    if (!state.active) {
      out.set(n.id, true);
      continue;
    }
    // 中心卡永远可见
    if (n.id === centerId || n.raw) {
      out.set(n.id, true);
      continue;
    }
    out.set(n.id, state.revealed.has(n.id));
  }
  return out;
}

/**
 * 统计遮字进度（多少个已揭示 / 总数）
 *
 * 用于界面上显示「已揭示 3 / 7」。
 * centerId 由调用方给：渲染那一趟已经算过一次，别再为了一张邻接表走第二遍。
 */
export function maskProgress(
  state: MaskState,
  map: MapDoc,
  centerId: string | null = findCenterId(map),
): { revealed: number; total: number } {
  let total = 0;
  let revealed = 0;

  for (const n of map.nodes) {
    // 中心卡不算在内
    if (n.id === centerId || n.raw) continue;
    total++;
    if (state.revealed.has(n.id)) revealed++;
  }

  return { revealed, total };
}

/** 找中心卡 id（raw 标记优先） */
export function findCenterId(map: MapDoc): string | null {
  const adj = buildAdjacency(map);
  for (const n of map.nodes) {
    if (n.raw) return n.id;
  }
  for (const n of map.nodes) {
    if (!adj.hasParent.has(n.id)) return n.id;
  }
  return map.nodes[0]?.id ?? null;
}
