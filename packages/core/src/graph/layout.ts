/**
 * 导图排版 —— 纯计算，不碰 DOM
 *
 * 原来的「整理排版」只在手机端有，电脑端要手动一张张拖。
 * 这里提供两件事：
 *   tidyLayout          整图树形紧凑布局（按子树高度分列，不重叠）
 *   suggestChildPosition 新建子节点时自动找空位
 *
 * 拖拽仍然是自由的：排版只改坐标，不改连线与父子关系。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";

export interface NodePosition {
  x: number;
  y: number;
}

/** 卡片的实际尺寸（画布量到的），没有就退回按文字估 */
export interface NodeSize {
  w: number;
  h: number;
}

export type NodeSizes = Map<string, NodeSize> | Record<string, NodeSize>;

function sizeOf(node: Node, sizes?: NodeSizes): NodeSize {
  const real = sizes instanceof Map ? sizes.get(node.id) : sizes?.[node.id];
  return {
    w: real?.w || estimateNodeWidth(node),
    h: real?.h || estimateNodeHeight(node),
  };
}

export interface TidyOptions {
  originX?: number;
  originY?: number;
  /** 列间距（父卡右边到子卡左边） */
  columnGap?: number;
  /** 同层相邻子树的间距 */
  rowGap?: number;
  /** 多个根节点之间的间距 */
  rootGap?: number;
  /**
   * 当前收起的折叠点（视图态：Record 只有真折着才有键；Set 直接给一批 id）
   *
   * 收起的卡只按自己那一行的高度占位，它藏起来的那一支不再把兄弟顶开。
   */
  collapsed?: Record<string, boolean> | Set<string>;
  /**
   * 画布实测的卡片尺寸
   *
   * 按文字估高误差有十几像素，留白会忽大忽小；能实测就按实测排。
   * 折叠藏起来的卡不在 DOM 里，没有实测值，仍按估算。
   */
  sizes?: NodeSizes;
}

const DEFAULTS = {
  originX: 60,
  originY: 60,
  columnGap: 320,
  rowGap: 26,
  rootGap: 56,
};

/** 卡片估算最大宽度（与 CSS .mm-node max-width 一致） */
const NODE_MAX_W = 250;

/** 一行大约能放多少个中文字（14px 字号 + 两侧 padding） */
const CHARS_PER_LINE = 17;

/** 按字符宽度估算换行数：中文 1，英文/数字 0.55 */
function visualLength(text: string): number {
  let n = 0;
  for (const ch of text) {
    n += (ch.codePointAt(0) ?? 0) > 255 ? 1 : 0.55;
  }
  return n;
}

function linesOf(text: string, charsPerLine: number): number {
  if (!text) return 1;
  let lines = 0;
  for (const line of text.split("\n")) {
    lines += Math.max(1, Math.ceil(visualLength(line) / charsPerLine));
  }
  return lines;
}

/** 估算卡片高度（卡片正文 + 折叠的答案按钮） */
export function estimateNodeHeight(node: Pick<Node, "text" | "side">): number {
  let h = linesOf(node.text || "（空）", CHARS_PER_LINE) * 20 + 16;
  // 答案区默认折叠，排版只为「▸ 答案」按钮预留一行
  if (node.side?.trim()) h += 25;
  return Math.max(32, h);
}

/** 估算卡片宽度（只用于避让，不写进数据） */
export function estimateNodeWidth(node: Pick<Node, "text" | "side">): number {
  const text = node.text || "（空）";
  const side = node.side ?? "";
  const longest = Math.max(
    ...text.split("\n").map((l) => visualLength(l)),
    ...side.split("\n").map((l) => visualLength(l)),
  );
  return Math.min(NODE_MAX_W, Math.max(46, Math.round(longest * 14 + 24)));
}

function sortedByY(map: MapDoc, ids: string[]): string[] {
  const y = new Map(map.nodes.map((n) => [n.id, n.y] as const));
  const x = new Map(map.nodes.map((n) => [n.id, n.x] as const));
  return ids.slice().sort((a, b) => (y.get(a) ?? 0) - (y.get(b) ?? 0) || (x.get(a) ?? 0) - (x.get(b) ?? 0));
}

/**
 * 整图整理排版
 *
 * 规则：
 *  - 没有父节点的当根；根按当前 y 从上到下排
 *  - 子树高度 = max(自己高度, 所有子树高度之和 + 间距)
 *  - 子节点按当前 y 排序，保持用户原来的上下顺序
 *  - 收起的卡只算自己的高度（兄弟之间不再被藏起来的那一支顶开），
 *    它那一支停靠到父卡右侧同一列、垂直居中对齐父卡
 *  - 多父 / 成环：每个节点只归第一个访问到它的父节点，保证一定终止
 *  - 回环里没有根时，取当前最靠上的一张当根
 */
export function tidyLayout(map: MapDoc, opts: TidyOptions = {}): Map<string, NodePosition> {
  const { originX, originY, columnGap, rowGap, rootGap, sizes } = { ...DEFAULTS, ...opts };
  const positions = new Map<string, NodePosition>();
  if (map.nodes.length === 0) return positions;

  const adj = buildAdjacency(map);
  const byId = adj.byId;
  const children = new Map<string, string[]>();
  const claimed = new Set<string>();

  const claim = (id: string): void => {
    if (claimed.has(id)) return;
    claimed.add(id);
    const kids = sortedByY(map, adj.children.get(id) ?? []).filter((kid) => !claimed.has(kid));
    children.set(id, kids);
    for (const kid of kids) claim(kid);
  };

  // 先按「无父」找根；成环图没有根时用最靠上的节点兜底
  const roots = sortedByY(
    map,
    map.nodes.filter((n) => !adj.hasParent.has(n.id)).map((n) => n.id),
  );
  if (roots.length === 0) {
    const first = sortedByY(map, map.nodes.map((n) => n.id))[0];
    if (first) roots.push(first);
  }
  for (const root of roots) claim(root);

  // 剩下的（多父链/环/孤立点）各自当新根
  for (const id of sortedByY(map, map.nodes.map((n) => n.id))) {
    if (!claimed.has(id)) {
      roots.push(id);
      claim(id);
    }
  }

  const heights = new Map<string, number>();
  const measuring = new Set<string>();

  // 折叠态：视图态优先，没记的旧数据再读节点上的 isCollapsed
  const foldedKeys = new Map<string, boolean>();
  if (opts.collapsed) {
    if (opts.collapsed instanceof Set) {
      for (const id of opts.collapsed) foldedKeys.set(id, true);
    } else {
      for (const [id, on] of Object.entries(opts.collapsed)) foldedKeys.set(id, on === true);
    }
  }
  const isFolded = (id: string): boolean =>
    foldedKeys.get(id) ?? byId.get(id)?.isCollapsed === true;

  const kidsOf = (id: string): string[] => (isFolded(id) ? [] : children.get(id) ?? []);

  const measure = (id: string): number => {
    const cached = heights.get(id);
    if (cached !== undefined) return cached;
    if (measuring.has(id)) return 0;
    measuring.add(id);

    const node = byId.get(id);
    const own = node ? sizeOf(node, sizes).h : 32;
    const kids = kidsOf(id);
    let sum = 0;
    for (let i = 0; i < kids.length; i++) {
      if (i > 0) sum += rowGap;
      sum += measure(kids[i]!);
    }
    const h = Math.max(own, sum);
    measuring.delete(id);
    heights.set(id, h);
    return h;
  };

  /** 某一列子树的整块高度（含间距），停靠和下落都用它 */
  const blockOf = (ids: string[]): number => {
    let sum = 0;
    for (let i = 0; i < ids.length; i++) {
      if (i > 0) sum += rowGap;
      sum += measure(ids[i]!);
    }
    return sum;
  };

  const place = (id: string, depth: number, top: number): void => {
    const node = byId.get(id);
    const own = node ? sizeOf(node, sizes).h : 32;
    // 必须先量再放：place 依赖整棵子树的高度，不能只看自己
    const blockH = measure(id);
    const x = originX + depth * columnGap;
    const y = top + (blockH - own) / 2;
    positions.set(id, { x: Math.round(x), y: Math.round(y) });

    const kids = children.get(id) ?? [];
    if (kids.length === 0) return;

    if (isFolded(id)) {
      // 藏起来的这一支不占版面，但坐标要跟到父卡旁边：
      // 留在旧坐标上，画布全览会被撑到天边，展开时卡片还会从远处飞回来。
      let cy = y + own / 2 - blockOf(kids) / 2;
      for (const kid of kids) {
        place(kid, depth + 1, cy);
        cy += measure(kid) + rowGap;
      }
      return;
    }

    let cy = top;
    for (const kid of kids) {
      place(kid, depth + 1, cy);
      cy += measure(kid) + rowGap;
    }
  };

  let top = originY;
  for (const root of roots) {
    place(root, 0, top);
    top += (heights.get(root) ?? 32) + rootGap;
  }

  return positions;
}

// ─────────────────────────── 新卡落位 ───────────────────────────

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function nodeBox(node: Node, sizes?: NodeSizes): Box {
  const s = sizeOf(node, sizes);
  return { x: node.x, y: node.y, w: s.w, h: s.h };
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/**
 * 从 startY 往下找一个不压住任何卡片的位置
 *
 * 新卡宽高按默认值估（文字通常很短）；放完用户还可以拖。
 */
function findFreeY(map: MapDoc, box: Box, startY: number, gap = 24): number {
  const others = map.nodes.map((n) => nodeBox(n));
  let y = startY;
  // 最多挪 200 次，避免异常数据导致死循环
  for (let guard = 0; guard < 200; guard++) {
    const candidate: Box = { ...box, y };
    let hit: Box | null = null;
    for (const other of others) {
      if (overlaps(candidate, other)) {
        if (!hit || other.y + other.h > hit.y + hit.h) hit = other;
      }
    }
    if (!hit) return y;
    y = Math.max(y + 1, hit.y + hit.h + gap);
  }
  return y;
}

export interface SuggestOptions {
  /** 新卡默认宽度（估算用） */
  width?: number;
  /** 新卡默认高度（估算用） */
  height?: number;
  columnGap?: number;
}

/** 新子节点：放在父卡右边，垂直方向排在该父卡所有子节点的下面 */
export function suggestChildPosition(
  map: MapDoc,
  parentId: string,
  opts: SuggestOptions = {},
): NodePosition {
  const parent = map.nodes.find((n) => n.id === parentId);
  if (!parent) return { x: 0, y: 0 };

  const width = opts.width ?? 120;
  const height = opts.height ?? 36;
  const gap = opts.columnGap ?? DEFAULTS.columnGap;

  const adj = buildAdjacency(map);
  const kids = (adj.children.get(parentId) ?? [])
    .map((id) => map.nodes.find((n) => n.id === id))
    .filter((n): n is Node => Boolean(n));

  let startY = parent.y;
  if (kids.length > 0) {
    startY = Math.max(...kids.map((kid) => kid.y + estimateNodeHeight(kid) + 24));
  }

  const x = parent.x + gap;
  const y = findFreeY(map, { x, y: startY, w: width, h: height }, startY);
  return { x, y };
}

/** 新同级节点：有父就跟着父节点的子列，没有父就放在自己下方同列 */
export function suggestSiblingPosition(
  map: MapDoc,
  nodeId: string,
  opts: SuggestOptions = {},
): NodePosition {
  const node = map.nodes.find((n) => n.id === nodeId);
  if (!node) return { x: 0, y: 0 };

  const adj = buildAdjacency(map);
  const parentId = adj.parents.get(nodeId)?.[0];
  if (parentId) return suggestChildPosition(map, parentId, opts);

  const width = opts.width ?? 120;
  const height = opts.height ?? 36;
  const startY = node.y + estimateNodeHeight(node) + 24;
  const y = findFreeY(map, { x: node.x, y: startY, w: width, h: height }, startY);
  return { x: node.x, y };
}

// ─────────────────────────── 展开补位 ───────────────────────────

/**
 * 展开某张收起的卡之后，新露出来的那些卡有没有压到仍然可见的卡
 *
 * 排版按「看得见」算间距，藏起来的那一支只是停在父卡旁边；
 * 一旦展开占的地方比留的多，就得重新排一次，否则叠成一坨。
 */
export function collidesOnReveal(
  map: MapDoc,
  hiddenIds: Set<string>,
  revealedIds: Set<string>,
  sizes?: NodeSizes,
): boolean {
  const revealed: Box[] = [];
  const standing: Box[] = [];
  for (const n of map.nodes) {
    if (revealedIds.has(n.id)) revealed.push(nodeBox(n, sizes));
    else if (!hiddenIds.has(n.id)) standing.push(nodeBox(n, sizes));
  }
  for (const a of revealed) {
    for (const b of standing) if (overlaps(a, b)) return true;
  }
  return false;
}
