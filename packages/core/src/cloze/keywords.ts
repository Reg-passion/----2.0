/**
 * 关键词标记 —— 问答卡专用的轻量强调
 *
 *   第一，是【马克思主义理论】本身发展的内在要求。
 *
 * 与挖空的（）分工：（）是「要背出来的答案」，【】只是「背的时候盯住哪个词」。
 * 问答卡里两者互不干扰；挖空卡不认【】——它整句本来就是要背的原文。
 *
 * 规则照抄挖空，只是长度上限更短：
 *   【有内容】     → 一个关键词
 *   【】          → 空标记，当普通文本（点完按钮还没填词的中间态）
 *   【带标点的超长】 → 不算关键词，多半是误包了一整句
 *   【不带标点的长术语】 → 放宽到 30 字，时期名这类整段名称照样算
 *   【嵌套】      → 只认内层，外层当普通文本
 */

export interface Mark {
  /** 标记类别：不填 = 关键词【】；隐藏段〖〗显式写 "hide" */
  kind?: "kw" | "hide";
  /** 在原文中的起始下标（含左括号） */
  start: number;
  /**
   * 结束下标（不含：指向右括号后一位）
   *
   * ★ 是「不含」的上界，不是「不含右括号」：text.slice(start, end) 拿到的是
   *   整段「【理论】」，右括号在里头。渲染时靠 m.text 取括号内的词，
   *   靠 m.end 把游标推到右括号之后（cardMarkup.ts:101）。
   */
  end: number;
  /** 括号内的词 */
  text: string;
  /** 原始标记文本，如 "【赎买】" */
  raw: string;
}

/** 普通关键词的字数上限 */
const MAX_MARK_LEN = 16;

/** 不含句读的长术语放宽到这里，否则「改革开放和社会主义现代化建设新时期」这种时期名标不上 */
const MAX_TERM_LEN = 30;

/** 命中任一句读就按整句看待，只给短上限（中英文标点都认） */
const SENTENCE_PUNCT_RX = /[，。；！？、,.;!?]/;

/** 字面量正则每次在函数内新建，避免模块级 g 正则共享 lastIndex 互相干扰 */
const MARK_RX_SOURCE = "【([^【】]*)】";

/**
 * 例：
 *   "第一，是【理论】的内在要求"  → [mark("理论", 4, 8)]
 *   "【改革开放和社会主义现代化建设新时期】" → 一个关键词（17 字，无标点）
 *   "【】和【很长很长很长很长很长很长很长很长，整整一句】" → 两个都不算
 */
export function findMarks(text: string): Mark[] {
  const marks: Mark[] = [];
  const rx = new RegExp(MARK_RX_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const content = m[1] ?? "";
    const trimmed = content.trim();
    if (!trimmed) continue;
    const limit = SENTENCE_PUNCT_RX.test(trimmed) ? MAX_MARK_LEN : MAX_TERM_LEN;
    if ([...trimmed].length > limit) continue;
    marks.push({ start: m.index, end: m.index + m[0].length, text: content, raw: m[0] });
  }
  return marks;
}

/** 这段文本里有几个关键词？ */
export function countMarks(text: string): number {
  return findMarks(text).length;
}

/**
 * 隐藏标记〖〗—— 只在遮罩打开时收成 ▢、点一下才揭晓的段落（口诀 / 整句答案）
 *
 *   操作系统的五大功能——口诀：〖作文备存处〗。
 *
 * 与【关键词】互不干扰：关键词是「盯住的词」，隐藏是「背的时候先不给看」。
 * 规则和关键词同一套，只是长度上限放宽：口诀 / 整句都放得下。
 *   〖有内容〗      → 一个隐藏段
 *   〖〗           → 空标记，当普通文本
 *   〖带标点的超长〗 → 不算，普通文本
 *   〖嵌套〗        → 只认内层
 */
export interface HideMark extends Mark {
  kind: "hide";
}

/** 带标点的隐藏段上限 */
const MAX_HIDE_LEN = 40;

/** 不带标点的整句上限 */
const MAX_HIDE_TERM_LEN = 60;

const HIDE_RX_SOURCE = "〖([^〖〗]*)〗";

export function findHides(text: string): HideMark[] {
  const hides: HideMark[] = [];
  const rx = new RegExp(HIDE_RX_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const content = m[1] ?? "";
    const trimmed = content.trim();
    if (!trimmed) continue;
    const limit = SENTENCE_PUNCT_RX.test(trimmed) ? MAX_HIDE_LEN : MAX_HIDE_TERM_LEN;
    if ([...trimmed].length > limit) continue;
    hides.push({
      start: m.index,
      end: m.index + m[0].length,
      text: content,
      raw: m[0],
      kind: "hide",
    });
  }
  return hides;
}

/** 这段文本里有几个隐藏段？ */
export function countHides(text: string): number {
  return findHides(text).length;
}

/** 把合法〖隐藏〗去掉两侧括号、保留内容（搜索 / 单行预览用） */
export function stripHiddenMarks(text: string): string {
  const hides = findHides(text);
  if (hides.length === 0) return text.replace(/[〖〗]/g, "");
  let out = "";
  let at = 0;
  for (const h of hides) {
    out += text.slice(at, h.start).replace(/[〖〗]/g, "");
    out += h.text;
    at = h.end;
  }
  out += text.slice(at).replace(/[〖〗]/g, "");
  return out;
}
