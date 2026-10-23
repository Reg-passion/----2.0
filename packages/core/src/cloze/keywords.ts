/**
 * 关键词标记 —— 问答卡专用的轻量强调
 *
 *   第一，是【马克思主义理论】本身发展的内在要求。
 *
 * 与挖空的（）分工：（）是「要背出来的答案」，【】只是「背的时候盯住哪个词」。
 * 问答卡里两者互不干扰；挖空卡不认【】——它整句本来就是要背的原文。
 *
 * 规则照抄挖空，只是长度上限更短：
 *   【有内容】 → 一个关键词
 *   【】      → 空标记，当普通文本（点完按钮还没填词的中间态）
 *   【超长】  → 不算关键词，多半是误包了一整句
 *   【嵌套】  → 只认内层，外层当普通文本
 */

export interface Mark {
  /** 在原文中的起始下标（含左括号） */
  start: number;
  /** 结束下标（不含右括号） */
  end: number;
  /** 括号内的词 */
  text: string;
  /** 原始标记文本，如 "【赎买】" */
  raw: string;
}

/** 超过这个长度就不叫关键词了 */
const MAX_MARK_LEN = 16;

/** 只看「不嵌套」的中文方括号对 */
const MARK_RX = /【([^【】]*)】/g;

/**
 * 例：
 *   "第一，是【理论】的内在要求"  → [mark("理论", 4, 8)]
 *   "【】和【很长很长很长很长很长很长很长很长】" → 两个都不算
 */
export function findMarks(text: string): Mark[] {
  const marks: Mark[] = [];
  MARK_RX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MARK_RX.exec(text)) !== null) {
    const content = m[1] ?? "";
    if (!content.trim()) continue;
    if (content.trim().length > MAX_MARK_LEN) continue;
    marks.push({ start: m.index, end: m.index + m[0].length, text: content, raw: m[0] });
  }
  return marks;
}

/** 这段文本里有几个关键词？ */
export function countMarks(text: string): number {
  return findMarks(text).length;
}
