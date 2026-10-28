/**
 * 节点 ↔ 随身记卡片 的关联（多对多）
 *
 * 引用只记在节点上（Node.cards），卡库不存反向引用：
 *   - 同一张卡可以被多个节点共用
 *   - 删节点不用清理；删卡时扫一遍本科的图摘掉引用
 *   - 「这张卡挂在哪」按需遍历算出来，不会出现两份引用对不上
 */

import type {
  Card,
  Chapter,
  ChapterId,
  FileId,
  MapDoc,
  Node,
  NodeId,
  Subject,
} from "../model/db.ts";

/** 一个关联位置：节点 + 它在哪一章 / 哪张子图 */
export interface CardLinkSite {
  nodeId: NodeId;
  /** 节点文字（跳转列表里给人看） */
  text: string;
  chapterId: ChapterId;
  chapterName: string;
  /** null = 章主图 */
  fileId: FileId | null;
  /** 主图时是「章主图」，子图时是子图名 */
  fileName: string;
}

/** 遍历本科所有图的节点（主图 + 子图） */
export function walkSubjectNodes(
  subject: Subject,
  fn: (node: Node, site: CardLinkSite) => void,
): void {
  const walk = (map: MapDoc, site: Omit<CardLinkSite, "nodeId" | "text">): void => {
    for (const node of map.nodes) {
      fn(node, { ...site, nodeId: node.id, text: node.text });
    }
  };

  for (const chapter of Object.values(subject.chapters)) {
    const base = { chapterId: chapter.id, chapterName: chapter.name };
    walk(chapter.map, { ...base, fileId: null, fileName: "章主图" });
    for (const sub of Object.values(chapter.subMaps)) {
      walk(sub, { ...base, fileId: sub.id, fileName: sub.name });
    }
  }
}

/** 节点挂着的卡 id（去重后的副本，避免调用方改到原数组） */
export function cardIdsOf(node: Node): string[] {
  return node.cards ? [...new Set(node.cards)] : [];
}

/** 关联一张卡；已经挂过就返回 false */
export function linkCard(node: Node, cardId: string): boolean {
  if (!cardId) return false;
  const ids = cardIdsOf(node);
  if (ids.includes(cardId)) return false;
  ids.push(cardId);
  node.cards = ids as Node["cards"];
  return true;
}

/** 解除关联；没挂过就返回 false */
export function unlinkCard(node: Node, cardId: string): boolean {
  if (!node.cards) return false;
  const rest = node.cards.filter((id) => id !== cardId);
  if (rest.length === node.cards.length) return false;
  if (rest.length === 0) delete node.cards;
  else node.cards = rest;
  return true;
}

/** 批量改成指定集合（选卡弹层确认时用） */
export function setNodeCards(node: Node, cardIds: string[]): boolean {
  const next = [...new Set(cardIds.filter(Boolean))];
  const prev = cardIdsOf(node);
  if (next.length === prev.length && next.every((id, i) => id === prev[i])) return false;
  if (next.length === 0) delete node.cards;
  else node.cards = next as Node["cards"];
  return true;
}

/** 删卡后扫全科，把这张卡的引用摘干净；返回摘掉了几处 */
export function dropCardRefs(subject: Subject, cardId: string): number {
  let dropped = 0;
  walkSubjectNodes(subject, (node) => {
    if (unlinkCard(node, cardId)) dropped++;
  });
  return dropped;
}

/** 这张卡被哪些节点引用（卡库反向入口用） */
export function cardUsage(subject: Subject, cardId: string): CardLinkSite[] {
  const sites: CardLinkSite[] = [];
  walkSubjectNodes(subject, (node, site) => {
    if (node.cards?.includes(cardId)) sites.push(site);
  });
  return sites;
}

/** 节点上挂的卡（按挂载顺序；悬空 id 自动跳过） */
export function cardsOfNode(subject: Subject, node: Node): Card[] {
  const ids = cardIdsOf(node);
  if (ids.length === 0) return [];
  const byId = new Map<string, Card>();
  for (const note of Object.values(subject.notes)) {
    for (const card of note.cards) byId.set(card.id, card);
  }
  const out: Card[] = [];
  for (const id of ids) {
    const card = byId.get(id);
    if (card) out.push(card);
  }
  return out;
}
