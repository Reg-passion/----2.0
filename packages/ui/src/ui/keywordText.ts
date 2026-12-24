/**
 * 关键词【】标记的纯文本工具：笔记编辑器与弹窗输入框共用
 *
 * 存储格式不动，仍是【…】；这里只负责两件事：
 *   1. 把显示层里的括号藏起来、只留高亮文字（keywordMarkup）
 *   2. 把 textarea 选区包成【…】（keywordWrap）
 * 另外带上量光标位置的 caretPoint（浮出「标记」按钮要靠它定位）。
 */

import { findMarks } from "../../../core/src/cloze/keywords.ts";
import { replaceChildren } from "../util/dom.ts";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/**
 * 编辑器里要显示的正文：合法【关键词】的括号藏起来，只留高亮文字。
 * 先扫【关键词】（在原文上扫，下标对得上原文），切出来的普通段交给 renderPlain
 * （笔记编辑器传 hideMarkup 继续认〖隐藏〗；不传就按原样转义）。
 */
export function keywordMarkup(
  value: string,
  renderPlain: (text: string) => string = escapeHtml,
): string {
  const marks = findMarks(value);
  // 末尾换行会被 pre-wrap 吃掉，补一个零宽字符保住最后一行的高度
  const tail = value.endsWith("\n") ? "\u200b" : "";
  if (marks.length === 0) return (value ? renderPlain(value) : "") + tail;
  let html = "";
  let at = 0;
  for (const mark of marks) {
    const before = value.slice(at, mark.start);
    if (before) html += renderPlain(before);
    // 括号只做隐形占位（visibility:hidden 仍占字宽），否则折行位置会和
    // 真正带【】排版的 textarea 对不上，光标就会错位
    html +=
      `<span class="mm-kw-edit"><span class="mm-kw-bracket">【</span>` +
      `${escapeHtml(mark.text)}<span class="mm-kw-bracket">】</span></span>`;
    at = mark.end;
  }
  const rest = value.slice(at);
  if (rest) html += renderPlain(rest);
  return html + tail;
}

export interface KeywordWrap {
  /** 替换 [start, end) 的整段新文本（含【】） */
  inserted: string;
  /** 落光标的位置（】前） */
  caret: number;
  start: number;
  end: number;
}

/**
 * 把 textarea 选区 [start, end) 包成【…】。
 * 没选中文字时：allowEmpty 为 true 就插一对空【】（光标落在中间），否则返回 null。
 */
export function keywordWrap(
  value: string,
  start: number,
  end: number,
  allowEmpty = false,
): KeywordWrap | null {
  const s = Math.max(0, Math.min(start, value.length));
  const e = Math.max(s, Math.min(end, value.length));
  const selected = value.slice(s, e);
  if (!selected && !allowEmpty) return null;
  const inserted = `【${selected}】`;
  const caret = selected ? s + inserted.length - 1 : s + 1;
  return { inserted, caret, start: s, end: e };
}

/** textarea 里第 index 个字符在屏幕上的位置（用同款样式量的隐藏镜像，复用同一个节点） */
let caretMirror: HTMLDivElement | null = null;
export function caretPoint(
  ta: HTMLTextAreaElement,
  index: number,
): { left: number; top: number; height: number } {
  const cs = getComputedStyle(ta);
  if (!caretMirror) {
    caretMirror = document.createElement("div");
    caretMirror.style.position = "fixed";
    caretMirror.style.left = "0";
    caretMirror.style.top = "0";
    caretMirror.style.visibility = "hidden";
    caretMirror.style.pointerEvents = "none";
    caretMirror.style.boxSizing = "border-box";
  }
  const mirror = caretMirror;
  const s = mirror.style;
  // clientWidth 已经扣掉边框和滚动条：镜像按它排版，折行位置才和 textarea 一模一样
  s.width = `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`;
  for (const prop of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "letter-spacing",
    "word-spacing",
    "text-align",
    "text-transform",
    "text-indent",
    "line-height",
    "white-space",
    "overflow-wrap",
    "word-break",
    "tab-size",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
  ]) {
    s.setProperty(prop, cs.getPropertyValue(prop));
  }
  replaceChildren(mirror, document.createTextNode(ta.value.slice(0, index)));
  const marker = document.createElement("span");
  marker.textContent = ta.value.slice(index, index + 1) || "\u200b";
  mirror.append(marker);
  if (!mirror.isConnected) document.body.append(mirror);
  const box = marker.getBoundingClientRect();
  const taBox = ta.getBoundingClientRect();
  const height = parseFloat(cs.lineHeight) || box.height;
  replaceChildren(mirror);
  return {
    left: taBox.left + box.left - ta.scrollLeft,
    top: taBox.top + box.top - ta.scrollTop,
    height,
  };
}
