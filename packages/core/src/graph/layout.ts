/**
 * 导图排版 —— 纯计算，不碰 DOM
 *
 * 原来的「整理排版」只在手机端有，电脑端要手动一张张拖。
 * 这里提供两件事：
 *   tidyLayout          整图排版（从左到右 / 放射 / 纵向三档，默认从左到右）
 *   suggestChildPosition 新建子节点时自动找空位
 *
 * 拖拽仍然是自由的：排版只改坐标，不改连线与父子关系。
 */

import type { MapDoc, Node } from "../model/db.ts";
import type { Adjacency } from "./adjacency.ts";
import { buildAdjacency } from "./adjacency.ts";
import { findRootId } from "./levels.ts";
import { hiddenByCollapse, withCollapsedView } from "./collapse.ts";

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

/**
 * 整图形状
 *
 * right  从左到右：所有分支都挂在中心卡右边，图往右下长（默认）
 * radial 放射：一级分支摊到左右两侧，每深一层往右加一列（旧版手感）
 * down   从上到下：父卡在上、子卡缩进排在它下面，整张图当大纲排
 */
export type TidyMode = "radial" | "right" | "down";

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
  /** 整图形状，默认放射 */
  mode?: TidyMode;
  /** 纵向那一档：父卡下沿到子卡上沿的缝 */
  downGap?: number;
  /** 纵向那一档：每深一层往右缩进多少 */
  indent?: number;
  /**
   * 画布实测的卡片尺寸
   *
   * 按文字估高误差有十几像素，留白会忽大忽小；能实测就按实测排。
   * 折叠藏起来的卡不在 DOM 里，没有实测值，仍按估算。
   */
  sizes?: NodeSizes;
  /**
   * 严格按卡现在在哪一侧排，永远不把分支摊到另一边
   *
   * 只取纵向坐标时用：x 不动，要是这里按「一边空着」的规则把分支分到
   * 另一侧，拿回来的 y 会跟卡实际所在的列对不上，卡就叠在一起了。
   */
  keepSides?: boolean;
}

const DEFAULTS = {
  originX: 60,
  originY: 60,
  columnGap: 320,
  rowGap: 26,
  rootGap: 56,
  downGap: 52,
  indent: 56,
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

/**
 * 「先 y 后 x」的排卡器：查坐标的表在入口建一次，往下传。
 *
 * 排版里每个父节点都要给自己的孩子排一次序，几千张卡时按老写法（每次调用现搭
 * 两张全量 Map）是 O(N²)——3000 张实测 743ms，其中九成时间在建表上。
 * 表只在 tidyLayout 运行期间有效：它只读原始坐标，排版结果另走 positions。
 */
function makeYOrder(map: MapDoc): (ids: string[]) => string[] {
  const y = new Map(map.nodes.map((n) => [n.id, n.y] as const));
  const x = new Map(map.nodes.map((n) => [n.id, n.x] as const));
  return (ids) =>
    ids
      .slice()
      .sort((a, b) => (y.get(a) ?? 0) - (y.get(b) ?? 0) || (x.get(a) ?? 0) - (x.get(b) ?? 0));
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
 * 整图整理排版（mode 可换档，默认从左到右）
 *
 * 三档形状见 TidyMode；下面这套规则说的是放射档，从左到右只是它的一个变体
 * （一级分支不摊左边），纵向档在函数里另走一条大纲排法。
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
  const { originX, originY, columnGap, rowGap, rootGap, downGap, indent, sizes, mode } = {
    ...DEFAULTS,
    ...opts,
  };
  const positions = new Map<string, NodePosition>();
  if (map.nodes.length === 0) return positions;

  const adj = buildAdjacency(map);
  const byId = adj.byId;
  const yOrder = makeYOrder(map);
  const allIds = map.nodes.map((n) => n.id);
  const children = new Map<string, string[]>();
  const claimed = new Set<string>();

  const claim = (id: string): void => {
    if (claimed.has(id)) return;
    claimed.add(id);
    const kids = yOrder(adj.children.get(id) ?? []).filter((kid) => !claimed.has(kid));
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
    for (const n of yOrder(allIds)) {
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

  /**
   * 纵向那一档：整张图当大纲排
   *
   * 四五个长句卡串成一条链，往右加列就画成 6:1 的横带，手机上缩到两成没法读。
   * 这一档改成「父卡在上、子卡缩进排在它下面」：宽度只随层数长，高度随卡数长。
   * 每张卡的位置全由结构推出来，没有手工摆的横向坐标要护着，
   * 所以收起 / 展开都直接重排一遍，不做局部补位。
   */
  if (mode === "down") {
    const heightsD = new Map<string, number>();
    const measuringD = new Set<string>();
    /** 这一支往下占多高（收起的卡只算自己那一行） */
    const blockH = (id: string): number => {
      const hit = heightsD.get(id);
      if (hit !== undefined) return hit;
      if (measuringD.has(id)) return 0;
      measuringD.add(id);
      const kids = kidsOf(id);
      let sum = 0;
      for (let i = 0; i < kids.length; i++) {
        if (i > 0) sum += rowGap;
        sum += blockH(kids[i]!);
      }
      const h = kids.length === 0 ? ownOf(id).h : ownOf(id).h + downGap + sum;
      measuringD.delete(id);
      heightsD.set(id, h);
      return h;
    };
    const placeDown = (id: string, x: number, top: number): void => {
      positions.set(id, { x: Math.round(x), y: Math.round(top) });
      // 用 children 不用 kidsOf：收起的那一支照样跟到父卡下面停着，
      // 只是不占版面（blockH 只算了父卡那一行），展开时不必从远处飞回来。
      let cy = top + ownOf(id).h + downGap;
      for (const kid of children.get(id) ?? []) {
        placeDown(kid, x + indent, cy);
        cy += blockH(kid) + rowGap;
      }
    };

    let belowY = originY;
    if (mainRoot != null) {
      const anchor = byId.get(mainRoot);
      // 跟放射一样：中心卡钉在用户放的位置
      placeDown(mainRoot, anchor ? anchor.x : originX, anchor ? anchor.y : originY);
      let bottom = -Infinity;
      for (const [id, p] of positions) bottom = Math.max(bottom, p.y + ownOf(id).h);
      belowY = bottom + rootGap;
    }
    const placeStray = (id: string): void => {
      claim(id);
      placeDown(id, originX, belowY);
      belowY += blockH(id) + rootGap;
    };
    for (const id of yOrder(allIds)) {
      if (claimed.has(id)) continue;
      if ((adj.parents.get(id) ?? []).some((p) => !claimed.has(p))) continue;
      placeStray(id);
    }
    for (const id of yOrder(allIds)) {
      if (!claimed.has(id)) placeStray(id);
    }
    return positions;
  }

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
    // 「从左到右」这一档的形状就是「分支全在右边」，所以护边只留给放射：
    // 否则两边都摊开的图切档前后一模一样，菜单按下去看不出任何反应。
    const keepSides =
      opts.keepSides === true || (mode !== "right" && bothSides && !isFolded(mainRoot));
    for (const kid of kids) {
      const block = measure(kid) + rowGap;
      const side = keepSides ? sideOf(kid) : 0;
      if (side === -1) {
        left.push(kid);
        hl += block;
      } else if (side === 1) {
        right.push(kid);
        hr += block;
      } else if (mode === "right") {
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
  const order = yOrder(allIds);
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

// ─────────────────────────── 折叠后的局部收拢 ───────────────────────────

export interface FoldCompactOptions {
  /** 折叠后的视图态折叠表（调用方已经写入了这张卡） */
  after: Record<string, boolean>;
  /** 画布实测尺寸；折叠前量到的值正好覆盖刚藏起来的那一支 */
  sizes?: NodeSizes;
  /** 合拢后两张卡之间至少留的缝 */
  gap?: number;
}

/**
 * 收起一张卡后，把同一侧、排在它下面的兄弟往上收，贴到折叠卡下沿
 *
 * 父卡、另一侧、以及和折叠卡本身咬在一起的兄弟一律不碰；x 坐标一个都不改，
 * 保持用户手工摆的横向位置。上移量还会被上方的卡挡住，宁可少收也不压卡。
 *
 * 收的是「折叠卡下沿到下一张同侧兄弟」的整段空档，不只折叠那一支刚让出来的
 * 高度——图里本来就有的大缝也一起收掉，收完才是排过版的样子。
 *
 * @returns 需要改坐标的卡；不需要收拢时返回空 Map
 */
export function compactSiblingsAfterFold(
  map: MapDoc,
  foldedId: string,
  opts: FoldCompactOptions,
): Map<string, NodePosition> {
  const moved = new Map<string, NodePosition>();
  const adj = buildAdjacency(map);
  const folded = adj.byId.get(foldedId);
  if (!folded) return moved;
  const parentId = (adj.parents.get(foldedId) ?? [])[0];
  if (!parentId) return moved;
  const parent = adj.byId.get(parentId);
  if (!parent) return moved;

  const afterHidden = hiddenByCollapse(withCollapsedView(map, opts.after));
  // 这一支被更上面的折叠点一起藏掉了，屏幕上根本没有它，谈不上收
  if (afterHidden.has(foldedId)) return moved;

  const gap = opts.gap ?? DEFAULTS.rowGap;
  const sizeOfNode = (n: Node): NodeSize => sizeOf(n, opts.sizes);
  const midOf = (n: Node): number => n.x + sizeOfNode(n).w / 2;
  const parentMid = midOf(parent);
  const sideOf = (n: Node): 1 | -1 | 0 => {
    const mid = midOf(n);
    return mid < parentMid - 1 ? -1 : mid > parentMid + 1 ? 1 : 0;
  };

  const foldedSize = sizeOfNode(folded);
  const foldedBottom = folded.y + foldedSize.h;
  const foldedSide = sideOf(folded);
  const moveIds: string[] = [];
  const moveSet = new Set<string>();
  let topMost = Infinity;

  for (const sid of adj.children.get(parentId) ?? []) {
    if (sid === foldedId) continue;
    const sibling = adj.byId.get(sid);
    if (!sibling || afterHidden.has(sid)) continue;
    if (sideOf(sibling) !== foldedSide) continue;

    const visible = visibleSubtree(adj, sid, afterHidden);
    let top = Infinity;
    for (const id of visible) {
      const n = adj.byId.get(id);
      if (n) top = Math.min(top, n.y);
    }
    // 和折叠卡本身咬在一起：硬挪会把它从卡上拖过去，跳过
    if (top < foldedBottom - 1) continue;
    topMost = Math.min(topMost, top);

    // 连暂时藏着的后代一起挪，之后展开时支内相对位置还是原样
    for (const id of fullSubtree(adj, sid)) {
      if (moveSet.has(id)) continue;
      moveSet.add(id);
      moveIds.push(id);
    }
  }
  if (moveIds.length === 0 || topMost === Infinity) return moved;

  let dy = foldedBottom + gap - topMost;
  // 不能让上去的卡压住的那一批：包围盒算一次，别每挪一张就把全图重量一遍
  const standing: Box[] = [];
  for (const n of map.nodes) {
    if (moveSet.has(n.id) || afterHidden.has(n.id)) continue;
    standing.push(nodeBox(n, opts.sizes));
  }
  for (const id of moveIds) {
    if (afterHidden.has(id)) continue;
    const n = adj.byId.get(id);
    if (!n) continue;
    const b = nodeBox(n, opts.sizes);
    for (const s of standing) {
      if (b.x >= s.x + s.w || b.x + b.w <= s.x) continue;
      // 整张在下面：上移碰不到它
      if (s.y >= b.y + b.h - 1) continue;
      dy = Math.max(dy, s.y + s.h + gap - b.y);
    }
  }
  dy = Math.min(0, Math.round(dy));
  if (dy === 0) return moved;

  for (const id of moveIds) {
    const n = adj.byId.get(id);
    if (!n) continue;
    moved.set(id, { x: Math.round(n.x), y: Math.round(n.y + dy) });
  }
  return moved;
}

/** 这一支当前看得见的节点（含自己） */
function visibleSubtree(adj: Adjacency, rootId: string, hidden: Set<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const stack = [rootId];
  for (let i = 0; i < stack.length; i++) {
    const id = stack[i]!;
    out.push(id);
    for (const kid of adj.children.get(id) ?? []) {
      if (seen.has(kid) || hidden.has(kid)) continue;
      seen.add(kid);
      stack.push(kid);
    }
  }
  return out;
}

/** 这一支的全部后代（含藏着的），用来整支搬动 */
function fullSubtree(adj: Adjacency, rootId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const stack = [rootId];
  for (let i = 0; i < stack.length; i++) {
    const id = stack[i]!;
    out.push(id);
    for (const kid of adj.children.get(id) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      stack.push(kid);
    }
  }
  return out;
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
 * 已存在的卡要按实测尺寸算包围盒，否则量出来的长卡在这一步当成 36 高，新卡就压上去。
 */
function findFreeY(
  map: MapDoc,
  box: Box,
  startY: number,
  sizes?: NodeSizes,
  gap = 24,
): number {
  const others = map.nodes.map((n) => nodeBox(n, sizes));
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
  /** 画布实测出来的卡尺寸：有就按真尺寸避让 */
  sizes?: NodeSizes;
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
    startY = Math.max(...kids.map((kid) => kid.y + sizeOf(kid, opts.sizes).h + 24));
  }

  const x = parent.x + gap;
  const y = findFreeY(map, { x, y: startY, w: width, h: height }, startY, opts.sizes);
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
  const startY = node.y + sizeOf(node, opts.sizes).h + 24;
  const y = findFreeY(map, { x: node.x, y: startY, w: width, h: height }, startY, opts.sizes);
  return { x: node.x, y };
}

/* 展开找空位的步距参数，全部沿用旧版 expandAutoLayout 的实测手感 */
const PARK_ROW = 26; // 块内行缝：与 2.0 的 rowGap 一个节奏
const PARK_COL = 48; // 块与父卡的列缝：旧版 HGAP，贴着父卡
const PARK_BREATH = 6; // 比矩形时多留的呼吸缝
const PARK_STEP = 34; // 上下试探步长
const PARK_MAX_UP = 60; // 最多往上试探几步
const PARK_MAX_DOWN = 160; // 最多往下试探几步
const PARK_COL_STEP = 170; // 这一列放不下时，往右换列的列宽

/**
 * 展开时给刚露出来的这一支找空位（旧版 expandAutoLayout 的口径）
 *
 * root（点开的那张卡）不动；这一支排成一棵紧树：子级按存档 y 的上下顺序排，
 * 每深一层往右一列，父卡在自己的子树块里垂直居中。整块先贴 root 正右侧居中，
 * 和看得见的卡重叠就上下双向就近挪（先到先用），这一列实在放不下才往右换一列。
 * 只动这一支，别的卡一个不碰；仍然藏着的卡不算障碍——它们的折叠点将来展开时
 * 会自己重找空位，不会一直留在旧坐标上（旧版 2026-10-12 修的「明明有空位却
 * 滑到最下面」就是障碍算成了全量数据）。
 *
 * @returns 刚露出来的卡的新坐标；root 不在结果里
 */
export function placeRevealedBranch(
  map: MapDoc,
  rootId: string,
  revealedIds: Set<string>,
  hiddenIds: Set<string>,
  sizes?: NodeSizes,
): Map<string, NodePosition> {
  const adj = buildAdjacency(map);
  const root = adj.byId.get(rootId);
  if (!root) return new Map();

  // 这一支现在真正看得见的形状：顺连线走，仍然藏着的（嵌套折叠点还收着的）当叶子停下
  const treeKids = new Map<string, string[]>();
  const seen = new Set<string>([rootId]);
  const walk = (pid: string): void => {
    const kids = (adj.children.get(pid) ?? []).filter(
      (kid) => revealedIds.has(kid) && !hiddenIds.has(kid) && !seen.has(kid),
    );
    if (kids.length === 0) return;
    // 子级顺序＝画布上的上下顺序（按存档 y 排）
    kids.sort((a, b) => adj.byId.get(a)!.y - adj.byId.get(b)!.y);
    treeKids.set(pid, kids);
    for (const kid of kids) {
      seen.add(kid);
      walk(kid);
    }
  };
  walk(rootId);

  const boxOf = new Map<string, Box>();
  boxOf.set(rootId, nodeBox(root, sizes));
  for (const kids of treeKids.values()) {
    for (const kid of kids) boxOf.set(kid, nodeBox(adj.byId.get(kid)!, sizes));
  }
  if (boxOf.size <= 1) return new Map();

  // 块高：叶子是自己；父卡取「自己」与「子级摞起来」里大的那个
  const blockH = new Map<string, number>();
  const calc = (id: string): number => {
    const own = boxOf.get(id)!.h;
    const kids = treeKids.get(id);
    let h = own;
    if (kids && kids.length > 0) {
      let sum = 0;
      for (const kid of kids) sum += calc(kid) + PARK_ROW;
      h = Math.max(own, sum - PARK_ROW);
    }
    // 叶子也要记自己的块高：父卡居中要用到每一张卡的块高
    blockH.set(id, h);
    return h;
  };
  calc(rootId);

  // 给定块顶 y、块左 x 生成一套位置；父卡在自己的块里垂直居中
  const genPos = (top: number, x0: number): Map<string, NodePosition> => {
    const pos = new Map<string, NodePosition>();
    const place = (id: string, t: number, x: number): void => {
      if (id !== rootId) {
        pos.set(id, {
          x: Math.round(x),
          y: Math.round(t + (blockH.get(id)! - boxOf.get(id)!.h) / 2),
        });
      }
      const childX = id === rootId ? x0 : x + boxOf.get(id)!.w + PARK_COL;
      let y = t;
      for (const kid of treeKids.get(id) ?? []) {
        place(kid, y, childX);
        y += blockH.get(kid)! + PARK_ROW;
      }
    };
    place(rootId, top, x0);
    return pos;
  };

  // 障碍＝看得见的别人：root 自己和这一支除外，藏着的卡也不算
  const standing: Box[] = [];
  for (const n of map.nodes) {
    if (n.id === rootId || revealedIds.has(n.id) || hiddenIds.has(n.id)) continue;
    standing.push(nodeBox(n, sizes));
  }
  const clash = (pos: Map<string, NodePosition>): boolean => {
    for (const [id, p] of pos) {
      const b = boxOf.get(id)!;
      const r: Box = {
        x: p.x - PARK_BREATH,
        y: p.y - PARK_BREATH,
        w: b.w + PARK_BREATH * 2,
        h: b.h + PARK_BREATH * 2,
      };
      for (const o of standing) {
        if (overlaps(r, o)) return true;
      }
    }
    return false;
  };

  const rootBox = boxOf.get(rootId)!;
  const totalH = blockH.get(rootId)!;
  const ox = root.x + rootBox.w + PARK_COL;
  const idealY = root.y + rootBox.h / 2 - totalH / 2;

  // 画布是无限的，不做上下界钳制；就近优先，绝不为省事多滑几百像素
  let oy = idealY;
  let x0 = ox;
  let found = false;
  for (let col = 0; col <= 8 && !found; col++) {
    x0 = ox + col * PARK_COL_STEP;
    for (let i = 0; i <= Math.max(PARK_MAX_UP, PARK_MAX_DOWN) && !found; i++) {
      const cands: number[] = [];
      if (i === 0) cands.push(idealY);
      else {
        if (i <= PARK_MAX_UP) cands.push(idealY - i * PARK_STEP);
        if (i <= PARK_MAX_DOWN) cands.push(idealY + i * PARK_STEP);
      }
      for (const cand of cands) {
        if (!clash(genPos(cand, x0))) {
          oy = cand;
          found = true;
          break;
        }
      }
    }
  }

  return genPos(oy, x0);
}
