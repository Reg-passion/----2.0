/**
 * 一卡多问检测与非强制拆卡 —— 纯函数，零 DOM
 *
 * 安全原则：
 *   - 只在题干有 ≥2 个完整问句时提示拆卡，绝不自动执行；
 *   - 拆卡落库时第 1 张子卡沿用原卡 id：原节点引用和回炉排期键自然保留；
 *   - 其余子卡发新 id，继承星标、章节归属与 parenOpen 设置；
 *   - 节点上原来挂着原卡 id 的，自动在原位置后补上新子卡 id（各节点引用的子卡齐全）；
 *   - 整批只改 note.cards 与相关 node.cards，由外层一次 mutateDB（record=true）包住，Ctrl+Z 一步退。
 */

import type { Card, CardType, Note, Subject } from "../model/db.ts";
import { createCard, cardType } from "./notes.ts";
import { setNodeCards, walkCardLinkSites } from "./links.ts";
import { isLayeredAnswerText, parseLayeredAnswer, serializeLayeredAnswer } from "./layeredAnswer.ts";

export interface SplitChildSpec {
  question: string;
  answer: string;
  type: CardType;
}

/** 从题干提取 ≥2 个独立问句；不足 2 个返回空数组（表示不构成「多问题题干」） */
export function detectMultiQuestions(question: string): string[] {
  const norm = (question || "").replace(/\s+/g, " ").trim();
  if (!norm) return [];
  const matches = norm.match(/[^？?]+[？?]/g) ?? [];
  const qs = matches.map((s) => s.trim()).filter((s) => s.replace(/[？?\s]/g, "").length >= 2);
  // 末尾若有没以问号收尾的追问尾句且足够长，忽略（避免把落款/说明当第三问）
  return qs.length >= 2 ? qs : [];
}

/** 把普通纯文本答案按编号分块（①… / 1. … / （1）…），非编号续行并入前一块 */
function plainAnswerBlocks(answer: string): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  for (const raw of (answer || "").replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const starts = /^(?:[①-⑳]|\d{1,2}[.、]|[（(]\d{1,2}[)）])/.test(line);
    if (starts && cur.length > 0) {
      blocks.push(cur.join("\n"));
      cur = [line];
    } else {
      cur.push(line);
    }
  }
  if (cur.length > 0) blocks.push(cur.join("\n"));
  return blocks;
}

/**
 * 生成拆卡建议稿（纯函数，不修改原卡）：
 *   优先按顺序把「第 i 问 ↔ 第 i 块要点」配对；对不上号数时给每张子卡预填完整原答案（绝不丢内容），
 *   交由界面预览框让用户确认/删改后再执行。
 */
/** 挖空卡拆卡：优先按 ①/1. 编号块拆（「标签：正文」把标签提到子卡语境），否则按句读拆；子卡一律保持挖空卡 */
function suggestClozeSplit(card: Card): SplitChildSpec[] {
  const ctx = card.question.trim();
  const blocks = plainAnswerBlocks(card.answer);
  if (blocks.length >= 2) {
    return blocks.map((block) => {
      const m = block.match(/^(?:[①-⑳]|\d{1,2}[.、]|[（(]\d{1,2}[)）])[\t ]*([^：:\n]{1,20})[：:]\s*([\s\S]*)$/);
      const label = m ? m[1]!.trim() : "";
      const rest = m ? m[2]! : block;
      return {
        question: label || ctx,
        answer: rest,
        type: "cloze" as const,
      };
    });
  }
  const chunks = (card.answer || "").match(/[^。；]+[。；]?/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
  if (chunks.length >= 2) {
    return chunks.map((chunk) => ({ question: ctx, answer: chunk, type: "cloze" as const }));
  }
  return [{ question: card.question, answer: card.answer, type: "cloze" }];
}

export function suggestCardSplit(card: Card): SplitChildSpec[] {
  if (cardType(card) === "cloze") return suggestClozeSplit(card);
  const qs = detectMultiQuestions(card.question);
  const fallbackQs = qs.length >= 2 ? qs : [card.question.trim()].filter(Boolean);
  const type = cardType(card);
  const fullAns = card.answer;

  if (fallbackQs.length < 2) return [{ question: card.question, answer: fullAns, type }];

  // 分层问答卡且得分点数恰好等于问题数：一一配对，总纲放首卡、补充放末卡，全部信息完整保留不重复
  if (type === "basic" && isLayeredAnswerText(card.answer)) {
    const layers = parseLayeredAnswer(card.answer)!;
    if (layers.points.length === fallbackQs.length) {
      return fallbackQs.map((q, i) => ({
        question: q,
        answer: serializeLayeredAnswer({
          summary: i === 0 ? layers.summary : "",
          points: [layers.points[i]!],
          extra: i === layers.points.length - 1 ? layers.extra : "",
        }),
        type,
      }));
    }
  }

  // 普通编号要点且块数等于问题数：按顺序配对（剥不剥编号都保留原文，这里保留编号以外的块原文）
  if (type === "basic") {
    const blocks = plainAnswerBlocks(card.answer);
    if (blocks.length === fallbackQs.length) {
      return fallbackQs.map((q, i) => ({ question: q, answer: blocks[i]!, type }));
    }
  }

  // 数量对不上：预填完整原答案保证零丢失，用户在预览里删改
  return fallbackQs.map((q) => ({ question: q, answer: fullAns, type }));
}

function applyCardType(card: Card, type: CardType): void {
  if (type === "cloze") card.type = "cloze";
  else delete card.type;
}

export interface CardSplitResult {
  /** 全部新卡序列里的 id（第 0 个就是原卡 id） */
  ids: string[];
}

/**
 * 在 draft 内原地执行拆卡（供 main 在一次 record=true 的 mutateDB 里调用）：
 * 校验不合格返回 null，不动任何字段、不改 updatedAt。
 */
export function applyCardSplit(
  note: Note,
  subject: Subject,
  cardId: string,
  children: readonly SplitChildSpec[],
): CardSplitResult | null {
  if (!Array.isArray(children) || children.length < 2) return null;
  const clean = children
    .map((c) => ({ question: (c?.question || "").trim(), answer: c?.answer ?? "", type: c?.type === "cloze" ? "cloze" as const : "basic" as const }))
    // 问题或答案至少一边非空即有效：预览里用户把某问的「问题」清空只留答案时，不该被静默剔掉
    .filter((c) => c.question.length > 0 || c.answer.trim().length > 0);
  if (clean.length < 2) return null;

  const idx = note.cards.findIndex((c) => c.id === cardId);
  if (idx < 0) return null;
  const source = note.cards[idx]!;

  // 第 1 张保留原卡对象上的 id / star / chapterId / parenOpen 等元字段，只换题干与答案文本和卡型
  const first: Card = { ...source, question: clean[0]!.question, answer: clean[0]!.answer };
  applyCardType(first, clean[0]!.type);

  const rest = clean.slice(1).map((spec) => {
    const c = createCard(spec.question, spec.answer, spec.type);
    if (source.star) c.star = source.star;
    if (source.chapterId) c.chapterId = source.chapterId;
    if (source.parenOpen) c.parenOpen = 1;
    return c;
  });

  const all = [first, ...rest];
  const allIds = all.map((c) => c.id);
  note.cards.splice(idx, 1, ...all);

  // 导图节点挂接：凡原节点挂了原卡（=第 1 张子卡 id）的，在原 id 后面跟上其余新子卡 id 并去重
  const extraIds = allIds.slice(1);
  if (extraIds.length > 0) {
    walkCardLinkSites(subject, (node) => {
      if (!node.cards || !node.cards.includes(cardId)) return;
      const next: string[] = [];
      for (const id of node.cards) {
        next.push(id);
        if (id === cardId) for (const eid of extraIds) next.push(eid);
      }
      setNodeCards(node, next);
    });
  }

  note.updatedAt = Date.now();
  return { ids: allIds };
}
