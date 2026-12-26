/**
 * 背骨架问答卡：纯原文换行格式的解析 + 背诵手势的纯函数判定
 *
 * 存储约定（answer 字符串本身，零外壳）：
 *   - `①`–`⑳` 开头的行 = 骨架得分句（背面默认全露）
 *   - 句中的 `〖…〗` = 隐藏段（背时收成「……」，点一下露原文；编辑时也先收成「……」，点开才改）
 *   - 第一个 `①` 之前的文字 = 首句总起（背面默认全露）
 *   - 全文含 ≥ 2 个 `①`–`⑳` 编号行才按骨架卡处理；否则回退普通问答卡
 *
 * 旧写法兼容：紧跟某条要点、不以编号开头的非空行 = 该点的补充扩展句。
 * 解析时等价于接在要点句尾的一个隐藏段（多行并成一个 〖…〗），见 normalizeSkeletonAnswer。
 */

export const SKELETON_NUMS = [
  "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩",
  "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳",
] as const;

const MARKER_RE = /^[\u2460-\u2473]/;

export interface SkeletonPoint {
  /** 圆圈数字字符，如 ① */
  num: string;
  /** 得分句正文（不含圆圈数字与紧随的顿号/空白）；可能含【关键词】与〖隐藏段〗 */
  text: string;
}

export interface ParsedSkeleton {
  /** 首句总起等非编号前置行 */
  preamble: string[];
  points: SkeletonPoint[];
}

export function isSkeletonMarkerLine(line: string): boolean {
  return MARKER_RE.test(line.trimStart());
}

/** 骨架答案里的一处隐藏段（〖…〗，在原文中的位置） */
export interface SkelHide {
  /** 含左括号 */
  start: number;
  /** 不含：指向右括号后一位 */
  end: number;
  /** 括号里的原文 */
  text: string;
}

/**
 * 骨架隐藏段：只认配对的 〖…〗，**不限长度**（整句、整段扩展都能藏）。
 * 普通问答卡的 findHides 有 40/60 字上限（防误包整段），这里不用那套上限。
 * 内容全是空白的不算。
 */
export function findSkeletonHides(text: string): SkelHide[] {
  const hides: SkelHide[] = [];
  if (!text) return hides;
  const rx = new RegExp("〖([^〖〗]*)〗", "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const content = m[1] ?? "";
    if (!content.trim()) continue;
    hides.push({ start: m.index, end: m.index + m[0].length, text: content });
  }
  return hides;
}

/** 去掉隐藏段（连内容一起）：助记小导图的钩子只取背的时候看得见的骨架文字 */
export function stripSkeletonHides(text: string): string {
  return text.replace(/〖[^〖〗]*〗/g, "");
}

/**
 * 把旧写法（要点后的非编号补充行）规整成新写法（句尾 〖…〗 隐藏段）。
 * 不是骨架答案（编号行不足 2 条）原样返回。
 */
export function normalizeSkeletonAnswer(answer: string): string {
  if (typeof answer !== "string" || !answer) return answer;
  const rawLines = answer.split(/\r?\n/);
  let markerCount = 0;
  for (const line of rawLines) if (isSkeletonMarkerLine(line)) markerCount++;
  if (markerCount < 2) return answer;

  const out: string[] = [];
  let seenPoint = false;
  let pending: string[] = [];
  const flush = (): void => {
    if (pending.length === 0) return;
    const joined = pending.join(" ");
    pending = [];
    const last = out[out.length - 1] ?? "";
    out[out.length - 1] = last ? `${last} 〖${joined}〗` : `〖${joined}〗`;
  };
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (MARKER_RE.test(trimmed)) {
      flush();
      out.push(trimmed);
      seenPoint = true;
    } else if (seenPoint) {
      pending.push(trimmed);
    } else {
      out.push(trimmed);
    }
  }
  flush();
  return out.join("\n");
}

export function parseSkeletonAnswer(answer: string | null | undefined): ParsedSkeleton | null {
  if (typeof answer !== "string" || !answer) return null;
  const rawLines = normalizeSkeletonAnswer(answer).split(/\r?\n/);
  let markerCount = 0;
  for (const line of rawLines) if (isSkeletonMarkerLine(line)) markerCount++;
  if (markerCount < 2) return null;

  const preamble: string[] = [];
  const points: SkeletonPoint[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (MARKER_RE.test(trimmed)) {
      const num = trimmed.charAt(0);
      const text = trimmed.slice(1).replace(/^[、\s]+/, "");
      points.push({ num, text });
    } else if (points.length === 0) {
      preamble.push(trimmed);
    }
  }
  return points.length >= 2 ? { preamble, points } : null;
}

/** 这张骨架卡一共有几处隐藏段（总起里的 + 各要点里的，按出现顺序编号） */
export function countSkeletonHides(parsed: ParsedSkeleton): number {
  let n = 0;
  for (const line of parsed.preamble) n += findSkeletonHides(line).length;
  for (const pt of parsed.points) n += findSkeletonHides(pt.text).length;
  return n;
}

// ─────────────────────────── 手势纯函数判定 ───────────────────────────

export interface Pt {
  x: number;
  y: number;
}

/**
 * 画圈判定：
 *   1. 轨迹点数足够（≥ 10）
 *   2. 外接框宽、高都 ≥ 36px（细长直线滚动/横滑直接被这一条挡掉）
 *   3. 相邻线段的有向转角累计绝对值 ≥ 240°（4.18879 rad）——往复划线转角正负抵消，不算圈
 *   4. 闭合性：终点回到起点附近（净位移 ≤ 外接框长边的 0.7 倍）
 */
export function isCircleGesture(points: readonly Pt[]): boolean {
  if (points.length < 10) return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = maxX - minX;
  const h = maxY - minY;
  if (w < 36 || h < 36) return false;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const netDist = Math.hypot(last.x - first.x, last.y - first.y);
  if (netDist > Math.max(w, h) * 0.7) return false;

  let signedTurn = 0;
  let prevAngle: number | null = null;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i]!.x - points[i - 1]!.x;
    const dy = points[i]!.y - points[i - 1]!.y;
    if (Math.hypot(dx, dy) < 2) continue; // 忽略手指微抖的碎段
    const angle = Math.atan2(dy, dx);
    if (prevAngle !== null) {
      let diff = angle - prevAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      signedTurn += diff;
    }
    prevAngle = angle;
  }
  return Math.abs(signedTurn) >= (240 * Math.PI) / 180;
}

/**
 * 画圈前段弧线识别（用于在手指刚起步、浏览器还没接管竖向滚动前抢先 preventDefault）：
 * 轨迹跨度 ≥ 24px 且相邻有效线段方向持续同向转弯累计 ≥ 32°。
 */
export function isCurvingStrokePrefix(points: readonly Pt[]): boolean {
  if (points.length < 5) return false;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (Math.max(maxX - minX, maxY - minY) < 24) return false;
  let prevAngle: number | null = null;
  let turn = 0;
  let sign = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i]!.x - points[i - 1]!.x;
    const dy = points[i]!.y - points[i - 1]!.y;
    if (Math.hypot(dx, dy) < 3) continue;
    const angle = Math.atan2(dy, dx);
    if (prevAngle !== null) {
      let diff = angle - prevAngle;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) > 0.02) {
        const curSign = diff > 0 ? 1 : -1;
        if (sign === 0) sign = curSign;
        if (curSign === sign) turn += diff;
        else turn *= 0.5; // 反向折返不累计成圈
      }
    }
    prevAngle = angle;
  }
  return Math.abs(turn) >= (32 * Math.PI) / 180;
}

/**
 * 横向滑动判定（左滑下一张、右滑上一张）：
 *   - 横向位移必须明显大于纵向（|dx| ≥ 1.4 * |dy|），防跟竖向滚动抢
 *   - 触发条件：位移够远（≥ min(110, 卡宽 28%)）或快速轻拂（|dx| > 44 且 < 250ms）
 *   - 返回 "left"（手指往左滑）/ "right"（手指往右滑）/ null
 */
export function evaluateSwipeGesture(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  elapsedMs: number,
  cardWidth: number,
): "left" | "right" | null {
  const dx = endX - startX;
  const dy = endY - startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < 20 || absX < absY * 1.4) return null;
  const far = absX > Math.min(110, Math.max(120, cardWidth) * 0.28);
  const flick = absX > 44 && elapsedMs >= 0 && elapsedMs < 250;
  if (!far && !flick) return null;
  return dx < 0 ? "left" : "right";
}
