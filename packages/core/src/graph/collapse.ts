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
import { findRootId } from "./levels.ts";

/** 视图态折叠覆盖：Record 按 id 存布尔；Set 是「这些 id 强制收起」 */
export type CollapseView = Record<string, boolean> | Set<string>;

function forcedFold(collapsed: CollapseView | undefined, id: string): boolean | undefined {
  if (!collapsed) return undefined;
  if (collapsed instanceof Set) return collapsed.has(id) ? true : undefined;
  // 只认自有属性：node id 恰好是 constructor / toString 这类时，原型链上的函数会被当成「收起」
  return Object.prototype.hasOwnProperty.call(collapsed, id) ? collapsed[id] : undefined;
}

/**
 * 这张卡此刻算不算收起（折叠语义的唯一入口）
 *
 * 视图态有明确值时以视图态为准（false 也要能盖掉旧数据里的 isCollapsed）；
 * 视图态没记到才回落节点上的旧字段（2.0 之前折叠存在内容库里）。
 * 不要求 node.foldable：画布上只要节点有子节点就能折叠，折叠判定不该看这个兼容标记。
 */
export function isFoldedIn(node: Node, collapsed?: CollapseView): boolean {
  return forcedFold(collapsed, node.id) ?? node.isCollapsed === true;
}

/** 整张图当前所有收起中的节点 id —— 隐藏、[+N]、排版、按钮全都走这一份 */
export function foldedIds(map: MapDoc, collapsed?: CollapseView): Set<string> {
  const out = new Set<string>();
  for (const n of map.nodes) if (isFoldedIn(n, collapsed)) out.add(n.id);
  return out;
}

/**
 * 从全量画布数据计算「被折叠藏起来」的节点集合
 *
 * @param map  原始画布（不是过滤后的视图！）
 * @returns    id -> true 的集合；没有任何折叠点收起时返回空集合
 */
export interface CollapseSummary {
  /** 被收起节点藏住的节点集合（不含折叠点自己） */
  hidden: Set<string>;
  /** 每个收起中折叠点对应的 [+N]（展开它能露出几张） */
  revealCounts: Map<string, number>;
}

/**
 * 一趟算完「折叠隐藏集合 + 各折叠点 [+N]」：共用同一份 folded、邻接表与折叠树。
 * CanvasView 每趟重绘两个都要读，分开调 hiddenByCollapse + revealCounts 会建 2 次邻接表、2 次折叠树。
 * 可选传入预先建好的 `adj`（节点 id 集合与 links 相同即可）时不再重复建邻接表。
 */
export function summarizeCollapse(
  map: MapDoc,
  collapsed?: CollapseView,
  adj?: Adjacency,
): CollapseSummary {
  const hidden = new Set<string>();
  const counts = new Map<string, number>();

  const folded = foldedIds(map, collapsed);
  if (folded.size === 0) return { hidden, revealCounts: counts };

  const a = adj ?? buildAdjacency(map);
  const tree = foldTree(map, a);

  // 从上往下传「祖先里有没有收着的」：自己收着只影响它下面那一片，不影响自己（折叠点自己绝不能被藏掉）
  const foldedAbove = new Map<string, boolean>();
  for (const [id, parentId] of tree) {
    const parentFolded = parentId != null ? foldedAbove.get(parentId) === true : false;
    foldedAbove.set(id, parentFolded || folded.has(id));
    if (parentFolded) hidden.add(id);
  }

  const cover = coverCounts(tree, folded);
  const below = new Map<string, number>();
  const order = [...tree.keys()];
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i]!;
    let sum = 0;
    for (const kid of a.children.get(id) ?? []) {
      // 只算折叠树上的孩子：跨枝连线、环上的绕回边不算后代
      if (tree.get(kid) !== id) continue;
      sum += below.get(kid) ?? 0;
      if (cover.get(kid) === 1) sum += 1;
    }
    below.set(id, sum);
  }
  for (const id of folded) counts.set(id, below.get(id) ?? 0);

  return { hidden, revealCounts: counts };
}

export function hiddenByCollapse(map: MapDoc, collapsed?: CollapseView): Set<string> {
  return summarizeCollapse(map, collapsed).hidden;
}

/**
 * 折叠用的那棵树（跟层级显示走同一棵）
 *
 * 从中心卡 BFS 出去建树；中心卡走不到的分支各起一棵树；纯环那一堆随便挑一张起头，
 * 一张都不漏。
 *
 * ★ 为什么用树而不是「从哪能走到哪」：
 *   自由连线可能连成圈，A↔B 互相能走到。按「能走到」算，收 A 会把 B 收掉、
 *   收 B 又会把 A 收掉，藏谁取决于折叠点的遍历顺序 —— 同一张图两次打开，
 *   藏起来的卡不一样（折叠点自己被藏掉，点它整块消失）。
 *   按树算就稳了：树里 A 是 B 的爹 → 收 A 藏 B；B 是 A 的孙子 → 收 B 藏不到 A
 *   （点谁收谁，它得留着）。
 *
 * 返回的 Map 的插入顺序 = 父在子前（往下算的时候可以直接顺序遍历）。
 */
function foldTree(map: MapDoc, adj: Adjacency): Map<string, string | null> {
  const parent = new Map<string, string | null>();
  const visit = (start: string): void => {
    if (parent.has(start)) return;
    parent.set(start, null);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i]!;
      for (const kid of adj.children.get(cur) ?? []) {
        if (parent.has(kid)) continue;
        parent.set(kid, cur);
        queue.push(kid);
      }
    }
  };
  const root = findRootId(map, adj);
  if (root != null) visit(root);
  // 走不到中心的分支：各自从「没有爹」那张卡起一棵树
  for (const n of map.nodes) {
    if (!adj.hasParent.has(n.id)) visit(n.id);
  }
  // 纯环（谁都有爹）：随便挑一张起头，别漏掉
  for (const n of map.nodes) visit(n.id);
  return parent;
}

/**
 * 每个节点的祖先里有几个折叠点（不含它自己）
 *
 * cover(u) = 1 表示它只被最近的那个折叠点藏着 —— 展开那一张就能露出来。
 */
function coverCounts(tree: Map<string, string | null>, folded: Set<string>): Map<string, number> {
  const cover = new Map<string, number>();
  for (const [id, parentId] of tree) {
    const base = parentId != null ? cover.get(parentId) ?? 0 : 0;
    cover.set(id, base + (parentId != null && folded.has(parentId) ? 1 : 0));
  }
  return cover;
}

/**
 * 把视图态的折叠合并进节点，喂给 hiddenByCollapse / countRevealable / 排版
 *
 * 只覆盖 isCollapsed，不去写 foldable —— 折叠判定统一看 isFoldedIn，与 foldable 无关。
 */
export function withCollapsedView(
  map: MapDoc,
  collapsed: CollapseView,
): MapDoc {
  return {
    nodes: map.nodes.map((n) => {
      const forced = forcedFold(collapsed, n.id);
      if (forced === undefined) return n;
      return { ...n, isCollapsed: forced };
    }),
    links: map.links,
  };
}

/**
 * 计算「展开某个折叠点能露出多少张卡」
 *
 * 用于 [–] 折叠后显示 [+N] 的数字。
 * 口径跟 hiddenByCollapse 完全一致（同一棵折叠树）：
 *   cover(u) = u 的祖先里有几个折叠点（不含 u 自己）。
 *   展开 nodeId 能露出的 = nodeId 后代里「只被 nodeId 自己藏着」的那批
 *   （nodeId 收起时 cover 恰好是 1；nodeId 没收起时是 0）。
 */
export function countRevealable(map: MapDoc, nodeId: string, collapsed?: CollapseView): number {
  const folded = foldedIds(map, collapsed);
  const adj = buildAdjacency(map);
  const tree = foldTree(map, adj);
  const cover = coverCounts(tree, folded);
  const target = folded.has(nodeId) ? 1 : 0;

  let count = 0;
  const stack = [nodeId];
  const seen = new Set<string>([nodeId]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const kid of adj.children.get(cur) ?? []) {
      // 只走折叠树上的边：跨枝连线、环上的绕回边都不算后代
      if (tree.get(kid) !== cur) continue;
      if (seen.has(kid)) continue;
      seen.add(kid);
      if ((cover.get(kid) ?? 0) === target) count++;
      stack.push(kid);
    }
  }
  return count;
}

/**
 * 一次算出所有「收起中」折叠点的 [+N]
 *
 * 跟 hiddenByCollapse 走同一棵折叠树，所以 [+N] 跟真正藏起来的卡永远对得上。
 * 先从上往下数「头顶有几个折叠点」（cover），再从下往上数「后代里 cover 恰好是 1 的有几个」
 * ——展开 x 能露出的正是这一批。一遍 O(N) 算完整张图，
 * 不再逐张折叠卡重扫全图（旧实现是 O(折叠数 × N)）。
 */
export function revealCounts(map: MapDoc, collapsed?: CollapseView): Map<string, number> {
  return summarizeCollapse(map, collapsed).revealCounts;
}
