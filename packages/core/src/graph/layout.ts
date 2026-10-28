/**
 * 导图排版 —— 纯计算，不碰 DOM
 *
 * 原来的「整理排版」只在手机端有，电脑端要手动一张张拖。
 * 这里提供两件事：
 *   tidyLayout          整图放射排版（根卡不动，一级分支左右分侧，按子树高度分列）
 *   suggestChildPosition 新建子节点时自动找空位
 *
 * 拖拽仍然是自由的：排版只改坐标，不改连线与父子关系。
 */

import type { MapDoc, Node } from "../model/db.ts";
import type { Adjacency } from "./adjacency.ts";
import { buildAdjacency } from "./adjacency.ts";
import { findRootId } from "./levels.ts";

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
  /** 独立小树的起排 x（主图的根卡钉在它现在的位置，不受这里影响） */
  originX?: number;
  /** 图上没有主图时，第一批小树的起排 y */
  originY?: number;
  /** 列间距的下限：卡比这还宽时按卡宽让开，至少留 MIN_COL_GAP 的缝 */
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

/** 从某张卡出发沿父子连线能走到的全部节点（含自己） */
function reachableFrom(adj: Adjacency, id: string): Set<string> {
  const seen = new Set<string>([id]);
  const queue = [id];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    for (const kid of adj.children.get(queue[cursor]!) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      queue.push(kid);
    }
  }
  return seen;
}

/** 卡与下一列之间至少留的缝：columnGap 是「典型卡宽 + 这条缝」兜出来的下限 */
const MIN_COL_GAP = 70;

/** 某一侧各列的位置：x 是该列左边缘，w 是该列最宽的卡（左侧要右对齐） */
interface Columns {
  x: (depth: number) => number;
  w: (depth: number) => number;
  dir: 1 | -1;
}

/**
 * 整图整理排版（旧版「放射」口径）
 *
 * 规则：
 *  - 中心卡当主图的根（优先 raw 标记，与 levelsOf 同一套判定），它钉在自己现在的位置
 *  - 没有中心卡时子孙最多的那棵当主图；其余独立小树 / 散卡搬到主图下面排好，别丢
 *  - 一级分支已经摊在两边的，整理完还在原来那侧；只有一边空着（六张卡叠成
 *    一根七百像素柱子）才按上下顺序逐个分给「还轻一点」的那一侧
 *  - 每列的 x 由这一列最宽的卡推出来，卡再宽也压不到下一列
 *  - 子树高度 = max(自己高度, 所有子树高度之和 + 间距)；父卡垂直居中于整棵子树
 *  - 收起的卡只算自己的高度（兄弟不再被藏起来的那一支顶开），
 *    它那一支停靠到父卡外侧同一列、垂直居中对齐父卡
 *  - 多父 / 成环：每个节点只归第一个访问到它的父节点，保证一定终止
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

  const ownOf = (id: string): NodeSize => {
    const node = byId.get(id);
    return node ? sizeOf(node, sizes) : { w: 150, h: 32 };
  };

  // 主图的根：中心卡优先；没有中心卡就挑子孙最多的那一支（旧版口径）
  const centerId = findRootId(map, adj.hasParent, byId);
  let mainRoot: string | null = centerId;
  if (mainRoot == null) {
    let best = 0;
    for (const n of sortedByY(map, map.nodes.map((x) => x.id))) {
      if (adj.hasParent.has(n)) continue;
      const size = reachableFrom(adj, n).size;
      if (size > best) {
        best = size;
        mainRoot = n;
      }
    }
  }
  if (mainRoot != null) claim(mainRoot);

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

  const place = (id: string, depth: number, top: number, cols: Columns): void => {
    const own = ownOf(id);
    // 必须先量再放：place 依赖整棵子树的高度，不能只看自己
    const blockH = measure(id);
    const colX = cols.x(depth);
    // 右侧从列的左边缘往右长；左侧整列右对齐，卡才不会伸进父卡那一列
    const x = cols.dir > 0 ? colX : colX + (cols.w(depth) - own.w);
    const y = top + (blockH - own.h) / 2;
    positions.set(id, { x: Math.round(x), y: Math.round(y) });

    const kids = children.get(id) ?? [];
    if (kids.length === 0) return;

    if (isFolded(id)) {
      // 藏起来的这一支不占版面，但坐标要跟到父卡外侧同一列：
      // 留在旧坐标上，画布全览会被撑到天边，展开时卡片还会从远处飞回来。
      let cy = y + own.h / 2 - blockOf(kids) / 2;
      for (const kid of kids) {
        place(kid, depth + 1, cy, cols);
        cy += measure(kid) + rowGap;
      }
      return;
    }

    let cy = top;
    for (const kid of kids) {
      place(kid, depth + 1, cy, cols);
      cy += measure(kid) + rowGap;
    }
  };

  /**
   * 按「这一堆子树每层最宽的卡」推出各列的起排 x
   *
   * anchor 是上一列（或根卡）的外沿；padFirst=false 表示第一列就贴着 anchor
   * （独立小树的根卡要正落在 baseX 上，不该先让开一个缝）。
   */
  const colsFor = (
    list: string[],
    startDepth: number,
    anchor: number,
    dir: 1 | -1,
    padFirst: boolean,
  ): Columns => {
    const w0: number[] = [];
    const walk = (id: string, depth: number): void => {
      w0[depth] = Math.max(w0[depth] ?? 0, ownOf(id).w);
      // 用 children 而不是 kidsOf：收起那支的列宽也要留，否则展开时压到隔壁列
      for (const kid of children.get(id) ?? []) walk(kid, depth + 1);
    };
    for (const id of list) walk(id, startDepth);

    const xs: number[] = [];
    let cursor = anchor;
    for (let d = startDepth; d < w0.length; d++) {
      const w = w0[d] ?? 0;
      const gap = !padFirst && d === startDepth ? 0 : Math.max(columnGap - w, MIN_COL_GAP);
      if (dir > 0) {
        cursor += gap;
        xs[d] = cursor;
        cursor += w;
      } else {
        cursor -= gap + w;
        xs[d] = cursor;
      }
    }
    return { x: (d) => xs[d] ?? anchor, w: (d) => w0[d] ?? 0, dir };
  };

  let belowY = originY;

  if (mainRoot != null) {
    const anchor = byId.get(mainRoot);
    const rootOwn = ownOf(mainRoot);
    // 根卡钉在用户放的位置：整理排版不该把整张图搬走（旧版口径）
    const rx = anchor ? anchor.x : originX;
    const ry = anchor ? anchor.y : originY;
    positions.set(mainRoot, { x: Math.round(rx), y: Math.round(ry) });

    const kids = children.get(mainRoot) ?? [];
    const left: string[] = [];
    const right: string[] = [];
    let hl = 0;
    let hr = 0;
    /** 这张分支现在挂在中心线的哪一边（0 = 正压在线上，等于还没选边） */
    const sideOf = (id: string): 1 | -1 | 0 => {
      const node = byId.get(id);
      if (!node) return 0;
      const mid = node.x + ownOf(id).w / 2;
      const rootMid = rx + rootOwn.w / 2;
      return mid < rootMid - 1 ? -1 : mid > rootMid + 1 ? 1 : 0;
    };
    // 用户已经把分支摆到两边了就照着他的来（整理排版不该把分支甩到对面）；
    // 只有一边空着——六张卡叠成一根七百像素柱子那个场景——才摊到两边。
    const bothSides =
      kids.some((k) => sideOf(k) === -1) && kids.some((k) => sideOf(k) === 1);
    const keepSides = bothSides && !isFolded(mainRoot);
    for (const kid of kids) {
      const block = measure(kid) + rowGap;
      const side = keepSides ? sideOf(kid) : 0;
      if (side === -1) {
        left.push(kid);
        hl += block;
      } else if (side === 1) {
        right.push(kid);
        hr += block;
      } else if (hr <= hl) {
        // 摊开：哪边轻放哪边；根卡收起时整支贴右边同一列，展开了才分侧
        right.push(kid);
        hr += block;
      } else {
        left.push(kid);
        hl += block;
      }
    }

    const placeSide = (list: string[], dir: 1 | -1): void => {
      if (list.length === 0) return;
      const cols = colsFor(list, 1, dir > 0 ? rx + rootOwn.w : rx, dir, true);
      let cy = ry + rootOwn.h / 2 - blockOf(list) / 2;
      for (const kid of list) {
        place(kid, 1, cy, cols);
        cy += measure(kid) + rowGap;
      }
    };
    placeSide(left, -1);
    placeSide(right, 1);

    let bottom = ry + rootOwn.h;
    for (const [id, p] of positions) bottom = Math.max(bottom, p.y + ownOf(id).h);
    belowY = bottom + rootGap;
  }

  // 剩下的独立小树 / 散卡：搬到主图下面一支支排好，别留在四周（旧版「别丢」口径）。
  // 只从每支自己的根往下排：一张卡的爹还在等着排，它就该跟着爹走，
  // 自己当一根的话会跟爹挤在同一列上，还把下面那一截顶得七零八落。
  const order = sortedByY(map, map.nodes.map((n) => n.id));
  const placeStray = (id: string): void => {
    claim(id);
    place(id, 0, belowY, colsFor([id], 0, originX, 1, false));
    belowY += measure(id) + rootGap;
  };
  for (const id of order) {
    if (claimed.has(id)) continue;
    if ((adj.parents.get(id) ?? []).some((p) => !claimed.has(p))) continue;
    placeStray(id);
  }
  // 兜底：剩下的是纯环（每张卡的爹都还在同一堆里），从最上面那张起排，保证一张不漏
  for (const id of order) {
    if (claimed.has(id)) continue;
    placeStray(id);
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
 * 展开某张收起的卡之后，给刚露出来的那一支腾地方
 *
 * 排版只按「看得见」的卡留间距，收起的一支停在父卡旁边；一展开占的地方比留的多就会压上。
 * 这时只把这批刚露出来的卡整体往下挪到空位，仍然可见的卡一张都不动 ——
 * 它们的位置是用户手工摆的，为一次展开把整张图重排等于把人家的心血推平。
 *
 * @returns 需要改坐标的卡（新坐标）；不压任何人时返回空 Map
 */
export function roomForReveal(
  map: MapDoc,
  hiddenIds: Set<string>,
  revealedIds: Set<string>,
  sizes?: NodeSizes,
  gap = DEFAULTS.rowGap,
): Map<string, NodePosition> {
  const revealed: Array<{ id: string; box: Box }> = [];
  const standing: Box[] = [];
  for (const n of map.nodes) {
    if (revealedIds.has(n.id)) revealed.push({ id: n.id, box: nodeBox(n, sizes) });
    else if (!hiddenIds.has(n.id)) standing.push(nodeBox(n, sizes));
  }
  if (revealed.length === 0 || standing.length === 0) return new Map();

  // 整支当一个刚性块下移：支内相对位置是上一次排版的结果，拆开来挪会把线拧成麻花
  let block: Box = { x: Infinity, y: Infinity, w: 0, h: 0 };
  let maxX = -Infinity;
  let bottom = -Infinity;
  for (const { box } of revealed) {
    block.x = Math.min(block.x, box.x);
    block.y = Math.min(block.y, box.y);
    maxX = Math.max(maxX, box.x + box.w);
    bottom = Math.max(bottom, box.y + box.h);
  }
  block.w = maxX - block.x;
  block.h = bottom - block.y;

  let dy = 0;
  // 每轮挪到「压住它的那些卡」的最下沿之外，dy 只会变大；200 次兜底防异常数据死循环
  for (let guard = 0; guard < 200; guard++) {
    const candidate: Box = { ...block, y: block.y + dy };
    let hitBottom = -Infinity;
    for (const b of standing) {
      if (overlaps(candidate, b)) hitBottom = Math.max(hitBottom, b.y + b.h);
    }
    if (hitBottom === -Infinity) break;
    // 绝对量：让块顶落到挡路卡下沿 + 间距之外，一次跳干净（逐像素爬会撞不完）
    dy = Math.max(dy + 1, hitBottom + gap - block.y);
  }

  const moved = new Map<string, NodePosition>();
  if (dy > 0) {
    for (const { id, box } of revealed) moved.set(id, { x: box.x, y: Math.round(box.y + dy) });
  }
  return moved;
}
