/**
 * 答案框里「〖隐藏〗」的编辑态（纯函数，不碰 DOM）
 *
 * 存储文本 stored 里的 〖…〗 在编辑框里不直接露原文：
 *   - 收起：收成一个占位符 HIDE_MASK_TOKEN（「……」，显示层画成蓝灰胶囊）
 *   - 展开：点一下占位符 → 变成纯原文（不带 〖〗、不加底色，与普通正文一样），可以直接改
 *   - 多处可同时展开；光标离开展开的段到别处 → 只收回光标离开的那几段
 *   - 改动碰到收起的占位符（删了它 / 改掉了它）→ 这段隐藏连同原文一起没了
 *
 * view = 编辑框里真正显示、可编辑的文本；stored = 落库的文本。
 * 两个方向都要能对上：hideEditView(state.stored, state.open, scan).view 永远等于编辑框里的值。
 */

export const HIDE_MASK_TOKEN = "……";

/** 一处隐藏段：扫描器只要给出原文里的位置与括号里的文字就行 */
export interface HideSpanSrc {
  start: number;
  end: number;
  text: string;
}

export type HideScan = (text: string) => HideSpanSrc[];

export interface HideEditState {
  /** 真身：带 〖…〗 的存储文本 */
  stored: string;
  /** 现在展开着（显示原文）的隐藏段下标（按 stored 里 〖…〗 出现顺序） */
  open: number[];
}

/** 隐藏段在 view 里的位置 */
export interface HideEditSpan {
  index: number;
  start: number;
  end: number;
  open: boolean;
  text: string;
}

export interface HideEditView {
  view: string;
  spans: HideEditSpan[];
}

export interface HideEditResult extends HideEditView {
  state: HideEditState;
}

/** 由 stored + open 生成编辑框里的 view，以及每个隐藏段在 view 里的区间 */
export function hideEditView(stored: string, open: readonly number[], scan: HideScan): HideEditView {
  const hides = scan(stored);
  const openSet = new Set<number>();
  for (const i of open) {
    if (Number.isInteger(i) && i >= 0 && i < hides.length) openSet.add(i);
  }
  let view = "";
  const spans: HideEditSpan[] = [];
  let cursor = 0;
  hides.forEach((h, i) => {
    view += stored.slice(cursor, h.start);
    const start = view.length;
    if (openSet.has(i)) view += h.text;
    else view += HIDE_MASK_TOKEN;
    spans.push({ index: i, start, end: view.length, open: openSet.has(i), text: h.text });
    cursor = h.end;
  });
  view += stored.slice(cursor);
  return { view, spans };
}

/** 点中的位置落在哪一处收起的「……」里（点它 = 展开） */
export function hideEditClosedSpanAt(spans: readonly HideEditSpan[], pos: number): HideEditSpan | null {
  for (const sp of spans) {
    if (!sp.open && pos >= sp.start && pos <= sp.end) return sp;
  }
  return null;
}

/** 展开第 index 处隐藏段：view 里「……」→ 纯原文，光标落在原文开头；已展开的其它段保持展开 */
export function hideEditExpand(state: HideEditState, index: number, scan: HideScan): (HideEditResult & { caret: number }) | null {
  const cur = hideEditView(state.stored, state.open, scan);
  const sp = cur.spans[index];
  if (!sp || sp.open) return null;
  const open: number[] = [];
  for (const i of state.open) {
    if (Number.isInteger(i) && i >= 0 && i < cur.spans.length && !open.includes(i)) open.push(i);
  }
  if (!open.includes(index)) open.push(index);
  open.sort((a, b) => a - b);
  const next = hideEditView(state.stored, open, scan);
  const nsp = next.spans[index];
  if (!nsp) return null;
  return { state: { stored: state.stored, open }, view: next.view, spans: next.spans, caret: nsp.start };
}

/** 选区已经离开的展开段 → 收回成「……」；返回 null 表示没有需要收的 */
export function hideEditCollapse(
  state: HideEditState,
  selStart: number,
  selEnd: number,
  scan: HideScan,
): (HideEditResult & { selStart: number; selEnd: number }) | null {
  const cur = hideEditView(state.stored, state.open, scan);
  const keep: number[] = [];
  const dropped: HideEditSpan[] = [];
  for (const sp of cur.spans) {
    if (!sp.open) continue;
    // 整个选区都还在这段展开的隐藏段里（光标在其中）→ 继续展开着让人改
    if (selStart >= sp.start && selEnd <= sp.end) keep.push(sp.index);
    else dropped.push(sp);
  }
  if (dropped.length === 0) return null;
  const next = hideEditView(state.stored, keep, scan);
  const mapPos = (pos: number): number => {
    let shrink = 0;
    for (const c of dropped) {
      const d = c.end - c.start - HIDE_MASK_TOKEN.length;
      if (c.end <= pos) shrink += d;
      // 选区边缘落在被收回的段里（一般不会发生）：放到占位符之后
      else if (c.start < pos) return c.start - shrink + HIDE_MASK_TOKEN.length;
    }
    return pos - shrink;
  };
  return {
    state: { stored: state.stored, open: keep },
    view: next.view,
    spans: next.spans,
    selStart: mapPos(selStart),
    selEnd: mapPos(selEnd),
  };
}

/**
 * 两段文本的最小改动窗口内做 LCS 对齐：返回 old 窗口每个字符对到 new 窗口的下标（-1 = 没对上）。
 * 只用来判断「收起的占位符是不是原样还在」——在前后各插了字（比如外面包了【】）也算还在。
 */
function lcsMap(oldStr: string, newStr: string): Int32Array {
  const n = oldStr.length;
  const m = newStr.length;
  const map = new Int32Array(n);
  map.fill(-1);
  if (n === 0 || m === 0) return map;
  // 窗口太大（整段替换 / 粘贴长文）不做对齐：当作占位符全被改掉
  if (n * m > 400000) return map;
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = 1; i <= n; i++) {
    const oc = oldStr.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      if (oc === newStr.charCodeAt(j - 1)) dp[i * w + j] = (dp[(i - 1) * w + j - 1] ?? 0) + 1;
      else {
        const a = dp[(i - 1) * w + j]!;
        const b = dp[i * w + j - 1]!;
        dp[i * w + j] = a >= b ? a : b;
      }
    }
  }
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (oldStr.charCodeAt(i - 1) === newStr.charCodeAt(j - 1)) {
      map[i - 1] = j - 1;
      i--;
      j--;
    } else if (dp[(i - 1) * w + j]! >= dp[i * w + j - 1]!) i--;
    else j--;
  }
  return map;
}

/**
 * 用户在编辑框里改了字（input 事件）：拿新 view 推回 stored。
 *   - 原样没动过的「……」→ 还原成 〖原文〗（仍是收起态）
 *   - 改动碰到的「……」→ 当作被删掉（隐藏原文一起没了）
 *   - 展开着的纯原文段 → 把编辑后的切片包回 〖…〗 并保持展开；删成空白就退掉隐藏变回普通字
 *   - 手打的字面量 〖…〗 → 算展开态（下一轮视图里括号自动收掉、只留原文）
 */
export function hideEditAfterInput(state: HideEditState, newView: string, scan: HideScan): HideEditState {
  const old = hideEditView(state.stored, state.open, scan);
  const oldView = old.view;
  if (newView === oldView) return { stored: state.stored, open: [...state.open] };

  const oldLen = oldView.length;
  const newLen = newView.length;
  const minLen = Math.min(oldLen, newLen);
  let p = 0;
  while (p < minLen && oldView.charCodeAt(p) === newView.charCodeAt(p)) p++;
  let s = 0;
  while (s < minLen - p && oldView.charCodeAt(oldLen - 1 - s) === newView.charCodeAt(newLen - 1 - s)) s++;
  const oldEnd = oldLen - s;
  const newEnd = newLen - s;
  const delta = newLen - oldLen;
  const win = lcsMap(oldView.slice(p, oldEnd), newView.slice(p, newEnd));
  const mapOld = (k: number): number => {
    if (k < p) return k;
    if (k >= oldEnd) return k + delta;
    const j = win[k - p] ?? -1;
    return j < 0 ? -1 : p + j;
  };

  /** newView 里对应本段的区间（闭区间下标 [start, end)）；收起的段只认原样连续的占位符 */
  const pieces: Array<{ open: boolean; start: number; end: number; text: string }> = [];
  for (const sp of old.spans) {
    if (!sp.open) {
      let first = -1;
      let ok = true;
      for (let k = sp.start; k < sp.end; k++) {
        const nk = mapOld(k);
        if (nk < 0) {
          ok = false;
          break;
        }
        if (k === sp.start) first = nk;
        else if (nk !== first + (k - sp.start)) {
          ok = false;
          break;
        }
      }
      if (ok && first >= 0) pieces.push({ open: false, start: first, end: first + (sp.end - sp.start), text: sp.text });
      continue;
    }
    // 展开的段：往左找最近一个还对得上的旧字，往后找最近一个还对得上的旧字，把中间新串（含边界插字）切出来
    let ns = -1;
    for (let k = sp.start - 1; k >= 0; k--) {
      const nk = mapOld(k);
      if (nk >= 0) {
        ns = nk + 1;
        break;
      }
    }
    let ne = -1;
    for (let k = sp.end; k < oldLen; k++) {
      const nk = mapOld(k);
      if (nk >= 0) {
        ne = nk;
        break;
      }
    }
    if (ns < 0) {
      // 左边全删了：退到段里第一个还对得上的字，或段原来的位置
      const firstIn = mapOld(sp.start);
      ns = firstIn >= 0 ? firstIn : Math.max(0, Math.min(sp.start + delta, newLen));
    }
    if (ne < 0 || ne < ns) ne = newView.length;
    pieces.push({ open: true, start: ns, end: ne, text: "" });
  }

  let out = "";
  let cursor = 0;
  const closedKeys = new Set<string>();
  for (const piece of pieces) {
    if (piece.end > newView.length) continue;
    const sPos = Math.max(cursor, piece.start);
    const ePos = Math.min(newView.length, Math.max(sPos, piece.end));
    out += newView.slice(cursor, sPos);
    if (!piece.open) {
      const st = out.length;
      out += `〖${piece.text}〗`;
      closedKeys.add(`${st}:${out.length}`);
    } else {
      const slice = newView.slice(sPos, ePos);
      // 纯空白不包空 〖〗（扫描器本来也不认空隐藏段），原样留下普通空白字
      out += slice.trim() ? `〖${slice}〗` : slice;
    }
    cursor = ePos;
  }
  out += newView.slice(cursor);

  const newHides = scan(out);
  const open: number[] = [];
  newHides.forEach((h, i) => {
    if (!closedKeys.has(`${h.start}:${h.end}`)) open.push(i);
  });
  return { stored: out, open };
}

/**
 * 防误删：光标贴着一个收起的「……」按 Backspace / Delete 时，返回该把光标挪到的安全位置
 * （跳过整个占位符、不删背后隐藏原文）；返回 null 表示交给原生删除（正常字照删）。
 * 只处理折叠光标；用户自己划选区去删属于明确操作，不拦。
 */
export function hideEditDeleteTarget(
  spans: readonly HideEditSpan[],
  selStart: number,
  selEnd: number,
  dir: "backward" | "forward",
): number | null {
  if (selStart !== selEnd) return null;
  for (const sp of spans) {
    if (sp.open) continue;
    if (dir === "backward" && selStart > sp.start && selStart <= sp.end) return sp.start;
    if (dir === "forward" && selStart >= sp.start && selStart < sp.end) return sp.end;
  }
  return null;
}

/**
 * 把编辑框里选中的一段包成隐藏段：立刻收成「……」，光标停到占位符后面。
 *   - 选区里原来就有隐藏段 → 拆掉里面那几段、连原文一起并成一个新的隐藏段
 *   - 选区边界落在隐藏段中间 → 贴到整段的边界（不会切出半截括号）
 *   - 选的全是空白 / 空选区 → 返回 null，什么也不做
 */
export function hideEditWrapSelection(
  state: HideEditState,
  selStart: number,
  selEnd: number,
  scan: HideScan,
): (HideEditResult & { caret: number }) | null {
  const cur = hideEditView(state.stored, state.open, scan);
  const hides = scan(state.stored);
  const len = cur.view.length;
  const lo = Math.min(selStart, selEnd);
  const hi = Math.max(selStart, selEnd);
  const s = Math.max(0, Math.min(lo, len));
  const e = Math.max(0, Math.min(hi, len));
  if (e <= s) return null;

  /** view 下标 → stored 下标；落在隐藏段里面就贴到边界 */
  const toStored = (pos: number, side: "start" | "end"): number => {
    let shift = 0;
    for (const sp of cur.spans) {
      const h = hides[sp.index];
      if (!h) continue;
      if (pos <= sp.start) return pos + shift;
      if (pos < sp.end) return side === "start" ? h.start : h.end;
      shift = h.end - sp.end;
    }
    return pos + shift;
  };
  const S = toStored(s, "start");
  const E = toStored(e, "end");
  if (E <= S) return null;

  // 选区里的旧隐藏段摊平（连括号带里面的原文一起并入新段）
  let content = state.stored.slice(S, E);
  content = content.replace(/〖([^〖〗]*)〗/g, "$1").replace(/[〖〗]/g, "");
  if (!content.trim()) return null;

  const wrapped = `〖${content}〗`;
  const stored = state.stored.slice(0, S) + wrapped + state.stored.slice(E);
  const delta = wrapped.length - (E - S);

  const newHides = scan(stored);
  const keepStarts = new Set<number>();
  for (const idx of state.open) {
    const h = hides[idx];
    if (!h) continue;
    if (h.end <= S) keepStarts.add(h.start);
    else if (h.start >= E) keepStarts.add(h.start + delta);
  }
  const open: number[] = [];
  let wrappedIndex = -1;
  newHides.forEach((h, i) => {
    if (h.start === S && h.end === S + wrapped.length) {
      wrappedIndex = i;
      return;
    }
    if (keepStarts.has(h.start)) open.push(i);
  });
  if (wrappedIndex < 0) return null;
  const next = hideEditView(stored, open, scan);
  const nsp = next.spans[wrappedIndex];
  return {
    state: { stored, open },
    view: next.view,
    spans: next.spans,
    caret: nsp ? nsp.end : S,
  };
}
