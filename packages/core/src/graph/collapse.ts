/**
 * 折叠 —— 把「收起的折叠点」的整支后代藏出视图
 *
 * 这段逻辑在原版里出过两个 bug，都记在代码注释里了，本实现保留这些约束：
 *
 * bug 1（嵌套折叠点漏标）：
 *   如果子折叠点排在祖先折叠点**前面**遍历到，用「只标记为已走过」的 seen 判断
 *   会让它自己被跳过 → 它留在画布上成了 [+0] 鬼卡（点它反而整张消失）。
 *   修复：**标隐藏**和**记已走过**必须分开判。
 *
 * bug 2（成环）：
 *   自由连线可能连成圈，DFS 要防环，且不能把折叠点自己藏掉（点谁收谁，它得留着）。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency, type Adjacency } from "./adjacency.ts";

/**
 * 从全量画布数据计算「被折叠藏起来」的节点集合
 *
 * @param map  原始画布（不是过滤后的视图！）
 * @returns    id -> true 的集合；没有任何折叠点收起时返回空集合
 */
export function hiddenByCollapse(map: MapDoc): Set<string> {
  const hide = new Set<string>();

  // 没有任何一个「可折叠 + 已收起」的节点 → 直接返回，避免无用功
  const collapsed = map.nodes.filter((n) => n.foldable && isCollapsed(n));
  if (collapsed.length === 0) return hide;

  const adj = buildAdjacency(map);

  // ★ 关键：seen 的语义是「这个节点的子孙已经处理过」，
  //   与「它要被隐藏」是两件事，必须单独判。否则嵌套折叠点会漏标。
  const walked = new Set<string>();

  for (const n of collapsed) {
    if (walked.has(n.id)) continue;
    walked.add(n.id);

    // DFS 收集这一支的全部后代（防环）
    const stack = [n.id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const kid of adj.children.get(cur) ?? []) {
        // 不藏折叠点自己（k !== n.id 防成环绕回自己）
        if (kid !== n.id) hide.add(kid);
        if (!walked.has(kid)) {
          walked.add(kid);
          stack.push(kid);
        }
      }
    }
  }

  return hide;
}

/**
 * 判断节点是否处于收起状态
 *
 * ★ 2.0 的变化：折叠状态存在**视图态**（ViewState.collapsed），不再写进内容数据。
 *   所以这里从 node 上读 isCollapsed（兼容旧数据）或由调用方传入视图态。
 */
function isCollapsed(n: { isCollapsed?: boolean }): boolean {
  return n.isCollapsed === true;
}

/**
 * 把视图态的折叠合并进节点，喂给 hiddenByCollapse / countRevealable / 排版
 *
 * 视图态里没记的节点，仍按旧数据上的 isCollapsed 走（和画布渲染时的判定一致）。
 */
export function withCollapsedView(
  map: MapDoc,
  collapsed: Record<string, boolean>,
): MapDoc {
  return {
    nodes: map.nodes.map((n) => {
      const forced = collapsed[n.id];
      if (forced === undefined) return n;
      return { ...n, foldable: 1, isCollapsed: forced };
    }),
    links: map.links,
  };
}

/**
 * 这张卡此刻算不算收起
 *
 * 视图态优先；视图态没记到的才回落节点上的旧字段（2.0 之前折叠存在内容库里）。
 * 画布画按钮和菜单判「能不能展开」都走这里，两处口径必须一样。
 */
export function isFoldedIn(node: Node, collapsed: Record<string, boolean>): boolean {
  return collapsed[node.id] ?? node.isCollapsed === true;
}

/**
 * 计算「展开某个折叠点能露出多少张卡」
 *
 * 用于 [–] 折叠后显示 [+N] 的数字。
 * 算法：先算「其它折叠点」藏掉了谁，再从该节点 DFS，只数那些没被别的折叠点藏掉的。
 */
export function countRevealable(map: MapDoc, nodeId: string): number {
  return revealCountFor(map, buildAdjacency(map), nodeId);
}

/**
 * 一次算出所有「收起中」折叠点的 [+N]
 *
 * 常见情况是一棵单父森林：先从上往下数「头顶有几个折叠点」（cover），
 * 再从下往上数「后代里 cover 恰好是 1 的有几个」——展开 x 能露出的正是这一批，
 * 一遍 O(N) 算完整张图，不再逐张折叠卡重扫全图（旧实现是 O(折叠数 × N)）。
 *
 * 多父 / 成环时子树会被多个父节点共用，cover 这套推导不成立，
 * 退回逐点计算，口径与 countRevealable 完全一致（只有罕见结构才走）。
 */
export function revealCounts(map: MapDoc): Map<string, number> {
  const out = new Map<string, number>();
  const folded: string[] = [];
  for (const n of map.nodes) {
    if (n.foldable && isCollapsed(n)) folded.push(n.id);
  }
  if (folded.length === 0) return out;

  const adj = buildAdjacency(map);
  const fast = forestRevealCounts(map, adj, folded);
  if (fast) return fast;

  for (const id of folded) out.set(id, revealCountFor(map, adj, id));
  return out;
}

/**
 * 单父森林的 O(N) 算法；结构不是森林（多父 / 成环 / 有走不到的节点）时返回 null
 *
 * cover(u) = u 的祖先里有几个折叠点。折叠卡 x 的孩子及更深节点只要 cover 还是 1，
 * 就只被 x 自己藏着；再多一个折叠点（cover ≥ 2）就会被别人藏住。
 */
function forestRevealCounts(
  map: MapDoc,
  adj: Adjacency,
  foldedIds: string[],
): Map<string, number> | null {
  for (const ps of adj.parents.values()) {
    if (ps.length > 1) return null;
  }

  const folded = new Set(foldedIds);
  const cover = new Map<string, number>();
  const order: string[] = [];
  const stack: string[] = [];
  for (const n of map.nodes) {
    if (adj.hasParent.has(n.id)) continue;
    cover.set(n.id, 0);
    stack.push(n.id);
  }
  while (stack.length > 0) {
    const cur = stack.pop()!;
    order.push(cur);
    const next = cover.get(cur)! + (folded.has(cur) ? 1 : 0);
    for (const kid of adj.children.get(cur) ?? []) {
      // 已经走过还再走到 = 环或多父，这套推导不成立
      if (cover.has(kid)) return null;
      cover.set(kid, next);
      stack.push(kid);
    }
  }
  // 有父节点但走不到：纯环那一堆，同样交给兜底
  if (order.length !== map.nodes.length) return null;

  // 从下往上：below(u) = u 的后代里 cover 恰好为 1 的个数（不含 u 自己）
  const below = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!;
    let sum = 0;
    for (const kid of adj.children.get(id) ?? []) {
      sum += below.get(kid)!;
      if (cover.get(kid) === 1) sum += 1;
    }
    below.set(id, sum);
  }

  const out = new Map<string, number>();
  for (const id of foldedIds) out.set(id, below.get(id) ?? 0);
  return out;
}

function revealCountFor(map: MapDoc, adj: Adjacency, nodeId: string): number {
  // 其它折叠点藏掉的全部节点
  const otherHidden = new Set<string>();
  for (const n of map.nodes) {
    if (!(n.foldable && isCollapsed(n))) continue;
    if (n.id === nodeId) continue;
    const stack = [n.id];
    const seen = new Set<string>([n.id]);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const kid of adj.children.get(cur) ?? []) {
        if (kid === n.id) continue;
        otherHidden.add(kid);
        if (!seen.has(kid)) {
          seen.add(kid);
          stack.push(kid);
        }
      }
    }
  }

  // 从该节点往下数，跳过被别的折叠点藏掉的
  const count = new Set<string>();
  const stack = [nodeId];
  const seen = new Set<string>([nodeId]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const kid of adj.children.get(cur) ?? []) {
      // 环会绕回起点：展开的是自己，不把自己算进 [+N]
      if (kid === nodeId || otherHidden.has(kid)) continue;
      count.add(kid);
      if (!seen.has(kid)) {
        seen.add(kid);
        stack.push(kid);
      }
    }
  }
  return count.size;
}
