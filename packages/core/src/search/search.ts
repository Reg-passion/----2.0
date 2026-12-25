/**
 * 全局搜索 —— 纯函数，不碰 DOM
 *
 * 一次搜两处：导图节点 + 随身记卡片。
 *   - 节点：学科 → 章主图 / 子图，以及学科级关联总图
 *   - 卡片：所有学科随身记里的卡（正面 + 背面）
 *
 * 匹配口径与卡库页内搜一致：归一化查询词（normalizeQuery），
 * 卡片走 cardHaystack（去【】、小写），节点走 toPlainText + sides + tags。
 *
 * 排序：主文本命中（节点 text / 卡片 question）排在只在附文命中（sides / tags / answer）的前面；
 * 同分时短文本优先；再按遍历顺序稳定排。
 */

import type { DB } from "../model/db.ts";
import {
  notebookOf,
 normalizeQuery,
  cardHaystack,
  cardQuestionPlain,
  cardType,
} from "../notes/notes.ts";
import { toPlainText } from "../cloze/parse.ts";

export type NodeHit = {
  kind: "node";
  subjectId: string;
  subjectName: string;
  chapterId: string | null;
  subMapId: string | null;
  overview: boolean;
  nodeId: string;
  text: string;
  /** 面包屑，如「政治—毛概 › 第一章 … › 子图名」 */
  path: string;
  score: number;
};

export type CardHit = {
  kind: "card";
  subjectId: string;
  subjectName: string;
  cardId: string;
  question: string;
  answer: string;
  type: "basic" | "cloze";
  chapterName: string | null;
  score: number;
};

export type SearchResult = NodeHit | CardHit;

export interface SearchOutcome {
  items: SearchResult[];
  nodeTotal: number;
  cardTotal: number;
}

const NODE_HAY_CACHE_MAX = 5000;
const nodeHayCache = new Map<string, { main: string; extra: string }>();

function packCacheKey(parts: readonly string[]): string {
  let out = "";
  for (const p of parts) out += `${p.length}:${p}`;
  return out;
}

function plainNodeHay(node: { text: string; sides?: string[]; tags?: string[] }): {
  main: string;
  extra: string;
} {
  const sidesRaw = node.sides ?? [];
  const tagsRaw = node.tags ?? [];
  // 按原文缓存：导图节点在 store 每次写库后也会换对象引用，按对象缓存同样会每键失效
  const key = packCacheKey([node.text, ...sidesRaw, "\u0000tags", ...tagsRaw]);
  const hit = nodeHayCache.get(key);
  if (hit) return hit;
  const main = toPlainText(node.text).replace(/[【】]/g, "").toLowerCase();
  // 答案区里的【关键词】括号只是标记，搜「关键词」不该被括号卡住；多块答案都进检索
  const sides = sidesRaw.map((s) => s.replace(/[【】]/g, "")).join(" ");
  const extra = `${sides} ${tagsRaw.join(" ")}`.toLowerCase();
  const entry = { main, extra };
  if (nodeHayCache.size >= NODE_HAY_CACHE_MAX) nodeHayCache.clear();
  nodeHayCache.set(key, entry);
  return entry;
}

export function searchAll(db: DB, raw: string, limitPerGroup = 20): SearchOutcome {
  const q = normalizeQuery(raw);
  if (!q) return { items: [], nodeTotal: 0, cardTotal: 0 };

  const nodes: NodeHit[] = [];
  const cards: CardHit[] = [];

  const subjectIds = db.subjectOrder.filter((id) => db.subjects[id]);
  for (const sid of subjectIds) {
    const subject = db.subjects[sid]!;

    // ── 导图节点 ──
    for (const cid of subject.order) {
      const chapter = subject.chapters[cid];
      if (!chapter) continue;
      const visit = (nodesList: { id: string; text: string; sides?: string[]; tags?: string[] }[], subMapId: string | null, subName: string | null): void => {
        const basePath = subName
          ? `${subject.name} › ${chapter.name} › ${subName}`
          : `${subject.name} › ${chapter.name}`;
        for (const n of nodesList) {
          const { main, extra } = plainNodeHay(n);
          const hitMain = main.includes(q);
          const hitExtra = !hitMain && extra.includes(q);
          if (!hitMain && !hitExtra) continue;
          nodes.push({
            kind: "node",
            subjectId: sid,
            subjectName: subject.name,
            chapterId: cid,
            subMapId,
            overview: false,
            nodeId: n.id,
            text: n.text,
            path: basePath,
            score: hitMain ? 2 : 1,
          });
        }
      };
      visit(chapter.map.nodes, null, null);
      for (const fid of chapter.subMapOrder) {
        const sub = chapter.subMaps[fid];
        if (sub) visit(sub.nodes, fid, sub.name);
      }
    }
    if (subject.overview) {
      for (const n of subject.overview.nodes) {
        const { main, extra } = plainNodeHay(n);
        const hitMain = main.includes(q);
        const hitExtra = !hitMain && extra.includes(q);
        if (!hitMain && !hitExtra) continue;
        nodes.push({
          kind: "node",
          subjectId: sid,
          subjectName: subject.name,
          chapterId: null,
          subMapId: null,
          overview: true,
          nodeId: n.id,
          text: n.text,
          path: `${subject.name} › 关联总图`,
          score: hitMain ? 2 : 1,
        });
      }
    }

    // ── 随身记卡片 ──
    const note = notebookOf(subject);
    if (note) {
      const chapterNames = new Map<string, string>();
      for (const c of note.chapters ?? []) chapterNames.set(c.id, c.name);
      for (const card of note.cards) {
        const hay = cardHaystack(card);
        if (!hay.includes(q)) continue;
        const qPlain = cardQuestionPlain(card);
        const hitQ = qPlain.includes(q);
        cards.push({
          kind: "card",
          subjectId: sid,
          subjectName: subject.name,
          cardId: card.id,
          question: card.question,
          answer: card.answer,
          type: cardType(card),
          chapterName: card.chapterId ? chapterNames.get(card.chapterId) ?? null : null,
          score: hitQ ? 2 : 1,
        });
      }
    }
  }

  nodes.sort((a, b) => b.score - a.score || a.text.length - b.text.length);
  cards.sort(
    (a, b) =>
      b.score - a.score ||
      a.question.length + a.answer.length - (b.question.length + b.answer.length),
  );

  const nodeTotal = nodes.length;
  const cardTotal = cards.length;
  const items: SearchResult[] = [...nodes.slice(0, limitPerGroup), ...cards.slice(0, limitPerGroup)];
  return { items, nodeTotal, cardTotal };
}
