/**
 * 层级计算 levelsof
 *
 * 中心节点 = 第 0 层，它的子节点 = 第 1 层，以此类推。
 *
 * 用来做「显示层级」过滤：depthLevel=2 表示只看第 1 层。
 *
 * ★ 原版级别的踩坑（data.js:222 + canvas.js:39）：
 *   「levelsOf 曾把层号截到 3，让『显示层级＝看到第 3 层』在脑图上是"一层都不过滤"、跟大纲对不上」
 *   这里不截断，层号真实反映深度。
 *
 * ★ 不可达 / 成环节点：
 *   从中心卡出发走不到的节点（孤立卡、成环卡）统一给一个很大的层号（999），
 *   这样它们只会在「显示全部」时出现，不会被层级过滤误放行。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";

/** 走不到的节点使用的层号 */
export const UNREACHABLE_LEVEL = 999;

/**
 * 计算每个节点的层级
 *
 * BFS 遍历，用游标（cursor）而不是 shift()，大图下性能更好。
 */
export function levelsOf(map: MapDoc): Map<string, number> {
  const adj = buildAdjacency(map);
  const levels = new Map<string, number>();

  // 找根节点：优先 raw 标记，其次没有父节点的第一个
  const rootId = findRootId(map, adj.hasParent, adj.byId);

  if (rootId == null) {
    // 空图或没有节点：返回空
    return levels;
  }

  // BFS
  levels.set(rootId, 0);
  const queue: string[] = [rootId];
  let cursor = 0;

  while (cursor < queue.length) {
    const cur = queue[cursor++]!;
    const curLevel = levels.get(cur) ?? 0;
    for (const kid of adj.children.get(cur) ?? []) {
      // 已访问过的不重复（防环）
      if (levels.has(kid)) continue;
      levels.set(kid, curLevel + 1);
      queue.push(kid);
    }
  }

  // 走不到的节点
  for (const n of map.nodes) {
    if (!levels.has(n.id)) levels.set(n.id, UNREACHABLE_LEVEL);
  }

  return levels;
}

/**
 * 找中心节点
 *
 * 优先级：
 *  1. 带 raw 标记的节点
 *  2. 没有任何父节点的节点
 *  3. 第一个节点
 */
export function findRootId(
  map: MapDoc,
  hasParent: Set<string>,
  byId: Map<string, Node>,
): string | null {
  // 1. raw 标记
  for (const n of map.nodes) {
    if (n.raw) return n.id;
  }
  // 2. 无父节点
  for (const n of map.nodes) {
    if (!hasParent.has(n.id)) return n.id;
  }
  // 3. 第一个
  const first = map.nodes[0];
  return first ? first.id : null;
}

/**
 * 便捷版：直接传 map 拿 rootId
 */
export function rootIdOf(map: MapDoc): string | null {
  const adj = buildAdjacency(map);
  return findRootId(map, adj.hasParent, adj.byId);
}

/**
 * 按层级过滤节点
 *
 * @param maxLevel  最大显示层号（含）。0 = 只看中心卡
 */
export function filterByLevel(
  map: MapDoc,
  maxLevel: number,
): MapDoc {
  if (maxLevel < 0) return map;
  const levels = levelsOf(map);
  const keep = new Set<string>();
  for (const [id, lv] of levels) {
    if (lv <= maxLevel) keep.add(id);
  }
  return {
    nodes: map.nodes.filter((n) => keep.has(n.id)),
    links: map.links.filter((L) => keep.has(L.from) && keep.has(L.to)),
  };
}
