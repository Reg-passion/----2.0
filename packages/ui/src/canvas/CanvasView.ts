/**
 * 画布视图 —— 思维导图 2.0
 *
 * 纯 DOM 渲染（不用框架）：画布是命令式操作（transform / 绝对定位），
 * 框架的 diff 反而碍事。
 *
 * 结构（与原版一致）：
 *   #canvasWrap         滚动容器
 *     #canvas           逻辑尺寸 = space.width * zoom
 *       div#gridLayer   网格（视口 + 一个周期大，跟手只改 transform）
 *       svg#linkLayer   连线（与节点层共用一套 content 坐标 + transform）
 *       div#nodeLayer   节点（transform: translate + scale）
 *       svg#labelLayer  标签（同上）
 *
 * ★ 为什么这个结构能正确工作（原版注释）：
 *   - 三张内容层用同一个 transform 平移缩放，坐标系不分家。
 *   - 分层是因为 SVG 的线要画在卡片下面、标签要浮在最上面。
 *   - 缩放只改 transform、不改各层布局尺寸；否则 SVG 重新布局会慢一帧，
 *     缩放时连线会拖在卡片后面（闪影）。
 */

import type { MapDoc, Node } from "../../../core/src/model/db.ts";
import { buildAdjacency } from "../../../core/src/graph/adjacency.ts";
import {
  hiddenByCollapse,
  isFoldedIn,
  revealCounts,
  withCollapsedView,
} from "../../../core/src/graph/collapse.ts";
import { findRootId, levelsOf } from "../../../core/src/graph/levels.ts";
import {
  expandRect,
  parseRadii,
  pickHit,
  sticksOut,
  unionRect,
  type HitCandidate,
  type HitShape,
  type ScreenRect,
} from "./hit.ts";
import { linkPathD, linkPathDOrEmpty, labelPlacement, type NodeBox } from "./links.ts";
import {
  clampZoom,
  computeContentBox,
  computeSpace,
  panShift,
  pinchShift,
  screenToContent,
  scrollToAnchor,
  scrollToCenter,
  CONTENT_PADDING,
  DEFAULT_SPACE_H,
  DEFAULT_SPACE_W,
  type CanvasSpace,
  type ContentBox,
  type Viewport,
} from "./zoom.ts";
import { ListenerBag } from "../util/listeners.ts";
import { appendKeywordText } from "../note/cardMarkup.ts";

export type InlineEditAction = "done" | "sibling" | "child" | "outdent";

/** 一张图的视口快照：视口中心落在哪个内容点、当时多少倍率 */
export interface CanvasViewSnapshot {
  x: number;
  y: number;
  zoom: number;
}

/** 内联编辑结束时要保存的内容；新节点在提交前不存在于 DB */
export interface InlineEditCommit {
  /** null = 新建节点 */
  nodeId: string | null;
  text: string;
  x: number;
  y: number;
  parentId: string | null;
  action: InlineEditAction;
  /** 时间轴节点：横向铺开（1 = 时间轴，0/null = 普通；外部按数值写） */
  axis?: boolean | null;
}

/** 提交后继续编辑的位置；返回 null = 结束编辑 */
export interface InlineEditNext {
  /** 指定已有节点继续编辑（目前不用，保留给后续快捷操作） */
  nodeId?: string | null;
  x: number;
  y: number;
  parentId: string | null;
  /** 时间轴节点：横向铺开（1 = 时间轴，0/null = 普通） */
  axis?: boolean | number | null;
}

/** 徽标在屏幕上的矩形（贴边弹层用，不把 DOM 元素传给回调） */
export interface NodeCardsAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasCallbacks {
  /** 双击空白新建节点（内容坐标） */
  onCreateNode?: (x: number, y: number) => void;
  /** 点击节点 */
  onSelectNode?: (id: string) => void;
  /** 拖动节点结束（位置已变） */
  onNodeMoved?: (id: string, x: number, y: number) => void;
  /** 双击节点（编辑文字） */
  onEditNode?: (id: string) => void;
  /** 点击折叠按钮 */
  onToggleFold?: (id: string) => void;
  /** 缩放变化 */
  onZoomChange?: (zoom: number) => void;
  /** 右键节点（屏幕坐标，用于弹菜单） */
  onNodeContextMenu?: (id: string, clientX: number, clientY: number) => void;
  /** 点击节点上的笔记卡徽标（anchor 是徽标的屏幕矩形，用于贴边弹层） */
  onOpenNodeCards?: (id: string, anchor: NodeCardsAnchor) => void;
  /** 点击节点上的「子图」角标（childId 是这张卡挂的子图文件 id） */
  onOpenNodeSubmap?: (id: string, childId: string) => void;
  /** Ctrl 拖圆点：建立关系线（不参与父子层级） */
  onCreateLinks?: (from: string, targets: string[]) => void;
  /** 拖圆点落在空白：在落点长一张子卡（父子连线，可折叠） */
  onCreateChildAt?: (parentId: string, x: number, y: number) => void;
  /** 拖圆点落在另一张卡上：把它收编成子卡 */
  onAttachChild?: (parentId: string, childId: string) => void;
  /** Ctrl 批量点击：把选中的卡都收编成起点的子卡（一次撤销） */
  onAttachChildren?: (parentId: string, childIds: string[]) => void;
  /** 右键连线（屏幕坐标） */
  onLinkContextMenu?: (from: string, to: string, clientX: number, clientY: number) => void;
  /** 复习模式：单击被遮的卡片（揭示这一张） */
  onRevealNode?: (id: string) => void;
  /** 复习模式：长按被遮的卡片（揭示整支） */
  onRevealBranch?: (id: string) => void;
  /** 复习模式「露一级目录」：单击一级目录提示卡（展开 / 收起它的直接要点） */
  onReviewOutlineClick?: (id: string) => void;
  /** 内联编辑提交；返回下一步要编辑的位置（连续建图） */
  onInlineEditCommit?: (edit: InlineEditCommit) => InlineEditNext | null | void;
}

export interface CanvasOptions {
  root: HTMLElement;
  callbacks?: CanvasCallbacks;
}

/** 卡片最小尺寸（与原版 CSS 一致） */
const NODE_MIN_W = 46;
const NODE_MIN_H = 26;

/** 正模：网格相位折回 [0, n)，C 系取模会把负位移留在负数区 */
const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** 量卡尺寸时的临时层宽：远大于任何卡片坐标，量完由 #applySpace 收回真实包络 */
const MEASURE_W = 100000;

/**
 * 拖动的死区：位移小于 4 **屏幕像素** 算「点了一下」，既不长卡也不挪卡。
 * 圆点拖线和拖卡共用。按屏幕像素而不是内容坐标计，是因为缩到 20% 时
 * 内容坐标被放大 5 倍，手抖一下就已经越过死区，卡会跟着乱跑。
 */
const DRAG_SLOP = 4;

/**
 * 落点判定「拿不准」时的回退半径（屏幕像素）
 *
 * 卡上伸到卡外的小签（连线圆点的透明命中圈、子图签的悬停圈）最多伸出去十来像素。
 * 落在这个圈里却没落进任何形状时，就老实退回问浏览器，别自己拍板。
 */
const HIT_NEAR = 12;

/** 触摸手势阈值：位移小于 8px 算点击；长按 520ms；双击间隔 320ms */
const TOUCH_SLOP = 8;
const TOUCH_LONG_PRESS = 520;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_DIST = 26;

/** 与 main.css 的手机断点保持一致：手机上没有实体键盘，编辑操作要落到按钮上 */
const PHONE_MEDIA = "(max-width: 760px)";

/** 手机上 fit 的可读地板：再低卡里的字就没必要读了，宁可不全（全览另有入口） */
const READABLE_ZOOM = 0.8;

/**
 * 手机编辑操作行在卡片下沿再往下占的高度（内容坐标）
 *
 * CSS：top: 100% + 6px，min-height 52 + padding 8 + 边框 2。留够它，
 * 键盘把视口压矮后才不会只剩输入框、按钮全被压到操作条后面。
 */
const EDIT_ACTIONS_ROOM = 72;

function isPhoneLayout(): boolean {
  return window.matchMedia(PHONE_MEDIA).matches;
}

/** DOMRect → 落点判定用的屏幕矩形 */
function toScreenRect(rect: DOMRect): ScreenRect {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** 一次触摸手势：从 touchstart 记录下来，touchend 判断是点击还是拖动 */
interface TouchState {
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  kind: "blank" | "drag" | "link" | "link-hit";
  id: string | null;
  link: { from: string; to: string } | null;
  moved: boolean;
  longPressed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * 捏合手势冻结下来的基准
 *
 * ★ 手势里滚动位置、space 偏移、wrap 屏幕矩形都不再读：
 *   旧路径每帧写一次 canvas 的负 margin、再写一次 scrollLeft，下一帧又把 scrollLeft
 *   读回来 —— 一帧两次强制同步布局，卡片越多越卡。
 *   这里按下两指时取一次，手势里只剩算术。
 */
interface PinchFreeze {
  /** 有符号滚动位置（负值部分由负 margin 补偿） */
  left: number;
  top: number;
  /** 当时的空间偏移（手势里 space 冻结） */
  offsetX: number;
  offsetY: number;
  /** wrap 的屏幕矩形：手势里窗口不动，缓存住省掉每帧 getBoundingClientRect */
  rectLeft: number;
  rectTop: number;
  /** 起点两指中点底下的内容点：整个手势期间它跟着手指走 */
  focusX: number;
  focusY: number;
  /** 起始指距与缩放 */
  d0: number;
  z0: number;
}

/** 一条连线对应的 DOM（拖动节点时按 from/to 更新，避免按序号错位） */
interface LinkEls {
  from: string;
  to: string;
  path: SVGPathElement;
  hit: SVGPathElement;
  label: SVGTextElement | null;
  /** 上一次写进 d 的值：没变就一个字都不用写 */
  d: string;
  /** 这条线的 DOM 指纹：没变就复用同一组 path / hit / label */
  key: string;
}

interface EditState {
  nodeId: string | null;
  x: number;
  y: number;
  parentId: string | null;
  /** 新建中的时间轴节点：提交时要告诉外面「这是一张时期卡」 */
  axis: boolean;
  textarea: HTMLTextAreaElement;
  el: HTMLElement;
  ghost: boolean;
}

/** 折叠态内容相同就不用重绘（每次 update 都会 clone 出新的对象） */
function sameRecord(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  for (const key of ak) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** 挂卡列表按顺序比 —— 只增删一张也得整层重绘，徽标才会出来 */
function sameCards(a: Node, b: Node): boolean {
  const ac = a.cards ?? [];
  const bc = b.cards ?? [];
  if (ac.length !== bc.length) return false;
  for (let i = 0; i < ac.length; i++) {
    if (ac[i] !== bc[i]) return false;
  }
  return true;
}

/** 两个引用指向同一处就算一样（每次写库都会深克隆出新对象，不能比引用） */
function sameRef(a: Node, b: Node): boolean {
  if (!a.ref || !b.ref) return a.ref === b.ref;
  return (
    a.ref.chapterId === b.ref.chapterId &&
    a.ref.nodeId === b.ref.nodeId &&
    a.ref.subMapId === b.ref.subMapId &&
    a.ref.subjectId === b.ref.subjectId
  );
}

/** 跳转目标是不是同一处 */
function sameGoto(a: Node, b: Node): boolean {
  if (!a.goto || !b.goto) return a.goto === b.goto;
  return (
    a.goto.chapterId === b.goto.chapterId &&
    a.goto.nodeId === b.goto.nodeId &&
    a.goto.subMapId === b.goto.subMapId &&
    a.goto.subjectId === b.goto.subjectId
  );
}

function sameTags(a: Node, b: Node): boolean {
  const at = a.tags ?? [];
  const bt = b.tags ?? [];
  if (at.length !== bt.length) return false;
  for (let i = 0; i < at.length; i++) if (at[i] !== bt[i]) return false;
  return true;
}

function sameSides(a: Node, b: Node): boolean {
  const as = a.sides ?? [];
  const bs = b.sides ?? [];
  if (as.length !== bs.length) return false;
  for (let i = 0; i < as.length; i++) if (as[i] !== bs[i]) return false;
  return true;
}

/** 除坐标以外的一切都相同 —— 用来判定「这次只是拖了张卡」 */
function sameShape(a: Node, b: Node): boolean {
  return (
    a.text === b.text &&
    sameSides(a, b) &&
    a.raw === b.raw &&
    a.wide === b.wide &&
    a.bold === b.bold &&
    a.foldable === b.foldable &&
    a.isCollapsed === b.isCollapsed &&
    a.note === b.note &&
    sameCards(a, b) &&
    a.child === b.child &&
    a.kind === b.kind &&
    a.axis === b.axis &&
    sameRef(a, b) &&
    sameGoto(a, b) &&
    sameTags(a, b)
  );
}

export class CanvasView {
  readonly wrap: HTMLElement;
  readonly canvas: HTMLElement;
  readonly linkLayer: SVGSVGElement;
  readonly nodeLayer: HTMLElement;
  /** 标签独立成层，压在卡片上面，避免被卡片挡住 */
  readonly labelLayer: SVGSVGElement;
  /** 网格层：只有「视口 + 一个网格周期」大，跟手只改 transform，不走画布背景重绘 */
  #gridLayer: HTMLElement;

  #callbacks: CanvasCallbacks;
  #space: CanvasSpace;

  /**
   * 常驻监听的登记簿（window / wrap / 画布层上的那些）
   *
   * 卡上的按钮、折叠签这些「一次性元素」不用记：元素被换掉时监听跟着元素一起没。
   * 挂在 window 上的那些不一样 —— 元素走了监听还在，不摘就是永久泄漏。
   */
  #listeners = new ListenerBag();
  /** 拆过一次就不再拆（dispose 允许重复调用） */
  #disposed = false;

  /** 内容层在画布坐标系里的原点；层内坐标 = 内容坐标 − 原点 */
  #layerOrigin = { x: 0, y: 0 };
  #zoom = 1;
  #map: MapDoc = { nodes: [], links: [] };
  /** 当前 #map 节点按 id 索引（setData 换 map 时重建），替代热点路径上的反复 .find 线性扫 */
  #nodeById: Map<string, Node> = new Map();
  #selectedId: string | null = null;
  /** 遮字状态：nodeId -> 是否可见；null = 不遮 */
  #mask: Map<string, boolean> | null = null;
  /** 复习「露一级目录」模式下的提示卡 id（点了展开/收起直接要点） */
  #outlinePrompts: Set<string> = new Set();
  /** 长按标记：长按已经触发过，mouseup 时不要再当单击处理 */
  #longPressed = false;
  /** 长按计时器 */
  #longPressTimer: ReturnType<typeof setTimeout> | null = null;
  #collapsed: Record<string, boolean> = {};
  #nodeEls = new Map<string, HTMLElement>();
  #nodeBoxes = new Map<string, NodeBox>();
  /** 每张卡上一次建 DOM 时的指纹：没变就复用旧元素，只改位置 */
  #nodeKeys = new Map<string, string>();
  /** 关系线箭头定义：只建一次，不再每次重绘都重建 */
  #linkDefs: SVGDefsElement | null = null;
  /** 最后一次量到的卡尺寸；卡被折叠藏出 DOM 后仍留着，收起/展开的让位才量得准 */
  #knownSizes = new Map<string, { w: number; h: number }>();
  /** 字号档只改 --fs-k、不走 render：靠它把被 CSS 改尺寸的卡就地收回缓存（见 #onCardResize） */
  #sizeWatch: ResizeObserver | null =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => this.#onCardResize(entries))
      : null;
  /** 展开着的答案块（只存在内存里，不进存档）：键是 `${节点 id}\u0000${第几块}` */
  #detailOpen = new Set<string>();
  /** 本趟渲染算好的「展开这张能露几张」，只收折叠点；见 render 里的 revealCounts */
  #revealCounts = new Map<string, number>();

  // 连线
  #linkEls: LinkEls[] = [];
  /** 节点 → 与它相连的线。拖一张卡只需要重写这几条 */
  #linksByNode = new Map<string, LinkEls[]>();
  /** 从卡片圆点拖出的临时连线 */
  #linkDrag: {
    from: string;
    path: SVGPathElement;
    hoverId: string | null;
    /** true = 关系线（按住 Ctrl 拖）；false = 长子卡 / 收编 */
    relation: boolean;
    startX: number;
    startY: number;
    /** 挪出死区才算真的拖线；只是点一下圆点不能长卡 */
    moved: boolean;
    /**
     * 拖线期间冻结的视口/坐标换算基准
     *
     * ★ 每帧调 getBoundingClientRect 会把刚写完的连线路径强制回流；
     *   手势里视口不动，按下的那一刻取一次就够（同 PinchFreeze 的思路）。
     */
    view: {
      rectLeft: number;
      rectTop: number;
      scrollLeft: number;
      scrollTop: number;
      space: CanvasSpace;
      zoom: number;
      shiftX: number;
      shiftY: number;
    };
  } | null = null;
  /**
   * 拖线时的落点候选（拖线开始时量一次）
   *
   * ★ 每张卡在屏幕上的矩形 + 圆角。拖线途中每帧只做算术判定（见 hit.ts），
   *   不再每帧 document.elementsFromPoint（那一下要把整篇文档命中测试一遍，
   *   上一帧刚写完临时线的 d，浏览器被迫重排整张 SVG，拖线就发涩）。
   *   null = 还没量过（这时只能问浏览器）；[] = 量过了，图里没有卡。
   */
  #hitCandidates: HitCandidate[] | null = null;
  /** Ctrl 批量挂子卡的起点（父卡）与目标（子卡） */
  #chainSource: string | null = null;
  #chainTargets = new Set<string>();
  #chainHint: HTMLElement;
  /** 复习模式（此时不显示连线圆点、不允许编辑连线） */
  #reviewMode = false;

  // 内联编辑状态
  #edit: EditState | null = null;

  // 拖拽状态
  #drag: {
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null = null;

  /**
   * 空白处拖动平移
   *
   * ★ 手势里不写滚动位置：旧实现每帧写 canvas 的负 margin 再写 scrollLeft，
   *   合成器每帧都要重算滚动范围、整棵 canvas 子树重排，滚动位置还得读回来比较
   *   —— 手机上这就是「拖动跟手发涩」的主因。
   *   现在按下时只记手指起点，中途只改三层的 transform，
   *   收手时由 #endPan → #foldPinchShift 一次折回真实滚动（与捏合同一套账）。
   */
  #pan: {
    startX: number;
    startY: number;
  } | null = null;

  /** 触摸手势：鼠标事件在触屏上会被 preventDefault 压掉，这套状态只服务手指 */
  #touch: TouchState | null = null;
  /** 双指捏合进行中（指距/缩放的起点在 #pinchFreeze 里，这里只是个开关） */
  #pinch = false;
  /** 捏合也合帧：touchmove 可能比屏幕帧还密，只留最后一组指距/中点，一帧缩放一次 */
  #pinchSample: { d: number; x: number; y: number } | null = null;
  #pinchFrame: number | null = null;
  /**
   * 捏合认定的两根手指（touch.identifier）
   *
   * ★ 指距和中点只对「按下时那两根」有意义：三指里抬起一根再继续捏，剩下两根和
   *   旧 d0 对不上，下一帧按错指距算出来的倍率会让整屏瞬移。换指就重取基准。
   */
  #pinchIds: [number, number] | null = null;
  /** 上一次轻点：双击判定用（手机没有 dblclick，自己算） */
  #lastTap: {
    t: number;
    x: number;
    y: number;
    kind: "node" | "blank";
    id: string | null;
  } | null = null;

  /**
   * 指针最新位置（合帧用）
   *
   * ★ 鼠标每秒能发 125~1000 个 mousemove，屏幕只有 60 帧。
   *   逐事件重画会让连线表面积的无效化远快于重绘，线就老落后一两张卡；
   *   这里只留最后一个坐标，一帧落地一次。
   */
  #pointer: { x: number; y: number } | null = null;
  #pointerFrame: number | null = null;

  /**
   * 滚轮缩放（合帧）
   *
   * ★ 一次滚动能发十几个 wheel 事件，而每个事件都要改画布尺寸并重排整棵节点层、
   *   重栅格两张 SVG。逐事件落地会让主线程排满，手停了画面还在继续追。
   *   这里把倍数先累加成「目标缩放」，一帧只应用一次。
   */
  #wheelZoom: number | null = null;
  #wheelAnchor: { x: number; y: number } | null = null;
  #wheelFrame: number | null = null;

  /**
   * 缩放手势进行中
   *
   * ★ 缩放期间只允许改 transform，把线宽、网格这类「要重绘」的补偿
   *   推迟到停手后一次性应用。否则每帧都让两张 SVG 和整块背景重栅格，
   *   主线程/栅格稍慢就会露出「界面已换、内容还是上一档」的残影。
   */
  #zooming = false;
  #zoomSettleTimer: number | null = null;

  /**
   * 捏合进行中：画布尺寸与 space 冻结
   *
   * ★ 每帧改画布尺寸，浏览器就要重排滚动内容、把整张网格背景重新栅格——
   *   手机上这就是缩放卡顿的大头。手势期间只改三层的 transform，
   *   停手（#settleZoom）后再把尺寸、网格和空间一次性落到位，滚动位置也在那时一次折回。
   *   手机视口窄，space 的宽高在 0.2~1.5 全程不变，冻结不会带来画面偏移。
   */
  #smoothZoom = false;

  /**
   * 手势期间冻结了画布尺寸 / viewBox，停手后要补写一次
   *
   * ★ 手势里只动 transform（见 #applyZoomTransform）：每帧改画布宽高会让浏览器
   *   重排滚动内容、重新栅格网格背景，缩放/平移就发涩。停手后由 #settleZoom / #endPan
   *   调一次 #applySpace 把落下的尺寸和 viewBox 补齐。
   */
  #sizePending = false;

  /**
   * 捏合手势冻结下来的基准
   *
   * ★ 手势里滚动位置、space 偏移、wrap 屏幕矩形都不再读：
   *   旧路径每帧写一次 canvas 的负 margin、再写一次 scrollLeft，下一帧又把 scrollLeft
   *   读回来 —— 一帧两次强制同步布局，卡片越多越卡（65 张卡实测就是持续掉帧）。
   *   现在只在按下两指时取一次（读滚动位置），手势里只剩算术；收手时写一次。
   */
  #pinchFreeze: PinchFreeze | null = null;

  /**
   * 捏合期间叠加在内容层 transform 最外层的屏幕位移
   *
   * ★ 焦点补偿不写进滚动位置（那要整棵 canvas 子树重排），而折进 transform：
   *   纯合成器动画，一帧只写三行 style。收手时 #settleZoom 把它折回真实滚动。
   */
  #pinchShift: { x: number; y: number } = { x: 0, y: 0 };

  /**
   * 网格周期（屏幕像素）：大格 120 × 缩放，小格 24 × 缩放正好是它的 1/5
   *
   * ★ 网格不再是画布自身的背景：每帧写 background-position 就是每帧重绘一整屏，
   *   安卓 WebView 上实测只有 52fps。现在改由一块「视口 + 一个周期」大的独立图层
   *   承载，跟手只改 transform（纯合成器动画），周期在缩放落定时由 #paintGrid 更新。
   */
  #gridPeriod = 120;
  /** 上次报给外部的缩放百分比：捏合里整数百分比没变就不必去写那个标签 */
  #zoomPercent = -1;

  /**
   * 有符号滚动位置的镜像（= 最后一次 #applyScroll 收到的 left/top 原值）
   *
   * ★ #applyScroll 每帧都要落一次滚动位置，写之前若读 wrap.scrollLeft 来比较，
   *   就和上一行刚写的 marginLeft 撞在一起（读一次布局属性就把前面所有样式写入
   *   提前结算）—— 单指平移、拖卡、缩放收尾每帧都走这条路径，手机上就是持续掉帧。
   *   这里记住自己写进去的值，比较只在数字之间做，热路径一次布局都不读。
   * ★ 硬约束：镜像必须始终等于「真实滚动位置 − 负 margin」，否则 #idealScroll 算出的
   *   内容坐标整体偏掉。真实值会被外力改掉：用户直接拖滚动条 / 原生触摸滚动、浏览器把
   *   越界写入夹到边界、画布尺寸缩小后滚动范围缩水。前者由 wrap 的 scroll 事件同步回来，
   *   后两者由 #applySpace 末尾与写入后下一帧的校准兜住（见 #syncScrollFromDom）。
   */
  #scrollLeft = 0;
  #scrollTop = 0;
  /** 滚动镜像的合帧校准已排进下一帧（同一帧写多少次都只排一次读回） */
  #scrollSyncFrame: number | null = null;

  constructor(opts: CanvasOptions) {
    this.#callbacks = opts.callbacks ?? {};

    this.wrap = document.createElement("div");
    this.wrap.className = "mm-canvas-wrap";

    this.canvas = document.createElement("div");
    this.canvas.className = "mm-canvas";

    this.linkLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.linkLayer.setAttribute("class", "mm-link-layer");

    this.nodeLayer = document.createElement("div");
    this.nodeLayer.className = "mm-node-layer";

    this.labelLayer = document.createElementNS(SVG_NS, "svg");
    this.labelLayer.setAttribute("class", "mm-label-layer");

    this.#gridLayer = document.createElement("div");
    this.#gridLayer.className = "mm-grid-layer";

    this.canvas.append(this.#gridLayer, this.linkLayer, this.nodeLayer, this.labelLayer);
    this.wrap.append(this.canvas);

    this.#chainHint = document.createElement("div");
    this.#chainHint.className = "mm-link-chain-hint";
    opts.root.append(this.wrap, this.#chainHint);

    this.#space = computeSpace(null, this.#viewport(), this.#zoom);

    this.#bindEvents();
    this.#bindTouchEvents();
  }

  /**
   * 拆掉常驻监听与观察器（视图不再用的时候叫一次）
   *
   * 视图平时是「一个会话一个」，页面还在就不必拆；但真拆的时候必须干净：
   *   - window 上的监听摘不掉 = 页面活多久就泄漏多久；
   *   - ResizeObserver 不 disconnect = 它一直量着尺寸，节点早没了还在回调；
   *   - 在飞的帧不取消 = 回调里摸的是已经拆掉的视图。
   *
   * ★ 幂等：重复调用只生效一次（第二次是空动作）。
   */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;

    this.#listeners.dispose();
    this.#sizeWatch?.disconnect();
    this.#sizeWatch = null;
    this.#overlayWatch?.disconnect();
    this.#overlayWatch = null;

    if (this.#longPressTimer !== null) {
      clearTimeout(this.#longPressTimer);
      this.#longPressTimer = null;
    }
    if (this.#zoomSettleTimer !== null) {
      clearTimeout(this.#zoomSettleTimer);
      this.#zoomSettleTimer = null;
    }
    const frames = [
      this.#maskRefreshFrame,
      this.#scrollSyncFrame,
      this.#pinchFrame,
      this.#wheelFrame,
      this.#pointerFrame,
    ];
    for (const id of frames) {
      if (id !== null) cancelAnimationFrame(id);
    }
    this.#maskRefreshFrame = null;
    this.#scrollSyncFrame = null;
    this.#pinchFrame = null;
    this.#wheelFrame = null;
    this.#pointerFrame = null;

    // 手势中途拆掉：状态也得清，否则下次进来还记着上一笔
    this.#drag = null;
    this.#pan = null;
    this.#linkDrag = null;
    this.#pinch = false;
    this.#chainSource = null;
    this.#chainTargets.clear();
    this.#edit = null;
  }

  // ─────────────────────────── 公开 API ───────────────────────────

  /** 手机端：在视口中心新建一张卡（底部操作条用） */
  startNewNodeAtCenter(): void {
    const vp = this.#viewport();
    if (vp.width <= 0 || vp.height <= 0) {
      this.#callbacks.onCreateNode?.(0, 0);
      return;
    }
    const rect = this.wrap.getBoundingClientRect();
    const p = this.#screenToContent(rect.left + vp.width / 2, rect.top + vp.height / 2);
    this.#callbacks.onCreateNode?.(p.x - 40, p.y - 15);
  }

  /** 设置数据并重绘 */
  setData(
    map: MapDoc,
    collapsed: Record<string, boolean>,
    selectedId: string | null,
  ): void {
    const prevMap = this.#map;
    const sameMap = map === prevMap;
    const sameCollapsed = sameRecord(this.#collapsed, collapsed);

    this.#map = map;
    this.#collapsed = collapsed;
    this.#selectedId = selectedId;

    if (!sameMap) {
      this.#nodeById = new Map(map.nodes.map((n) => [n.id, n] as const));
      // 节点集变了就把「展开中的答案」和「量过的卡尺寸」里指向已删节点的键裁掉。
      // 尺寸缓存原本只写不删：换章、换子图、删卡留下的全是死键，一路堆着不说，
      // 排版拿它当真实尺寸也会算歪。
      const alive = new Set(map.nodes.map((n) => n.id));
      for (const key of this.#detailOpen) {
        const cut = key.lastIndexOf("\u0000");
        const id = cut < 0 ? key : key.slice(0, cut);
        if (!alive.has(id)) this.#detailOpen.delete(key);
      }
      for (const id of [...this.#knownSizes.keys()]) {
        if (!alive.has(id)) this.#knownSizes.delete(id);
      }
    }

    // 只改选中态时不要整层重绘：否则 mousedown 选中的元素被换掉，
    // 随后的 click / dblclick 会落空（双击编辑会失效）。
    if (sameMap && sameCollapsed) {
      this.#applySelection();
      return;
    }

    // 拖卡松手落库：卡片和连线在拖动里已经就位，重建整层纯属浪费。
    if (!sameMap && sameCollapsed && this.#syncPositions(prevMap, map)) {
      this.#applySelection();
      return;
    }

    if (!sameMap) {
      this.#cancelLinkDrag();
      if (this.#chainSource && !map.nodes.some((n) => n.id === this.#chainSource)) {
        this.#cancelChain();
      } else if (this.#chainSource) {
        for (const id of [...this.#chainTargets]) {
          if (!map.nodes.some((n) => n.id === id)) this.#chainTargets.delete(id);
        }
        this.#updateChainHint();
      }
    }

    this.render();
  }

  #applySelection(): void {
    for (const [id, el] of this.#nodeEls) {
      el.classList.toggle("sel", id === this.#selectedId);
    }
  }

  /** 选中一张卡，和点击路径同一套：只换 .sel、记 #selectedId，并通知 onSelectNode */
  #selectNode(id: string): void {
    if (this.#selectedId === id) return;
    this.#selectedId = id;
    this.#applySelection();
    this.#callbacks.onSelectNode?.(id);
  }

  /** 有浮层盖在画布上（菜单/弹窗/底部抽屉/卡片预览）的缓存值 */
  #overlayOpenCache = false;
  #overlayWatch: MutationObserver | null = null;

  #overlayOpen(): boolean {
    // 触摸/滚轮事件里直接 document.querySelector 四选择器要每次全 DOM 扫一遍。
    // 改成 DOM 增删节点时用 MutationObserver（Chrome 26+）重算缓存，事件里只读布尔值。
    if (typeof MutationObserver !== "function") {
      return this.#computeOverlayOpen();
    }
    if (!this.#overlayWatch) {
      this.#overlayOpenCache = this.#computeOverlayOpen();
      this.#overlayWatch = new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.addedNodes) if (n.nodeType === 1) { this.#overlayOpenCache = this.#computeOverlayOpen(); return; }
          for (const n of r.removedNodes) if (n.nodeType === 1) { this.#overlayOpenCache = this.#computeOverlayOpen(); return; }
        }
      });
      this.#overlayWatch.observe(document.body, { childList: true, subtree: true });
    }
    return this.#overlayOpenCache;
  }

  #computeOverlayOpen(): boolean {
    return document.querySelector(".mm-modal-mask, .mm-context-menu, .mm-sheet-mask, .mm-card-peek") !== null;
  }

  /** 时期卡（axis） */
  #isAxis(id: string): boolean {
    return this.#nodeById.get(id)?.axis === 1;
  }

  /**
   * 点一张遮卡：首击只选中，再击才揭示；时期卡（axis）永远一次揭示整段。
   * 非遮卡永远不揭示（走原有的编辑入口）。
   */
  #shouldRevealOnClick(id: string, el: HTMLElement | undefined, axis = false): boolean {
    const masked = el?.classList.contains("masked") ?? false;
    if (!masked) return false;
    if (axis) return true;
    if (this.#selectedId === id) return true;
    this.#selectNode(id);
    return false;
  }

  /** 选中一张卡（供视图态 store 同步）：不触发回调、不整层重绘，只切 .sel 类 */
  setSelected(id: string | null): void {
    if (this.#selectedId === id) return;
    this.#selectedId = id;
    this.#applySelection();
  }

  /**
   * 「除坐标外没变」时就地同步坐标，返回是否走了这条快路径
   *
   * 前提：可见集合没变（调用方已确认折叠态相同）。
   * 任何对不上号的情况都退回整层重绘 —— 宁可多画一次，不能画错。
   */
  #syncPositions(prev: MapDoc, next: MapDoc): boolean {
    if (prev.links.length !== next.links.length) return false;
    if (prev.nodes.length !== next.nodes.length) return false;

    for (let i = 0; i < next.links.length; i++) {
      const a = prev.links[i];
      const b = next.links[i];
      if (!a || !b) return false;
      if (
        a.from !== b.from ||
        a.to !== b.to ||
        a.label !== b.label ||
        a.kind !== b.kind ||
        // 虚实线只改类名，不比较就会走「只挪坐标」快路径，画面不跟着变
        a.dashed !== b.dashed
      ) {
        return false;
      }
    }

    // 注意：#nodeEls 只装「可见」卡片，折叠时比 map 节点数少，不能拿长度对比。
    const prevById = new Map(prev.nodes.map((n) => [n.id, n] as const));
    const moved: Node[] = [];
    for (const n of next.nodes) {
      const o = prevById.get(n.id);
      if (!o || !sameShape(o, n)) return false;
      if (o.x !== n.x || o.y !== n.y) {
        if (!this.#nodeEls.has(n.id)) return false;
        moved.push(n);
      }
    }

    for (const n of moved) {
      const el = this.#nodeEls.get(n.id);
      if (!el) return false;
      el.style.left = `${n.x - this.#layerOrigin.x}px`;
      el.style.top = `${n.y - this.#layerOrigin.y}px`;
      const box = this.#nodeBoxes.get(n.id);
      if (box) {
        box.x = n.x;
        box.y = n.y;
      }
      this.#redrawLinksOf(n.id);
    }

    // 空间尺寸取决于内容包围盒，拖完要重算；锚点逻辑保证画面不跳。
    const anchor = this.#viewportAnchor();
    this.#applySpace();
    this.#restoreAnchor(anchor);
    return true;
  }

  /**
   * 设置遮字状态（复习模式）
   *
   * @param visibility Map<nodeId, 是否可见>；null 表示不遮
   */
  setMask(visibility: Map<string, boolean> | null, outlinePrompts?: Set<string> | null): void {
    this.#mask = visibility;
    this.#reviewMode = visibility !== null;
    this.#outlinePrompts = visibility !== null && outlinePrompts ? outlinePrompts : new Set();
    this.canvas.classList.toggle("review", this.#reviewMode);
    if (this.#reviewMode) {
      this.#cancelLinkDrag();
      this.#cancelChain();
    }

    // 只更新卡片的遮字类，不重渲染整层（保持滚动位置和手感）
    let anyMasked = false;
    for (const [id, el] of this.#nodeEls) {
      const visible = visibility?.get(id) ?? true;
      el.classList.toggle("masked", !visible);
      el.classList.toggle("outline-prompt", this.#outlinePrompts.has(id));
      if (!visible) anyMasked = true;
    }
    this.canvas.classList.toggle("masking", visibility !== null && anyMasked);
    // 遮字前后卡片高度可能变了（答案泡 / 隐藏文字），下一帧重测尺寸并重画连线、横带
    if (this.#nodeEls.size > 0) {
      if (this.#maskRefreshFrame !== null) cancelAnimationFrame(this.#maskRefreshFrame);
      this.#maskRefreshFrame = requestAnimationFrame(() => {
        this.#maskRefreshFrame = null;
        this.#refreshGeometryAfterMask();
      });
    }

    // 关系线标签含有语义，任一端被遮时也要藏起来
    for (const entry of this.#linkEls) {
      if (!entry.label) continue;
      const masked =
        visibility !== null &&
        (!(visibility.get(entry.from) ?? true) || !(visibility.get(entry.to) ?? true));
      entry.label.classList.toggle("masked", masked);
    }
  }

  /** 遮字/揭示切换后卡片高度可能变了：重测盒子并重画线、带、标签 */
  #refreshGeometryAfterMask(): void {
    if (this.nodeLayer.style.width === "0px") return;
    for (const [id, el] of this.#nodeEls) {
      const n = this.#nodeById.get(id);
      if (!n) continue;
      const w = el.offsetWidth || NODE_MIN_W;
      const h = el.offsetHeight || NODE_MIN_H;
      this.#knownSizes.set(id, { w, h });
      this.#nodeBoxes.set(id, { x: n.x, y: n.y, w, h });
    }
    const anchor = this.#viewportAnchor();
    this.#renderLinks(this.#map);
    this.#applySpace();
    this.#restoreAnchor(anchor);
  }

  /** 遮字几何刷新合帧句柄 */
  #maskRefreshFrame: number | null = null;

  /** 设置缩放（围绕视口中心，和旧版滑块一致） */
  setZoom(zoom: number): void {
    this.#finishEdit("done");
    this.#cancelWheelZoom();
    this.#zoomAt(zoom);
  }

  get zoom(): number {
    return this.#zoom;
  }

  /** 把整张图缩到看得全。窄屏上「看得全」必然「看不清」，所以那里改成可读优先。 */
  fit(): void {
    this.#fitTo(true);
  }

  /** 全览：整张图塞进视口，不做可读地板——字会很小，这正是要的效果 */
  overview(): void {
    this.#fitTo(false);
  }

  /** 记下当前视口：换图回来时钉回原处，而不是重新整图适配 */
  captureView(): CanvasViewSnapshot | null {
    const anchor = this.#viewportAnchor();
    return anchor ? { x: anchor.x, y: anchor.y, zoom: this.#zoom } : null;
  }

  /** 还原 captureView 记下的视口；没有快照（第一次进这张图）就整图适配 */
  restoreView(snapshot: CanvasViewSnapshot | null): void {
    if (!snapshot) {
      this.fit();
      return;
    }
    this.#finishEdit("done");
    this.#cancelWheelZoom();
    this.#zoom = clampZoom(snapshot.zoom);
    this.#beginZoomGesture();
    this.#applySpace();
    // 锚点用当前视口中心：换图之间窗口可能转过屏，旧宽高会把人摆偏
    const vp = this.#viewport();
    const pos = scrollToAnchor(
      snapshot.x,
      snapshot.y,
      this.#space,
      this.#zoom,
      vp.width / 2,
      vp.height / 2,
    );
    this.#applyScroll(pos.left, pos.top);
    this.#scheduleZoomSettle();
    this.#callbacks.onZoomChange?.(this.#zoom);
  }

  /** 画布实测到的卡片尺寸（折叠藏起来的卡不在 DOM 里，这里没有它们） */
  cardSizes(): Map<string, { w: number; h: number }> {
    const out = new Map(this.#knownSizes);
    for (const [id, b] of this.#nodeBoxes) out.set(id, { w: b.w, h: b.h });
    return out;
  }

  /**
   * 把还没渲染的卡先量一遍真尺寸，连缓存一起回整套表
   *
   * 展开那一瞬间，刚露出来的卡还没进 DOM：不量就只能按文字估高，估出来的高矮差几像素、
   * 宽能差二十几，缝就忽大忽小、下一列跟着错位（旧版没这问题，它是先渲染一趟再排版）。
   * 这里只给这批卡建一层用完就扔的临时卡，省掉旧版那一整趟全图重绘；量到的值写进尺寸缓存，
   * 紧接着的那趟 render 会自己复核。
   */
  measureNodes(map: MapDoc, ids: string[]): Map<string, { w: number; h: number }> {
    if (ids.length === 0) return this.cardSizes();
    const want = new Set(ids);
    const adj = buildAdjacency(map);
    const lv = levelsOf(map, adj);
    const layer = document.createElement("div");
    layer.className = "mm-node-layer";
    // 和 #renderNodes 同一个量尺：层不够宽会把不限宽的卡挤成竖条
    layer.style.width = `${MEASURE_W}px`;
    layer.style.visibility = "hidden";
    const els: HTMLElement[] = [];
    for (const n of map.nodes) {
      if (!want.has(n.id)) continue;
      const el = this.#createNodeEl(n, lv.get(n.id) ?? 0, (adj.children.get(n.id) ?? []).length);
      layer.append(el);
      els.push(el);
    }
    // 必须挂进文档里才量得到；wrap 带着画布那套 CSS 变量，挂别处量出来的是另一套尺寸
    this.wrap.append(layer);
    for (const el of els) {
      this.#knownSizes.set(el.dataset.id!, {
        w: el.offsetWidth || NODE_MIN_W,
        h: el.offsetHeight || NODE_MIN_H,
      });
    }
    layer.remove();
    return this.cardSizes();
  }

  #fitTo(readable: boolean): void {
    this.#finishEdit("done");
    this.#cancelWheelZoom();
    const box = this.#contentBox();
    if (!box) {
      this.#zoom = 1;
      this.#beginZoomGesture();
      this.#applySpace();
      this.#scrollIntoCenter(box);
      this.#scheduleZoomSettle();
      this.#callbacks.onZoomChange?.(this.#zoom);
      return;
    }
    const vw = this.wrap.clientWidth;
    const vh = this.wrap.clientHeight;
    const w = box.maxX - box.minX;
    const h = box.maxY - box.minY;
    if (w <= 0 || h <= 0 || vw <= 0 || vh <= 0) return;

    // 与旧版一致：小图保持 100%，不放大。
    // 边距取容器短边的 6%，最少 48px，避免卡片贴屏幕边缘。
    const margin = Math.max(48, Math.round(Math.min(vw, vh) * 0.06));
    const fitZoom = Math.min((vw - margin * 2) / w, (vh - margin * 2) / h, 1);
    const narrow = readable && isPhoneLayout();
    this.#zoom = clampZoom(narrow ? Math.max(fitZoom, READABLE_ZOOM) : fitZoom);
    this.#beginZoomGesture();
    this.#applySpace();
    // 地板生效时图已经装不下了，摆哪一格都不算「居中」，盯住当前该看的那张卡更有用
    if (narrow && this.#zoom > fitZoom) this.#scrollToAnchor();
    else this.#scrollIntoCenter(box);
    this.#scheduleZoomSettle();
    this.#callbacks.onZoomChange?.(this.#zoom);
  }

  /** 手机：把选中卡（没有就中心卡）摆到视口正中 */
  #scrollToAnchor(): void {
    // 只看真的画在屏幕上的卡：选中的卡可能被折叠藏起来了，对准它等于对准一块空地
    const shown = (id: string): boolean => this.#nodeBoxes.has(id);
    const selected =
      this.#selectedId && shown(this.#selectedId)
        ? this.#nodeById.get(this.#selectedId)
        : undefined;
    const lv = levelsOf(this.#map);
    const anchor =
      selected ??
      this.#map.nodes.find((n) => shown(n.id) && (lv.get(n.id) ?? 0) === 0) ??
      this.#map.nodes.find((n) => shown(n.id));
    if (!anchor) return;
    const box = this.#nodeBoxes.get(anchor.id);
    const cx = anchor.x + (box ? box.w / 2 : NODE_MIN_W / 2);
    const cy = anchor.y + (box ? box.h / 2 : NODE_MIN_H / 2);
    const pos = scrollToCenter(
      cx,
      cy,
      this.#space,
      { width: this.wrap.clientWidth, height: this.wrap.clientHeight },
      this.#zoom,
    );
    this.#applyScroll(pos.left, pos.top);
  }

  /** 把某个节点移到视口中央；节点被折叠藏起来时退回整图适配，别把镜头停在空地 */
  centerOnNode(id: string): void {
    const n = this.#nodeById.get(id);
    if (!n) return;
    if (!this.#nodeBoxes.has(id)) {
      this.#fitTo(true);
      return;
    }
    const box = this.#nodeBoxes.get(id);
    const cx = n.x + (box ? box.w / 2 : NODE_MIN_W / 2);
    const cy = n.y + (box ? box.h / 2 : NODE_MIN_H / 2);
    const pos = scrollToCenter(
      cx,
      cy,
      this.#space,
      { width: this.wrap.clientWidth, height: this.wrap.clientHeight },
      this.#zoom,
    );
    this.#applyScroll(pos.left, pos.top);
  }

  /** 手机端：进入编辑前把目标移进视口，并保证至少 100% 的可读倍率 */
  #centerForEditing(cx: number, cy: number): void {
    const vp = this.#viewport();
    if (vp.width <= 0 || vp.height <= 0) return;
    if (this.#zoom < 1) {
      this.#cancelWheelZoom();
      this.#zoom = 1;
      this.#beginZoomGesture();
      this.#applySpace();
      this.#scheduleZoomSettle();
      this.#callbacks.onZoomChange?.(1);
    }
    const pos = scrollToCenter(cx, cy, this.#space, { width: vp.width, height: vp.height }, this.#zoom);
    this.#applyScroll(pos.left, pos.top);
  }

  /** 重新测量并渲染（容器尺寸变化后调用） */
  resize(): void {
    // 手势中途视口变了（软键盘、横竖屏、折叠屏）：位移基准（视口/画布矩形）已经过期，
    // 先把位移折成真实滚动，再按新视口重算。
    this.#foldPinchShift();
    // ★ 手机软键盘弹出/收起走的就是 window.resize。这里若结束编辑，刚双击出来的空卡
    //   会被当成「空内容取消」连编辑框一起删掉，焦点随之丢失、键盘也收回去。
    //   编辑中只重算空间并盯住正在编辑的卡片：卡片尺寸由内容层宽高决定，不受视口尺寸影响。
    if (this.#edit) {
      this.#applySpace();
      this.#recenterEditing();
      return;
    }
    // ★ 没有编辑时也不整层重建：卡片尺寸来自内容层宽度（缩放是 #layerTransform 上的
    //   scale，不参与 offsetWidth），视口只影响可见区域和滚动范围，不影响任何一张卡的排版。
    //   原实现这里直接 render()，而手机上每弹一次软键盘就撞一次 window.resize —— 折掉整个
    //   节点层（100 卡 = 重建 100 个元素 + 每卡 2~8 个闭包 + 全量 RO 重挂 + 全部 SVG 路径重写）
    //   只为挪一下滚动位置。现在重算空间、把视口中心钉回原处就够了。
    //   真要重排的情况（换字号、改宽度）本来就由 #sizeWatch 盯着每张卡，不必靠这里兜。
    const anchor = this.#viewportAnchor();
    this.#applySpace();
    this.#restoreAnchor(anchor);
  }

  /** 键盘改变可视高度后，把「卡片 + 手机操作行」整体摆回视野中央 */
  #recenterEditing(): void {
    const st = this.#edit;
    const vp = this.#viewport();
    if (!st || vp.width <= 0 || vp.height <= 0) return;
    const w = st.el.offsetWidth || NODE_MIN_W;
    const h = st.el.offsetHeight || NODE_MIN_H;
    const room = isPhoneLayout() ? EDIT_ACTIONS_ROOM : 0;
    const pos = scrollToCenter(
      st.x + w / 2,
      st.y + (h + room) / 2,
      this.#space,
      { width: vp.width, height: vp.height },
      this.#zoom,
    );
    this.#applyScroll(pos.left, pos.top);
  }

  /** 输入把卡片撑高后操作行可能掉出可视区：只把它拽回来，不整体重排视野 */
  #keepEditorVisible(): void {
    const st = this.#edit;
    if (!st || !isPhoneLayout()) return;
    const wrapRect = this.wrap.getBoundingClientRect();
    const actions = st.el.querySelector<HTMLElement>(".mm-node-edit-actions");
    const box = (actions ?? st.el).getBoundingClientRect();
    const over = box.bottom - (wrapRect.bottom - 8);
    if (over <= 1) return;
    const ideal = this.#idealScroll();
    this.#applyScroll(ideal.left, ideal.top + over / this.#zoom);
  }

  /**
   * 在内容坐标开一张「临时卡片」直接输入
   *
   * 输入期间不写 DB：空内容按 Esc / 失焦就消失，不会留下空白节点。
   */
  startNewNode(x: number, y: number, parentId: string | null = null, axis = false): void {
    this.#finishEdit("done");
    if (isPhoneLayout()) this.#centerForEditing(Math.round(x) + 100, Math.round(y) + 15);

    const el = document.createElement("div");
    el.className = "mm-node ghost editing";
    el.style.left = `${Math.round(x) - this.#layerOrigin.x}px`;
    el.style.top = `${Math.round(y) - this.#layerOrigin.y}px`;

    const textarea = this.#createEditor("输入节点文字…");
    el.append(textarea);
    this.nodeLayer.append(el);

    this.#beginEdit({
      nodeId: null,
      x: Math.round(x),
      y: Math.round(y),
      parentId,
      axis,
      textarea,
      el,
      ghost: true,
    });
  }

  /** 双击 / F2 / 菜单：直接在原卡片上编辑 */
  startEditNode(id: string): void {
    if (this.#edit?.nodeId === id) {
      this.#edit.textarea.focus();
      return;
    }
    this.#finishEdit("done");

    const el = this.#nodeEls.get(id);
    const node = this.#nodeById.get(id);
    if (!el || !node) return;
    if (el.classList.contains("masked")) return;

    if (isPhoneLayout()) {
      const box = this.#nodeBoxes.get(id);
      this.#centerForEditing(
        node.x + (box ? box.w / 2 : NODE_MIN_W / 2),
        node.y + (box ? box.h / 2 : NODE_MIN_H / 2),
      );
    }

    el.classList.add("editing");
    const textarea = this.#createEditor("输入节点文字…");
    textarea.value = node.text;
    el.append(textarea);

    this.#beginEdit({
      nodeId: id,
      x: node.x,
      y: node.y,
      parentId: null,
      axis: false,
      textarea,
      el,
      ghost: false,
    });
    textarea.select();
  }

  /** 这张卡是不是有任意一块答案正展开着 */
  isDetailOpen(id: string): boolean {
    const node = this.#nodeById.get(id);
    return node ? this.#detailOpenCount(node) > 0 : false;
  }

  /** 一次收起 / 展开这张卡的全部答案块（右键菜单用） */
  toggleDetail(id: string): void {
    this.#finishEdit("done");
    const node = this.#nodeById.get(id);
    if (!node) return;
    const count = node.sides?.length ?? 0;
    const openAll = !this.isDetailOpen(id);
    for (let i = 0; i < count; i++) {
      const key = this.#detailKey(id, i);
      if (openAll) this.#detailOpen.add(key);
      else this.#detailOpen.delete(key);
    }
    this.#syncDetailBlocks(id, node);
  }

  /** 点某一块自己的「▸ 答案」：只收放这一块 */
  #toggleDetailAt(id: string, index: number): void {
    this.#finishEdit("done");
    const key = this.#detailKey(id, index);
    if (this.#detailOpen.has(key)) this.#detailOpen.delete(key);
    else this.#detailOpen.add(key);
    const node = this.#nodeById.get(id);
    if (node) this.#syncDetailBlocks(id, node);
  }

  #detailKey(id: string, index: number): string {
    return `${id}\u0000${index}`;
  }

  /** 这张卡当前展开着几块（越界的旧键不算） */
  #detailOpenCount(n: Node): number {
    let count = 0;
    for (let i = 0; i < (n.sides?.length ?? 0); i++) {
      if (this.#detailOpen.has(this.#detailKey(n.id, i))) count++;
    }
    return count;
  }

  /**
   * 就地换这一张卡的答案区：整层 render 会把所有卡重造一遍（丢悬停态、全部重量尺寸），
   * 手机上几十张卡的图点一下「▸ 答案」就是一次全图重建。卡不在屏上时仍走整层。
   */
  #syncDetailBlocks(id: string, node: Node): void {
    const el = this.#nodeEls.get(id);
    const old = el ? el.querySelector(".mm-node-details") : null;
    if (!el || !old) {
      this.render();
      return;
    }
    const fresh = this.#detailGroup(node);
    if (fresh) el.insertBefore(fresh, old);
    old.remove();

    // 卡变高变矮，包围盒、连线和画布空间跟着这一步收放；锚点逻辑保证画面不跳
    const w = el.offsetWidth || NODE_MIN_W;
    const h = el.offsetHeight || NODE_MIN_H;
    this.#knownSizes.set(id, { w, h });
    const box = this.#nodeBoxes.get(id);
    if (box) {
      box.w = w;
      box.h = h;
    }
    const anchor = this.#viewportAnchor();
    this.#applySpace();
    this.#restoreAnchor(anchor);
    this.#redrawLinksOf(id);
  }

  /**
   * 返回键用：正开着内联编辑器就丢掉（不落库、不出撤销记录，和 Esc 同一动作）。
   * 返回是否消费了这一下，调用方据此决定要不要继续往下退。
   */
  cancelEditing(): boolean {
    if (!this.#edit) return false;
    this.#cancelEdit();
    return true;
  }

  // ─────────────────────────── 渲染 ───────────────────────────

  render(): void {
    // 手势中途撞上重绘（自动保存、撤销、选中变化）：先把手指留下的位移折成真实滚动，
    // 否则下面的重排会把位移叠在旧滚动上，画面跳一下。
    this.#foldPinchShift();
    // 重算空间会改变内容层原点；先把视口中心对应的内容点记下来，
    // 重排后再钉回原处，拖卡/折叠/改字时视图才不会整体跳一下。
    const anchor = this.#viewportAnchor();

    // 折叠合并出来的那份图一趟只算一次：往下的 hidden 和 [+N] 都读它
    const view = this.#collapseInput();
    const hidden = hiddenByCollapse(view);
    const visible = this.#visibleMap(hidden);
    this.#revealCounts = revealCounts(view);

    this.#renderNodes(visible);
    this.#renderLinks(visible);
    this.#applySpace();
    this.#restoreAnchor(anchor);
  }

  /** 视口中心对应的内容点；不依赖已上屏的卡，空图建第一张卡时也拿得到 */
  #centerAnchor(): { x: number; y: number; w: number; h: number } | null {
    const vp = this.#viewport();
    if (vp.width <= 0 || vp.height <= 0) return null;
    const rect = this.wrap.getBoundingClientRect();
    const p = this.#screenToContent(rect.left + vp.width / 2, rect.top + vp.height / 2);
    return { x: p.x, y: p.y, w: vp.width, h: vp.height };
  }

  /** 视口中心对应的内容点；重绘前后拿它把画面钉在原处 */
  #viewportAnchor(): { x: number; y: number; w: number; h: number } | null {
    if (this.#nodeEls.size === 0) return null;
    return this.#centerAnchor();
  }

  #restoreAnchor(anchor: { x: number; y: number; w: number; h: number } | null): void {
    if (!anchor) return;
    // 捏合位移还挂在 transform 上时，屏幕位置比滚动位置多了一层 translate：
    // 目标点要把它扣掉，否则写完滚动画面整体偏一个位移（手势外正常路径位移恒为 0）
    const { x: shiftX, y: shiftY } = this.#pinchShift;
    const pos = scrollToAnchor(
      anchor.x,
      anchor.y,
      this.#space,
      this.#zoom,
      anchor.w / 2 - shiftX,
      anchor.h / 2 - shiftY,
    );
    this.#applyScroll(pos.left, pos.top);
  }

  /** 折叠计算需要「节点 + 折叠态」，这里把视图态折叠合并进节点 */
  #collapseInput(): MapDoc {
    return withCollapsedView(this.#map, this.#collapsed);
  }

  /** 可见图（应用折叠过滤） */
  #visibleMap(hidden: Set<string>): MapDoc {
    if (hidden.size === 0) return this.#map;
    return {
      nodes: this.#map.nodes.filter((n) => !hidden.has(n.id)),
      links: this.#map.links.filter((l) => !hidden.has(l.from) && !hidden.has(l.to)),
    };
  }

  /** 一张卡的 DOM 指纹：只有它变了才重建这张卡的 DOM */
  #nodeKey(n: Node, level: number, kids: number, branch: number | undefined): string {
    const collapsed = isFoldedIn(n, this.#collapsed);
    const ref = n.ref;
    const goto = n.goto;
    // ★ 文字不进指纹：指纹一变就整张卡推倒重建（DOM 摘了重挂、尺寸重量、
    //   ResizeObserver 重新挂上），提交一次编辑代价太大。
    //   改字走「就地改文本」那条路：见 #renderNodes 里的 textChanged 分支。
    return [
      (n.sides ?? []).join("\u0001"),
      n.raw ?? 0,
      n.wide ?? 0,
      n.bold ?? 0,
      n.foldable ?? 0,
      n.isCollapsed ? 1 : 0,
      n.note ?? "",
      n.child ?? "",
      n.kind ?? "",
      n.axis ?? 0,
      (n.cards ?? []).join(","),
      (n.tags ?? []).join(","),
      ref ? `${ref.subjectId ?? ""}:${ref.chapterId}:${ref.nodeId}:${ref.subMapId ?? ""}` : "",
      goto ? `${goto.subjectId ?? ""}:${goto.chapterId}:${goto.nodeId}:${goto.subMapId ?? ""}` : "",
      level,
      kids,
      branch ?? "",
      collapsed ? 1 : 0,
      collapsed ? this.#revealCounts.get(n.id) ?? 0 : 0,
      this.#selectedId === n.id ? 1 : 0,
      (this.#mask?.get(n.id) ?? true) ? 1 : 0,
      this.#detailOpenCount(n),
    ].join("\u0000");
  }

  #renderNodes(map: MapDoc): void {
    const adj = buildAdjacency(this.#map);
    const lv = levelsOf(this.#map, adj);
    const kidCount = new Map<string, number>();
    for (const [pid, kids] of adj.children) kidCount.set(pid, kids.length);

    // 一级分支索引色：从中心卡的孩子出发，整支继承同一个颜色序号
    const branchOf = new Map<string, number>();
    const centerId = findRootId(this.#map, adj);
    if (centerId != null) {
      for (const [index, id] of (adj.children.get(centerId) ?? []).entries()) {
        const queue: Array<[string, number]> = [[id, index % 4]];
        // 游标扫描，不用 shift()：shift 每次都要搬整个数组，分支一大就是平方级
        for (let qi = 0; qi < queue.length; qi += 1) {
          const item = queue[qi];
          if (!item) break;
          const [nodeId, branch] = item;
          if (branchOf.has(nodeId)) continue;
          branchOf.set(nodeId, branch);
          for (const child of adj.children.get(nodeId) ?? []) queue.push([child, branch]);
        }
      }
    }

    const prevEls = this.#nodeEls;
    const prevBoxes = this.#nodeBoxes;
    const nextEls = new Map<string, HTMLElement>();
    const nextBoxes = new Map<string, NodeBox>();
    const desired: HTMLElement[] = [];
    const fresh: Array<{ el: HTMLElement; n: Node }> = [];
    const removed: HTMLElement[] = [];

    for (const n of map.nodes) {
      const level = lv.get(n.id) ?? 0;
      const kids = kidCount.get(n.id) ?? 0;
      const branch = branchOf.get(n.id);
      const key = this.#nodeKey(n, level, kids, branch);
      const prev = prevEls.get(n.id);
      // 正在编辑的卡不能换元素：换掉就把输入框和光标一起丢了
      const editing = this.#edit?.nodeId === n.id;
      let el: HTMLElement;
      if (prev && (editing || this.#nodeKeys.get(n.id) === key)) {
        el = prev;
        const box = prevBoxes.get(n.id);
        let w = box?.w ?? this.#knownSizes.get(n.id)?.w ?? NODE_MIN_W;
        let h = box?.h ?? this.#knownSizes.get(n.id)?.h ?? NODE_MIN_H;
        // ★ 改字就地改：文字不在 DOM 指纹里（见 #nodeKey），所以提交编辑后这张卡
        //   走的是复用这条路，不用推倒重建。文字变了尺寸可能跟着变，这里重量一次，
        //   连线端点才不会按旧尺寸飘（#renderLinks 随后按新 box 重画）。
        const textChanged = editing ? false : this.#syncNodeText(el, n);
        if (textChanged) {
          // 量之前把层撑宽：层还带着上一张图的包络时卡会被挤成竖条，量出假尺寸
          this.nodeLayer.style.width = `${MEASURE_W}px`;
          w = el.offsetWidth || NODE_MIN_W;
          h = el.offsetHeight || NODE_MIN_H;
          this.#knownSizes.set(n.id, { w, h });
        }
        nextBoxes.set(n.id, { x: n.x, y: n.y, w, h });
        const left = `${n.x - this.#layerOrigin.x}px`;
        const top = `${n.y - this.#layerOrigin.y}px`;
        if (el.style.left !== left) el.style.left = left;
        if (el.style.top !== top) el.style.top = top;
      } else {
        if (prev) {
          prev.remove();
          removed.push(prev);
        }
        el = this.#createNodeEl(n, level, kids, branch);
        this.#nodeKeys.set(n.id, key);
        fresh.push({ el, n });
      }
      nextEls.set(n.id, el);
      desired.push(el);
    }

    // 不再可见的卡：只摘自己登记过的元素，临时卡（ghost）不归这里管
    for (const [id, el] of prevEls) {
      if (nextEls.has(id)) continue;
      el.remove();
      removed.push(el);
      this.#nodeKeys.delete(id);
    }

    // DOM 顺序跟 map.nodes 一致（z 序与 elementsFromPoint 都依赖它）
    const currentOrder: HTMLElement[] = [];
    for (const child of this.nodeLayer.children) {
      if (child instanceof HTMLElement && child.classList.contains("mm-node") && !child.classList.contains("ghost")) {
        currentOrder.push(child);
      }
    }
    let orderOk = currentOrder.length === desired.length;
    if (orderOk) {
      for (let i = 0; i < desired.length; i += 1) {
        if (currentOrder[i] !== desired[i]) {
          orderOk = false;
          break;
        }
      }
    }
    if (!orderOk) {
      for (const el of desired) this.nodeLayer.append(el);
      const ghost = this.#edit?.ghost ? this.#edit.el : null;
      if (ghost && ghost.parentElement === this.nodeLayer) this.nodeLayer.append(ghost);
    }

    // 只量新建 / 换掉的卡；复用的卡沿用缓存尺寸
    if (fresh.length > 0) {
      // ★ 量之前把层撑得足够宽：折叠/展开后层还带着上一张图的包络，超出右沿的卡
      //   可用宽度不够，会被挤成竖条，量出的尺寸是假的（缓存跟着写脏，整理就算歪）。
      //   紧接着 render() 里的 #applySpace 会按真实内容收回来，不会画出来。
      this.nodeLayer.style.width = `${MEASURE_W}px`;
      for (const { el, n } of fresh) {
        const w = el.offsetWidth || NODE_MIN_W;
        const h = el.offsetHeight || NODE_MIN_H;
        nextBoxes.set(n.id, { x: n.x, y: n.y, w, h });
        this.#knownSizes.set(n.id, { w, h });
      }
    }

    this.#nodeEls = nextEls;
    this.#nodeBoxes = nextBoxes;

    // 字号档只改 CSS 变量、不走 render，卡片尺寸却变了：新卡挂上观察，旧卡摘掉。
    // RO 对每个目标会先上报一次当前尺寸，和刚量的一致，#onCardResize 的比对自然拦下。
    if (this.#sizeWatch) {
      for (const el of removed) this.#sizeWatch.unobserve(el);
      for (const { el } of fresh) this.#sizeWatch.observe(el);
    }

    this.#applyLinkClasses();
  }

  #createNodeEl(n: Node, level: number, kids: number, branch?: number): HTMLElement {
    const el = document.createElement("div");
    el.className = "mm-node";
    el.dataset.id = n.id;
    if (branch !== undefined) el.dataset.branch = String(branch);

    // ★ 键盘可达：卡片本身能聚焦，Enter / F2 原地改字。
    //   没有这一步，键盘用户连「改一个字」「新建子卡」都做不了（鼠标能做的事键盘做不了）。
    //   角色用 group 而不是 button：卡里还嵌着折叠签 / 卡徽标 / 子图角签这些按钮，
    //   button 角色里再套可聚焦控件是无效结构，读屏软件会念错。
    el.tabIndex = 0;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", n.text || "空卡片");
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "F2") return;
      // 卡片里的按钮 / 编辑框自己处理这两个键
      const target = e.target as HTMLElement;
      if (target.closest("button, textarea, input, select")) return;
      e.preventDefault();
      e.stopPropagation();
      this.#finishEdit("done");
      this.#selectNode(n.id);
      this.#callbacks.onEditNode?.(n.id);
    });

    const lvClass = `lv${Math.min(level, 9)}`;
    el.classList.add(lvClass);
    if (n.raw) el.classList.add("raw");
    if (n.wide) el.classList.add("wide");
    if (n.bold) el.classList.add("bold");
    if (this.#selectedId === n.id) el.classList.add("sel");
    // 遮字：复习模式下未揭示的卡片模糊
    const visible = this.#mask?.get(n.id) ?? true;
    if (!visible) el.classList.add("masked");

    el.style.left = `${n.x - this.#layerOrigin.x}px`;
    el.style.top = `${n.y - this.#layerOrigin.y}px`;

    const text = document.createElement("span");
    text.className = "mm-node-text";
    text.textContent = n.text || "（空）";
    el.append(text);

    // 答案 / 补充：默认折叠，抽背时先只看题干；可以有多块，按钮横排、各自展开
    const details = this.#detailGroup(n);
    if (details) el.append(details);

    // 折叠按钮：任何有子节点的卡片都可以折叠
    if (kids > 0) {
      // 用 button 而不是 span：键盘能 Tab 过去、按回车折叠
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-fold-btn";
      const isCollapsed = isFoldedIn(n, this.#collapsed);
      // data-fold 给 CSS 用：展开态的「−」是纯装饰，只在悬停时露；折叠态的 N 是信息，常显。
      btn.dataset.fold = isCollapsed ? "on" : "off";
      if (isCollapsed) {
        const count = this.#revealCounts.get(n.id) ?? 0;
        btn.textContent = `+${count}`;
        btn.title = `展开（${count} 张）`;
        btn.setAttribute("aria-label", `展开，藏了 ${count} 张`);
        btn.setAttribute("aria-expanded", "false");
      } else {
        btn.textContent = "−";
        btn.title = "折叠";
        btn.setAttribute("aria-label", "折叠");
        btn.setAttribute("aria-expanded", "true");
      }
      btn.addEventListener("mousedown", (e) => {
        // 避免焦点从正在编辑的 textarea 移走；提交交给 click 里的 finishEdit
        e.stopPropagation();
        e.preventDefault();
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.#finishEdit("done");
        this.#callbacks.onToggleFold?.(n.id);
      });
      el.append(btn);
    }

    // 关联的笔记卡：右侧小签显示张数，点开就地看卡
    if (n.cards && n.cards.length > 0) {
      el.classList.add("has-cards");
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "mm-node-cards";
      badge.textContent = String(n.cards.length);
      badge.title = `关联 ${n.cards.length} 张笔记卡，点开查看`;
      badge.setAttribute("aria-label", badge.title);
      badge.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        this.#finishEdit("done");
        // 用整张卡当锚点：浮层翻到左侧时才能完全躲开卡片，而不是盖住它
        const r = el.getBoundingClientRect();
        this.#callbacks.onOpenNodeCards?.(n.id, {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        });
      });
      el.append(badge);
    }

    // 挂了子图：左上角长一截「子图」角签，点它直接进去（旧版 ▸ 角标的手感）
    const childId = n.child;
    if (childId) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "mm-node-submap";
      tab.textContent = "子图";
      tab.title = "打开这节点的子图";
      tab.setAttribute("aria-label", tab.title);
      tab.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      tab.addEventListener("click", (e) => {
        e.stopPropagation();
        this.#finishEdit("done");
        this.#callbacks.onOpenNodeSubmap?.(n.id, childId);
      });
      el.append(tab);
    }

    // 连线圆点：拖到空白长一张子卡，拖到别的卡上把它收编为子卡（按住 Ctrl 拖 = 关系线）
    // 用 button 而不是 span：键盘能 Tab 过去，按回车就在这张卡下面长一张子卡
    const linkHandle = document.createElement("button");
    linkHandle.type = "button";
    linkHandle.className = "mm-link-handle";
    linkHandle.title = "拖到空白长一张子卡；拖到别的卡上收编为子卡；按住 Ctrl 拖 = 关系线";
    linkHandle.setAttribute("aria-label", "新建子卡");
    linkHandle.addEventListener("click", (e) => {
      // 鼠标/触屏走的是拖拽那条路，这里只接键盘激活
      // （键盘点出来的 click 没有坐标：detail 为 0；鼠标点击 detail ≥ 1）
      if (e.detail !== 0) return;
      e.stopPropagation();
      this.#finishEdit("done");
      this.#callbacks.onCreateChildAt?.(n.id, n.x + 40, n.y + 15);
    });
    el.append(linkHandle);

    return el;
  }

  /**
   * 就地同步卡片的文字（改字后不重建这张卡）
   *
   * ★ 卡上跟文字有关的只有两处：标题文本节点和 aria-label。
   *   整张卡重建代价太大（DOM 摘了重挂、尺寸重量、ResizeObserver 重新挂上），
   *   提交一次编辑只需要改这两处，其余结构（折叠签、卡徽标、答案区）原样留着。
   * @returns 文字真的变了返回 true（尺寸可能跟着变，调用方要重量）
   */
  #syncNodeText(el: HTMLElement, n: Node): boolean {
    const label = n.text || "空卡片";
    if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
    const span = el.querySelector(".mm-node-text");
    if (!span) return false;
    const text = n.text || "（空）";
    if (span.textContent === text) return false;
    span.textContent = text;
    return true;
  }

  /**
   * 卡上的「答案 / 补充」区：一块一个「▸ 答案」按钮，按钮横排一行，
   * 展开后的正文接在按钮行下面（整卡宽，不跟别的按钮挤成一列）
   *
   * 整层重绘和单卡就地展开共用这一份构造，两条路画出来的卡才是同一个东西。
   * 多块时按钮标「答案 1」「答案 2」…，各块自己收放。
   * @returns 一块都没有时返回 null
   */
  #detailGroup(n: Node): HTMLElement | null {
    const sides = n.sides ?? [];
    const row = document.createElement("div");
    row.className = "mm-node-detail-row";
    const bodies: HTMLElement[] = [];

    for (let index = 0; index < sides.length; index++) {
      const text = sides[index];
      if (text == null || !text.trim()) continue;

      const label = sides.length > 1 ? `答案 ${index + 1}` : "答案";
      const open = this.#detailOpen.has(this.#detailKey(n.id, index));
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "mm-node-detail-toggle";
      toggle.textContent = `${open ? "▾" : "▸"} ${label}`;
      toggle.title = `${open ? "收起" : "展开"}${label} / 补充`;
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        this.#toggleDetailAt(n.id, index);
      });
      row.append(toggle);

      if (open) {
        const side = document.createElement("span");
        side.className = "mm-node-side";
        appendKeywordText(side, text);
        bodies.push(side);
      }
    }

    if (row.childElementCount === 0) return null;
    const group = document.createElement("div");
    group.className = "mm-node-details";
    group.append(row);
    for (const body of bodies) group.append(body);
    return group;
  }

  /** 关系线箭头（缩放时一起缩放，所以用 userSpaceOnUse）：只建一次 */
  #ensureLinkDefs(): void {
    if (this.#linkDefs) return;
    const defs = document.createElementNS(SVG_NS, "defs");
    const marker = document.createElementNS(SVG_NS, "marker");
    marker.setAttribute("id", "mm-relation-arrow");
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "10");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "8");
    marker.setAttribute("markerHeight", "8");
    marker.setAttribute("markerUnits", "userSpaceOnUse");
    marker.setAttribute("orient", "auto-start-reverse");
    const head = document.createElementNS(SVG_NS, "path");
    head.setAttribute("d", "M0 0 L10 5 L0 10 z");
    head.setAttribute("class", "mm-arrow-head");
    marker.append(head);
    defs.append(marker);
    this.linkLayer.append(defs);
    this.#linkDefs = defs;
  }

  #createLinkEls(
    link: MapDoc["links"][number],
    a: NodeBox,
    b: NodeBox,
    relation: boolean,
    dashed: boolean,
    branch: string | undefined,
    masked: boolean,
    key: string,
  ): LinkEls {
    const d = linkPathD(a, b);
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    path.setAttribute(
      "class",
      `mm-link${relation ? " mm-link-relation" : ""} ${dashed ? "mm-link-dashed" : "mm-link-solid"}`,
    );
    if (relation) path.setAttribute("marker-end", "url(#mm-relation-arrow)");
    else if (branch !== undefined) path.classList.add(`mm-link-branch-${branch}`);
    this.linkLayer.append(path);

    // 加宽的透明命中区：线很细，不这样基本点不中
    const hit = document.createElementNS(SVG_NS, "path");
    hit.setAttribute("d", d);
    hit.setAttribute("class", "mm-link-hit");
    hit.dataset.from = link.from;
    hit.dataset.to = link.to;
    const title = document.createElementNS(SVG_NS, "title");
    title.textContent = link.label
      ? `连线：${link.label}（右键编辑）`
      : "右键编辑标签 / 虚实线 / 删除连线";
    hit.append(title);
    this.linkLayer.append(hit);

    let label: SVGTextElement | null = null;
    if (link.label) {
      label = document.createElementNS(SVG_NS, "text");
      label.setAttribute("class", relation ? "mm-link-label mm-link-label-relation" : "mm-link-label");
      label.setAttribute("text-anchor", "middle");
      this.#placeLinkLabel(label, a, b);
      label.textContent = link.label;
      if (masked) label.classList.add("masked");
      this.labelLayer.append(label);
    }

    return { from: link.from, to: link.to, path, hit, label, d, key };
  }

  #renderLinks(map: MapDoc): void {
    this.#ensureLinkDefs();

    // 旧连线按指纹分组：指纹没变就复用同一组 path / hit / label，只重写几何
    const oldByKey = new Map<string, LinkEls[]>();
    for (const entry of this.#linkEls) {
      const list = oldByKey.get(entry.key);
      if (list) list.push(entry);
      else oldByKey.set(entry.key, [entry]);
    }

    const next: LinkEls[] = [];
    const nextByNode = new Map<string, LinkEls[]>();
    const used = new Set<LinkEls>();

    for (const link of map.links) {
      const a = this.#nodeBoxes.get(link.from);
      const b = this.#nodeBoxes.get(link.to);
      if (!a || !b) continue;

      const relation = link.kind === "relation";
      const dashed = link.dashed ?? relation;
      const branch =
        !relation && this.#nodeEls.get(link.from)?.classList.contains("lv0")
          ? this.#nodeEls.get(link.to)?.dataset.branch
          : undefined;
      const masked =
        Boolean(link.label) &&
        this.#mask !== null &&
        (!(this.#mask.get(link.from) ?? true) || !(this.#mask.get(link.to) ?? true));
      const key = `${link.from}\u0000${link.to}\u0000${link.label ?? ""}\u0000${relation ? 1 : 0}\u0000${dashed ? 1 : 0}\u0000${branch ?? ""}\u0000${masked ? 1 : 0}`;

      const pool = oldByKey.get(key);
      let entry = pool?.shift();
      if (entry) {
        used.add(entry);
        this.#writeLink(entry);
      } else {
        entry = this.#createLinkEls(link, a, b, relation, dashed, branch, masked, key);
      }
      next.push(entry);
      for (const id of [link.from, link.to]) {
        const list = nextByNode.get(id);
        if (list) list.push(entry);
        else nextByNode.set(id, [entry]);
      }
    }

    for (const entry of this.#linkEls) {
      if (used.has(entry)) continue;
      entry.path.remove();
      entry.hit.remove();
      entry.label?.remove();
    }

    this.#linkEls = next;
    this.#linksByNode = nextByNode;
  }

  /** 网格与线宽只跟最终缩放走，避免手势期间每帧重绘 */
  #applyZoomPaint(vp: Viewport = this.#viewport()): void {
    this.#paintGrid(vp);
    this.linkLayer.style.setProperty("--z-inv", String(1 / this.#zoom));
  }

  /**
   * 网格整块重铺：周期、尺寸、相位一次到位
   *
   * 图层必须比视口多出一个周期：挪动时按周期取模，这块图层总能盖满视口。
   * 只在低频路径调用（缩放落定、空间重算、resize）；手势里由 #placeGrid 只改 transform。
   */
  #paintGrid(vp: Viewport): void {
    const z = this.#zoom;
    const P = 120 * z;
    this.#gridPeriod = P;
    const size = `${120 * z}px ${120 * z}px, ${24 * z}px ${24 * z}px`;
    if (this.#gridLayer.style.backgroundSize !== size) this.#gridLayer.style.backgroundSize = size;
    const w = `${vp.width + P}px`;
    const h = `${vp.height + P}px`;
    if (this.#gridLayer.style.width !== w) this.#gridLayer.style.width = w;
    if (this.#gridLayer.style.height !== h) this.#gridLayer.style.height = h;
    this.#placeGrid();
  }

  /**
   * 网格跟手（只写一条 transform）
   *
   * ★ 平移/捏合时内容层挂在 transform 上走，网格若钉在原地会明显「打滑」。
   *   网格钉在内容坐标系上：画布本身随真实滚动一起挪，所以图案相对视口的相位
   *   只由「手势位移 − 滚动」决定。把图层左上角放在视口左上一个周期以内
   *   （视口在画布里的位置就是有符号滚动量），再按周期对齐相位，就总能盖满视口。
   *   全程不读 DOM、不重绘、不重排 —— 每帧只剩一次合成器位移。
   */
  #placeGrid(): void {
    const P = this.#gridPeriod;
    if (!(P > 0)) return;
    const { x: shiftX, y: shiftY } = this.#pinchShift;
    const tx = this.#scrollLeft - P + mod(shiftX - this.#scrollLeft, P);
    const ty = this.#scrollTop - P + mod(shiftY - this.#scrollTop, P);
    const t = `translate3d(${tx}px, ${ty}px, 0)`;
    if (this.#gridLayer.style.transform !== t) this.#gridLayer.style.transform = t;
  }

  #beginZoomGesture(): void {
    this.#zooming = true;
    this.canvas.classList.add("zooming");
    if (this.#zoomSettleTimer !== null) {
      window.clearTimeout(this.#zoomSettleTimer);
      this.#zoomSettleTimer = null;
    }
  }

  /** 停手 160ms 后落到最终缩放；连续滚动会不断续期 */
  #scheduleZoomSettle(): void {
    if (this.#zoomSettleTimer !== null) window.clearTimeout(this.#zoomSettleTimer);
    this.#zoomSettleTimer = window.setTimeout(() => {
      this.#zoomSettleTimer = null;
      this.#settleZoom();
    }, 160);
  }

  /**
   * 把捏合期间的临时位移折回真实滚动位置
   *
   * 手势里位移只挂在 transform 上，滚动位置还是手势开始时的旧值。任何手势外的路径
   * （重绘、resize、滚轮、按钮缩放）只要在位移非零时进来，都必须先折一次：
   * 否则那份位移会叠在旧滚动上，眼睛看到画面跳一下。
   * 折的顺序是「先按屏幕上现在看到的取中心内容点 → 清位移 → 写回尺寸与滚动」，
   * 收手落地也走这一条，别两处各写一份。
   */
  #foldPinchShift(): void {
    const { x: shiftX, y: shiftY } = this.#pinchShift;
    // ★ 位移恰好为 0 且没有冻结基准：这一笔什么都没动（轻点一下、按了没拖），
    //   连 #applySpace 都不必跑 —— 它要量包围盒、写宽高、重算层原点，是收手路径上最贵的一步。
    //   有基准（手势中途被重绘落地）时仍然要走，尺寸和 space 还等着补。
    if (this.#pinchFreeze === null && shiftX === 0 && shiftY === 0) return;
    // 空图上没有卡片可锚，但位移同样要折掉：退到不依赖节点的中心锚点
    const anchor = this.#viewportAnchor() ?? this.#centerAnchor();
    this.#pinchShift = { x: 0, y: 0 };
    this.#pinchFreeze = null;
    this.#applySpace();
    this.#restoreAnchor(anchor);
    // 落定后滚动位置也换了，把网格的覆盖范围挪回视口（相位不受影响，只是防露边）
    this.#placeGrid();
  }

  /** 手势落地：把捏合期间省掉的画布尺寸、空间和网格补偿一次性补上 */
  #settleZoom(): void {
    if (this.#zoomSettleTimer !== null) {
      window.clearTimeout(this.#zoomSettleTimer);
      this.#zoomSettleTimer = null;
    }
    this.#zooming = false;
    this.canvas.classList.remove("zooming");
    if (this.#smoothZoom) {
      this.#smoothZoom = false;
      this.#foldPinchShift();
      // 手势里冻结的尺寸 / viewBox 在这里补写一次（#foldPinchShift 提前返回时它不写）
      if (this.#sizePending) this.#applySpace();
      return;
    }
    // 同上：滚轮缩放期间冻结的 viewBox / 层尺寸，停手后一次补齐
    if (this.#sizePending) this.#applySpace();
    else this.#applyZoomPaint();
  }

  /**
   * 内容层的变换：手势位移 + 空间偏移 + 缩放
   *
   * 手势里和落地上共用这一套公式，别两处各写一份，否则收手会跳一帧。
   * 最外层的 translate 是捏合期间的临时位移（屏幕像素，不参与缩放）；
   * 没有位移时返回的字符串和旧版逐字一致，才不破坏下面按 `!==` 跳过的去重。
   */
  #layerTransform(z = this.#zoom): string {
    const { offsetX, offsetY } = this.#space;
    const { x: originX, y: originY } = this.#layerOrigin;
    const base = `translate(${(offsetX + originX) * z - originX}px, ${(offsetY + originY) * z - originY}px) scale(${z})`;
    const { x: shiftX, y: shiftY } = this.#pinchShift;
    if (shiftX === 0 && shiftY === 0) return base;
    return `translate(${shiftX}px, ${shiftY}px) ${base}`;
  }

  /**
   * 捏合期间的轻量落帧
   *
   * 只改三层的 transform：space、画布尺寸、滚动位置都不动，浏览器不重排、不重栅格背景。
   * 层原点在手势里不会变（内容没动），所以和 #applySpace 用同一套变换公式。
   */
  #applyZoomTransform(): void {
    const transform = this.#layerTransform();
    if (this.nodeLayer.style.transform === transform) return;
    // 变换一变，卡片在屏幕上的位置就变了：拖线时缓存的落点候选作废
    this.#invalidateHitCandidates();
    this.nodeLayer.style.transform = transform;
    this.linkLayer.style.transform = transform;
    this.labelLayer.style.transform = transform;
  }

  /** 应用画布空间、缩放、平移 */
  #applySpace(): void {
    // 视口几何要变：拖线时缓存的落点候选作废（下次落点判定退回问浏览器，见 #nodeAtPoint）
    this.#invalidateHitCandidates();
    const box = this.#contentBox();
    const vp = this.#viewport();
    this.#space = computeSpace(box, vp, this.#zoom, this.#space);

    const { width, height, offsetX, offsetY } = this.#space;
    const z = this.#zoom;

    // ★ 尺寸先比字符串再写：写 canvas 宽高会让整张网格背景重新栅格、滚动内容重排，
    //   而缩放没变时这里的值一模一样（每次落库/拖卡都要走 #applySpace）。
    const cssW = `${width * z}px`;
    const cssH = `${height * z}px`;
    // ★ 手势中不写尺寸：跟 #applyZoomTransform 一个思路，手势里只动 transform。
    //   每帧改画布宽高会让浏览器重排滚动内容、重新栅格网格背景，缩放/平移就发涩；
    //   停手后由 #settleZoom / #endPan 调一次 #applySpace 把落下的尺寸补齐。
    //   ★ 例外：滚轮缩放每帧都要把滚动位置写回去，而滚动范围就是画布的宽高，
    //   这时冻结尺寸浏览器会按旧范围夹小滚动位置，缩放的焦点会漂 —— 这条路照旧写。
    if (this.#pan || this.#smoothZoom) {
      this.#sizePending = true;
    } else {
      if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW;
      if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH;
    }
    // 网格与线宽会触发重绘：手势期间先不动，由 #scheduleZoomSettle 停手后补上。
    if (!this.#zooming && !this.#pan) this.#applyZoomPaint(vp);

    // ★ 三张内容层只包住内容本身，不再按「视口 / 最小缩放」铺一张几千像素的包络：
    //   合成层越大，缩放换倍率时要重栅格的范围越大；栅格稍慢，合成器就会把
    //   上一档缩放的旧内容多留一帧（快速缩放时的残影）。
    //   层内坐标以 (originX, originY) 为原点，节点位置写入时要减掉它。
    let originX = 0;
    let originY = 0;
    let envW = DEFAULT_SPACE_W;
    let envH = DEFAULT_SPACE_H;
    if (box) {
      originX = Math.floor(box.minX - CONTENT_PADDING);
      originY = Math.floor(box.minY - CONTENT_PADDING);
      envW = Math.max(1, Math.ceil(box.maxX + CONTENT_PADDING) - originX);
      envH = Math.max(1, Math.ceil(box.maxY + CONTENT_PADDING) - originY);
    }

    const prevOrigin = this.#layerOrigin;
    const originChanged = prevOrigin.x !== originX || prevOrigin.y !== originY;
    this.#layerOrigin = { x: originX, y: originY };

    // 层原点随内容包围盒变化（拖卡、增删卡），已有卡片的层内坐标要整体挪过去。
    // 用 #nodeBoxes 而不是 map 里的坐标：拖动中的卡片只有缓存在更新。
    if (originChanged) {
      for (const [id, b] of this.#nodeBoxes) {
        const el = this.#nodeEls.get(id);
        if (!el) continue;
        el.style.left = `${b.x - originX}px`;
        el.style.top = `${b.y - originY}px`;
      }
      // 临时卡不在 #nodeBoxes 里，但它同样按层原点定位
      const st = this.#edit;
      if (st?.ghost) {
        st.el.style.left = `${st.x - originX}px`;
        st.el.style.top = `${st.y - originY}px`;
      }
    }

    const transform = this.#layerTransform(z);

    for (const layer of [this.linkLayer, this.labelLayer]) {
      if (layer.style.left !== `${originX}px`) layer.style.left = `${originX}px`;
      if (layer.style.top !== `${originY}px`) layer.style.top = `${originY}px`;
      // ★ 手势中不写 viewBox / 层尺寸：内容包络在手势里本来就不变，这几个值是一样的，
      //   真变了（手势中重绘）也等停手后补写一次（见 #sizePending）。
      if (this.#zooming || this.#pan) {
        this.#sizePending = true;
      } else {
        const vb = `${originX} ${originY} ${envW} ${envH}`;
        if (layer.getAttribute("viewBox") !== vb) layer.setAttribute("viewBox", vb);
        if (layer.style.width !== `${envW}px`) layer.style.width = `${envW}px`;
        if (layer.style.height !== `${envH}px`) layer.style.height = `${envH}px`;
      }
      if (layer.style.transform !== transform) layer.style.transform = transform;
    }
    // 线宽用 viewBox 缩放时是屏幕像素不随缩放变；改成 CSS transform 后
    // 线的粗细也会被放大，这里反向补偿，保持 1.6 / 1.9 / 14 屏幕像素。
    // （同样等手势结束再写，见 #applyZoomPaint）

    // ★ 节点层必须有显式尺寸（逻辑尺寸，不含缩放——transform 自己会缩放）：
    //   绝对定位容器没有宽高时，子卡片的 shrink-to-fit 用 0 作为可用宽度，
    //   结果文字被挤成一列竖排（实际踩过的 bug：卡片变成细条）。
    if (this.nodeLayer.style.left !== `${originX}px`) this.nodeLayer.style.left = `${originX}px`;
    if (this.nodeLayer.style.top !== `${originY}px`) this.nodeLayer.style.top = `${originY}px`;
    // 节点层尺寸同理：手势中冻结，停手后补写一次（见上面的 viewBox 门）
    if (this.#zooming || this.#pan) {
      this.#sizePending = true;
    } else {
      if (this.nodeLayer.style.width !== `${envW}px`) this.nodeLayer.style.width = `${envW}px`;
      if (this.nodeLayer.style.height !== `${envH}px`) this.nodeLayer.style.height = `${envH}px`;
    }
    if (this.nodeLayer.style.transform !== transform) this.nodeLayer.style.transform = transform;

    // 尺寸变了滚动范围就变，浏览器可能把真实滚动位置夹小（内容缩到比视口还窄时直接归零）。
    // 这里校准一次镜像，否则 #idealScroll 还按旧的大滚动值算内容坐标，点击会落偏。
    // 只在重绘、缩放收尾、编辑框收起这类低频路径上读一次，不进每帧热路径。
    this.#syncScrollFromDom();

    // 尺寸 / viewBox 都写到最新了：清掉待补标记，
    // 免得 #settleZoom / #endPan 收尾时又白跑一次 #applySpace。
    if (!this.#pan && !this.#zooming && !this.#smoothZoom) this.#sizePending = false;
  }

  /**
   * 内容包围盒
   *
   * ★ 只读缓存的 #nodeBoxes，一个 DOM 尺寸都不量。
   *   这是「每次缩放、每次落库都要走」的热路径：旧实现按卡片逐个读 offsetWidth/offsetHeight，
   *   第一下就把前面所有样式写入引发的重排提前拉平（实测 65 张卡 = 130 次读取 / 2.3 ms 一次滚轮），
   *   缩放因此比拖卡还卡。
   *   尺寸在 #renderNodes 插入 DOM 后量过一次即可：改文字、增删卡、折叠都会触发整层重绘，
   *   拖卡与整理只挪 x/y（#syncPositions / #handlePointer 就地更新 box.x/box.y），缓存不会陈旧。
   *
   *   唯一例外是编辑中的临时卡：它不在 #nodeBoxes 里，却是用户眼前的内容。漏掉它，
   *   在内容范围外双击建卡时画布空间包不住这张卡，卡片会被 .mm-canvas 的 overflow 裁掉。
   *   临时卡只在这个窗口期存在，多量一次换「看得见」值得。
   */
  #contentBox(): ContentBox | null {
    const boxes: NodeBox[] = [...this.#nodeBoxes.values()];
    const st = this.#edit;
    if (st?.ghost) {
      boxes.push({
        x: st.x,
        y: st.y,
        w: st.el.offsetWidth || NODE_MIN_W,
        h: st.el.offsetHeight || NODE_MIN_H,
      });
    }
    return computeContentBox(boxes);
  }

  #viewport(): Viewport {
    return { width: this.wrap.clientWidth, height: this.wrap.clientHeight };
  }

  /** 滚动到让某点居中；负值用负 margin 补偿（原版 placeView 的做法） */
  #applyScroll(left: number, top: number): void {
    const ml = `${Math.max(0, -left)}px`;
    const mt = `${Math.max(0, -top)}px`;
    if (this.canvas.style.marginLeft !== ml) this.canvas.style.marginLeft = ml;
    if (this.canvas.style.marginTop !== mt) this.canvas.style.marginTop = mt;
    // 滚动一变，卡片在屏幕上的位置就变了：拖线时缓存的落点候选作废
    this.#invalidateHitCandidates();
    // 捏合时滚动位置每帧都在变，写同样的值也白搭一次重算。
    // 比较只用镜像，写的时候不再读回 wrap.scrollLeft：读一次就会把上面刚写的 margin
    // 立刻结算成布局，一帧一次强制同步布局（原实现就卡在这里，单指平移/拖卡/缩放收尾
    // 每帧都走这条路径）。写同样的值浏览器本来就忽略，省下这一次读才是重点。
    // 写完排一次下一帧校准，兜住「写入被夹到边界、值没变所以不发 scroll 事件」的漂移。
    if (this.#scrollLeft !== left) {
      this.#scrollLeft = left;
      this.wrap.scrollLeft = Math.max(0, left);
      this.#scheduleScrollSync();
    }
    if (this.#scrollTop !== top) {
      this.#scrollTop = top;
      this.wrap.scrollTop = Math.max(0, top);
      this.#scheduleScrollSync();
    }
    // 滚动位置变了：网格图层跟着挪回视口范围（只改 transform，不读 DOM）
    this.#placeGrid();
  }

  /**
   * 用真实滚动位置校准镜像（读一次布局属性）
   *
   * ★ 只在低频路径调用：scroll 事件、#applySpace 末尾、写入后下一帧。
   *   热路径（每帧 #applyScroll）绝不走这里，否则又把强制同步布局请回来了。
   *   还原成有符号值：镜像存的是 #applyScroll 收到的 left/top，负值部分在负 margin 里。
   */
  #syncScrollFromDom(): void {
    this.#scrollLeft = this.wrap.scrollLeft - (parseFloat(this.canvas.style.marginLeft) || 0);
    this.#scrollTop = this.wrap.scrollTop - (parseFloat(this.canvas.style.marginTop) || 0);
    // 滚动变了，网格这块「视口 + 周期」的图要跟着挪回视口范围（相位自洽，只管覆盖）
    this.#placeGrid();
  }

  /**
   * 排一次下一帧的镜像校准
   *
   * ★ 写入被浏览器夹取（越界、内容比视口窄）时真实值可能原地不动，浏览器也就不发
   *   scroll 事件，镜像会一直以为自己写进去了。rAF 回调时刻本来就要算布局，
   *   这时候读一次真值不算额外重排；同一帧多次写入只排一次。
   */
  #scheduleScrollSync(): void {
    if (this.#scrollSyncFrame !== null) return;
    this.#scrollSyncFrame = requestAnimationFrame(() => {
      this.#scrollSyncFrame = null;
      this.#syncScrollFromDom();
    });
  }

  #scrollIntoCenter(box: ContentBox | null): void {
    if (!box) {
      this.#applyScroll(0, 0);
      return;
    }
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;

    // ★ 必须用「含 setZoom 后重新计算的 space」。
    //   缩放变了 → space 的 offset 也变，用旧 space 算出来的滚动位置会让内容偏出视口。
    const pos = scrollToCenter(cx, cy, this.#space, this.#viewport(), this.#zoom);
    this.#applyScroll(pos.left, pos.top);
  }

  // ─────────────────────────── 内联编辑 ───────────────────────────

  #beginEdit(state: EditState): void {
    this.#edit = state;
    const hint = document.createElement("span");
    hint.className = "mm-node-edit-hint";
    hint.textContent = "Enter 同级 · Tab 子级 · Shift+Tab 外移 · Esc 取消";
    state.el.append(hint);
    state.el.append(this.#createEditActions());

    // 临时卡会撑大内容包围盒（它可能建在内容外面），先让空间包住它再摆视野，
    // 否则后续 #recenterEditing 用的是「还不认识这张卡」的旧空间。
    // 空间变大时内容偏移也会变，钉住视口中心的内容点，刚点出来的卡才不会跑离手指/鼠标。
    // ★ 这里必须用 #centerAnchor：空图时还没有任何卡，用 #viewportAnchor 会返回 null，
    //   新章的第一张卡就会跟着空间原点一起飞出屏外（实测双击 548,294 → 卡落在 1439,929）。
    if (state.ghost) {
      const anchor = this.#centerAnchor();
      this.#applySpace();
      this.#restoreAnchor(anchor);
    }

    state.textarea.focus({ preventScroll: true });
    this.#resizeEditor(state.textarea);
    // 进编辑时只按卡片中心摆位的话，长卡片下面那排按钮会贴着/越过可视区下沿
    if (isPhoneLayout()) this.#recenterEditing();
  }

  /** 手机端：没有 Enter / Tab，编辑时给三个可点按钮 */
  #createEditActions(): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-node-edit-actions";
    row.setAttribute("role", "toolbar");
    row.setAttribute("aria-label", "编辑操作");

    const buttons: Array<[InlineEditAction, string]> = [
      ["done", "完成"],
      ["sibling", "同级"],
      ["child", "子级"],
    ];
    for (const [action, label] of buttons) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.action = action;
      btn.textContent = label;
      row.append(btn);
    }

    // pointerdown 就执行：防止 textarea 先失焦提交，导致按钮点了个寂寞
    row.addEventListener("pointerdown", (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>("[data-action]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      this.#finishEdit(btn.dataset.action as InlineEditAction);
    });

    return row;
  }

  #createEditor(placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = "mm-node-editor";
    ta.rows = 1;
    ta.placeholder = placeholder;
    ta.spellcheck = false;

    ta.addEventListener("keydown", (e) => this.#onEditorKeyDown(e));
    ta.addEventListener("input", () => this.#resizeEditor(ta));
    ta.addEventListener("blur", () => {
      if (this.#edit?.textarea === ta) this.#finishEdit("done");
    });

    return ta;
  }

  #resizeEditor(ta: HTMLTextAreaElement): void {
    ta.style.height = "auto";
    ta.style.height = `${Math.max(20, ta.scrollHeight)}px`;
    if (this.#edit?.textarea === ta) this.#keepEditorVisible();
  }

  #onEditorKeyDown(e: KeyboardEvent): void {
    // 中文输入法组字期间的 Enter / Esc 属于输入法，不能当作节点操作
    if (e.isComposing || e.keyCode === 229) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.#cancelEdit();
      return;
    }
    if (e.key === "Enter" && e.shiftKey) return; // 换行

    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      this.#finishEdit(e.ctrlKey || e.metaKey ? "done" : "sibling");
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      this.#finishEdit(e.shiftKey ? "outdent" : "child");
    }
  }

  #finishEdit(action: InlineEditAction): void {
    const st = this.#edit;
    if (!st) return;

    const text = st.textarea.value;
    this.#edit = null;
    this.#removeEditorDom(st);

    // 新卡片没有内容 = 直接取消，不写 DB、不产生撤销记录
    if (st.nodeId == null && !text.trim()) return;

    const next = this.#callbacks.onInlineEditCommit?.({
      nodeId: st.nodeId,
      text,
      x: st.x,
      y: st.y,
      parentId: st.parentId,
      action,
      axis: st.axis,
    });
    if (!next) return;

    if (next.nodeId) this.startEditNode(next.nodeId);
    else this.startNewNode(next.x, next.y, next.parentId, Boolean(next.axis));
  }

  #cancelEdit(): void {
    const st = this.#edit;
    if (!st) return;
    this.#edit = null;
    this.#removeEditorDom(st);
  }

  #removeEditorDom(st: EditState): void {
    st.textarea.remove();
    st.el.querySelector(".mm-node-edit-hint")?.remove();
    st.el.querySelector(".mm-node-edit-actions")?.remove();
    st.el.classList.remove("editing");
    if (!st.ghost) return;
    // 临时卡曾经参与内容包围盒：缩回空间会让画布尺寸和内容偏移一起变。
    // 先把视口对着的内容点记下来，缩完再钉回去，别让整张图跳一下。
    const anchor = this.#viewportAnchor();
    st.el.remove();
    this.#applySpace();
    this.#restoreAnchor(anchor);
  }

  // ─────────────────────────── 交互 ───────────────────────────

  #screenToContent(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.wrap.getBoundingClientRect();
    return screenToContent(
      clientX,
      clientY,
      rect,
      this.#idealScroll(),
      this.#space,
      this.#zoom,
      this.#pinchShift,
    );
  }

  /**
   * 有符号滚动位置：负值部分由画布的负 margin 补偿
   *
   * ★ 直接返回镜像（存的就是有符号值）：这里被 touchstart / mousedown / 滚轮帧调用，
   *   原实现读 wrap.scrollLeft 再 parseFloat(style.marginLeft)，一次调用两次强制同步布局。
   *   镜像靠 scroll 事件与 #applySpace 末尾的校准保持与真实值一致（见 #scrollLeft 注释）。
   */
  #idealScroll(): { left: number; top: number } {
    return { left: this.#scrollLeft, top: this.#scrollTop };
  }

  /** 围绕锚点缩放；不重建 DOM，内联编辑和悬停状态都不受影响 */
  #zoomAt(zoom: number, clientX?: number, clientY?: number): void {
    const z0 = this.#zoom;
    const z = clampZoom(zoom);
    if (Math.abs(z - z0) < 1e-6) return;

    // 手指还按着时又来了滚轮/按钮缩放：先把位移折成真实滚动，
    // 否则下面按旧滚动算出的焦点是错的（手机双指 + 侧键缩放会撞上）。
    this.#foldPinchShift();

    const vp = this.#viewport();
    if (vp.width <= 0 || vp.height <= 0) {
      this.#zoom = z;
      this.#callbacks.onZoomChange?.(z);
      return;
    }

    // 量一次就够：原实现经 #screenToContent 又量了一遍 rect、再读一次视口
    const rect = this.wrap.getBoundingClientRect();
    const ax =
      clientX === undefined ? vp.width / 2 : Math.max(0, Math.min(vp.width, clientX - rect.left));
    const ay =
      clientY === undefined ? vp.height / 2 : Math.max(0, Math.min(vp.height, clientY - rect.top));
    const focus = screenToContent(
      rect.left + ax,
      rect.top + ay,
      rect,
      this.#idealScroll(),
      this.#space,
      z0,
    );

    this.#zoom = z;
    this.#beginZoomGesture();
    if (this.#smoothZoom) this.#applyZoomTransform();
    else this.#applySpace();

    const pos = scrollToAnchor(focus.x, focus.y, this.#space, z, ax, ay);
    this.#applyScroll(pos.left, pos.top);
    this.#scheduleZoomSettle();
    this.#callbacks.onZoomChange?.(z);
  }

  // ─────────────────────────── 连线交互 ───────────────────────────

  /** 重绘后把拖线 / 批量挂子卡的高亮补回来 */
  #applyLinkClasses(): void {
    if (this.#linkDrag) {
      this.#nodeEls.get(this.#linkDrag.from)?.classList.add("link-source");
      if (this.#linkDrag.hoverId) {
        this.#nodeEls.get(this.#linkDrag.hoverId)?.classList.add("link-hover");
      }
    }
    if (this.#chainSource) {
      this.#nodeEls.get(this.#chainSource)?.classList.add("ctrl-root");
      for (const id of this.#chainTargets) this.#nodeEls.get(id)?.classList.add("ctrl-add");
    }
  }

  /**
   * 指针下面的卡片（连线目标）
   *
   * ★ 快路径：拖线开始时把每张卡的屏幕形状量一次（见 #buildHitCandidates），
   *   这里只做算术，不再每帧 document.elementsFromPoint ——
   *   那个调用要在整篇文档上做一次命中测试，拖线时每帧一次等于每帧强制一次布局结算，
   *   卡片一多就发涩。
   *   算不准的时候（圆角缺口、两张卡叠着、卡边外挂的小签）标成 uncertain，
   *   退回浏览器问一次，保证选的还是同一张卡。
   */
  #nodeAtPoint(clientX: number, clientY: number): string | null {
    if (this.#hitCandidates) {
      const outcome = pickHit(this.#hitCandidates, clientX, clientY);
      if (!outcome.uncertain) return outcome.id;
    }
    return this.#nodeAtPointByDom(clientX, clientY);
  }

  /** 问浏览器：指针下面最上面那张（能当落点的）卡片 */
  #nodeAtPointByDom(clientX: number, clientY: number): string | null {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      if (!(el instanceof Element)) continue;
      const nodeEl = el.closest(".mm-node");
      if (!(nodeEl instanceof HTMLElement)) continue;
      if (nodeEl.classList.contains("ghost") || nodeEl.classList.contains("editing")) continue;
      return nodeEl.dataset.id ?? null;
    }
    return null;
  }

  /**
   * 拖线开始时把每张卡在屏幕上的形状量一次
   *
   * ★ 量的是 getBoundingClientRect（真实屏幕矩形）与 getComputedStyle 的圆角，
   *   跟浏览器命中测试是同一套几何：盒子的矩形 + 四角圆角切口。
   *   卡上伸到卡外的小签（折叠签、子图签、连线圆点）单独收成形状 ——
   *   点在签上时浏览器算「这张卡」，只按卡的盒子算就会算到空白上。
   *   量完这一份，拖线途中每帧只做算术（见 #nodeAtPoint）。
   */
  #buildHitCandidates(): void {
    const candidates: HitCandidate[] = [];
    for (const [id, el] of this.#nodeEls) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      const shapes: HitShape[] = [this.#hitShape(el, rect)];
      let near = expandRect(toScreenRect(rect), HIT_NEAR);
      for (const child of el.children) {
        if (!(child instanceof HTMLElement)) continue;
        const cr = child.getBoundingClientRect();
        if (cr.width <= 0 || cr.height <= 0) continue;
        // 已经在卡盒子里的子元素被卡的形状盖住了，不用单收
        if (!sticksOut(toScreenRect(cr), toScreenRect(rect))) continue;
        shapes.push(this.#hitShape(child, cr));
        near = unionRect(near, expandRect(toScreenRect(cr), HIT_NEAR));
      }
      candidates.push({
        id,
        skip: el.classList.contains("ghost") || el.classList.contains("editing"),
        shapes,
        near,
      });
    }
    this.#hitCandidates = candidates;
  }

  /** 一个元素能被点到的形状：屏幕矩形 + 它的圆角 */
  #hitShape(el: HTMLElement, rect: DOMRect): HitShape {
    const radius = getComputedStyle(el).borderRadius;
    return { rect: toScreenRect(rect), radii: parseRadii(radius, rect.width, rect.height) };
  }

  /** 视口几何变了：缓存的落点候选作废（下次落点判定退回问浏览器） */
  #invalidateHitCandidates(): void {
    this.#hitCandidates = null;
  }

  /**
   * 从卡片右侧圆点拖出连线
   *
   * 默认拖的是「父子线」：松手在空白长一张子卡，松手在别的卡上把它收编。
   * 按住 Ctrl 拖才是关系线（只串联、不进层级），临时线也跟着换成虚线箭头。
   * 手机上长按圆点 520ms 也能把同一笔切成关系线（没有实体键盘的 Ctrl）。
   */
  #startLinkDrag(
    from: string,
    clientX: number,
    clientY: number,
    relation: boolean,
  ): void {
    if (this.#reviewMode) return;
    this.#finishEdit("done");

    const a = this.#nodeBoxes.get(from);
    if (!a) return;

    this.#cancelLinkDrag();

    const path = document.createElementNS(SVG_NS, "path");
    this.#styleTempLink(path, relation);
    this.linkLayer.append(path);

    const rect = this.wrap.getBoundingClientRect();
    this.#linkDrag = {
      from,
      path,
      hoverId: null,
      relation,
      startX: clientX,
      startY: clientY,
      moved: false,
      view: {
        rectLeft: rect.left,
        rectTop: rect.top,
        scrollLeft: this.#scrollLeft,
        scrollTop: this.#scrollTop,
        space: { ...this.#space },
        zoom: this.#zoom,
        shiftX: this.#pinchShift.x,
        shiftY: this.#pinchShift.y,
      },
    };
    this.#bindLinkDragViewWatch();
    this.canvas.classList.add("linking");
    this.#nodeEls.get(from)?.classList.add("link-source");
    // 量一次每张卡的屏幕形状：拖线途中每帧只做算术（见 #nodeAtPoint）
    this.#buildHitCandidates();
    this.#updateLinkDrag(clientX, clientY);
  }

  /** 拖线途中视口一变（滚轮缩放/滚动/窗口缩放）就取消这一笔，别拿过期基准画线 */
  #linkViewWatchBound = false;
  #bindLinkDragViewWatch(): void {
    if (this.#linkViewWatchBound) return;
    this.#linkViewWatchBound = true;
    const onChange = (): void => {
      if (this.#linkDrag) this.#cancelLinkDrag();
    };
    this.#listeners.listen(this.wrap, "scroll", onChange, { passive: true });
    this.#listeners.listen(window, "resize", onChange);
    this.#listeners.listen(
      this.wrap,
      "wheel",
      (e) => {
        if (this.#linkDrag && e.deltaY !== 0) this.#cancelLinkDrag();
      },
      { passive: true },
    );
  }

  /** 拖线中的屏幕坐标 → 内容坐标（按下时冻结的视口基准，基准过期前会被取消） */
  #linkPoint(clientX: number, clientY: number): { x: number; y: number } {
    const v = this.#linkDrag?.view;
    if (!v) return this.#screenToContent(clientX, clientY);
    return screenToContent(
      clientX,
      clientY,
      { left: v.rectLeft, top: v.rectTop },
      { left: v.scrollLeft, top: v.scrollTop },
      v.space,
      v.zoom,
      { x: v.shiftX, y: v.shiftY },
    );
  }

  /** 临时线的样子跟着模式换：类名与箭头一起改，长按切模式时拖到一半也能变色 */
  #styleTempLink(path: SVGPathElement, relation: boolean): void {
    path.setAttribute(
      "class",
      `mm-link mm-link-temp ${relation ? "mm-link-relation mm-link-dashed" : "mm-link-solid"}`,
    );
    if (relation) path.setAttribute("marker-end", "url(#mm-relation-arrow)");
    else path.removeAttribute("marker-end");
  }

  #updateLinkDrag(clientX: number, clientY: number): void {
    const drag = this.#linkDrag;
    if (!drag) return;
    const a = this.#nodeBoxes.get(drag.from);
    if (!a) return;

    if (!drag.moved) {
      const dx = clientX - drag.startX;
      const dy = clientY - drag.startY;
      if (dx * dx + dy * dy < DRAG_SLOP * DRAG_SLOP) return;
      drag.moved = true;
    }

    const p = this.#linkPoint(clientX, clientY);
    drag.path.setAttribute("d", linkPathD(a, { x: p.x, y: p.y, w: 1, h: 1 }));

    const id = this.#nodeAtPoint(clientX, clientY);
    const hoverId = id && id !== drag.from ? id : null;
    if (hoverId !== drag.hoverId) {
      if (drag.hoverId) this.#nodeEls.get(drag.hoverId)?.classList.remove("link-hover");
      if (hoverId) this.#nodeEls.get(hoverId)?.classList.add("link-hover");
      drag.hoverId = hoverId;
    }
  }

  #finishLinkDrag(clientX: number, clientY: number): void {
    const drag = this.#linkDrag;
    if (!drag) return;
    const { from, relation, moved } = drag;
    // 松手落点一律问浏览器：快路径只用来做拖动途中的悬停高亮，
    // 真正连线的那一下必须跟老版本逐字一致（同一坐标选的还是同一张卡）。
    const to = this.#nodeAtPointByDom(clientX, clientY);
    this.#cancelLinkDrag();

    // 没挪出死区 = 只是点了下圆点；拖回源卡自己也不该在它身上再长一张
    if (!moved || to === from) return;

    if (to) {
      if (relation) this.#callbacks.onCreateLinks?.(from, [to]);
      else this.#callbacks.onAttachChild?.(from, to);
      return;
    }

    // 松手在空白：父子线模式下就地长一张子卡（关系线没有落点可言）
    if (!relation) {
      const p = this.#linkPoint(clientX, clientY);
      this.#callbacks.onCreateChildAt?.(from, p.x - 40, p.y - 15);
    }
  }

  #clearLinkHover(): void {
    for (const el of this.#nodeEls.values()) el.classList.remove("link-hover");
  }

  #cancelLinkDrag(): void {
    const drag = this.#linkDrag;
    this.#linkDrag = null;
    this.#hitCandidates = null;
    this.canvas.classList.remove("linking");
    this.#clearLinkHover();
    if (!drag) return;
    drag.path.remove();
    this.#nodeEls.get(drag.from)?.classList.remove("link-source");
  }

  /**
   * 收手：把平移期间的临时位移一次折回真实滚动位置
   *
   * 顺序有讲究 —— 先摘掉 .panning（overflow 放开的那个类）与 #pan，
   * 再走 #foldPinchShift 写回尺寸与滚动：位移非零时任何路径都必须先折，
   * 所以这里不能自己另写一份「写 margin + 写 scroll」。
   */
  #endPan(): void {
    if (!this.#pan) return;
    this.#pan = null;
    this.canvas.classList.remove("panning");
    this.#foldPinchShift();
    // 平移期间冻结的尺寸 / viewBox 在这里补写一次
    // （#foldPinchShift 位移为零会提前返回，那条路上尺寸还没落地）
    if (this.#sizePending) this.#applySpace();
  }

  /**
   * 等不到 mouseup 了（切窗口、弹了系统框）：把卡放回原地。
   * 不放回的话卡片会悬在半空——DOM 已跟着手指走了，数据却没落库，
   * 下一次重绘又按旧坐标画回来，看起来像卡自己弹回去。
   */
  #cancelNodeDrag(): void {
    const drag = this.#drag;
    this.#drag = null;
    if (this.#longPressTimer) {
      clearTimeout(this.#longPressTimer);
      this.#longPressTimer = null;
    }
    if (!drag?.moved) return;
    const el = this.#nodeEls.get(drag.id);
    if (el) {
      el.style.left = `${drag.origX - this.#layerOrigin.x}px`;
      el.style.top = `${drag.origY - this.#layerOrigin.y}px`;
    }
    const box = this.#nodeBoxes.get(drag.id);
    if (box) {
      box.x = drag.origX;
      box.y = drag.origY;
    }
    this.#redrawLinksOf(drag.id);
  }

  /** 拖卡收尾读回内容坐标：DOM 上是层内坐标，要加回层原点 */
  #nodePosFromDom(id: string): { x: number; y: number } | null {
    const el = this.#nodeEls.get(id);
    if (!el) return null;
    return {
      x: (parseFloat(el.style.left) || 0) + this.#layerOrigin.x,
      y: (parseFloat(el.style.top) || 0) + this.#layerOrigin.y,
    };
  }

  /** Ctrl + 点击：第一次点是父卡，之后每次点一张要挂到它下面的子卡 */
  #toggleChainNode(id: string): void {
    if (this.#reviewMode) return;

    if (this.#chainSource === null) {
      this.#chainSource = id;
      this.#nodeEls.get(id)?.classList.add("ctrl-root");
    } else if (this.#chainSource === id) {
      this.#cancelChain();
      return;
    } else if (this.#chainTargets.has(id)) {
      this.#chainTargets.delete(id);
      this.#nodeEls.get(id)?.classList.remove("ctrl-add");
    } else {
      this.#chainTargets.add(id);
      this.#nodeEls.get(id)?.classList.add("ctrl-add");
    }

    this.#updateChainHint();
  }

  #updateChainHint(): void {
    if (!this.#chainSource) {
      this.#chainHint.classList.remove("show");
      this.#chainHint.textContent = "";
      return;
    }
    const src = this.#nodeById.get(this.#chainSource);
    if (!src) {
      this.#cancelChain();
      return;
    }
    const name = src.text.trim() ? src.text.trim().slice(0, 18) : "（空）";
    this.#chainHint.textContent =
      `父子连线：${name} → ${this.#chainTargets.size} 张子卡` +
      ` · 松开 Ctrl 完成 · Esc 取消`;
    this.#chainHint.classList.add("show");
  }

  #commitChain(): void {
    if (!this.#chainSource) return;
    const from = this.#chainSource;
    const targets = [...this.#chainTargets];
    this.#cancelChain();
    if (targets.length > 0) this.#callbacks.onAttachChildren?.(from, targets);
  }

  #cancelChain(): void {
    if (this.#chainSource) {
      this.#nodeEls.get(this.#chainSource)?.classList.remove("ctrl-root");
    }
    for (const id of this.#chainTargets) {
      this.#nodeEls.get(id)?.classList.remove("ctrl-add");
    }
    this.#chainSource = null;
    this.#chainTargets.clear();
    this.#chainHint.classList.remove("show");
    this.#chainHint.textContent = "";
  }

  // ─────────────────────────── 触摸手势 ───────────────────────────

  /**
   * 触屏单独一套事件，不改成 Pointer Events：
   * 桌面端的 hover / 右键 / 滚轮都要原样保留，触摸端只需要把
   * 「原生滚动 vs 自定义手势」的冲突关在这几个监听里。
   *
   * 画布上的触摸一律 preventDefault，浏览器就不会再补发鼠标事件；
   * 输入框和卡片上的按钮直接放行，键盘和 click 交给浏览器。
   */
  #bindTouchEvents(): void {
    this.#listeners.listen(this.wrap, "touchstart", (e) => this.#onTouchStart(e), { passive: false });
    this.#listeners.listen(this.wrap, "touchmove", (e) => this.#onTouchMove(e), { passive: false });
    this.#listeners.listen(this.wrap, "touchend", (e) => this.#onTouchEnd(e), { passive: false });
    this.#listeners.listen(this.wrap, "touchcancel", () => this.#cancelTouch(), { passive: true });
  }

  #onTouchStart(e: TouchEvent): void {
    // 浮层（菜单/弹窗/卡片预览）开着时，画布不接这一下触摸
    if (this.#overlayOpen()) return;
    if (e.touches.length >= 2) {
      // 已经捏合中又落下第三根手指：不能重跑 #beginPinch（那会整段落地再取基准），
      // 只在前两根换了的时候重取基准
      if (!this.#pinch) {
        this.#beginPinch(e);
        return;
      }
      const a = e.touches.item(0);
      const b = e.touches.item(1);
      if (a && b) this.#rebasePinchIfPairChanged(a, b);
      return;
    }
    if (e.touches.length !== 1) return;

    const t = e.touches.item(0);
    const target = e.target as Element | null;
    if (!t || !target) return;

    // 输入框 / 卡片上的按钮：让浏览器自己处理焦点和 click
    if (target.closest(".mm-node-editor, .mm-node-edit-actions, input, textarea, select")) return;
    if (target.closest(".mm-fold-btn, .mm-node-detail-toggle")) return;
    // 连线圆点 / 卡徽标 / 子图角签各自在下面有专门分支（拖线、开卡、进子图），别在这里提前 return

    // 连线：长按弹标签 / 删除菜单（鼠标是右键）
    const linkHit = target.closest(".mm-link-hit") as SVGPathElement | null;
    if (linkHit?.dataset.from && linkHit.dataset.to) {
      e.preventDefault();
      const link = { from: linkHit.dataset.from, to: linkHit.dataset.to };
      const st: TouchState = {
        startX: t.clientX,
        startY: t.clientY,
        clientX: t.clientX,
        clientY: t.clientY,
        kind: "link-hit",
        id: null,
        link,
        moved: false,
        longPressed: false,
        timer: null,
      };
      st.timer = setTimeout(() => {
        if (this.#touch !== st || st.moved) return;
        st.longPressed = true;
        st.timer = null;
        this.#callbacks.onLinkContextMenu?.(link.from, link.to, st.clientX, st.clientY);
      }, TOUCH_LONG_PRESS);
      this.#touch = st;
      return;
    }

    // 关联卡徽标：一点就开卡，别让它变成拖卡（手机上补发 click 前先拦下来）
    const cardsBtn = target.closest(".mm-node-cards") as HTMLElement | null;
    if (cardsBtn) {
      const nodeEl = cardsBtn.closest(".mm-node") as HTMLElement | null;
      const id = nodeEl?.dataset.id;
      if (!nodeEl || !id) return;
      e.preventDefault();
      if (this.#edit) this.#finishEdit("done");
      const r = nodeEl.getBoundingClientRect();
      this.#callbacks.onOpenNodeCards?.(id, { left: r.left, top: r.top, right: r.right, bottom: r.bottom });
      return;
    }

    // 子图角签：一点就进子图，别让它变成拖卡
    const subTab = target.closest(".mm-node-submap") as HTMLElement | null;
    if (subTab) {
      const nodeEl = subTab.closest(".mm-node") as HTMLElement | null;
      const id = nodeEl?.dataset.id;
      const childId = id ? this.#nodeById.get(id)?.child : undefined;
      if (!id || !childId) return;
      e.preventDefault();
      if (this.#edit) this.#finishEdit("done");
      this.#callbacks.onOpenNodeSubmap?.(id, childId);
      return;
    }

    const nodeEl = target.closest(".mm-node") as HTMLElement | null;
    if (nodeEl && !nodeEl.classList.contains("ghost")) {
      if (nodeEl.classList.contains("editing")) {
        nodeEl.querySelector<HTMLTextAreaElement>(".mm-node-editor")?.focus({ preventScroll: true });
        return;
      }

      e.preventDefault();
      const id = nodeEl.dataset.id;
      if (!id) return;

      // 点到别的卡片：先提交当前编辑
      if (this.#edit) this.#finishEdit("done");

      // 圆点：拖出父子线；长按 520ms 把这一笔切成关系线（手机上没有 Ctrl）
      if (target.closest(".mm-link-handle")) {
        this.#startLinkDrag(id, t.clientX, t.clientY, false);
        const st: TouchState = {
          startX: t.clientX,
          startY: t.clientY,
          clientX: t.clientX,
          clientY: t.clientY,
          kind: "link",
          id,
          link: null,
          moved: false,
          longPressed: false,
          timer: null,
        };
        st.timer = setTimeout(() => {
          if (this.#touch !== st || st.moved) return;
          st.longPressed = true;
          st.timer = null;
          // 只换模式不结束手势：长按之后还得把线拖到目标卡上
          if (this.#linkDrag) {
            this.#linkDrag.relation = true;
            this.#styleTempLink(this.#linkDrag.path, true);
          }
        }, TOUCH_LONG_PRESS);
        this.#touch = st;
        return;
      }

      const node = this.#nodeById.get(id);
      if (!node) return;

      this.#drag = {
        id,
        startX: t.clientX,
        startY: t.clientY,
        origX: node.x,
        origY: node.y,
        moved: false,
      };

      this.#selectNode(id);

      const st = {
        startX: t.clientX,
        startY: t.clientY,
        clientX: t.clientX,
        clientY: t.clientY,
        kind: "drag" as const,
        id,
        link: null,
        moved: false,
        longPressed: false,
        timer: null as ReturnType<typeof setTimeout> | null,
      };
      // 长按：遮住的卡 = 揭示整支；其余 = 节点菜单（代替右键）
      st.timer = setTimeout(() => {
        if (this.#touch !== st || st.moved) return;
        st.longPressed = true;
        st.timer = null;
        const el = this.#nodeEls.get(id);
        if (this.#edit) return;
        this.#drag = null;
        if (el?.classList.contains("masked")) {
          this.#callbacks.onRevealBranch?.(id);
          return;
        }
        this.#callbacks.onNodeContextMenu?.(id, st.clientX, st.clientY);
      }, TOUCH_LONG_PRESS);
      this.#touch = st;
      return;
    }

    // 空白：单指平移；双击判定放到 touchend
    if (this.#edit) this.#finishEdit("done");
    e.preventDefault();
    this.#pan = { startX: t.clientX, startY: t.clientY };
    this.canvas.classList.add("panning");
    this.#touch = {
      startX: t.clientX,
      startY: t.clientY,
      clientX: t.clientX,
      clientY: t.clientY,
      kind: "blank",
      id: null,
      link: null,
      moved: false,
      longPressed: false,
      timer: null,
    };
  }

  #beginPinch(e: TouchEvent): void {
    e.preventDefault();
    const st = this.#touch;
    if (st?.timer) clearTimeout(st.timer);
    // 第二根手指落下时单指拖卡就结束了：先画掉最后一帧再量位置
    if (st?.kind === "drag") this.#flushPointer(st.clientX, st.clientY);
    this.#touch = null;
    // 双指落下不是轻点：别让后面的单击跟双指前的轻点配成双击
    this.#lastTap = null;

    // 单指拖卡途中按下第二根手指：先把当前位置落库，再切捏合
    const drag = this.#drag;
    if (drag?.moved) {
      const pos = this.#nodePosFromDom(drag.id);
      if (pos) this.#callbacks.onNodeMoved?.(drag.id, pos.x, pos.y);
    }
    this.#drag = null;
    // ★ 顺序不能反：这一笔若是单指平移，位移还挂在 transform 上、真实滚动还是旧值；
    //   必须在取捏合基准之前折回滚动（#endPan 内部走 #foldPinchShift），否则基准读的是旧滚动。
    this.#endPan();
    this.#cancelLinkDrag();

    const a = e.touches.item(0);
    const b = e.touches.item(1);
    if (!a || !b) return;
    // 上一轮缩放还压在 160ms 落地的尾巴里：先落干净，捏合从稳定的 space 开始
    if (this.#zooming) this.#settleZoom();
    this.#pinchSample = null;
    const d0 = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    this.#pinch = true;
    // 记住认定的是哪两根手指：三指换指时靠它判断基准还对不对
    this.#pinchIds = [a.identifier, b.identifier];
    // 冻结画布尺寸、space 和滚动位置，手势里只改三层的 transform（见 #smoothZoom 的注释）
    this.#smoothZoom = true;
    this.#beginZoomGesture();
    // 基准按下两指时取一次就够：两个触点已经给出初始指距和中点
    this.#freezePinch(d0, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  }

  /**
   * 取捏合基准（正常手势只取一次；换指、或中途被重绘/resize 落地后再动则重取）
   *
   * 这里量一次 DOM：视口尺寸、wrap 屏幕矩形、有符号滚动位置。之后每帧只做算术。
   * 视口还没量出来（隐藏状态下收到手势）时返回 null，那一帧直接跳过。
   */
  #freezePinch(d0: number, midClientX: number, midClientY: number): PinchFreeze | null {
    const vp = this.#viewport();
    if (vp.width <= 0 || vp.height <= 0) return null;
    const rect = this.wrap.getBoundingClientRect();
    const scroll = this.#idealScroll();
    const focus = screenToContent(
      midClientX,
      midClientY,
      rect,
      scroll,
      this.#space,
      this.#zoom,
      this.#pinchShift,
    );
    this.#pinchFreeze = {
      left: scroll.left,
      top: scroll.top,
      offsetX: this.#space.offsetX,
      offsetY: this.#space.offsetY,
      rectLeft: rect.left,
      rectTop: rect.top,
      focusX: focus.x,
      focusY: focus.y,
      d0: Math.max(1, d0),
      z0: this.#zoom,
    };
    // 起点位移恒为 0：手指底下就是它对应的内容点，按下这一刻画面不该动
    this.#pinchShift = { x: 0, y: 0 };
    // 起点相位也归零（上一笔平移可能留下过位移），网格按当前滚动摆回原位
    this.#placeGrid();
    this.#zoomPercent = Math.round(this.#zoom * 100);
    return this.#pinchFreeze;
  }

  /**
   * 认定的这对指头变了（三指抬起一根，或捏合中又落下第三根）就重取基准
   *
   * 换指不重取的话，下一帧会用「新两指的指距 : 旧两指的 d0」算倍率，比例可能差好几十倍，
   * 画面瞬间被推出屏幕。重取之前先把已渲染的位移折进真实滚动，新旧基准在屏幕上看到的
   * 位置一致，所以重取这一步本身不产生跳动（和手忙脚乱时按下去那一刻一样）。
   */
  #rebasePinchIfPairChanged(a: Touch, b: Touch): boolean {
    const ids = this.#pinchIds;
    if (ids && ids[0] === a.identifier && ids[1] === b.identifier) return false;
    // 压在帧里的最后一步先补上，再把手势位移折回真实滚动：折完 DOM 才是自洽的
    this.#flushPinch();
    this.#settleZoom();
    this.#pinchIds = [a.identifier, b.identifier];
    const midX = (a.clientX + b.clientX) / 2;
    const midY = (a.clientY + b.clientY) / 2;
    const d = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    this.#smoothZoom = true;
    this.#beginZoomGesture();
    this.#freezePinch(d, midX, midY);
    // 这一组指距就是新基准的起点：下一帧算出的 z 不变，位移也是 0
    this.#pinchSample = { d, x: midX, y: midY };
    return true;
  }

  /**
   * 捏合最新一组指距 / 中点落地一次
   *
   * ★ 这一帧只写三行 transform（合成器动画）：不量 DOM、不写 margin、不写滚动位置、
   *   不改画布尺寸。焦点跟手由 #pinchShift 表达，收手时一次性折进真实滚动。
   *   旧实现经 #zoomAt 每帧写「负 margin + scrollLeft」，再在下一帧把 scrollLeft 读回来，
   *   一帧两次强制同步布局 —— 快速捏合时这就是卡顿的主因。
   */
  #applyPinchSample(): void {
    const s = this.#pinchSample;
    if (!s || !this.#pinch) return;
    // 手势中途被落过地（重绘/resize/滚轮进来时先折了位移）：重新进入手势态并重取基准
    let f = this.#pinchFreeze;
    if (!f) {
      this.#beginZoomGesture();
      f = this.#freezePinch(s.d, s.x, s.y);
      if (!f) return;
    }
    const z = clampZoom((f.z0 * s.d) / f.d0);
    // 不能因为「z 没变」就早退：两指平行拖动时指距不变、只有中点在动，
    // 跟手全靠下面的 #pinchShift（旧实现是靠每帧写滚动才跟上的）。
    this.#smoothZoom = true;
    this.#zoom = z;
    this.#pinchShift = pinchShift(f, f.focusX, f.focusY, s.x - f.rectLeft, s.y - f.rectTop, z);
    this.#applyZoomTransform();
    // 网格只跟着位移走（周期沿用上一档，手势里不重铺），收手落定时一次补齐
    this.#placeGrid();
    // 百分比标签每帧都写就是每帧一次样式重算：整数百分比没变就别去动它
    const pct = Math.round(z * 100);
    if (pct !== this.#zoomPercent) {
      this.#zoomPercent = pct;
      this.#callbacks.onZoomChange?.(z);
    }
    // 手势里不排 160ms 落地：一次完整落地要改画布尺寸、重设网格、写滚动，在捏合中途
    // 就是几十毫秒的尖峰，而手指停住并不等于收手。收手在 touchend/touchcancel，
    // 中途进来的 render()/resize()/滚轮都会先 #foldPinchShift()，不会漏账。
  }

  /** 收手前把压在帧里的最后一步缩放补上，别丢最后一小段 */
  #flushPinch(): void {
    if (this.#pinchFrame === null) return;
    cancelAnimationFrame(this.#pinchFrame);
    this.#pinchFrame = null;
    this.#applyPinchSample();
  }

  #onTouchMove(e: TouchEvent): void {
    if (this.#pinch) {
      if (e.touches.length < 2) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      const a = e.touches.item(0);
      const b = e.touches.item(1);
      if (!a || !b) return;
      // 换了指头就是新的一对：先重取基准，这一帧不按旧指距算
      if (this.#rebasePinchIfPairChanged(a, b)) return;
      this.#pinchSample = {
        d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
        x: (a.clientX + b.clientX) / 2,
        y: (a.clientY + b.clientY) / 2,
      };
      // 和单指手势同一套合帧：高刷屏的 touchmove 比屏幕帧还密
      if (this.#pinchFrame === null) {
        this.#pinchFrame = requestAnimationFrame(() => {
          this.#pinchFrame = null;
          this.#applyPinchSample();
        });
      }
      return;
    }

    const st = this.#touch;
    if (!st || e.touches.length !== 1) return;
    const t = e.touches.item(0);
    if (!t) return;
    e.preventDefault();
    st.clientX = t.clientX;
    st.clientY = t.clientY;

    // 长按已经用掉这次触摸：之后怎么滑都不算拖卡（旧版踩过的坑）。
    // 关系线例外：长按圆点只是把这一笔切成虚线，还要继续拖到目标卡。
    if (st.longPressed && st.kind !== "link") return;

    if (!st.moved && Math.hypot(t.clientX - st.startX, t.clientY - st.startY) > TOUCH_SLOP) {
      st.moved = true;
      if (st.timer) {
        clearTimeout(st.timer);
        st.timer = null;
      }
    }
    if (!st.moved) return;

    // 三种手势都走同一处合帧：touchmove 可能比屏幕帧还密，逐条改 DOM 只会白算
    if (st.kind === "blank") {
      if (!this.#pan) return;
      this.#schedulePointer(t.clientX, t.clientY);
      return;
    }
    if (st.kind === "link") {
      if (this.#linkDrag) this.#schedulePointer(t.clientX, t.clientY);
      return;
    }
    if (st.kind === "drag") this.#schedulePointer(t.clientX, t.clientY);
  }

  #onTouchEnd(e: TouchEvent): void {
    if (this.#pinch) {
      e.preventDefault();
      if (e.touches.length >= 2) {
        // 三指抬起一根还剩两指：认得出是哪两根就继续捏，换了指对就重取基准
        const a = e.touches.item(0);
        const b = e.touches.item(1);
        if (a && b) this.#rebasePinchIfPairChanged(a, b);
        return;
      }
      // 不足两指就是收手：最后一帧可能还压在 rAF 里，先补上，再立即落地（不等 160ms）
      this.#flushPinch();
      this.#pinch = false;
      this.#settleZoom();
      // 三指里松开一根时可能还留着一根：那根不是新手势，别让它接着拖卡/平移
      this.#touch = null;
      return;
    }

    const st = this.#touch;
    if (!st) return;
    e.preventDefault();
    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = null;
    }
    const t = e.changedTouches.item(0);
    if (!t) {
      this.#cancelTouch();
      return;
    }
    this.#touch = null;

    // 真正移动过的这一笔不是轻点：作废上一次轻点，避免「小拖 + 快点」被判成双击
    if (st.moved) this.#lastTap = null;

    if (st.kind === "link") {
      // 松手点可能就是最后一帧还没画到的地方，先补上再按落点收尾
      this.#flushPointer(t.clientX, t.clientY);
      this.#finishLinkDrag(t.clientX, t.clientY);
      return;
    }
    if (st.kind === "link-hit") return;
    if (st.kind === "blank") {
      this.#flushPointer(t.clientX, t.clientY);
      this.#endPan();
      if (!st.moved && !st.longPressed) this.#handleTouchTap(t.clientX, t.clientY, "blank", null);
      return;
    }

    // 拖卡收尾：把还压在帧里的最后一步先画掉
    this.#flushPointer(t.clientX, t.clientY);
    const drag = this.#drag;
    this.#drag = null;
    if (st.longPressed || !drag) return;

    if (!drag.moved) {
      const el = this.#nodeEls.get(drag.id);
      // 露一级目录：目录提示卡本身是露着的，点它 = 展开/收起它的直接要点
      if (el?.classList.contains("outline-prompt")) {
        this.#callbacks.onReviewOutlineClick?.(drag.id);
        return;
      }
      if (this.#shouldRevealOnClick(drag.id, el, this.#isAxis(drag.id))) {
        this.#callbacks.onRevealNode?.(drag.id);
        return;
      }
      if (el?.classList.contains("masked")) return;
      this.#handleTouchTap(t.clientX, t.clientY, "node", drag.id);
      return;
    }

    const pos = this.#nodePosFromDom(drag.id);
    if (!pos) return;
    this.#callbacks.onNodeMoved?.(drag.id, pos.x, pos.y);
  }

  /** 手指没有 dblclick，自己数：320ms 内同位置再点一下 = 双击 */
  #handleTouchTap(x: number, y: number, kind: "node" | "blank", id: string | null): void {
    const now = performance.now();
    const prev = this.#lastTap;
    const double =
      prev !== null &&
      now - prev.t <= DOUBLE_TAP_MS &&
      prev.kind === kind &&
      prev.id === id &&
      Math.hypot(x - prev.x, y - prev.y) <= DOUBLE_TAP_DIST;

    if (!double) {
      this.#lastTap = { t: now, x, y, kind, id };
      return;
    }
    this.#lastTap = null;

    if (kind === "node" && id) {
      if (this.#reviewMode) return;
      this.#callbacks.onEditNode?.(id);
      return;
    }
    if (this.#reviewMode) return;

    const p = this.#screenToContent(x, y);
    this.#callbacks.onCreateNode?.(p.x - 40, p.y - 15);
  }

  #cancelTouch(): void {
    const st = this.#touch;
    if (st?.timer) clearTimeout(st.timer);
    // 取消前先把压在帧里的最后一步画掉：下面落库读的就是 DOM 位置
    if (st?.kind === "drag") this.#flushPointer(st.clientX, st.clientY);
    this.#touch = null;
    this.#flushPinch();
    this.#pinch = false;
    if (this.#zooming) this.#settleZoom();
    // 被系统取消的这一笔不是轻点
    this.#lastTap = null;
    this.#endPan();
    this.#cancelLinkDrag();

    const drag = this.#drag;
    this.#drag = null;
    if (!drag?.moved) return;
    const pos = this.#nodePosFromDom(drag.id);
    if (!pos) return;
    this.#callbacks.onNodeMoved?.(drag.id, pos.x, pos.y);
  }

  #bindEvents(): void {
    // 右键节点 = 弹出菜单
    this.#listeners.listen(this.nodeLayer, "contextmenu", (e) => {
      const target = e.target as HTMLElement;
      const nodeEl = target.closest(".mm-node") as HTMLElement | null;
      if (!nodeEl) return;
      e.preventDefault();
      if (nodeEl.classList.contains("ghost")) return;
      const id = nodeEl.dataset.id!;
      // 右键时也选中，避免菜单操作作用在别的节点上
      this.#selectNode(id);
      this.#callbacks.onNodeContextMenu?.(id, e.clientX, e.clientY);
    });

    // 右键连线 = 标签 / 删除
    this.#listeners.listen(this.linkLayer, "contextmenu", (e) => {
      if (this.#reviewMode) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      const hit = target.closest(".mm-link-hit");
      if (!(hit instanceof SVGPathElement)) return;
      e.preventDefault();
      const from = hit.dataset.from;
      const to = hit.dataset.to;
      if (from && to) this.#callbacks.onLinkContextMenu?.(from, to, e.clientX, e.clientY);
    });

    // 双击空白 = 新建节点；双击卡片 = 原地编辑
    // ★ 必须挂在 canvas 上：nodeLayer 是 pointer-events:none，空白处根本收不到事件。
    this.#listeners.listen(this.canvas, "dblclick", (e) => {
      if (this.#reviewMode) return;
      const target = e.target as HTMLElement;
      if (
        target.closest(
          ".mm-node-editor, .mm-node-detail-toggle, .mm-fold-btn, .mm-link-handle, .mm-node-submap",
        )
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey) return; // Ctrl 连点不是双击编辑
      if (target.closest(".mm-link-hit")) return; // 双击连线不该顺手建卡

      const nodeEl = target.closest(".mm-node") as HTMLElement | null;
      if (nodeEl) {
        if (
          nodeEl.classList.contains("ghost") ||
          nodeEl.classList.contains("editing") ||
          nodeEl.classList.contains("masked")
        ) {
          return;
        }
        this.#selectNode(nodeEl.dataset.id!);
        this.#callbacks.onEditNode?.(nodeEl.dataset.id!);
        return;
      }
      const p = this.#screenToContent(e.clientX, e.clientY);
      this.#callbacks.onCreateNode?.(p.x - 40, p.y - 15);
    });

    // 空白处按住拖动 = 平移画布（与旧版一致）
    this.#listeners.listen(this.canvas, "mousedown", (e) => {
      if (e.button !== 0) return;
      const target = e.target as Element;
      if (target.closest(".mm-node, .mm-link-hit")) return;

      if (this.#edit) this.#finishEdit("done");
      e.preventDefault();
      this.#pan = { startX: e.clientX, startY: e.clientY };
      this.canvas.classList.add("panning");
    });

    // 鼠标按下 = 开始拖卡（只认左键：右键要留给菜单，中键留给平移）
    this.#listeners.listen(this.nodeLayer, "mousedown", (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest(".mm-node-editor")) return; // 编辑框里自己处理光标
      // 编辑操作行 / 折叠 / 答案按钮自己处理
      if (target.closest(".mm-node-edit-actions, .mm-fold-btn, .mm-node-detail-toggle")) return;

      let nodeEl = target.closest(".mm-node") as HTMLElement | null;
      if (!nodeEl || nodeEl.classList.contains("ghost")) return;

      const id = nodeEl.dataset.id;
      if (!id) return;

      // 点在正在编辑的卡片留白上：保持编辑，不开始拖动
      if (nodeEl.classList.contains("editing")) {
        nodeEl.querySelector<HTMLTextAreaElement>(".mm-node-editor")?.focus({ preventScroll: true });
        return;
      }

      // 点到别的卡片：先提交当前编辑；mousedown 的 preventDefault 会吃掉 blur
      if (this.#edit) {
        this.#finishEdit("done");
        const fresh = this.#nodeEls.get(id);
        if (!fresh) return;
        nodeEl = fresh;
      }

      // 圆点：拖出父子线；按住 Ctrl / ⌘ 拖 = 关系线
      if (target.closest(".mm-link-handle")) {
        e.preventDefault();
        e.stopPropagation();
        this.#startLinkDrag(id, e.clientX, e.clientY, e.ctrlKey || e.metaKey);
        return;
      }

      // Ctrl / ⌘ + 点击：批量挂子卡（第一下是父卡，松开 Ctrl 提交）
      if (!this.#reviewMode && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.#toggleChainNode(id);
        return;
      }

      const node = this.#nodeById.get(id);
      if (!node) return;

      this.#drag = {
        id,
        startX: e.clientX,
        startY: e.clientY,
        origX: node.x,
        origY: node.y,
        moved: false,
      };

      // 选中
      this.#selectNode(id);

      // 复习模式：被遮的卡片，长按 520ms = 揭示整支
      if (nodeEl.classList.contains("masked") && this.#selectedId === id) {
        this.#longPressed = false;
        if (this.#longPressTimer) clearTimeout(this.#longPressTimer);
        this.#longPressTimer = setTimeout(() => {
          this.#longPressed = true;
          this.#longPressTimer = null;
          this.#callbacks.onRevealBranch?.(id);
        }, TOUCH_LONG_PRESS);
      }

      e.preventDefault();
    });

    this.#listeners.listen(window, "mousemove", (e) => {
      this.#schedulePointer(e.clientX, e.clientY);
    });

    this.#listeners.listen(window, "mouseup", (e) => {
      // 把还压在帧里的最后一步先画掉，再按最终位置收尾
      this.#flushPointer(e.clientX, e.clientY);

      // 清掉长按计时器（没触发长按就是普通的点击/拖动）
      if (this.#longPressTimer) {
        clearTimeout(this.#longPressTimer);
        this.#longPressTimer = null;
      }

      if (this.#pan) {
        this.#endPan();
        return;
      }

      if (this.#linkDrag) {
        this.#finishLinkDrag(e.clientX, e.clientY);
        this.#longPressed = false;
        return;
      }

      if (!this.#drag) {
        this.#longPressed = false;
        return;
      }
      const { id, moved } = this.#drag;
      this.#drag = null;

      if (!moved) {
        const el = this.#nodeEls.get(id);

        // ①' 露一级目录：露着的目录提示卡单击即展开/收起直接要点（不需要先选中再点）
        if (el?.classList.contains("outline-prompt")) {
          if (!this.#longPressed) this.#callbacks.onReviewOutlineClick?.(id);
          this.#longPressed = false;
          return;
        }

        // ① 遮字态下点击：首击只选中，再击揭示这一张（长按已经处理过整支，不再重复）
        if (el?.classList.contains("masked")) {
          if (!this.#longPressed && this.#shouldRevealOnClick(id, el, this.#isAxis(id))) {
            this.#callbacks.onRevealNode?.(id);
          }
          this.#longPressed = false;
          return;
        }

        // ② 已揭示的卡片：再点一次不做跳转（两个模块彼此独立）
        this.#longPressed = false;
      }

      if (!moved) return;

      const pos = this.#nodePosFromDom(id);
      if (!pos) return;
      this.#callbacks.onNodeMoved?.(id, pos.x, pos.y);
      // 不在这里 render：DOM 和连线在拖动中已经更新，数据落库后的重绘会锚定视口，不会跳。
    });

    // Esc 取消拖线 / 批量连线（拦住主程序的「取消选中」，两者不要同时发生）
    this.#listeners.listen(window, "keydown", (e) => {
      if (e.key !== "Escape") return;
      if (this.#linkDrag) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.#cancelLinkDrag();
        return;
      }
      if (this.#chainSource) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.#cancelChain();
      }
    });

    // 松开 Ctrl / ⌘ = 提交批量挂子卡（一次撤销）
    this.#listeners.listen(window, "keyup", (e) => {
      if ((e.key === "Control" || e.key === "Meta") && this.#chainSource) {
        // 没有目标不提交；从别的窗口切回来附带的 keyup 也不算松手
        if (this.#chainTargets.size > 0 && document.hasFocus()) this.#commitChain();
        else this.#cancelChain();
      }
    });

    // 焦点离开窗口 = 这一笔手势作废：浏览器不会再送 mouseup，粘着不放会留下悬空的卡
    this.#listeners.listen(window, "blur", () => {
      this.#endPan();
      this.#cancelLinkDrag();
      this.#cancelNodeDrag();
      // 批量挂子卡同样算「这一笔」：切窗不等于松开 Ctrl，不替用户提交
      this.#cancelChain();
    });

    // 真实滚动位置被外力改掉时同步镜像（#applyScroll 已不再读 DOM 比较，见 #scrollLeft 注释）：
    // 用户直接拖滚动条、触摸原生滚动、浏览器把越界写入夹到边界都会走到这里。
    // 只读两个值写回镜像，不回写 DOM、不触发重绘，所以用 passive。
    this.#listeners.listen(
      this.wrap,
      "scroll",
      () => {
        this.#syncScrollFromDom();
      },
      { passive: true },
    );

    // 滚轮 = 围绕光标缩放（与旧版一致，不需要按 Ctrl）
    this.#listeners.listen(
      this.wrap,
      "wheel",
      (e) => {
        if (e.deltaY === 0) return;
        // 浮层开着时不滚轮缩放画布，别把 preventDefault 拦在别人的滚动上
        if (this.#overlayOpen()) return;
        e.preventDefault();
        this.#scheduleZoom(e.deltaY < 0 ? 1.1 : 0.9, e.clientX, e.clientY);
      },
      { passive: false },
    );
  }

  /** 把滚轮倍数累加成目标缩放，一帧应用一次 */
  #scheduleZoom(factor: number, clientX: number, clientY: number): void {
    this.#wheelZoom = clampZoom((this.#wheelZoom ?? this.#zoom) * factor);
    this.#wheelAnchor = { x: clientX, y: clientY };
    if (this.#wheelFrame !== null) return;

    this.#wheelFrame = requestAnimationFrame(() => {
      this.#wheelFrame = null;
      const z = this.#wheelZoom;
      const anchor = this.#wheelAnchor;
      this.#wheelZoom = null;
      this.#wheelAnchor = null;
      if (z !== null) this.#zoomAt(z, anchor?.x, anchor?.y);
    });
  }

  /** 滑块 / 适应窗口这类直接指定缩放的入口，要作废压在帧里的滚轮目标 */
  #cancelWheelZoom(): void {
    this.#wheelZoom = null;
    this.#wheelAnchor = null;
    if (this.#wheelFrame !== null) {
      cancelAnimationFrame(this.#wheelFrame);
      this.#wheelFrame = null;
    }
  }

  /** 拖动节点时只重画与它相连的线（其余线的 d 一个字节都不用改） */
  #redrawLinksOf(id: string): void {
    for (const entry of this.#linksByNode.get(id) ?? []) this.#writeLink(entry);
  }

  /**
   * 补「卡片尺寸变了但没人触发 render」的盲区：字号档只改 --fs-k，
   * 卡片被 CSS 重排，连线还按旧 box 画，端点就漂出卡外（实测悬空断线）。
   * 只改 w/h：卡片左上角锚定，尺寸变了 x/y 不动；拖卡与缩放都不会走到这里
   * （一个只挪位置、一个走 transform，border-box 尺寸不变）。
   */
  #onCardResize(entries: ResizeObserverEntry[]): void {
    for (const en of entries) {
      const el = en.target as HTMLElement;
      const id = el.dataset.id;
      if (!id || this.#nodeEls.get(id) !== el) continue;
      const box = this.#nodeBoxes.get(id);
      if (!box) continue;
      const bb = en.borderBoxSize?.[0];
      const w = Math.round(bb ? bb.inlineSize : el.offsetWidth);
      const h = Math.round(bb ? bb.blockSize : el.offsetHeight);
      // 切到笔记页签时整层 display:none，RO 会上报 0×0：跳过，别把缓存写死。
      // 切回来时 RO 再报真实尺寸；若期间字号也改过，真实尺寸与缓存对得上号才会动。
      if (w < 2 || h < 2) continue;
      if (Math.abs(w - box.w) <= 1 && Math.abs(h - box.h) <= 1) continue;
      box.w = w;
      box.h = h;
      this.#knownSizes.set(id, { w, h });
      this.#redrawLinksOf(id);
    }
  }

  #writeLink(entry: LinkEls): void {
    const a = this.#nodeBoxes.get(entry.from);
    const b = this.#nodeBoxes.get(entry.to);
    // ★ 缺一端就画空 d（见 linkPathDOrEmpty）：不能沿用上一帧的 d，
    //   那条线会挂在已经不存在的卡片旁边，闪一帧才消失。
    const d = linkPathDOrEmpty(a, b);
    if (d !== entry.d) {
      entry.d = d;
      entry.path.setAttribute("d", d);
      entry.hit.setAttribute("d", d);
    }

    if (!a || !b) {
      // 线没了，标签也跟着藏：线空着、标签还挂在老地方，就是一块飘着的字
      if (entry.label) entry.label.style.display = "none";
      return;
    }
    if (entry.label) {
      entry.label.style.display = "";
      this.#placeLinkLabel(entry.label, a, b);
    }
  }

  /** 标签摆在线上方：首绘与拖卡重画共用同一套坐标，别让两条路径各算各的 */
  #placeLinkLabel(label: SVGTextElement, a: NodeBox, b: NodeBox): void {
    const placement = labelPlacement(a, b, 16);
    label.setAttribute("x", String(placement.x));
    label.setAttribute("y", String(placement.y));
    label.setAttribute(
      "transform",
      `rotate(${placement.angle.toFixed(2)} ${placement.x} ${placement.y})`,
    );
  }

  /**
   * 合帧落地
   *
   * mousemove 只记录最后一个坐标，画面一帧更新一次：
   * 卡片和相连的线必定在同一次提交里画出来，不存在谁比谁慢一帧。
   */
  #schedulePointer(x: number, y: number): void {
    // 没有手势在跑时不用合帧：鼠标只是划过页面，排一帧也只是立刻返回
    if (!this.#pan && !this.#linkDrag && !this.#drag) return;
    this.#pointer = { x, y };
    if (this.#pointerFrame !== null) return;
    this.#pointerFrame = requestAnimationFrame(() => {
      this.#pointerFrame = null;
      const p = this.#pointer;
      if (p) this.#handlePointer(p.x, p.y);
    });
  }

  /** 松手前把还压在帧里的那一步立刻画掉，否则最后一小段位移会丢 */
  #flushPointer(x: number, y: number): void {
    if (this.#pointerFrame === null) return;
    cancelAnimationFrame(this.#pointerFrame);
    this.#pointerFrame = null;
    this.#handlePointer(x, y);
  }

  #handlePointer(clientX: number, clientY: number): void {
    if (this.#pan) {
      // 单指平移只动三层的 transform：不写 margin、不写 scrollLeft、不读 DOM。
      // 旧实现每帧写「负 margin + scrollLeft」，canvas 子树重排 + 合成器重算滚动范围，
      // 卡片一多就持续掉帧；现在一帧只写三行 style，和捏合同一条路。
      const base = this.#pan;
      const dx = clientX - base.startX;
      const dy = clientY - base.startY;
      // 屏幕位置 = −left + (内容 + offset) * z + shift：手势里 left / z / offset 都不动，
      // 要让内容整体跟手走 (dx, dy)，shift 就是手指位移本身。
      // ★ 位移里不能再掺当前滚动量：−left 那一项仍在 transform 外面生效，加两遍按下第一帧就整屏跳。
      this.#pinchShift = panShift(dx, dy);
      this.#applyZoomTransform();
      this.#placeGrid();
      return;
    }
    if (this.#linkDrag) {
      this.#updateLinkDrag(clientX, clientY);
      return;
    }
    if (!this.#drag) return;
    const sx = clientX - this.#drag.startX;
    const sy = clientY - this.#drag.startY;

    // 死区按屏幕像素判，缩放再小也不会手抖一下就把卡带跑
    if (!this.#drag.moved && Math.abs(sx) + Math.abs(sy) < DRAG_SLOP) return;

    // 一旦真的开始拖动，取消长按判定（拖动 ≠ 长按）
    if (this.#longPressTimer) {
      clearTimeout(this.#longPressTimer);
      this.#longPressTimer = null;
    }

    this.#drag.moved = true;

    const el = this.#nodeEls.get(this.#drag.id);
    if (!el) return;
    // 坐标可以为负：画布是无限的，撞不到任何边界
    const nx = Math.round(this.#drag.origX + sx / this.#zoom);
    const ny = Math.round(this.#drag.origY + sy / this.#zoom);
    const lx = nx - this.#layerOrigin.x;
    const ly = ny - this.#layerOrigin.y;
    if (el.style.left === `${lx}px` && el.style.top === `${ly}px`) return;
    el.style.left = `${lx}px`;
    el.style.top = `${ly}px`;

    const box = this.#nodeBoxes.get(this.#drag.id);
    if (box) {
      box.x = nx;
      box.y = ny;
    }
    this.#redrawLinksOf(this.#drag.id);
  }
}
