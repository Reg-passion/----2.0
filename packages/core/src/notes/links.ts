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
  Note,
  Subject,
} from "../model/db.ts";
import { cardIndexOf } from "../model/traverse.ts";
import { findAllDescendants } from "../graph/descendants.ts";

/**
 * 收集一张图上「指定分支（或整图）」挂着的笔记卡 id：
 *   - rootId 指向图内真实节点时取它自己 + 全部后代（沿父子线，防环）；否则取全图节点；
 *   - 只收 aliveIds 里真实存在的卡，跨节点重复挂的同一张卡只收第一次；
 *   - 返回顺序按 map.nodes 的先后与各节点 cards 的挂载顺序，稳定可预期。
 */
export function collectBranchCardIds(
  map: MapDoc,
  rootId: string | null,
  aliveIds: ReadonlySet<string>,
  includeBranch = true,
): string[] {
  let scope: Set<string> | null = null;
  if (rootId && map.nodes.some((n) => n.id === rootId)) {
    scope = new Set<string>([rootId]);
    if (includeBranch) for (const id of findAllDescendants(map, rootId)) scope.add(id);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const node of map.nodes) {
    if (scope && !scope.has(node.id)) continue;
    for (const id of node.cards ?? []) {
      if (!id || seen.has(id) || !aliveIds.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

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

/**
 * 遍历本科所有图的节点（章主图 + 子图 + 学科级关联总图）
 *
 * 名字里带 CardLink：它和 model/traverse.ts 里的 walkSubjectNodes 是两回事 ——
 * 那一个只回节点，这个每个节点还带「它在哪一章 / 哪张子图」。同名会让
 * 「import 哪个 walkSubjectNodes」变成猜谜，所以这里改名区分。
 */
export function walkCardLinkSites(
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
  // 总图不属于任何一章：章 id 留空，名字就是它自己
  if (subject.overview) {
    walk(subject.overview, {
      chapterId: "",
      chapterName: "关联总图",
      fileId: null,
      fileName: "关联总图",
    });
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
  walkCardLinkSites(subject, (node) => {
    if (unlinkCard(node, cardId)) dropped++;
  });
  return dropped;
}

/** 这张卡被哪些节点引用（卡库反向入口用） */
// 只给测试用：管理页的「这张卡用在哪」另有汇总入口
export function cardUsage(subject: Subject, cardId: string): CardLinkSite[] {
  const sites: CardLinkSite[] = [];
  walkCardLinkSites(subject, (node, site) => {
    if (node.cards?.includes(cardId)) sites.push(site);
  });
  return sites;
}

/** 节点上挂的卡（按挂载顺序；悬空 id 自动跳过） */
export function cardsOfNode(
  subject: Subject,
  node: Node,
  cardIndex?: Map<string, Card>,
): Card[] {
  const ids = cardIdsOf(node);
  if (ids.length === 0) return [];
  let byId = cardIndex;
  if (!byId) {
    byId = cardIndexOfNotes(subject.notes);
  }
  const out: Card[] = [];
  for (const id of ids) {
    const card = byId.get(id);
    if (card) out.push(card);
  }
  return out;
}

/**
 * 全科卡索引缓存
 *
 * cardsOfNode 不传索引时要扫全科每张卡建一张表 —— 点一次卡片徽标就建一次，
 * 卡一多就白烧。写库是写时复制（整库克隆），notes 这张表的引用每次写库都会换，
 * 缓存跟着换键自动作废，拿不到旧卡。
 */
const noteCardIndexCache = new WeakMap<Record<string, Note>, Map<string, Card>>();

function cardIndexOfNotes(notes: Record<string, Note>): Map<string, Card> {
  const hit = noteCardIndexCache.get(notes);
  if (hit) return hit;
  const idx = cardIndexOf(Object.values(notes));
  noteCardIndexCache.set(notes, idx);
  return idx;
}
