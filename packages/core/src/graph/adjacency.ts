/**
 * 图算法 —— 邻接表构建
 *
 * 原版把「建邻接表」这段逻辑在 6 个函数里各写了一遍：
 *   findAllDescendants / hiddenByCollapse / levelsOf / quizDescendants
 *   / expandAutoLayout / tidyLayout
 * 这里统一成一件事：buildAdjacency()，所有人都用它的结果。
 */

import type { Link, MapDoc, Node, NodeId } from "../model/db.ts";

export interface Adjacency {
  /** 节点 id → 节点 */
  byId: Map<string, Node>;
  /** 父 id → 子 id 列表（保持连线顺序） */
  children: Map<string, string[]>;
  /** 子 id → 父 id 列表（自由连线可能一子多父） */
  parents: Map<string, string[]>;
  /** 有父节点的 id 集合 */
  hasParent: Set<string>;
  /** 所有有效连线（已去掉自环、悬空引用） */
  links: Link[];
}

/**
 * 建邻接表
 *
 * 过滤规则（与原版一致）：
 *  - 自环（from === to）忽略：自由连线可能连成圈，自环没有意义
 *  - 悬空引用忽略：from / to 指向不存在的节点
 *  - 关系线（kind === "relation"）忽略：它只表示语义关系，
 *    不能因为「A 关系到 B」就把 B 变成 A 的子节点（否则折叠 A 会藏掉 B、排版也会把 B 挪走）
 */
export function buildAdjacency(map: MapDoc): Adjacency {
  const byId = new Map<string, Node>();
  for (const n of map.nodes) byId.set(n.id, n);

  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  const hasParent = new Set<string>();
  const validLinks: Link[] = [];

  for (const L of map.links) {
    if (L.from === L.to) continue;
    if (!byId.has(L.from) || !byId.has(L.to)) continue;
    if (L.kind === "relation") continue;

    validLinks.push(L);

    const kids = children.get(L.from);
    if (kids) kids.push(L.to);
    else children.set(L.from, [L.to]);

    const ps = parents.get(L.to);
    if (ps) ps.push(L.from);
    else parents.set(L.to, [L.from]);

    hasParent.add(L.to);
  }

  return { byId, children, parents, hasParent, links: validLinks };
}

/** 取某节点的子节点 id（已按连线顺序） */
export function childrenOf(adj: Adjacency, id: string): string[] {
  return adj.children.get(id) ?? [];
}

/** 某个节点是不是叶子（没有子节点） */
export function isLeaf(adj: Adjacency, id: string): boolean {
  const kids = adj.children.get(id);
  return !kids || kids.length === 0;
}

/** 某个节点的父节点 id（多父时取第一个） */
export function parentOf(adj: Adjacency, id: string): string | undefined {
  const ps = adj.parents.get(id);
  return ps?.[0] as NodeId | undefined;
}

/**
 * 按画布 y 坐标排序子节点
 *
 * 导图的视觉阅读顺序是「从上到下」，所以子节点按 y 排。
 * 如果 y 相同（并列），保持连线顺序（Array.prototype.sort 在现代 JS 里是稳定排序）。
 *
 * ★ 原版 data.js:241 的注释：
 *   「每个父的子节点按画布 y 坐标排（＝导图视觉的上下阅读顺序），并列保持连线顺序」
 */
export function sortChildrenByY(adj: Adjacency): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [pid, kids] of adj.children) {
    const sorted = kids.slice().sort((a, b) => {
      const ya = adj.byId.get(a)?.y ?? 0;
      const yb = adj.byId.get(b)?.y ?? 0;
      return ya - yb;
    });
    out.set(pid, sorted);
  }
  return out;
}
