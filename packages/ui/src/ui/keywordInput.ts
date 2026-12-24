/**
 * 带「选中文字 → 标成关键词【】」的输入框（弹窗用）
 *
 * 和笔记问答卡编辑器同一套交互（见 NoteView.#keywordArea）：
 *   - 桌面端：textarea 文字透明，下面垫一层排版同步的显示层，把【】括号藏起来只留高亮；
 *     选中文字时旁边浮出「标记」按钮。
 *   - 手机端：由 CSS 关掉显示层、恢复 textarea 自己的正文；框下面出一个「标记关键词」按钮。
 * 存储格式不变，仍是【】。
 */

import { ListenerBag } from "../util/listeners.ts";
import { isPhone } from "./media.ts";
import { insetPx } from "../note/kwHighlight.ts";
import { caretPoint, keywordMarkup, keywordWrap } from "./keywordText.ts";

export interface KeywordInputOptions {
  value: string;
  placeholder?: string;
  rows?: number;
  /** 桌面端选区旁「标记」浮钮挂到哪：弹窗里必须传遮罩（挂 body 会被 inert 掉、点不到） */
  floatHost?: HTMLElement;
}

export interface KeywordInput {
  wrap: HTMLElement;
  ta: HTMLTextAreaElement;
  /** 外部改了 ta.value 之后重画显示层 */
  refresh(): void;
  destroy(): void;
}

export function createKeywordInput(opts: KeywordInputOptions): KeywordInput {
  const wrap = document.createElement("div");
  wrap.className = "mm-kw-wrap mm-kw-prompt";

  const display = document.createElement("div");
  display.className = "mm-kw-highlight";
  display.setAttribute("aria-hidden", "true");

  const ta = document.createElement("textarea");
  ta.className = "mm-prompt-textarea mm-kw-input";
  ta.rows = opts.rows ?? 5;
  ta.value = opts.value;
  if (opts.placeholder) ta.placeholder = opts.placeholder;

  // 手机端：框下面的「标记关键词」按钮（桌面端由 CSS 藏掉）
  const phoneBtn = document.createElement("button");
  phoneBtn.type = "button";
  phoneBtn.className = "mm-btn mm-btn-sm mm-kw-bottom-mark mm-kw-prompt-mark";
  phoneBtn.textContent = "标记关键词";
  phoneBtn.title = "把选中的文字标成关键词（存成【】）；没选中就插一对空【】";

  // 桌面端：选区旁浮出的「标记」按钮
  const float = document.createElement("div");
  float.className = "mm-kw-float";
  const markBtn = document.createElement("button");
  markBtn.type = "button";
  markBtn.className = "mm-btn primary mm-btn-sm";
  markBtn.textContent = "标记";
  markBtn.title = "把选中的文字标成关键词（存成【】）";
  float.append(markBtn);
  // 别让按钮抢走 textarea 的选区
  float.addEventListener("mousedown", (e) => e.preventDefault());
  (opts.floatHost ?? document.body).append(float);

  const listeners = new ListenerBag();
  let syncFrame = 0;
  let floatOn = false;

  const paint = (): void => {
    if (isPhone()) return;
    display.innerHTML = keywordMarkup(ta.value);
    display.scrollTop = ta.scrollTop;
    display.scrollLeft = ta.scrollLeft;
    // 出现纵向滚动条后正文变窄，显示层也要让出同样的宽度，否则折行错位
    const cs = getComputedStyle(ta);
    const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
    const borderRight = parseFloat(cs.borderRightWidth) || 0;
    display.style.right = `${insetPx(borderLeft, borderRight, ta.offsetWidth, ta.clientWidth)}px`;
  };

  const sync = (): void => {
    if (isPhone()) return;
    if (syncFrame) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = 0;
      paint();
    });
  };

  const hideFloat = (): void => {
    if (!floatOn) return;
    floatOn = false;
    float.classList.remove("on");
  };

  const showFloat = (): void => {
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start || !ta.isConnected || isPhone()) {
      hideFloat();
      return;
    }
    const point = caretPoint(ta, end);
    floatOn = true;
    float.classList.add("on");
    const gap = 8;
    const w = float.offsetWidth;
    const h = float.offsetHeight;
    let left = point.left + 12;
    // 选区上方放不下就落到这一行下面
    let top = point.top - h - gap;
    if (top < gap) top = point.top + point.height + gap;
    left = Math.min(Math.max(gap, left), window.innerWidth - w - gap);
    top = Math.min(Math.max(gap, top), window.innerHeight - h - gap);
    float.style.left = `${Math.round(left)}px`;
    float.style.top = `${Math.round(top)}px`;
  };

  /** 只有这个框有焦点、有选区时才浮出来 */
  const syncFloat = (): void => {
    if (document.activeElement !== ta) {
      hideFloat();
      return;
    }
    showFloat();
  };

  const applyMark = (): void => {
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    const wrapped = keywordWrap(ta.value, start, end, isPhone());
    if (!wrapped) {
      hideFloat();
      return;
    }
    ta.setRangeText(wrapped.inserted, wrapped.start, wrapped.end, "end");
    ta.focus();
    ta.setSelectionRange(wrapped.caret, wrapped.caret);
    hideFloat();
    sync();
  };

  listeners.listen(ta, "input", () => {
    sync();
    hideFloat();
  });
  listeners.listen(ta, "scroll", () => {
    display.scrollTop = ta.scrollTop;
    display.scrollLeft = ta.scrollLeft;
    hideFloat();
  });
  listeners.listen(ta, "select", () => {
    if (ta.selectionStart === ta.selectionEnd) hideFloat();
  });
  listeners.listen(ta, "focus", sync);
  listeners.listen(ta, "blur", hideFloat);
  // 鼠标拖选常常在 textarea 外松手，所以监听放在 document 上
  listeners.listen(document, "mouseup", syncFloat);
  listeners.listen(window, "keyup", syncFloat);
  listeners.listen(window, "blur", hideFloat);
  listeners.listen(window, "resize", () => {
    hideFloat();
    sync();
  });
  listeners.listen(markBtn, "click", applyMark);
  // 手机按钮：按住时不抢 textarea 的选区
  listeners.listen(phoneBtn, "mousedown", (e) => e.preventDefault());
  listeners.listen(phoneBtn, "click", applyMark);

  wrap.append(display, ta, phoneBtn);
  sync();

  return {
    wrap,
    ta,
    refresh: sync,
    destroy: () => {
      listeners.dispose();
      if (syncFrame) cancelAnimationFrame(syncFrame);
      float.remove();
    },
  };
}
