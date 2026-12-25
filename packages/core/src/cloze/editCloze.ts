/**
 * 挖空编辑器纯文本操作 —— 零 DOM、不改 findHoles 解析规则
 *
 * 原则：
 *   - 只操作「（…）」括号本身，不吞掉括号内的任何答案字；
 *   - 幂等：对已包好的文本再次执行挖空会剥掉外层括号，不会变成 （（…））；
 *   - 所有函数返回新字符串与建议选区，由调用方写回 textarea 并走原有自动保存/撤销链。
 */

import { findHoles } from "./parse.ts";

export interface TextEditResult {
  text: string;
  selStart: number;
  selEnd: number;
}

/**
 * 「挖空 / 取消挖空」切换：
 *  1. 选区本身以「（」开头、「）」结尾：剥掉这一对外层括号；
 *  2. 选区两侧紧邻的字符恰好是「（」和「）」：连外层括号一起剥掉；
 *  3. 普通非空选区：包上「（…）」，并选中括号内的文字（方便再按一次立刻撤销挖空）；
 *  4. 空选区：插入空白挖空「（　　）」，光标停在中间。
 */
export function wrapOrUnwrapSelection(text: string, start: number, end: number): TextEditResult {
  const len = text.length;
  const s = Math.max(0, Math.min(len, Math.min(start, end)));
  const e = Math.max(s, Math.min(len, Math.max(start, end)));
  const sel = text.slice(s, e);

  if (sel.length >= 2 && sel.startsWith("（") && sel.endsWith("）")) {
    const inner = sel.slice(1, -1);
    const next = text.slice(0, s) + inner + text.slice(e);
    return { text: next, selStart: s, selEnd: s + inner.length };
  }
  if (s > 0 && e < len && text[s - 1] === "（" && text[e] === "）") {
    const next = text.slice(0, s - 1) + sel + text.slice(e + 1);
    return { text: next, selStart: s - 1, selEnd: s - 1 + sel.length };
  }
  if (sel.length > 0) {
    const wrapped = `（${sel}）`;
    const next = text.slice(0, s) + wrapped + text.slice(e);
    return { text: next, selStart: s + 1, selEnd: s + 1 + sel.length };
  }
  const blank = "（　　）";
  const next = text.slice(0, s) + blank + text.slice(e);
  return { text: next, selStart: s + 2, selEnd: s + 2 };
}

/**
 * 去掉光标所在（或紧邻光标左侧）那一处挖空的外层括号，答案文字保留。
 * 空白挖空（只有空格/全角空格）连同括号一起去掉，不留一串空格。
 */
export function unwrapHoleAt(text: string, pos: number): TextEditResult | null {
  const rx = /（([^（）]*)）/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if ((pos >= start && pos <= end) || (pos - 1 >= start && pos - 1 <= end)) {
      const inner = m[1] ?? "";
      const keep = inner.replace(/[\s　]/g, "").length === 0 ? "" : inner;
      const next = text.slice(0, start) + keep + text.slice(end);
      const caret = start + keep.length;
      return { text: next, selStart: caret, selEnd: caret };
    }
  }
  return null;
}

export interface HoleEntry {
  index: number;
  start: number;
  end: number;
  answer: string;
  /** 疑似误挖的普通括号提示（只提示，不自动改） */
  suspectHint: string;
}

const SUSPECT_NUM_RX = /^(?:[0-9０-９]{1,2}|[一二三四五六七八九十]+)$/;

/** 列出当前会被 findHoles 当成洞处理的括号，并标出疑似序号/注释括号供用户一键去括号 */
export function listHoleEntries(text: string): HoleEntry[] {
  return findHoles(text).map((h, i) => {
    const trimmed = h.answer.replace(/[\s　]/g, "");
    let suspectHint = "";
    if (SUSPECT_NUM_RX.test(trimmed)) suspectHint = "疑似序号";
    else if (/^(如|即|注|例)/.test(trimmed) && trimmed.length >= 4) suspectHint = "疑似注释";
    return { index: i, start: h.start, end: h.end, answer: h.answer, suspectHint };
  });
}

export interface OffsetRange {
  start: number;
  end: number;
}

/**
 * 找每行行首的「①标签 / 1. 标签」前缀区间（不含冒号），供阅读视图把理论名/条目名加粗。
 * 只认短标签（≤14 字且不含括号、冒号、句号），避免把整句话都加粗。
 */
export function findLeadLabelRanges(text: string): OffsetRange[] {
  const out: OffsetRange[] = [];
  const rx = /^([\t ]*)((?:[①-⑳]|\d{1,2}[.、])[\t ]*)([^：:（）()\n。]{1,14})[：:]/gm;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const labelStart = m.index + (m[1]?.length ?? 0);
    const labelEnd = labelStart + (m[2]?.length ?? 0) + (m[3]?.length ?? 0);
    if (labelEnd > labelStart) out.push({ start: labelStart, end: labelEnd });
  }
  return out;
}
