/**
 * 导图与内容库的共享遍历
 *
 * normalize / merge / export / prune / overview 原来各自写一份「遍历全库节点」，
 * 漏算总图或子图时口径就会分叉。统一走这里。
 */

import type { Card, Chapter, DB, MapDoc, Node, Note, Subject } from "./db.ts";

export function walkMapNodes(map: MapDoc, fn: (node: Node) => void): void {
  for (const node of map.nodes) fn(node);
}

/** 一章的所有图：章主图 + 子图 */
export function walkChapterNodes(chapter: Chapter, fn: (node: Node) => void): void {
  walkMapNodes(chapter.map, fn);
  for (const sub of Object.values(chapter.subMaps)) walkMapNodes(sub, fn);
}

/** 一科的所有节点（默认含关联总图，传 includeOverview: false 只看各章） */
export function walkSubjectNodes(
  subject: Subject,
  fn: (node: Node) => void,
  opts: { includeOverview?: boolean } = {},
): void {
  for (const chapter of Object.values(subject.chapters)) {
    walkChapterNodes(chapter, fn);
  }
  if ((opts.includeOverview ?? true) && subject.overview) walkMapNodes(subject.overview, fn);
}

/** 全库存活节点 id 集合 */
export function collectAliveNodeIds(db: DB): Set<string> {
  const alive = new Set<string>();
  for (const subject of Object.values(db.subjects)) {
    if (subject.overview) {
      for (const node of subject.overview.nodes) alive.add(node.id);
    }
    for (const chapter of Object.values(subject.chapters)) {
      for (const node of chapter.map.nodes) alive.add(node.id);
      for (const sub of Object.values(chapter.subMaps)) {
        for (const node of sub.nodes) alive.add(node.id);
      }
    }
  }
  return alive;
}

/** 一批随身记里存活的随身记 id 与卡片 id */
export function collectAliveNotes(notes: Iterable<Note>): {
  noteIds: Set<string>;
  cardIds: Set<string>;
} {
  const noteIds = new Set<string>();
  const cardIds = new Set<string>();
  for (const note of notes) {
    noteIds.add(note.id);
    for (const card of note.cards) cardIds.add(card.id);
  }
  return { noteIds, cardIds };
}

/** 卡片 id → 卡 的索引（按 note 顺序覆盖同名 id，与旧行为一致） */
export function cardIndexOf(notes: Iterable<Note>): Map<string, Card> {
  const byId = new Map<string, Card>();
  for (const note of notes) {
    for (const card of note.cards) byId.set(card.id, card);
  }
  return byId;
}
