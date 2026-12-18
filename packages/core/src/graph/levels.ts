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

import type { MapDoc } from "../model/db.ts";
import { buildAdjacency, type Adjacency } from "./adjacency.ts";

/** 走不到的节点使用的层号 */
export const UNREACHABLE_LEVEL = 999;

/**
 * 计算每个节点的层级
 *
 * BFS 遍历，用游标（cursor）而不是 shift()，大图下性能更好。
 *
 * 调用方手上已经有这张图的邻接表就传进来（第二参数），省一次重建
 * （渲染每一帧都会走这里，邻接表重建是全图扫描）。
 */
export function levelsOf(map: MapDoc, adj?: Adjacency): Map<string, number> {
  const a = adj ?? buildAdjacency(map);
  const levels = new Map<string, number>();

  // 找根节点：优先 raw 标记，其次没有父节点的节点
  const rootId = findRootId(map, a);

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
    for (const kid of a.children.get(cur) ?? []) {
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
 *  2. 没有任何父节点的节点里，子孙最多的那一棵（同样多取靠前的）
 *  3. 第一个节点（整张图都是环、没有无父节点时兜底）
 *
 * 第 2 条与整理排版共用：多棵独立树没有中心卡时，主图是最大的那棵，
 * 它留在原地、小树搬到下面，而不是拿数组里恰好靠前的小树当中心。
 */
export function findRootId(map: MapDoc, adj: Adjacency): string | null {
  // 1. raw 标记  2. 无父节点的那些 —— 两件事一趟扫完（大图上别扫两遍全图）
  const roots: string[] = [];
  for (const n of map.nodes) {
    if (n.raw) return n.id;
    if (!adj.hasParent.has(n.id)) roots.push(n.id);
  }
  // 整张图都是环（没有无父节点）：拿第一个节点兜底
  if (roots.length === 0) {
    const first = map.nodes[0];
    return first ? first.id : null;
  }
  if (roots.length === 1) return roots[0]!;
  // 2. 无父节点里挑子孙最多的那一棵
  //    子树大小按邻接表缓存：邻接表换了才重算（地图一改就换）
  const sizes = rootSubtreeSizes(adj);
  let best: string | null = null;
  let bestSize = -1;
  for (const id of roots) {
    const size = sizes.get(id) ?? reachableCount(adj, id);
    if (size > bestSize) {
      bestSize = size;
      best = id;
    }
  }
  if (best != null) return best;
  // 兜底：第一个
  const first = map.nodes[0];
  return first ? first.id : null;
}

/** 每个根节点的子树大小（按邻接表缓存） */
const subtreeSizeCache = new WeakMap<Adjacency, Map<string, number>>();

function rootSubtreeSizes(adj: Adjacency): Map<string, number> {
  const cached = subtreeSizeCache.get(adj);
  if (cached) return cached;
  const sizes = computeRootSubtreeSizes(adj);
  subtreeSizeCache.set(adj, sizes);
  return sizes;
}

/**
 * 一趟算完所有根的子树大小
 *
 * 原来是从每个根各跑一次 BFS（roots×N，大图上很贵）。
 * 森林里每个节点只属于一个根，多源遍历一趟就够；
 * 万一同一个节点被两个根认领（图里有环），就退回逐根 BFS，
 * 保证和原来的结果一模一样（宁可慢，也不能挑错中心卡）。
 */
function computeRootSubtreeSizes(adj: Adjacency): Map<string, number> {
  const roots: string[] = [];
  for (const id of adj.byId.keys()) {
    if (!adj.hasParent.has(id)) roots.push(id);
  }
  const sizes = new Map<string, number>();
  for (const id of roots) sizes.set(id, 0);

  const owner = new Map<string, string>();
  const stack: string[] = [];
  for (const id of roots) {
    owner.set(id, id);
    stack.push(id);
  }
  let ambiguous = false;
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const root = owner.get(cur)!;
    sizes.set(root, (sizes.get(root) ?? 0) + 1);
    for (const kid of adj.children.get(cur) ?? []) {
      const prev = owner.get(kid);
      if (prev !== undefined) {
        if (prev !== root) ambiguous = true;
        continue;
      }
      owner.set(kid, root);
      stack.push(kid);
    }
  }
  if (ambiguous) {
    for (const id of roots) sizes.set(id, reachableCount(adj, id));
  }
  return sizes;
}

/** 沿父子连线能走到的节点数（含自己，按 visited 去重，环安全） */
function reachableCount(adj: Adjacency, id: string): number {
  const seen = new Set<string>([id]);
  const queue = [id];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    for (const kid of adj.children.get(queue[cursor]!) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      queue.push(kid);
    }
  }
  return seen.size;
}

/**
 * 便捷版：直接传 map 拿 rootId
 */
export function rootIdOf(map: MapDoc): string | null {
  const adj = buildAdjacency(map);
  return findRootId(map, adj);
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
