/**
 * 卡片正文的共用渲染（挖空 / 关键词【】/ 隐藏〖〗）
 *
 * 之前 NoteView.ts（学习页、背面、造卡预览）与 CardPeek.ts 各写一套循环，
 * 遮罩字符、title、点击是否 stopPropagation 已经分叉过一次。
 * 这里只负责把文本切成「普通文字 + 可点 span」，状态由调用方传入回调管理。
 *
 * 三类标记可以同时出现在同一段文字里：
 *   （答案）   → 挖空（mm-cloze）
 *   【关键词】 → 关键词高亮（mm-kw），遮罩时收成 ▢
 *   〖隐藏〗   → 隐藏段（mm-kw hide），遮罩时收成 ……，点一下揭晓
 */

import { findHoles, maskBlocks, maskHole } from "../../../core/src/cloze/parse.ts";
import { findHides, findMarks } from "../../../core/src/cloze/keywords.ts";

export interface ClozeAppendOptions {
  revealed(index: number): boolean;
  interactive?: boolean;
  onToggle?: (index: number) => void;
  /** 不给时：交互态用「点击遮住 / 点击揭示」，非交互不设 title */
  title?: (revealed: boolean) => string;
  /** 空挖空是否加 .blank（造卡预览不需要） */
  blank?: boolean;
  /** 开启后揭示态只显示答案本体（不带外层（）），遮罩态用胶囊样式 */
  cleanReveal?: boolean;
  /** 遮罩态自定义文本（如编号 1/2/3 或首字提示）；返回 null 走默认 maskHole */
  maskText?: (index: number, answer: string) => string | null;
  /** 段内需要加粗的行首短标签区间（chunk 局部下标，不与挖空重叠） */
  leadRanges?: Array<{ start: number; end: number }>;
}

/**
 * 把文本里的（）挖空追加成 span。
 * 也用作关键词/隐藏渲染时的「普通文本段」回调：普通文字里夹的（）照样渲染成挖空。
 */
export function appendClozeText(
  parent: HTMLElement,
  text: string,
  opts: ClozeAppendOptions,
): void {
  const holes = findHoles(text);
  const labels = (opts.leadRanges ?? [])
    .filter((r) => r.end > r.start && r.start >= 0 && r.end <= text.length)
    .map((r) => ({ ...r, isLabel: true as const }))
    .filter((r) => !holes.some((h) => h.start < r.end && r.start < h.end));
  if (holes.length === 0 && labels.length === 0) {
    if (text) parent.append(document.createTextNode(text));
    return;
  }
  const interactive = opts.interactive ?? false;
  const blank = opts.blank ?? true;
  const clean = Boolean(opts.cleanReveal);

  const items: Array<
    | { start: number; end: number; label: true }
    | { start: number; end: number; label: false; i: number; answer: string; raw: string }
  > = [
    ...labels.map((l) => ({ start: l.start, end: l.end, label: true as const })),
    ...holes.map((hole, i) => ({ start: hole.start, end: hole.end, label: false as const, i, answer: hole.answer, raw: hole.raw })),
  ].sort((a, b) => a.start - b.start || a.end - b.end);

  let cursor = 0;
  for (const it of items) {
    if (it.start < cursor) continue;
    if (it.start > cursor) parent.append(document.createTextNode(text.slice(cursor, it.start)));
    if (it.label) {
      const span = document.createElement("span");
      span.className = "mm-cloze-lead";
      span.textContent = text.slice(it.start, it.end);
      parent.append(span);
    } else {
      const revealed = opts.revealed(it.i);
      const span = document.createElement("span");
      span.className =
        "mm-cloze" +
        (clean ? " chip" : "") +
        (revealed ? " revealed" : "") +
        (blank && !it.answer ? " blank" : "");
      if (revealed) {
        span.textContent = clean ? it.answer : it.raw;
      } else {
        const custom = opts.maskText ? opts.maskText(it.i, it.answer) : null;
        span.textContent = custom ?? maskHole(it.answer);
      }
      if (opts.title) span.title = opts.title(revealed);
      else if (interactive) span.title = revealed ? "点击遮住" : "点击揭示";
      if (interactive) {
        span.classList.add("can-click");
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          opts.onToggle?.(it.i);
        });
      }
      parent.append(span);
    }
    cursor = it.end;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

export interface MarkAppendOptions {
  /** 第 index 个关键词当前是否显示 */
  shown(index: number): boolean;
  interactive?: boolean;
  onToggle?: (index: number) => void;
  /** 普通文本段的渲染（可能还要把其中的（）挖空继续渲染）；默认挂文本节点；offset = 这段在原文中的起始下标 */
  plain?: (parent: HTMLElement, text: string, offset?: number) => void;
  /**
   * 隐藏段的扫描器；默认 findHides（有 40/60 字上限的普通〖隐藏〗）。
   * 骨架卡传 findSkeletonHides：整句、整段扩展都能藏，不限长度。
   */
  hides?: (text: string) => Array<{ start: number; end: number; text: string }>;
  /** 第 index 个隐藏段（〖〗）当前是否显示；不给则隐藏段始终显示 */
  hideShown?: (index: number) => boolean;
  /** 隐藏段是否可点：不给时跟 interactive 走（关键词与隐藏段可以分别遮 / 放） */
  hideInteractive?: boolean;
  /** 点隐藏段（只在遮罩交互时触发） */
  onToggleHide?: (index: number) => void;
}

/** 一次扫描里排好序的标记 */
type AnyMark =
  | { kind: "kw"; start: number; end: number; text: string }
  | { kind: "hide"; start: number; end: number; text: string };

/** 隐藏段 / 关键词的 span 渲染（两类共用同一套遮罩外观与点击逻辑） */
function makeMarkSpan(
  kind: "kw" | "hide",
  text: string,
  shown: boolean,
  interactive: boolean,
  onToggle: (() => void) | undefined,
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className =
    (kind === "hide" ? "mm-kw hide" : "mm-kw") +
    (shown ? "" : " masked") +
    (interactive ? " can-click" : "");
  // 隐藏段收起固定用「……」（跟编辑框占位一致）；关键词遮住时才用 ▢ 方框，两者一眼能区分
  span.textContent = shown ? text : kind === "hide" ? "……" : maskBlocks([...text].length);
  if (interactive) {
    span.title = shown ? "点击遮住" : "点击揭示";
    span.addEventListener("click", (e) => {
      e.stopPropagation();
      onToggle?.();
    });
  }
  return span;
}

export function appendMarkText(
  parent: HTMLElement,
  text: string,
  opts: MarkAppendOptions,
): void {
  const marks = findMarks(text);
  const hides = (opts.hides ?? findHides)(text);
  const plain =
    opts.plain ??
    ((p: HTMLElement, t: string): void => {
      if (t) p.append(document.createTextNode(t));
    });
  if (marks.length === 0 && hides.length === 0) {
    plain(parent, text);
    return;
  }

  // 按位置把关键词和隐藏段合进一条有序列表：两类标记可能交错
  const all: AnyMark[] = [
    ...marks.map((m): AnyMark => ({ kind: "kw", start: m.start, end: m.end, text: m.text })),
    ...hides.map((h): AnyMark => ({ kind: "hide", start: h.start, end: h.end, text: h.text })),
  ].sort((a, b) => a.start - b.start);

  // 每个列表项只认自己在原文里真实出现的位置：两类正则扫的是同一段原文，
  // 嵌套时（〖…【…】…〗）正则只认内层，外层剩下的括号会当普通文本。
  const interactive = opts.interactive ?? false;
  let cursor = 0;
  let kwIndex = 0;
  let hideIndex = 0;
  for (const m of all) {
    // 正则只认内层，可能有一个标记落进已消费区间（理论上不会），跳过防止越写越乱
    if (m.start < cursor) continue;
    if (m.start > cursor) plain(parent, text.slice(cursor, m.start), cursor);
    if (m.kind === "kw") {
      const shown = opts.shown(kwIndex);
      const i = kwIndex++;
      parent.append(
        makeMarkSpan("kw", m.text, shown, interactive, () => opts.onToggle?.(i)),
      );
    } else {
      const shown = opts.hideShown ? opts.hideShown(hideIndex) : true;
      const i = hideIndex++;
      const hideInteractive = (opts.hideInteractive ?? interactive) && Boolean(opts.onToggleHide);
      parent.append(
        makeMarkSpan("hide", m.text, shown, hideInteractive, () =>
          opts.onToggleHide?.(i),
        ),
      );
    }
    cursor = m.end;
  }
  if (cursor < text.length) plain(parent, text.slice(cursor), cursor);
}

/**
 * 只渲染关键词【】：括号收掉、文字包成高亮 span（不认〖〗，原样显示）。
 * 画布卡片的「答案 / 补充文字」用它：那里没有遮罩交互，只是把【】的括号藏起来。
 */
export function appendKeywordText(parent: HTMLElement, text: string): void {
  const marks = findMarks(text);
  if (marks.length === 0) {
    if (text) parent.append(document.createTextNode(text));
    return;
  }
  let cursor = 0;
  for (const mark of marks) {
    // 正则只认内层，可能有一个标记落进已消费区间，跳过防止越写越乱
    if (mark.start < cursor) continue;
    if (mark.start > cursor) {
      parent.append(document.createTextNode(text.slice(cursor, mark.start)));
    }
    parent.append(makeMarkSpan("kw", mark.text, true, false, undefined));
    cursor = mark.end;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}
