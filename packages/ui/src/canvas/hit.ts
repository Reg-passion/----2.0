/**
 * 拖线时的落点判定（纯计算，不碰 DOM）
 *
 * ★ 为什么不再每帧 document.elementsFromPoint：
 *   它要在整篇文档上做一次命中测试，还要把命中点上的所有元素连同祖先链收成一个数组。
 *   拖线时每帧调一次，就等于每帧强制一次样式/布局结算（上一帧刚写完临时线的 d，
 *   浏览器被迫重排整张 SVG），卡片一多拖线就发涩。
 *
 * 这里的做法：拖线开始时把每张卡在屏幕上的矩形和圆角量一次，之后每帧只做算术；
 *   算不准的时候（圆角缺口、两张卡叠在一起、卡边上外挂的小签）才退回浏览器问一次，
 *   保证落点跟原来选的是同一张卡。
 */

/** 屏幕矩形（客户端坐标，和 elementsFromPoint 用的是一套坐标） */
export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 一个角的圆角：水平半径 rx、垂直半径 ry（屏幕像素） */
export interface CornerRadius {
  rx: number;
  ry: number;
}

/** 四个角的圆角：左上、右上、右下、左下 */
export type CornerRadii = readonly [CornerRadius, CornerRadius, CornerRadius, CornerRadius];

/** 一块可命中的形状：矩形 + 四角圆角 */
export interface HitShape {
  rect: ScreenRect;
  radii: CornerRadii;
}

/** 一张候选卡 */
export interface HitCandidate {
  /** 卡片 id；判定结果就是它 */
  id: string;
  /** 临时卡 / 编辑中的卡不算落点 */
  skip: boolean;
  /** 这张卡所有能被点到的形状（卡本身 + 伸出卡外的小签） */
  shapes: HitShape[];
  /** 「附近」范围：落点在这个范围里却没落进形状，就说明算不准，得问浏览器 */
  near: ScreenRect;
}

/** 判定结果 */
export interface HitOutcome {
  /** 命中的卡片 id；null = 没落在任何卡上 */
  id: string | null;
  /** true = 算不准，要退回浏览器问一次 */
  uncertain: boolean;
}

export function rectContains(rect: ScreenRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function expandRect(rect: ScreenRect, by: number): ScreenRect {
  return {
    left: rect.left - by,
    top: rect.top - by,
    right: rect.right + by,
    bottom: rect.bottom + by,
  };
}

export function unionRect(a: ScreenRect | null, b: ScreenRect): ScreenRect {
  if (!a) return { ...b };
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

/**
 * 子元素是不是伸到了卡盒子外面
 *
 * 卡上挂着的小签（折叠签、子图签、连线圆点）有一部分在卡外，
 * 点在它身上浏览器算「这张卡」；完全缩在卡里的子元素被卡盖住，不用单算。
 */
export function sticksOut(child: ScreenRect, box: ScreenRect): boolean {
  return !(
    child.left >= box.left &&
    child.right <= box.right &&
    child.top >= box.top &&
    child.bottom <= box.bottom
  );
}

/**
 * 解析 CSS 圆角（四角）
 *
 * getComputedStyle 给的 border-radius 简写有几种写法：
 * "6px"（四角一样）、"6px 10px"（水平/垂直）、"6px 8px 10px"（左上/右上/右下）、
 * "6px 8px 10px 12px"（左上/右上/右下/左下），百分比按盒子宽高算（CSS 的规定）。
 * 浏览器命中测试就是按这四个角切出来的，角算错一个就会把落点算到卡外。
 */
export function parseRadii(value: string, boxW: number, boxH: number): CornerRadii {
  const text = value.trim();
  const slashAt = text.indexOf("/");
  if (slashAt >= 0) {
    // 斜杠写法：左边水平半径、右边垂直半径，各按 1-4 值的简写摊到四角
    // （getComputedStyle 对 "border-radius: 6px / 10px" 就是这么给的）
    const h = expandShorthand(splitParts(text.slice(0, slashAt)).map((p) => parseLength(p, boxW)));
    const v = expandShorthand(splitParts(text.slice(slashAt + 1)).map((p) => parseLength(p, boxH)));
    const out: CornerRadii = [
      { rx: h[0], ry: v[0] },
      { rx: h[1], ry: v[1] },
      { rx: h[2], ry: v[2] },
      { rx: h[3], ry: v[3] },
    ];
    return out;
  }
  const parts = splitParts(text);
  if (parts.length === 0) return uniformRadii({ rx: 0, ry: 0 });
  if (parts.length === 1) {
    // 一个值：水平按盒宽、垂直按盒高（百分比才看得出差别）
    return uniformRadii({
      rx: parseLength(parts[0] ?? "0", boxW),
      ry: parseLength(parts[0] ?? "0", boxH),
    });
  }
  if (parts.length === 2) {
    // 两个值：水平半径 / 垂直半径，四个角都一样
    return uniformRadii({
      rx: parseLength(parts[0] ?? "0", boxW),
      ry: parseLength(parts[1] ?? "0", boxH),
    });
  }
  const corner = (i: number): CornerRadius => {
    const raw = parts[i] ?? "0";
    // 同一份值既是水平半径（按盒宽）又是垂直半径（按盒高）
    return { rx: parseLength(raw, boxW), ry: parseLength(raw, boxH) };
  };
  if (parts.length === 3) {
    // 三个值：左上 / 右上 / 右下（左下跟右上一样）
    const out: CornerRadii = [corner(0), corner(1), corner(2), corner(1)];
    return out;
  }
  const out: CornerRadii = [corner(0), corner(1), corner(2), corner(3)];
  return out;
}

function splitParts(text: string): string[] {
  return text.split(/\s+/).filter((p) => p.length > 0);
}

/**
 * CSS 的 1-4 值简写摊到四角（左上、右上、右下、左下）
 *
 * 两个值是「左上+右下 / 右上+左下」，三个值是「左上 / 右上+左下 / 右下」。
 */
function expandShorthand(values: number[]): [number, number, number, number] {
  const v0 = values[0] ?? 0;
  const v1 = values[1] ?? v0;
  const v2 = values[2] ?? v0;
  const v3 = values[3] ?? v1;
  if (values.length === 1) return [v0, v0, v0, v0];
  if (values.length === 2) return [v0, v1, v0, v1];
  if (values.length === 3) return [v0, v1, v2, v1];
  return [v0, v1, v2, v3];
}

/**
 * 只取一个角的圆角（水平/垂直半径）
 *
 * 四角不一样时这个值只能当「典型值」用；要精确判定命中请用 parseRadii。
 */
// 只给测试用：生产命中测试直接吃读出来的 CornerRadius
export function parseRadius(value: string, boxW: number, boxH: number): CornerRadius {
  return parseRadii(value, boxW, boxH)[0];
}

function parseLength(value: string, base: number): number {
  if (value.endsWith("%")) {
    const pct = Number.parseFloat(value);
    return Number.isFinite(pct) ? (pct / 100) * base : 0;
  }
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/** 四个角用同一个圆角 */
export function uniformRadii(r: CornerRadius): CornerRadii {
  return [r, r, r, r];
}

/**
 * CSS 的圆角缩放系数
 *
 * 一条边上的两个圆角加起来超过边长时，浏览器把这一边的圆角按比例缩小，
 * 而且四条边取同一个系数（不然相邻角会对不上）。
 */
function radiusFactor(radii: CornerRadii, w: number, h: number): number {
  const [tl, tr, br, bl] = radii;
  let f = 1;
  const fit = (a: number, b: number, size: number): void => {
    const sum = a + b;
    if (sum > size && sum > 0) f = Math.min(f, size / sum);
  };
  fit(tl.rx, tr.rx, w);
  fit(tr.rx, br.rx, w);
  fit(br.rx, bl.rx, w);
  fit(bl.rx, tl.rx, w);
  fit(tl.ry, bl.ry, h);
  fit(tr.ry, br.ry, h);
  fit(br.ry, bl.ry, h);
  fit(bl.ry, tl.ry, h);
  return f;
}

function scaledRadii(radii: CornerRadii, f: number): CornerRadii {
  return radii.map((r) => ({ rx: r.rx * f, ry: r.ry * f })) as unknown as CornerRadii;
}

/** 点是否落在这块形状里：角上按椭圆算，其余按矩形算 */
export function shapeContains(shape: HitShape, x: number, y: number): boolean {
  const { rect, radii } = shape;
  if (!rectContains(rect, x, y)) return false;
  const f = radiusFactor(radii, rect.right - rect.left, rect.bottom - rect.top);
  const [tl, tr, br, bl] = scaledRadii(radii, f);
  const x0 = rect.left + tl.rx;
  const x1 = rect.right - tr.rx;
  const y0 = rect.top + tl.ry;
  const y1 = rect.bottom - bl.ry;
  if (x < x0 && y < y0) return cornerHit(tl, x0, y0, x, y);
  if (x > x1 && y < y0) return cornerHit(tr, x1, y0, x, y);
  if (x > x1 && y > y1) return cornerHit(br, x1, y1, x, y);
  if (x < x0 && y > y1) return cornerHit(bl, x0, y1, x, y);
  return true;
}

function cornerHit(r: CornerRadius, cx: number, cy: number, x: number, y: number): boolean {
  if (r.rx <= 0 || r.ry <= 0) return true;
  const dx = (x - cx) / r.rx;
  const dy = (y - cy) / r.ry;
  return dx * dx + dy * dy <= 1;
}

/**
 * 点是不是落在圆角缺口里
 *
 * 缺口是圆角矩形切掉的那一小块：浏览器在那儿是「没落上」的，
 * 算的时候不能硬说命中（否则会把落点算到圆角外的空处）。
 */
export function shapeCornerCut(shape: HitShape, x: number, y: number): boolean {
  const { rect, radii } = shape;
  if (!rectContains(rect, x, y)) return false;
  const f = radiusFactor(radii, rect.right - rect.left, rect.bottom - rect.top);
  const [tl, tr, br, bl] = scaledRadii(radii, f);
  const x0 = rect.left + tl.rx;
  const x1 = rect.right - tr.rx;
  const y0 = rect.top + tl.ry;
  const y1 = rect.bottom - bl.ry;
  const inCorner =
    (x < x0 && y < y0) || (x > x1 && y < y0) || (x > x1 && y > y1) || (x < x0 && y > y1);
  if (!inCorner) return false;
  return !shapeContains(shape, x, y);
}

/**
 * 选落点
 *
 * 只有「唯一一张卡稳稳落住」才自己给答案；其余情况一律标成 uncertain，
 * 由调用方退回浏览器问一次 —— 宁可多问一次，也不能把落点选到别的卡上。
 */
export function pickHit(
  candidates: readonly HitCandidate[],
  x: number,
  y: number,
): HitOutcome {
  let near = false;
  const hits: HitCandidate[] = [];
  for (const candidate of candidates) {
    if (rectContains(candidate.near, x, y)) {
      near = true;
      // 圆角缺口：浏览器那块是空的（也可能正好被卡里的文字占着），
      // 说不准是哪张卡，就交给浏览器判。
      for (const shape of candidate.shapes) {
        if (shapeCornerCut(shape, x, y)) return { id: null, uncertain: true };
      }
    }
    for (const shape of candidate.shapes) {
      if (shapeContains(shape, x, y)) {
        hits.push(candidate);
        break;
      }
    }
  }

  if (hits.length === 0) {
    // 附近一张卡都没有 = 确定没落在卡上；附近有卡却没落进去 = 算不准，问浏览器
    return { id: null, uncertain: near };
  }
  if (hits.length > 1) {
    // 两张卡叠着：谁在上面只有浏览器知道
    return { id: null, uncertain: true };
  }

  const hit = hits[0];
  if (!hit) return { id: null, uncertain: true };
  if (hit.skip) {
    // 临时卡 / 编辑中的卡不算落点，但可能挡着别的卡，还是问浏览器
    return { id: null, uncertain: true };
  }
  return { id: hit.id, uncertain: false };
}
