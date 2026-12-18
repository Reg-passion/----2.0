/**
 * 缩放与视图模型
 *
 * 移植自原版脑图台.html 的 applyZoom / placeView / measureContent。
 *
 * ★ 核心思想（原版注释里写得很好，这里保留）：
 *   让「内容中心 ＝ 画布中心」，缩放只把空间向四周对称扩，图永远居中、绝不露边界。
 *
 *   做法：量内容包围盒中心 (CCX, CCY) → 画布尺寸 CW/CH 三取其大：
 *     ① 默认空间 2600×1800
 *     ② 视口 ÷ 缩放（低倍缩放网格也铺满窗口，不露白底）
 *     ③ 内容尺寸 ＋ 四周各留呼吸缝（保证内容装得下且能居中）
 *   再算内容层原点偏移 OX = CW/2 − CCX、OY = CH/2 − CCY，
 *   把 node/link/label 三层整体平移 OX/OY，于是内容中心正好落在 CW/2、CH/2。
 *
 *   居中滚动 = CW/2·z − vw/2，因 CW ≥ vw/z 恒 ≥ 0，故永不触发负 margin。
 *
 * ★ 原版踩过的坑：
 *   老版本只留 80px 呼吸缝，缩放到极限时贴顶 / 贴左；负 margin 把画布右推、露出左上边界。
 *   2.0 用与原版相同的 280px 呼吸缝 + 三取其大的算法。
 */

/** 默认画布空间尺寸 */
export const DEFAULT_SPACE_W = 2600;
export const DEFAULT_SPACE_H = 1800;

/** 内容四周的呼吸缝（原版是 280） */
export const CONTENT_PADDING = 280;

/** 缩放范围 */
export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 1.5;

/** 内容包围盒 */
export interface ContentBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 视口尺寸 */
export interface Viewport {
  width: number;
  height: number;
}

/** 计算后的画布空间 */
export interface CanvasSpace {
  /** 画布逻辑尺寸 */
  width: number;
  height: number;
  /** 内容层原点偏移（把内容中心对齐到画布中心） */
  offsetX: number;
  offsetY: number;
  /** 内容中心 */
  centerX: number;
  centerY: number;
}

export function clampZoom(z: number): number {
  // ★ 注意顺序：先处理 NaN，再夹边界。
  //   Infinity 不是 NaN，应该夹到 ZOOM_MAX 而不是退回 1。
  if (Number.isNaN(z)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
}

/**
 * 计算画布空间
 *
 * @param box      内容包围盒（空画布时传 null）
 * @param viewport 视口尺寸
 * @param zoom     当前缩放
 * @param prevSpace 上一次的空间（空画布时用它算中心，保证双击建卡落在鼠标底下）
 */
export function computeSpace(
  box: ContentBox | null,
  viewport: Viewport,
  zoom: number,
  prevSpace?: CanvasSpace,
): CanvasSpace {
  const z = clampZoom(zoom);
  const vw = viewport.width > 0 ? viewport.width : 0;
  const vh = viewport.height > 0 ? viewport.height : 0;

  let cw: number;
  let ch: number;
  let ccx: number;
  let ccy: number;

  if (
    box &&
    Number.isFinite(box.minX) &&
    Number.isFinite(box.minY) &&
    Number.isFinite(box.maxX) &&
    Number.isFinite(box.maxY)
  ) {
    cw = box.maxX - box.minX;
    ch = box.maxY - box.minY;
    ccx = (box.minX + box.maxX) / 2;
    ccy = (box.minY + box.maxY) / 2;
  } else {
    // ★ 空画布：包围盒取「空间正中的一个点」（零尺寸）
    //   不能取全 0，否则内容中心被钉到左上角，双击建卡会落在负坐标区、新卡被甩到最左边。
    //   也不能取整个空间当包围盒，否则每次 applyZoom 都会让 CW 涨 280，空间无限膨胀。
    cw = 0;
    ch = 0;
    const pw = prevSpace?.width ?? DEFAULT_SPACE_W;
    const ph = prevSpace?.height ?? DEFAULT_SPACE_H;
    ccx = pw / 2;
    ccy = ph / 2;
  }

  const width = Math.max(
    DEFAULT_SPACE_W,
    vw > 0 ? Math.ceil(vw / z) : DEFAULT_SPACE_W,
    // ★ 四周各留 CONTENT_PADDING（不是各留一半）：
    //   SVG 图层（连线 / 文字层）的包络是「内容 ＋ 两侧各一个 CONTENT_PADDING」
    //   （见 CanvasView #applySpace 的 originX/envW）。画布空间要是比它窄，
    //   多出来的那一圈会被 .mm-canvas 的 overflow 裁掉 —— 大图右侧 / 底部的
    //   连线与文字就这样被切掉一截。这里给同样的宽度，两层包络才对得上。
    Math.ceil(cw + CONTENT_PADDING * 2),
  );
  const height = Math.max(
    DEFAULT_SPACE_H,
    vh > 0 ? Math.ceil(vh / z) : DEFAULT_SPACE_H,
    Math.ceil(ch + CONTENT_PADDING * 2),
  );

  return {
    width,
    height,
    offsetX: width / 2 - ccx,
    offsetY: height / 2 - ccy,
    centerX: ccx,
    centerY: ccy,
  };
}

/**
 * 计算「让某个内容点居中」需要的滚动位置
 *
 * 屏幕位置 = 画布左边距 − scrollLeft + (内容坐标 + offsetX) * zoom
 * 令其等于 视口中心 → scrollLeft = (contentX + offsetX) * zoom − vw / 2
 *
 * 返回值可能为负（内容比视口小时），调用方用负 margin 补偿。
 */
export function scrollToCenter(
  contentX: number,
  contentY: number,
  space: CanvasSpace,
  viewport: Viewport,
  zoom: number,
): { left: number; top: number } {
  const z = clampZoom(zoom);
  const left = (contentX + space.offsetX) * z - viewport.width / 2;
  const top = (contentY + space.offsetY) * z - viewport.height / 2;
  return { left, top };
}

/**
 * 把某个内容点固定在视口内的锚点位置
 *
 * 屏幕位置 = (内容坐标 + offset) * zoom − 理想滚动
 * 令其等于 anchor → 理想滚动 = (内容坐标 + offset) * zoom − anchor
 */
export function scrollToAnchor(
  contentX: number,
  contentY: number,
  space: CanvasSpace,
  zoom: number,
  anchorX: number,
  anchorY: number,
): { left: number; top: number } {
  const z = clampZoom(zoom);
  return {
    left: (contentX + space.offsetX) * z - anchorX,
    top: (contentY + space.offsetY) * z - anchorY,
  };
}

/**
 * 屏幕坐标 → 内容坐标
 *
 * 原版 canvasPoint(e)：{ x: (clientX − rect.left) / z − pcOX }
 *
 * ★ 注意：这里的 space 必须是**当前缩放级别对应的空间**（也就是刚算出来的那个），
 *   不能拿不同缩放级别的 space 混用 —— offsetX 依赖 width，而 width 依赖 zoom。
 *   混用会让「同样的屏幕位置」在不同缩放下映射到不同内容点，拖卡时出现偏移。
 */
export function screenToContent(
  clientX: number,
  clientY: number,
  wrapRect: { left: number; top: number },
  scroll: { left: number; top: number },
  space: CanvasSpace,
  zoom: number,
  /**
   * 捏合手势期间临时叠加在内容层上的屏幕位移（见 pinchShift）
   *
   * 它不在滚动位置里，所以换算时必须先减掉，否则手势中途读数会偏。
   */
  shift?: { x: number; y: number },
): { x: number; y: number } {
  const z = clampZoom(zoom);
  const dx = shift ? shift.x : 0;
  const dy = shift ? shift.y : 0;
  return {
    x: (clientX - wrapRect.left + scroll.left - dx) / z - space.offsetX,
    y: (clientY - wrapRect.top + scroll.top - dy) / z - space.offsetY,
  };
}

/**
 * 捏合手势冻结的基准
 *
 * 手势期间滚动位置和画布尺寸都不动，所以这些量按下两指时取一次就够。
 */
export interface PinchBase {
  /** 有符号滚动位置（负值部分由画布负 margin 补偿） */
  left: number;
  top: number;
  /** 当时的空间偏移（手势里 space 冻结，不会变） */
  offsetX: number;
  offsetY: number;
}

/**
 * 捏合期间「焦点跟手」需要的屏幕位移
 *
 * ★ 手势里不写滚动位置：每帧写一次 canvas 的负 margin，整棵 canvas 子树就要重排，
 *   下一帧再读 scrollLeft 又把重排拉平 —— 快速捏合时一帧两次强制同步布局。
 *   改成把补偿折进内容层 transform 最外层的 translate，只走合成器。
 *
 * 屏幕位置 = −left + (内容坐标 + offset) * zoom + shift
 * 让起点处的内容点 (focusX, focusY) 停在手指中点 (midX, midY) 底下：
 *
 *   shift = mid + left − (focus + offset) * zoom
 *
 * 手势起始（zoom = z0、mid 还是起点）代入即得 shift = 0，按下那一刻画面不动。
 */
export function pinchShift(
  base: PinchBase,
  focusX: number,
  focusY: number,
  midX: number,
  midY: number,
  zoom: number,
): { x: number; y: number } {
  const z = clampZoom(zoom);
  return {
    x: midX + base.left - (focusX + base.offsetX) * z,
    y: midY + base.top - (focusY + base.offsetY) * z,
  };
}

/**
 * 单指平移期间需要的屏幕位移（缩放不变，直接让整层跟手走）
 *
 * 与 pinchShift 同一套账：位移挂在内容层 transform 最外层，
 * 收手时由调用方把它折回真实滚动位置（#foldPinchShift）。
 *
 * ★ 旧实现每帧写 canvas 的负 margin 再写 scrollLeft，合成器每帧都要重算
 *   滚动范围、重排整棵 canvas 子树；这里一帧只写三行 transform。
 *
 * 屏幕位置 = −left + (内容 + offset) * z + shift，手势里 left、z、offset 都不动，
 * 要让内容整体跟手走 (dx, dy)，shift 就是手指位移本身。
 * ★ 位移里不能掺入当前滚动量：−left 那一项仍在 transform 外面生效，
 *   再加一次 left 会让按下第一帧整屏跳一个滚动量。
 *
 * @param dx 手指相对按下点的水平位移（屏幕像素，右为正）
 */
export function panShift(dx: number, dy: number): { x: number; y: number } {
  return { x: dx, y: dy };
}

/**
 * 计算内容包围盒
 *
 * @param boxes 所有可见节点的矩形框（x/y 是左上角，w/h 是尺寸）
 */
export function computeContentBox(
  boxes: Array<{ x: number; y: number; w: number; h: number }>,
): ContentBox | null {
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}
