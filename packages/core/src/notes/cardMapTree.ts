/**
 * 每卡助记小导图：纯函数树建模、布局与轻量节点编辑（无 DOM 依赖，方便单测）
 */
import type { MapDoc } from "../model/db.ts";

export interface CardMapBox {
  id: string;
  text: string;
  depth: number;
  kind: "root" | "hook" | "leaf";
  x: number;
  y: number;
  w: number;
  h: number;
  hasChildren: boolean;
  childCount: number;
  collapsed: boolean;
  /** 当前处于「遮住助记」状态且尚未被单点揭开 */
  masked: boolean;
}

export interface CardMapEdge {
  from: string;
  to: string;
  path: string;
}

export interface CardMapLayout {
  boxes: CardMapBox[];
  edges: CardMapEdge[];
  width: number;
  height: number;
}

export function cloneCardMap(map: MapDoc): MapDoc {
  return {
    nodes: map.nodes.map((n) => ({ ...n })),
    links: map.links.map((l) => ({ ...l })),
  };
}

export function createEmptyCardMap(rootText: string): MapDoc {
  return {
    nodes: [{ id: "root", text: rootText.trim() || "本题骨架", x: 0, y: 0, raw: 1 }],
    links: [],
  };
}

export function parentIdOf(map: MapDoc, childId: string): string | null {
  const ids = new Set(map.nodes.map((n) => n.id));
  for (const l of map.links) {
    if (l.kind !== "relation" && l.to === childId && l.from !== childId && ids.has(l.from)) return l.from;
  }
  return null;
}

export function childIdsOf(map: MapDoc, parentId: string): string[] {
  const ids = new Set(map.nodes.map((n) => n.id));
  const out: string[] = [];
  const seen = new Set<string>([parentId]);
  for (const l of map.links) {
    if (l.kind !== "relation" && l.from === parentId && ids.has(l.to) && !seen.has(l.to)) {
      seen.add(l.to);
      out.push(l.to);
    }
  }
  return out;
}

function newNodeId(map: MapDoc): string {
  let i = 1;
  const ids = new Set(map.nodes.map((n) => n.id));
  while (ids.has(`m${i}`)) i++;
  return `m${i}`;
}

/** 改文字（不碰布局字段，存纯结构即可） */
export function renameCardMapNode(map: MapDoc, nodeId: string, text: string): void {
  const n = map.nodes.find((item) => item.id === nodeId);
  if (n) n.text = text;
}

/** 在 parentId 下加一个小枝；maxId 重名保护由内部生成保证 */
export function addCardMapChild(map: MapDoc, parentId: string, text: string): string | null {
  if (!map.nodes.some((n) => n.id === parentId)) return null;
  const id = newNodeId(map);
  map.nodes.push({ id, text: text.trim() || "新小枝", x: 0, y: 0 });
  map.links.push({ from: parentId, to: id });
  return id;
}

/** 删除节点及其所有后代；不允许删根节点 */
export function removeCardMapSubtree(map: MapDoc, nodeId: string): boolean {
  const parent = parentIdOf(map, nodeId);
  if (parent === null) return false; // 根节点或不存在
  const childrenByParent = new Map<string, string[]>();
  for (const l of map.links) {
    if (l.kind === "relation" || l.from === l.to) continue;
    const list = childrenByParent.get(l.from);
    if (list) list.push(l.to);
    else childrenByParent.set(l.from, [l.to]);
  }
  const toRemove = new Set<string>([nodeId]);
  const stack = [nodeId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    const kids = childrenByParent.get(cur);
    if (!kids) continue;
    for (const k of kids) {
      if (toRemove.has(k)) continue;
      toRemove.add(k);
      stack.push(k);
    }
  }
  map.nodes = map.nodes.filter((n) => !toRemove.has(n.id));
  map.links = map.links.filter((l) => !toRemove.has(l.from) && !toRemove.has(l.to));
  return true;
}

/** 估算文本像素宽（CJK 记 13.5，西文记 7.5，留 26px 内边距） */
function estimateTextWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 255 ? 15.5 : 8.5;
  return Math.min(300, Math.max(112, w + 44));
}

export interface LayoutOptions {
  collapsedIds?: ReadonlySet<string>;
  maskedMnemonic?: boolean;
  revealedIds?: ReadonlySet<string>;
}

export function layoutCardMap(map: MapDoc, opts: LayoutOptions = {}): CardMapLayout {
  const nodeById = new Map(map.nodes.map((n) => [n.id, n]));
  if (map.nodes.length === 0) return { boxes: [], edges: [], width: 0, height: 0 };

  // 选主根：优先 raw===1 的节点，其次没有父线的第一个节点，最后第一个节点
  const hasParent = new Set<string>();
  for (const l of map.links) {
    if (l.kind !== "relation" && nodeById.has(l.from) && nodeById.has(l.to) && l.from !== l.to) {
      hasParent.add(l.to);
    }
  }
  const rootNode =
    map.nodes.find((n) => n.raw === 1) ??
    map.nodes.find((n) => !hasParent.has(n.id)) ??
    map.nodes[0]!;

  // 邻接表只建一次：旧实现每个节点都重建一次 id Set 并全扫 links，节点一多就是 O(N·E)
  const childrenByParent = new Map<string, string[]>();
  const seenChild = new Map<string, Set<string>>();
  for (const l of map.links) {
    if (l.kind === "relation" || l.from === l.to) continue;
    if (!nodeById.has(l.from) || !nodeById.has(l.to)) continue;
    let seen = seenChild.get(l.from);
    if (!seen) {
      seen = new Set<string>();
      seenChild.set(l.from, seen);
    }
    if (seen.has(l.to)) continue;
    seen.add(l.to);
    const list = childrenByParent.get(l.from);
    if (list) list.push(l.to);
    else childrenByParent.set(l.from, [l.to]);
  }
  const childIdsIndexed = (parentId: string): string[] => childrenByParent.get(parentId) ?? [];

  const collapsedIds = opts.collapsedIds;
  const revealedIds = opts.revealedIds;
  const boxes: CardMapBox[] = [];
  const edges: CardMapEdge[] = [];

  interface TempBox extends CardMapBox {
    subHeight: number;
    childrenBoxes: TempBox[];
  }

  const GAP_X = 52;
  const GAP_Y = 14;
  const PAD = 24;

  const build = (id: string, depth: number, visited: Set<string>): TempBox | null => {
    if (visited.has(id)) return null;
    const node = nodeById.get(id);
    if (!node) return null;
    visited.add(id);
    const allKids = childIdsIndexed(id);
    const collapsed = Boolean(collapsedIds && collapsedIds.has(id) && allKids.length > 0);
    const kids: TempBox[] = [];
    if (!collapsed) {
      for (const cid of allKids) {
        const child = build(cid, depth + 1, visited);
        if (child) kids.push(child);
      }
    }
    // 不删 visited：同一节点被多条线指到（菱形/环）时只挂到最先遍历到的父节点下，
    // 否则会生成重复 id 的框和重复的边。

    const kind: "root" | "hook" | "leaf" = depth === 0 ? "root" : depth === 1 ? "hook" : "leaf";
    const w = estimateTextWidth(node.text);
    const h = kind === "root" ? 50 : kind === "hook" ? 42 : 38;
    const ownChildrenSpan =
      kids.length > 0
        ? kids.reduce((sum, k) => sum + k.subHeight, 0) + GAP_Y * (kids.length - 1)
        : 0;
    const subHeight = Math.max(h, ownChildrenSpan);
    const masked =
      Boolean(opts.maskedMnemonic && depth >= 1 && !(revealedIds && revealedIds.has(id)));
    return {
      id: node.id,
      text: node.text,
      depth,
      kind,
      x: 0,
      y: 0,
      w,
      h,
      hasChildren: allKids.length > 0,
      childCount: allKids.length,
      collapsed,
      masked,
      subHeight,
      childrenBoxes: kids,
    };
  };

  const rootTemp = build(rootNode.id, 0, new Set<string>());
  if (!rootTemp) return { boxes: [], edges: [], width: 0, height: 0 };

  const place = (tb: TempBox, left: number, top: number, parentBox?: CardMapBox): void => {
    tb.x = left;
    tb.y = top + (tb.subHeight - tb.h) / 2;
    const box: CardMapBox = {
      id: tb.id,
      text: tb.text,
      depth: tb.depth,
      kind: tb.kind,
      x: tb.x,
      y: tb.y,
      w: tb.w,
      h: tb.h,
      hasChildren: tb.hasChildren,
      childCount: tb.childCount,
      collapsed: tb.collapsed,
      masked: tb.masked,
    };
    boxes.push(box);
    if (parentBox) {
      const x1 = parentBox.x + parentBox.w;
      const y1 = parentBox.y + parentBox.h / 2;
      const x2 = box.x;
      const y2 = box.y + box.h / 2;
      const dx = Math.max(20, (x2 - x1) / 2);
      edges.push({
        from: parentBox.id,
        to: box.id,
        path: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      });
    }
    let cy = top;
    for (const kid of tb.childrenBoxes) {
      place(kid, left + tb.w + GAP_X, cy, box);
      cy += kid.subHeight + GAP_Y;
    }
  };

  place(rootTemp, PAD, PAD);
  let maxX = 0;
  let maxY = 0;
  for (const b of boxes) {
    if (b.x + b.w > maxX) maxX = b.x + b.w;
    if (b.y + b.h > maxY) maxY = b.y + b.h;
  }
  return { boxes, edges, width: maxX + PAD, height: maxY + PAD };
}
