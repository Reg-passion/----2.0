/**
 * 导图排版 —— 纯计算，不碰 DOM
 *
 * 原来的「整理排版」只在手机端有，电脑端要手动一张张拖。
 * 这里提供两件事：
 *   tidyLayout          整图排版（从左到右 / 放射 / 纵向三档，默认放射）
 *   suggestChildPosition 新建子节点时自动找空位
 *
 * 拖拽仍然是自由的：排版只改坐标，不改连线与父子关系。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency, type Adjacency } from "./adjacency.ts";
import { foldedIds, hiddenByCollapse, type CollapseView } from "./collapse.ts";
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

/**
 * 整图形状
 *
 * right    从左到右：所有分支都挂在中心卡右边，图往右下长
 * radial   放射：一级分支摊到左右两侧，每深一层往右加一列（旧版手感，默认档）
 * down     从上到下：父卡在上、子卡缩进排在它下面，整张图当大纲排
 * timeline 时间线：轴节点横排成一条主轴，各段子树垂在自己下面（关联总图用）
 */
export type TidyMode = "radial" | "right" | "down" | "timeline";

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
  collapsed?: CollapseView;
  /** 整图形状，默认放射 */
  mode?: TidyMode;
  /** 纵向那一档：父卡下沿到子卡上沿的缝 */
  downGap?: number;
  /** 纵向那一档：每深一层往右缩进多少 */
  indent?: number;
  /** 时间线那一档：相邻两段之间的横向缝（段宽按整段子树算，不会压到隔壁） */
  timelineGap?: number;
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
  timelineGap: 96,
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

/** 估算卡片高度（卡片正文 + 折叠的答案按钮 + 引用卡的来源签） */
export function estimateNodeHeight(
  node: Pick<Node, "text" | "sides" | "ref" | "tags" | "goto">,
): number {
  let h = linesOf(node.text || "（空）", CHARS_PER_LINE) * 20 + 16;
  // 答案区默认折叠：「▸ 答案 N」按钮在 .mm-node-detail-row 里横排、放不下才折行，
  // 按估算卡宽算按钮行数（一枚按钮含间距约 76px，行高约 25px），别每块都预留一整行
  const sideCount = (node.sides ?? []).filter((side) => side.trim()).length;
  if (sideCount > 0) {
    const perRow = Math.max(1, Math.floor((estimateNodeWidth(node) - 20) / 76));
    h += Math.ceil(sideCount / perRow) * 25;
  }
  // 引用卡顶上那枚来源章签占一行（签高 19 + 缝 3），量不到实测值时也要让开
  if (node.ref) h += 22;
  // 栏目标签那一排：一排 16（标签行高 13 + 缝 3），挂了几条都只占一排
  if (node.tags && node.tags.length > 0) h += 16;
  // 跳转签和反向签一样是卡底一枚小签（签高 19 + 缝 4）
  if (node.goto) h += 23;
  return Math.max(32, h);
}

/** 估算卡片宽度（只用于避让，不写进数据） */
export function estimateNodeWidth(node: Pick<Node, "text" | "sides">): number {
  const text = node.text || "（空）";
  let longest = 0;
  for (const line of text.split("\n")) longest = Math.max(longest, visualLength(line));
  // 答案区的【关键词】在卡上不显示括号，估算宽度时按去掉括号的文字量
  for (const side of node.sides ?? []) {
    for (const line of side.replace(/[【】]/g, "").split("\n")) {
      longest = Math.max(longest, visualLength(line));
    }
  }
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

/** 卡与下一列之间至少留的缝：columnGap 是「典型卡宽 + 这条缝」兜出来的下限 */
const MIN_COL_GAP = 70;

/** 某一侧各列的位置：x 是该列左边缘，w 是该列最宽的卡（左侧要右对齐） */
interface Columns {
  x: (depth: number) => number;
  w: (depth: number) => number;
  dir: 1 | -1;
}

/**
 * 整图整理排版（mode 可换档，默认放射）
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
  const { originX, originY, columnGap, rowGap, rootGap, downGap, indent, timelineGap, sizes } = {
    ...DEFAULTS,
    ...opts,
  };
  // 默认档统一成放射（C12）：不传档位时与 suggestChildPosition / suggestSiblingPosition
  // 同一档（放射），「从左到右」只有显式选了才走 right
  const mode: TidyMode = opts.mode ?? "radial";
  const positions = new Map<string, NodePosition>();
  if (map.nodes.length === 0) return positions;

  const adj = buildAdjacency(map);
  const byId = adj.byId;
  const yOrder = makeYOrder(map);
  const allIds = map.nodes.map((n) => n.id);
  const children = new Map<string, string[]>();
  const claimed = new Set<string>();

  const claim = (start: string): void => {
    if (claimed.has(start)) return;
    type Frame = { id: string; sorted: string[]; i: number; kids: string[] };
    const open = (id: string): Frame => {
      claimed.add(id);
      const kids: string[] = [];
      children.set(id, kids);
      return { id, sorted: yOrder(adj.children.get(id) ?? []), i: 0, kids };
    };
    // ★ 深度优先、边认领边判断（与旧递归逐字等价）：兄弟的递归会先把共同的子节点认走，
    //   后到的兄弟不能再把它收进来，否则多父图会被排两遍。
    //   显式栈：长链图上不再吃调用栈。
    const stack: Frame[] = [open(start)];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.i >= frame.sorted.length) {
        stack.pop();
        continue;
      }
      const kid = frame.sorted[frame.i++]!;
      if (claimed.has(kid)) continue;
      frame.kids.push(kid);
      stack.push(open(kid));
    }
  };

  const ownOf = (id: string): NodeSize => {
    const node = byId.get(id);
    return node ? sizeOf(node, sizes) : { w: 150, h: 32 };
  };

  // 主图的根：与 levelsOf 同一套判定（中心卡优先，没有就挑子孙最多的那棵）
  const mainRoot = findRootId(map, adj);
  if (mainRoot != null) claim(mainRoot);

  const heights = new Map<string, number>();

  // 折叠态：与隐藏 / [+N] / 画布按钮共用同一份 foldedIds 口径
  const folded = foldedIds(map, opts.collapsed);
  const isFolded = (id: string): boolean => folded.has(id);

  const kidsOf = (id: string): string[] => (isFolded(id) ? [] : children.get(id) ?? []);

  /** 显式栈后序遍历（孩子先于父）：递归版的长链布局会栈溢出 */
  const postOrder = (root: string, kids: (id: string) => string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const stack: Array<{ id: string; expanded: boolean }> = [{ id: root, expanded: false }];
    while (stack.length > 0) {
      const item = stack.pop()!;
      if (item.expanded) {
        out.push(item.id);
        continue;
      }
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      stack.push({ id: item.id, expanded: true });
      const list = kids(item.id);
      for (let i = list.length - 1; i >= 0; i--) {
        stack.push({ id: list[i]!, expanded: false });
      }
    }
    return out;
  };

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
    /** 这一支往下占多高（收起的卡只算自己那一行） */
    const blockH = (id: string): number => {
      const hit = heightsD.get(id);
      if (hit !== undefined) return hit;
      for (const x of postOrder(id, kidsOf)) {
        if (heightsD.has(x)) continue;
        const kids = kidsOf(x);
        let sum = 0;
        for (let i = 0; i < kids.length; i++) {
          if (i > 0) sum += rowGap;
          sum += heightsD.get(kids[i]!) ?? 0;
        }
        const h = kids.length === 0 ? ownOf(x).h : ownOf(x).h + downGap + sum;
        heightsD.set(x, h);
      }
      return heightsD.get(id) ?? ownOf(id).h;
    };
    const placeDown = (id: string, x: number, top: number): void => {
      const stack: Array<{ id: string; x: number; top: number }> = [{ id, x, top }];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        positions.set(cur.id, { x: Math.round(cur.x), y: Math.round(cur.top) });
        // 用 children 不用 kidsOf：收起的那一支照样跟到父卡下面停着，
        // 只是不占版面（blockH 只算了父卡那一行），展开时不必从远处飞回来。
        let cy = cur.top + ownOf(cur.id).h + downGap;
        const kids = children.get(cur.id) ?? [];
        const starts: Array<{ id: string; cy: number }> = [];
        for (const kid of kids) {
          starts.push({ id: kid, cy });
          cy += blockH(kid) + rowGap;
        }
        for (let i = starts.length - 1; i >= 0; i--) {
          stack.push({ id: starts[i]!.id, x: cur.x + indent, top: starts[i]!.cy });
        }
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

  /**
   * 时间线那一档：轴节点横排成一条主轴，各段的子树垂在自己下面
   *
   * 关联总图专用。轴 = 标了 axis 的卡（一个时期 / 一个阶段），先后按画面上的左右；
   * 段内照大纲排（父在上、子缩进在下），长句卡再多也不会把轴撑成一条横带。
   * 整条轴的高低钉在第一段现在的 y：用户拖第一段就能把轴抬到画面中间。
   * 段与段之间按「整段子树有多宽」让位，右边那段的卡不会压到左边这一段。
   */
  if (mode === "timeline") {
    const axisIds = map.nodes
      .filter((n) => n.axis === 1)
      .sort((a, b) => a.x - b.x || a.y - b.y)
      .map((n) => n.id);
    // 一个轴节点都没有时拿主根当独段：刚建的总图只有一张卡也排得出来
    const spine = axisIds.length > 0 ? axisIds : mainRoot != null ? [mainRoot] : [];
    const onAxis = new Set(spine);

    // 轴节点一律当顶层：上面为放射档提前认领的主根在这里不算数，重认领一遍。
    // 某张轴卡同时被别的卡连着时，那条连线不参与排版（轴就是顶层）。
    claimed.clear();
    children.clear();
    const claimSegment = (start: string): void => {
      if (claimed.has(start)) return;
      type Frame = { id: string; sorted: string[]; i: number; kids: string[] };
      const open = (id: string): Frame => {
        claimed.add(id);
        const kids: string[] = [];
        children.set(id, kids);
        return { id, sorted: yOrder(adj.children.get(id) ?? []), i: 0, kids };
      };
      const stack: Frame[] = [open(start)];
      while (stack.length > 0) {
        const frame = stack[stack.length - 1]!;
        if (frame.i >= frame.sorted.length) {
          stack.pop();
          continue;
        }
        const kid = frame.sorted[frame.i++]!;
        if (claimed.has(kid) || onAxis.has(kid)) continue;
        frame.kids.push(kid);
        stack.push(open(kid));
      }
    };
    for (const id of spine) claimSegment(id);

    const heightsT = new Map<string, number>();
    const widthsT = new Map<string, number>();
    /** 这一段往下占多高、往右占多宽（收起的卡只算自己那一行） */
    const blockSize = (id: string): { h: number; w: number } => {
      const hitH = heightsT.get(id);
      const hitW = widthsT.get(id);
      if (hitH !== undefined && hitW !== undefined) return { h: hitH, w: hitW };
      for (const x of postOrder(id, kidsOf)) {
        if (heightsT.has(x) && widthsT.has(x)) continue;
        const own = ownOf(x);
        const kids = kidsOf(x);
        let sum = 0;
        let wide = own.w;
        for (let i = 0; i < kids.length; i++) {
          if (i > 0) sum += rowGap;
          const kid = { h: heightsT.get(kids[i]!) ?? 0, w: widthsT.get(kids[i]!) ?? 0 };
          sum += kid.h;
          wide = Math.max(wide, indent + kid.w);
        }
        const h = kids.length === 0 ? own.h : own.h + downGap + sum;
        heightsT.set(x, h);
        widthsT.set(x, wide);
      }
      return { h: heightsT.get(id) ?? 0, w: widthsT.get(id) ?? 0 };
    };

    const placeSegment = (id: string, x: number, top: number): void => {
      const stack: Array<{ id: string; x: number; top: number }> = [{ id, x, top }];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        positions.set(cur.id, { x: Math.round(cur.x), y: Math.round(cur.top) });
        // 用 children 不用 kidsOf：收起的那一支照样跟到父卡下面停着，只是不占版面
        let cy = cur.top + ownOf(cur.id).h + downGap;
        const kids = children.get(cur.id) ?? [];
        const starts: Array<{ id: string; cy: number }> = [];
        for (const kid of kids) {
          starts.push({ id: kid, cy });
          cy += blockSize(kid).h + rowGap;
        }
        for (let i = starts.length - 1; i >= 0; i--) {
          stack.push({ id: starts[i]!.id, x: cur.x + indent, top: starts[i]!.cy });
        }
      }
    };

    const head = spine[0] ? byId.get(spine[0]) : null;
    const axisY = head ? head.y : originY;
    let cursor = head ? head.x : originX;
    for (const id of spine) {
      placeSegment(id, cursor, axisY);
      cursor += Math.max(ownOf(id).w, blockSize(id).w) + timelineGap;
    }

    /**
     * 总纲卡（raw 且不在轴上）：压在整条轴正上方，水平居中
     *
     * 整条轴上面需要一个「这几段在回答同一个问题」的抬头，否则时间线读起来只是
     * 一排孤零零的时期。它只占自己一张卡的位置——子卡照旧落到轴下面那条散卡带里，
     * 免得总纲的树枝垂直压穿整条轴。轴上一张卡都没标时（spine 拿 mainRoot 兜底），
     * 那张卡本身就是整张图的根，不再额外抬一张总纲。
     */
    const helm = map.nodes
      .filter((n) => n.raw === 1 && n.axis !== 1)
      .sort((a, b) => a.y - b.y || a.x - b.x)[0];
    const helmId = helm && !claimed.has(helm.id) ? helm.id : null;
    if (helmId) {
      claimed.add(helmId);
      children.set(helmId, []);

      let axisLeft = Infinity;
      let axisRight = -Infinity;
      for (const id of spine) {
        const p = positions.get(id);
        if (!p) continue;
        axisLeft = Math.min(axisLeft, p.x);
        axisRight = Math.max(axisRight, p.x + Math.max(ownOf(id).w, blockSize(id).w));
      }

      const helmW = ownOf(helmId).w;
      const helmH = ownOf(helmId).h;
      let helmY = axisY - helmH - rootGap;
      // 总纲顶出画布上沿时整条轴一起往下让，而不是把总纲塞回轴上
      if (helmY < originY) {
        const dy = originY - helmY;
        for (const [id, p] of positions) positions.set(id, { x: p.x, y: Math.round(p.y + dy) });
        helmY += dy;
      }
      const helmX = Math.round((axisLeft + axisRight) / 2 - helmW / 2);
      positions.set(helmId, { x: helmX, y: Math.round(helmY) });
    }

    // 没挂在轴上的散卡 / 独立小树：排到整条轴下面，一张不丢
    let belowY = originY;
    for (const [id, p] of positions) belowY = Math.max(belowY, p.y + ownOf(id).h);
    belowY += rootGap;
    const placeStray = (id: string): void => {
      claimSegment(id);
      placeSegment(id, originX, belowY);
      belowY += blockSize(id).h + rootGap;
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
    for (const x of postOrder(id, kidsOf)) {
      if (heights.has(x)) continue;
      const node = byId.get(x);
      const own = node ? sizeOf(node, sizes).h : 32;
      const kids = kidsOf(x);
      let sum = 0;
      for (let i = 0; i < kids.length; i++) {
        if (i > 0) sum += rowGap;
        sum += heights.get(kids[i]!) ?? 0;
      }
      heights.set(x, Math.max(own, sum));
    }
    return heights.get(id) ?? 0;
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
    const stack: Array<{ id: string; depth: number; top: number }> = [{ id, depth, top }];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const own = ownOf(cur.id);
      // 必须先量再放：place 依赖整棵子树的高度，不能只看自己
      const curBlockH = measure(cur.id);
      const colX = cols.x(cur.depth);
      // 右侧从列的左边缘往右长；左侧整列右对齐，卡才不会伸进父卡那一列
      const x = cols.dir > 0 ? colX : colX + (cols.w(cur.depth) - own.w);
      const y = cur.top + (curBlockH - own.h) / 2;
      positions.set(cur.id, { x: Math.round(x), y: Math.round(y) });

      const kids = children.get(cur.id) ?? [];
      if (kids.length === 0) continue;

      // 子支在自己的块里垂直居中（跟「父卡在自己块里居中」同一口径）：
      // 父卡比子支那一摞还高时，子支不能顶着父卡上沿排。
      // 折叠那一支代入后与老公式逐字相同（收起时块高就是父卡自己那一行）。
      let cy = cur.top + curBlockH / 2 - blockOf(kids) / 2;
      const starts: Array<{ id: string; cy: number }> = [];
      for (const kid of kids) {
        starts.push({ id: kid, cy });
        cy += measure(kid) + rowGap;
      }
      for (let i = starts.length - 1; i >= 0; i--) {
        stack.push({ id: starts[i]!.id, depth: cur.depth + 1, top: starts[i]!.cy });
      }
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
    const stack: Array<{ id: string; depth: number }> = list.map((id) => ({
      id,
      depth: startDepth,
    }));
    while (stack.length > 0) {
      const cur = stack.pop()!;
      w0[cur.depth] = Math.max(w0[cur.depth] ?? 0, ownOf(cur.id).w);
      // 用 children 而不是 kidsOf：收起那支的列宽也要留，否则展开时压到隔壁列
      for (const kid of children.get(cur.id) ?? []) {
        stack.push({ id: kid, depth: cur.depth + 1 });
      }
    }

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
  hidden?: Set<string>,
): number {
  // 按上沿排一次：候选往下挪时，只跟「还可能压住它」的卡比。
  // 老写法每轮都跟全图 N 张卡两两比、最多 200 轮（O(200×N)），
  // 大图上每建一张新卡都要重来一遍，这里改成「一次排序 + 一个只进不退的游标」。
  const others = map.nodes
    .filter((n) => !hidden?.has(n.id))
    .map((n) => nodeBox(n, sizes))
    .sort((a, b) => a.y - b.y);
  let y = startY;
  /** 第一个还可能压住候选的卡：底边已经越过候选上沿的都跳过 */
  let first = 0;
  // 最多挪 200 次，避免异常数据导致死循环
  for (let guard = 0; guard < 200; guard++) {
    const candidate: Box = { ...box, y };
    while (first < others.length && others[first]!.y + others[first]!.h <= y) first++;
    let hit: Box | null = null;
    for (let i = first; i < others.length; i++) {
      const other = others[i]!;
      // 后面的卡上沿更靠下，压不到候选了
      if (other.y >= candidate.y + candidate.h) break;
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
  /** 纵向档：父卡下沿到子卡上沿的缝（默认同 tidyLayout 的 downGap） */
  downGap?: number;
  /** 纵向档：每深一层往右缩进多少（默认同 tidyLayout 的 indent） */
  indent?: number;
  /** 同层相邻卡的缝（默认同 tidyLayout 的 rowGap） */
  rowGap?: number;
  /** 画布实测出来的卡尺寸：有就按真尺寸避让 */
  sizes?: NodeSizes;
  /**
   * 当前排版档位，默认放射
   *
   * down 档新卡落到父卡下方缩进一列；radial 档左侧分支继续往左长。
   * 不带档位时按放射档（与 tidyLayout 不传 mode 时同一档）。
   */
  mode?: TidyMode;
  /**
   * 已经建好的邻接表
   *
   * 调用方手上已经有这张图的邻接表时就传进来，省一次重建
   * （大图上建一次邻接表要扫全图，新建卡片这条路径上会跑好几遍）。
   * 必须是同一张 map 建出来的那份，传错的话落位会算歪。
   */
  adj?: Adjacency;
  /** 折叠态：被藏起来的卡不算障碍（新卡落位时不用躲它们） */
  collapsed?: CollapseView;
}

/**
 * 这张卡在中心卡的哪一侧（与 tidyLayout 的放射分侧同一套判定）
 *
 * 返回 1 表示右侧（或正压在中心线上），-1 表示左侧。
 */
function sideOf(
  map: MapDoc,
  adj: Adjacency,
  node: Node,
  sizes?: NodeSizes,
): 1 | -1 {
  const centerId = findRootId(map, adj);
  return sideById(adj, centerId, node.id, sizes);
}

/**
 * 某张卡在中心卡树的哪一侧（与 tidyLayout 放射分侧同一口径：只比横坐标中线）
 *
 * 只有中心卡的后代才有「左支 / 右支」这一说：整理排版里放射档只看中心卡的
 * 子卡（tidyLayout placeSide），散卡、独立小树一律排到主图下方、起点往右长
 * （placeStray）。不在这棵树里的卡按坐标比，左边那张会被当成左支往左长，
 * 一按整理就跳到右边（C11 第 3 条）。
 * 返回 1 表示右侧（或正压在中心线上、以及不属于中心卡的卡），-1 表示左侧。
 */
function sideById(
  adj: Adjacency,
  centerId: string | null,
  id: string,
  sizes?: NodeSizes,
): 1 | -1 {
  const center = centerId ? adj.byId.get(centerId) : undefined;
  if (!center || center.id === id) return 1;
  if (!isDescendant(adj, center.id, id)) return 1;
  const node = adj.byId.get(id);
  if (!node) return 1;
  const centerMid = center.x + sizeOf(center, sizes).w / 2;
  const nodeMid = node.x + sizeOf(node, sizes).w / 2;
  return nodeMid < centerMid - 1 ? -1 : 1;
}

/** 顺着父链往上找有没有走到中心卡（环上最多走 N 步） */
function isDescendant(adj: Adjacency, centerId: string, id: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur != null && !seen.has(cur)) {
    if (cur === centerId) return true;
    seen.add(cur);
    cur = adj.parents.get(cur)?.[0];
  }
  return false;
}

/**
 * 父卡所在那一列有多宽
 *
 * tidyLayout 排的是「一列齐边」，列宽 = 这一列最宽的卡。
 * 新卡落位照同一套算，建卡时的位置才跟「整理排版」的结果对得上
 * （不然新卡建好在一处，一按整理就跳到另一处）。
 * 父卡的兄弟就是同列的卡；父卡没有兄弟（自己就是中心卡）时列宽 = 它自己的宽度。
 *
 * 只能算到本地这一列：tidyLayout 的列宽是整侧同层最宽那张卡（跨分支），
 * 这里取的是父卡跟它兄弟。最深几层会和整理排版的最终列宽有出入（新卡先落在
 * 本地宽度估出的位置，一按整理可能挪到同侧更宽的那一列，不影响能不能用）。
 */
function columnWidthOf(
  adj: Adjacency,
  parent: Node,
  sizes?: NodeSizes,
  centerId: string | null = null,
  dir: 1 | -1 = 1,
  twoSided = false,
): number {
  let w = sizeOf(parent, sizes).w;
  const parentId = adj.parents.get(parent.id)?.[0];
  if (parentId != null) {
    for (const sib of adj.children.get(parentId) ?? []) {
      const node = adj.byId.get(sib);
      if (!node) continue;
      // 放射档：左右两边各是一套独立的列（tidyLayout 的 placeSide 分开算 colsFor），
      // 只数同侧的兄弟；不然左边一张宽卡会把右边的列撑宽（C11 第 1 条）
      if (twoSided && sideById(adj, centerId, sib, sizes) !== dir) continue;
      w = Math.max(w, sizeOf(node, sizes).w);
    }
  }
  return w;
}

/** 新子节点：按当前排版档位找位置 */
export function suggestChildPosition(
  map: MapDoc,
  parentId: string,
  opts: SuggestOptions = {},
): NodePosition {
  const parent = map.nodes.find((n) => n.id === parentId);
  if (!parent) return { x: 0, y: 0 };

  const width = opts.width ?? 120;
  const height = opts.height ?? 36;
  const columnGap = opts.columnGap ?? DEFAULTS.columnGap;
  const indent = opts.indent ?? DEFAULTS.indent;
  const downGap = opts.downGap ?? DEFAULTS.downGap;
  const rowGap = opts.rowGap ?? DEFAULTS.rowGap;
  const mode = opts.mode ?? "radial";

  const adj = opts.adj ?? buildAdjacency(map);
  const hidden = opts.collapsed ? hiddenByCollapse(map, opts.collapsed) : undefined;
  const kids = (adj.children.get(parentId) ?? [])
    .map((id) => adj.byId.get(id))
    .filter((n): n is Node => Boolean(n));

  // 纵向 / 时间线两档：子卡缩进排在父卡下面，不往右加列
  if (mode === "down" || mode === "timeline") {
    const x = parent.x + indent;
    const startY = parent.y + sizeOf(parent, opts.sizes).h + downGap;
    const y = findFreeY(
      map,
      { x, y: startY, w: width, h: height },
      startY,
      opts.sizes,
      rowGap,
      hidden,
    );
    return { x, y };
  }

  let startY = parent.y;
  if (kids.length > 0) {
    startY = Math.max(...kids.map((kid) => kid.y + sizeOf(kid, opts.sizes).h + rowGap));
  }
  // 折叠：被藏起来的子卡不算起排基准，否则新卡被顶到藏起来那片的下方（B2）
  if (hidden && kids.length > 0) {
    const visible = kids.filter((kid) => !hidden.has(kid.id));
    startY =
      visible.length > 0
        ? Math.max(...visible.map((kid) => kid.y + sizeOf(kid, opts.sizes).h + rowGap))
        : parent.y;
  }

  // 放射档：挂在左支下面的新卡继续往左，别落回中心那一列
  const centerId = findRootId(map, adj);
  const dir = mode === "radial" && sideById(adj, centerId, parentId, opts.sizes) < 0 ? -1 : 1;
  let x: number;
  if (kids.length > 0) {
    // 父卡已经有子卡：新卡就跟它们同一列（用户眼前那一列），别自己另起一列。
    // 列内对齐跟 tidyLayout 一口径：右列齐左沿、左列齐右沿。
    const first = kids[0]!;
    const kidW = sizeOf(first, opts.sizes).w;
    x = dir > 0 ? first.x : first.x + kidW - width;
  } else {
    // 还没有子卡：按 tidyLayout 的列口径推位置（colsFor）：
    // 下一列的边沿 = 上一列的边沿 + max(columnGap - 新列最宽卡, MIN_COL_GAP)
    // 这里 kids 恒为空，新列只有这张新卡，列宽就是它自己
    const colGap = Math.max(columnGap - width, MIN_COL_GAP);
    // 放射档只数同侧兄弟；right 档整棵树都在右边、colsFor 也不分侧
    const colW = columnWidthOf(adj, parent, opts.sizes, centerId, dir, mode === "radial");
    const parentW = sizeOf(parent, opts.sizes).w;
    // 右列：子卡左沿 = 父卡那一列的右沿 + 缝
    // 左列：子卡右沿 = 父卡那一列的左沿 - 缝
    x =
      dir > 0
        ? parent.x + colW + colGap
        : parent.x + parentW - colW - colGap - width;
  }
  const y = findFreeY(map, { x, y: startY, w: width, h: height }, startY, opts.sizes, rowGap, hidden);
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
  const rowGap = opts.rowGap ?? DEFAULTS.rowGap;

  const adj = opts.adj ?? buildAdjacency(map);
  const hidden = opts.collapsed ? hiddenByCollapse(map, opts.collapsed) : undefined;
  const parents = adj.parents.get(nodeId) ?? [];
  const parentId = parents[0];
  // 多父图：这颗卡同时挂在几个父下面，「跟哪个父的列」没有唯一答案。
  // 跟第一个父走等于随机挑一列 → 改成跟**自己这一列**走：新兄弟卡就落在它旁边，
  // 位置确定、用户看着也对（单父时保持原样：跟父的子列）。
  if (parentId && parents.length === 1) {
    // 放射档左支：同列往下加一张，别把兄弟甩到右边那一列
    if (
      (opts.mode ?? "radial") === "radial" &&
      sideOf(map, adj, node, opts.sizes) < 0
    ) {
      const width = opts.width ?? 120;
      const height = opts.height ?? 36;
      // 左列整列右对齐（tidyLayout place：colX + (colW - own.w)）：新兄弟右沿贴父卡右沿，
      // 不是左沿对齐 —— 否则宽窄不一时整理排版会把它横着挪（C11 第 2 条）
      const x = node.x + sizeOf(node, opts.sizes).w - width;
      const startY = node.y + sizeOf(node, opts.sizes).h + rowGap;
      const y = findFreeY(
        map,
        { x, y: startY, w: width, h: height },
        startY,
        opts.sizes,
        rowGap,
        hidden,
      );
      return { x, y };
    }
    return suggestChildPosition(map, parentId, opts);
  }

  const width = opts.width ?? 120;
  const height = opts.height ?? 36;
  const startY = node.y + sizeOf(node, opts.sizes).h + rowGap;
  const y = findFreeY(
    map,
    { x: node.x, y: startY, w: width, h: height },
    startY,
    opts.sizes,
    rowGap,
    hidden,
  );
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
 * 每深一层往外一列，父卡在自己的子树块里垂直居中。整块先贴 root 外侧居中
 * （放射档左支往左，其余往右），和看得见的卡重叠就上下双向就近挪（先到先用），
 * 这一列实在放不下才往外换一列。
 * 只动这一支，别的卡一个不碰；仍然藏着的卡不算障碍——它们的折叠点将来展开时
 * 会自己重找空位，不会一直留在旧坐标上（旧版 2026-10-12 修的「明明有空位却
 * 滑到最下面」就是障碍算成了全量数据）。
 *
 * ★ sizes 必须带上这一支每张卡的实测尺寸：刚露出来的卡还没渲染，缺了就只能按文字
 * 估高估宽，块高、居中、列位全跟着偏，缝就忽大忽小（旧版不会，它先渲染一趟再排版）。
 * 调用方要先拿画布把这批卡量出来（见 CanvasView.measureNodes）。
 *
 * @returns 刚露出来的卡的新坐标；root 不在结果里
 */
export function placeRevealedBranch(
  map: MapDoc,
  rootId: string,
  revealedIds: Set<string>,
  hiddenIds: Set<string>,
  sizes?: NodeSizes,
  mode: TidyMode = "radial",
): Map<string, NodePosition> {
  const adj = buildAdjacency(map);
  const root = adj.byId.get(rootId);
  if (!root) return new Map();

  // 放射档的左支往左排，别翻到中心右边；其它档位一律往右
  let dir: 1 | -1 = 1;
  if (mode === "radial") {
    const centerId = findRootId(map, adj);
    const center = centerId ? adj.byId.get(centerId) : undefined;
    if (center && center.id !== rootId) {
      const centerBox = nodeBox(center, sizes);
      const rootBox = nodeBox(root, sizes);
      if (root.x + rootBox.w / 2 < center.x + centerBox.w / 2 - 1) dir = -1;
    }
  }

  // 这一支现在真正看得见的形状：顺连线走，仍然藏着的（嵌套折叠点还收着的）当叶子停下
  const treeKids = new Map<string, string[]>();
  const seen = new Set<string>([rootId]);
  {
    type Frame = { pid: string; kids: string[]; i: number };
    const open = (pid: string): Frame | null => {
      const kids = (adj.children.get(pid) ?? []).filter(
        (kid) => revealedIds.has(kid) && !hiddenIds.has(kid) && !seen.has(kid),
      );
      if (kids.length === 0) return null;
      // 子级顺序＝画布上的上下顺序（按存档 y 排）
      kids.sort((a, b) => adj.byId.get(a)!.y - adj.byId.get(b)!.y);
      treeKids.set(pid, kids);
      return { pid, kids, i: 0 };
    };
    const stack: Frame[] = [];
    const rootFrame = open(rootId);
    if (rootFrame) stack.push(rootFrame);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (frame.i >= frame.kids.length) {
        stack.pop();
        continue;
      }
      const kid = frame.kids[frame.i++]!;
      if (seen.has(kid)) continue;
      seen.add(kid);
      const next = open(kid);
      if (next) stack.push(next);
    }
  }

  const boxOf = new Map<string, Box>();
  boxOf.set(rootId, nodeBox(root, sizes));
  for (const kids of treeKids.values()) {
    for (const kid of kids) boxOf.set(kid, nodeBox(adj.byId.get(kid)!, sizes));
  }
  if (boxOf.size <= 1) return new Map();

  // 块高：叶子是自己；父卡取「自己」与「子级摞起来」里大的那个
  const blockH = new Map<string, number>();
  {
    const order: string[] = [];
    const walked = new Set<string>();
    const stack: Array<{ id: string; expanded: boolean }> = [{ id: rootId, expanded: false }];
    while (stack.length > 0) {
      const item = stack.pop()!;
      if (item.expanded) {
        order.push(item.id);
        continue;
      }
      if (walked.has(item.id)) continue;
      walked.add(item.id);
      stack.push({ id: item.id, expanded: true });
      const kids = treeKids.get(item.id) ?? [];
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push({ id: kids[i]!, expanded: false });
      }
    }
    for (const id of order) {
      const own = boxOf.get(id)!.h;
      const kids = treeKids.get(id);
      let h = own;
      if (kids && kids.length > 0) {
        let sum = 0;
        for (const kid of kids) sum += blockH.get(kid)! + PARK_ROW;
        h = Math.max(own, sum - PARK_ROW);
      }
      // 叶子也要记自己的块高：父卡居中要用到每一张卡的块高
      blockH.set(id, h);
    }
  }

  // 给定块顶 y、块左 x 生成一套位置；父卡在自己的块里垂直居中
  // dir < 0 时 x0 是子列的右沿，子卡整列右对齐着往左排
  // 子支在自己的块里垂直居中（跟父卡居中同一口径）：父卡比子支那一摞还高时，
  // 子支不顶着父卡上沿排。genPos 和 candidateFits 必须共用这一套 —— 不共用的话
  // 检测过的位置和实际落位会整体错开半个差（B1：检测过的框跟实际落位不是同一套）
  const kidBlockH = (id: string): number => {
    const kids = treeKids.get(id) ?? [];
    return (
      kids.reduce((sum, kid) => sum + (blockH.get(kid) ?? 0), 0) +
      Math.max(0, kids.length - 1) * PARK_ROW
    );
  };
  const kidsStartY = (id: string, t: number): number =>
    t + ((blockH.get(id) ?? 0) - kidBlockH(id)) / 2;
  const genPos = (top: number, x0: number): Map<string, NodePosition> => {
    const pos = new Map<string, NodePosition>();
    const stack: Array<{ id: string; t: number; x: number }> = [{ id: rootId, t: top, x: x0 }];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const { id, t, x } = cur;
      if (id !== rootId) {
        pos.set(id, {
          x: Math.round(x),
          y: Math.round(t + (blockH.get(id)! - boxOf.get(id)!.h) / 2),
        });
      }
      const kids = treeKids.get(id) ?? [];
      const starts: Array<{ id: string; t: number; x: number }> = [];
      let y = kidsStartY(id, t);
      for (const kid of kids) {
        const kidW = boxOf.get(kid)!.w;
        const childX =
          id === rootId
            ? dir > 0
              ? x0
              : x0 - kidW
            : dir > 0
              ? x + boxOf.get(id)!.w + PARK_COL
              : x - PARK_COL - kidW;
        starts.push({ id: kid, t: y, x: childX });
        y += blockH.get(kid)! + PARK_ROW;
      }
      for (let i = starts.length - 1; i >= 0; i--) {
        stack.push(starts[i]!);
      }
    }
    return pos;
  };

  // 障碍＝看得见的别人：root 自己和这一支除外，藏着的卡也不算
  const standing: Box[] = [];
  for (const n of map.nodes) {
    if (n.id === rootId || revealedIds.has(n.id) || hiddenIds.has(n.id)) continue;
    standing.push(nodeBox(n, sizes));
  }
  // 障碍建一次网格索引：候选位每个都要跟全部可见卡两两比，是 O(试探次数 × 支大小 × 全图)
  const CELL = 240;
  const grid = new Map<string, Box[]>();
  const cellKey = (cx: number, cy: number): string => `${cx},${cy}`;
  for (const o of standing) {
    const x0c = Math.floor(o.x / CELL);
    const y0c = Math.floor(o.y / CELL);
    const x1c = Math.floor((o.x + o.w) / CELL);
    const y1c = Math.floor((o.y + o.h) / CELL);
    for (let cx = x0c; cx <= x1c; cx++) {
      for (let cy = y0c; cy <= y1c; cy++) {
        const key = cellKey(cx, cy);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(o);
      }
    }
  }
  const overlapsAny = (r: Box): boolean => {
    const x0c = Math.floor(r.x / CELL);
    const y0c = Math.floor(r.y / CELL);
    const x1c = Math.floor((r.x + r.w) / CELL);
    const y1c = Math.floor((r.y + r.h) / CELL);
    for (let cx = x0c; cx <= x1c; cx++) {
      for (let cy = y0c; cy <= y1c; cy++) {
        const bucket = grid.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (const o of bucket) {
          if (overlaps(r, o)) return true;
        }
      }
    }
    return false;
  };
  // 试一个候选位时不生成整张 pos 表：沿树直接算每张卡的框并早退
  const candidateFits = (top: number, x0: number): boolean => {
    const stack: Array<{ id: string; t: number; x: number }> = [{ id: rootId, t: top, x: x0 }];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const { id, t, x } = cur;
      if (id !== rootId) {
        const b = boxOf.get(id)!;
        const px = Math.round(x);
        const py = Math.round(t + (blockH.get(id)! - b.h) / 2);
        const r: Box = {
          x: px - PARK_BREATH,
          y: py - PARK_BREATH,
          w: b.w + PARK_BREATH * 2,
          h: b.h + PARK_BREATH * 2,
        };
        if (overlapsAny(r)) return false;
      }
      const kids = treeKids.get(id) ?? [];
      const starts: Array<{ id: string; t: number; x: number }> = [];
      // 子级起点跟 genPos 共用 kidsStartY（B1）：父卡比子级摞高时子级居中，
      // 检测的框跟实际落位才对得上
      let y = kidsStartY(id, t);
      for (const kid of kids) {
        const kidW = boxOf.get(kid)!.w;
        const childX =
          id === rootId
            ? dir > 0
              ? x0
              : x0 - kidW
            : dir > 0
              ? x + boxOf.get(id)!.w + PARK_COL
              : x - PARK_COL - kidW;
        starts.push({ id: kid, t: y, x: childX });
        y += blockH.get(kid)! + PARK_ROW;
      }
      for (let i = starts.length - 1; i >= 0; i--) stack.push(starts[i]!);
    }
    return true;
  };

  const rootBox = boxOf.get(rootId)!;
  const totalH = blockH.get(rootId)!;
  const ox = dir > 0 ? root.x + rootBox.w + PARK_COL : root.x - PARK_COL;
  const idealY = root.y + rootBox.h / 2 - totalH / 2;

  // 画布是无限的，不做上下界钳制；就近优先，绝不为省事多滑几百像素
  let oy = idealY;
  let x0 = ox;
  let found = false;
  for (let col = 0; col <= 8 && !found; col++) {
    x0 = ox + dir * col * PARK_COL_STEP;
    for (let i = 0; i <= Math.max(PARK_MAX_UP, PARK_MAX_DOWN) && !found; i++) {
      const cands: number[] = [];
      if (i === 0) cands.push(idealY);
      else {
        if (i <= PARK_MAX_UP) cands.push(idealY - i * PARK_STEP);
        if (i <= PARK_MAX_DOWN) cands.push(idealY + i * PARK_STEP);
      }
      for (const cand of cands) {
        if (candidateFits(cand, x0)) {
          oy = cand;
          found = true;
          break;
        }
      }
    }
  }

  // 所有候选都撞了：宁可退到所有可见卡下方另起一块，也不把这一支叠到别人身上。
  // 画布无上界，这样至少保证这一支自己互不重叠、也不压住任何看得见的卡。
  if (!found) {
    let maxBottom = rootBox.y + rootBox.h;
    for (const o of standing) maxBottom = Math.max(maxBottom, o.y + o.h);
    oy = maxBottom + PARK_STEP;
    x0 = ox;
  }

  return genPos(oy, x0);
}
