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
 * 渲染循环逐张卡调 countRevealable 的话，每张卡都重建一次邻接表 + 拷一遍节点
 * （#collapseInput 那份），几十张收起的卡就把一趟重绘变成 O(N²)。这里建一次表算完。
 */
export function revealCounts(map: MapDoc): Map<string, number> {
  const out = new Map<string, number>();
  let adj: Adjacency | null = null;
  for (const n of map.nodes) {
    if (!(n.foldable && isCollapsed(n))) continue;
    if (!adj) adj = buildAdjacency(map);
    out.set(n.id, revealCountFor(map, adj, n.id));
  }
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
      if (otherHidden.has(kid)) continue;
      count.add(kid);
      if (!seen.has(kid)) {
        seen.add(kid);
        stack.push(kid);
      }
    }
  }
  return count.size;
}
