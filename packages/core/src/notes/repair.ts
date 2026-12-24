/**
 * 卡片背诵兜底与批量修卡 —— 纯函数，零 DOM
 *
 * 解决两类「假遮挡」：
 *  1. 挖空卡（type = cloze）一个合法挖空（）都没有：背诵时若按挖空卡单面渲染，会把整段答案直接亮出来。
 *     → studyCardType() 在背诵 / 复习抽背场景把它归为问答卡（正面看问题、翻面才见答案）。
 *  2. 批量把空挖空卡转回问答卡、或用「分点辅助挖空」生成建议括号：一律走纯函数，由界面预览确认后再落库，
 *     不静默替用户决定挖哪里（与 parse.ts「手工括号优先」原则一致）。
 */

import type { Card, CardType, Note } from "../model/db.ts";
import { countHoles } from "../cloze/parse.ts";
import { cardType } from "./notes.ts";

/** 这张卡是不是「0 挖空的挖空卡」 */
export function isEmptyCloze(card: Pick<Card, "type" | "answer">): boolean {
  return card.type === "cloze" && countHoles(card.answer) === 0;
}

/**
 * 背诵 / 复习抽背时实际按哪种卡型渲染：
 * 0 挖空的挖空卡按 basic 走（正面问题 → 翻面看答案），杜绝把答案全文摊在屏幕上。
 */
export function studyCardType(card: Pick<Card, "type" | "answer">): CardType {
  if (isEmptyCloze(card)) return "basic";
  return card.type === "cloze" ? "cloze" : "basic";
}

/** 统计某章（或整库）里 0 挖空挖空卡的数量 */
export function countEmptyClozes(note: Note, chapterId?: string | null): number {
  let n = 0;
  for (const card of note.cards) {
    if (chapterId && card.chapterId !== chapterId) continue;
    if (isEmptyCloze(card)) n++;
  }
  return n;
}

/**
 * 把空挖空卡转成问答卡的字段补丁：answer 原文一字不动；question 非空则保留，
 * question 为空时用答案首行截断生成提示题干（保证翻面后才看答案）。
 */
export function toBasicPatch(card: Pick<Card, "question" | "answer">): {
  type: "basic";
  question: string;
  answer: string;
} {
  let question = card.question.trim();
  if (!question) {
    const firstLine = card.answer.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
    const short = firstLine.length > 18 ? firstLine.slice(0, 18) + "…" : firstLine;
    question = short ? `请默写：${short}` : "请回忆并默写本卡内容";
  }
  return { type: "basic", question, answer: card.answer };
}

/** 行首 / 分点首的编号前缀（不包进挖空里） */
const SEG_PREFIX_RX = /^\s*(?:[①-⑳]|\d{1,2}[.、．]|[（(]\d{1,2}[）)]|第[一二三四五六七八九十百]+[，、.．]?)\s*/;

/**
 * 把一行切成「可独立处理的分点小段」：
 *   - 遇到 ①②… 切分（保住①在段首）；
 *   - 句末分号 ； 处切段（保住；在段尾）——处理一行里连写好几个分点的原文。
 */
function splitSegments(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    const nextChar = line[i + 1] ?? "";
    // ①② 不在段首时切开（下标 > start 且是圈号）
    const isCircled = ch >= "①" && ch <= "⑳";
    if (i > start && isCircled) {
      out.push(line.slice(start, i));
      start = i;
      continue;
    }
    if ((ch === "；" || ch === ";") && i + 1 < line.length && nextChar.trim() !== "") {
      out.push(line.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

/** 对单个小段正文给出建议挖空的文本（不含编号与尾分号） */
function wrapBody(body: string): string {
  // 1. 有「标签：内容」或「标签——内容」：挖说明性内容部分（最贴简答题考法）
  const sepMatch = body.match(/^(.*[：:——])([^：:——]{2,40})$/);
  if (sepMatch && !/[，,]/.test(sepMatch[2] ?? "")) {
    return `${sepMatch[1]}（${(sepMatch[2] ?? "").trim()}）`;
  }
  // 内容里有顿号/逗号时，整段说明仍可能是答案（如六个必须坚持：人民至上、自信自立…）——≤40字照样整段挖内容
  const colonMatch = body.match(/^(.*：)([^：]{2,40})$/);
  if (colonMatch) {
    return `${colonMatch[1]}（${(colonMatch[2] ?? "").trim()}）`;
  }
  // 2. 含引号术语「“…”」或书名号《…》（2–18字）：挖这些精确提法
  const quoteRx = /“[^”\n]{2,18}”|《[^》\n]{2,18}》/g;
  if (quoteRx.test(body)) {
    return body.replace(new RegExp(quoteRx.source, "g"), (m) => `（${m}）`);
  }
  // 3. 短句（≤20字）整段挖（如「世界百年未有之大变局加速演进」）
  const len = [...body].length;
  if (len <= 20) return `（${body}）`;
  // 4. 长句：优先挖第一个逗号前的子句（4–20字），否则取前 12 字
  const commaIdx = body.search(/[，,]/);
  if (commaIdx >= 4 && commaIdx <= 20) return `（${body.slice(0, commaIdx)}）${body.slice(commaIdx)}`;
  return `（${[...body].slice(0, 12).join("")}）${[...body].slice(12).join("")}`;
}

/**
 * 分点辅助挖空「建议稿」：把生成的文本交给界面放进可编辑预览框，用户确认/改括号后才写回。
 * 已有合法挖空的段原样不动；返回新增挖空个数 added（added = 0 时 text 与原串一致）。
 */
export function suggestClozeText(answer: string): { text: string; added: number } {
  if (!answer.trim()) return { text: answer, added: 0 };
  let added = 0;
  const outLines = answer.split("\n").map((line) => {
    if (!line.trim() || countHoles(line) > 0) return line;
    return splitSegments(line)
      .map((seg) => {
        if (!seg.trim()) return seg;
        const prefixMatch = seg.match(SEG_PREFIX_RX);
        const prefix = prefixMatch ? prefixMatch[0] : "";
        const afterPrefix = seg.slice(prefix.length);
        const tailMatch = afterPrefix.match(/\s*[；;。]\s*$/);
        const tail = tailMatch ? tailMatch[0] : "";
        const body = afterPrefix.slice(0, afterPrefix.length - tail.length).trim();
        if (!body || countHoles(body) > 0) return seg;
        const wrapped = wrapBody(body);
        // 真的包出了洞才计数（防御 wrapBody 未来改规则没包上）
        const before = countHoles(seg);
        const after = countHoles(wrapped);
        if (after > before) added += after - before;
        return `${prefix}${wrapped}${tail}`;
      })
      .join("");
  });
  return { text: outLines.join("\n"), added };
}

/**
 * 老录入习惯兜底：一张「0 个全角洞的挖空卡」里如果写的是英文半角括号（如 (全面的)），
 * 把非纯数字、≤20字的半角括号转成中文（）使它成为真挖空卡；转完仍无洞则返回 null（交给转问答卡）。
 * 只在 0 洞的挖空卡上调用：普通问答卡里的「尤轩(1).png」这类文件名括号绝不被误改。
 */
export function suggestFullWidthFromHalf(answer: string): string | null {
  if (countHoles(answer) > 0) return null;
  const next = answer.replace(/\(([^()\n]{1,20})\)/g, (raw, inner: string) => {
    const t = inner.trim();
    if (!t || /^\d{1,4}$/.test(t)) return raw;
    return `（${inner}）`;
  });
  return countHoles(next) > 0 ? next : null;
}

export interface CardRepairOp {
  cardId: string;
  /** 指定新卡型（basic 会 delete card.type，与 setCardType 一致） */
  type?: CardType;
  question?: string;
  answer?: string;
  /** 摘掉星标（不管原来是单星还是双星） */
  clearStar?: boolean;
}

/**
 * 批量修卡（供 main 在一次 mutateDB 里调用）：只改存在的卡、只记实际发生变化的张数。
 * 返回真正改动的卡片张数；返回 0 时不动 updatedAt。
 */
export function applyCardRepairs(note: Note, ops: CardRepairOp[]): number {
  const byId = new Map<string, Card>();
  for (const c of note.cards) byId.set(c.id, c);

  let changed = 0;
  for (const op of ops) {
    const card = byId.get(op.cardId);
    if (!card) continue;
    let touched = false;
    if (op.type !== undefined && cardType(card) !== op.type) {
      if (op.type === "cloze") card.type = "cloze";
      else delete card.type;
      touched = true;
    }
    if (op.question !== undefined && card.question !== op.question) {
      card.question = op.question;
      touched = true;
    }
    if (op.answer !== undefined && card.answer !== op.answer) {
      card.answer = op.answer;
      touched = true;
    }
    if (op.clearStar && card.star) {
      delete card.star;
      touched = true;
    }
    if (touched) changed++;
  }
  if (changed > 0) note.updatedAt = Date.now();
  return changed;
}

/**
 * 生成批量修复预览要用的操作清单（不改库本身）：
 * 范围内所有 0 挖空挖空卡转 basic（带保留题干），可选顺带清掉这些卡的星标。
 */
export function buildEmptyClozeFixOps(
  note: Note,
  chapterId: string | null,
  clearStar: boolean,
): CardRepairOp[] {
  const ops: CardRepairOp[] = [];
  for (const card of note.cards) {
    if (chapterId && card.chapterId !== chapterId) continue;
    const empty = isEmptyCloze(card);
    const clearThisStar = Boolean(clearStar && card.star);
    if (!empty && !clearThisStar) continue;
    const op: CardRepairOp = { cardId: card.id };
    if (empty) {
      const p = toBasicPatch(card);
      op.type = "basic";
      op.question = p.question;
      op.answer = p.answer;
    }
    if (clearThisStar) op.clearStar = true;
    ops.push(op);
  }
  return ops;
}
