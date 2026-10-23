/**
 * 笔记操作 —— 纯函数，不碰 DOM
 *
 * 结构（2026-10-21 用户确定）：
 *
 *   总笔记（一个章节，如「第三章 社会主义改造理论」）
 *     └─ 多张单问题卡（每张一道简答题 / 一个知识点）
 *
 *   单问题卡
 *     ├─ 正面：question（问题）
 *     └─ 背面：answer（要点，白板）
 *
 * 设计原则：
 *   1. 笔记是独立功能，不依附节点
 *   2. 节点关联笔记只是「快捷入口」，删节点不删笔记
 *   3. 删笔记要清掉所有指向它的节点引用
 */

import type { Card, CardType, Chapter, DB, MapDoc, Node, Note, Subject } from "../model/db.ts";
import { makeBlockId, makeNoteId } from "../model/ids.ts";
import { countHoles } from "../cloze/parse.ts";

// ─────────────────────────── 定位 ───────────────────────────

export function findChapter(db: DB, chapterId: string): Chapter | null {
  for (const subject of Object.values(db.subjects)) {
    const ch = subject.chapters[chapterId];
    if (ch) return ch;
  }
  return null;
}

export function findSubjectOfChapter(db: DB, chapterId: string): Subject | null {
  for (const subject of Object.values(db.subjects)) {
    if (subject.chapters[chapterId]) return subject;
  }
  return null;
}

/** 遍历某一章的所有图（主图 + 所有子图） */
export function forEachMap(chapter: Chapter, fn: (map: MapDoc) => void): void {
  fn(chapter.map);
  for (const sub of Object.values(chapter.subMaps)) fn(sub);
}

/** 在一章里按 id 找节点（含子图） */
export function findNode(chapter: Chapter, nodeId: string): Node | null {
  let found: Node | null = null;
  forEachMap(chapter, (map) => {
    if (found) return;
    const n = map.nodes.find((x) => x.id === nodeId);
    if (n) found = n;
  });
  return found;
}

// ─────────────────────────── 笔记 CRUD ───────────────────────────

/** 新建一份空笔记（总笔记） */
export function createNote(title: string): Note {
  const now = Date.now();
  return {
    id: makeNoteId(),
    title: title.trim() || "未命名笔记",
    cards: [],
    createdAt: now,
    updatedAt: now,
  };
}

/** 新建一张单卡（默认问答卡） */
export function createCard(question = "", answer = "", type: CardType = "basic"): Card {
  const card: Card = {
    id: makeBlockId(),
    question,
    answer,
  };
  if (type === "cloze") card.type = "cloze";
  return card;
}

/** 读卡片类型（旧数据没有 type → 问答卡） */
export function cardType(card: Card): CardType {
  return card.type === "cloze" ? "cloze" : "basic";
}

export function isCardType(v: unknown): v is CardType {
  return v === "basic" || v === "cloze";
}

/** 往笔记里加一张卡 */
export function addCard(
  note: Note,
  question = "",
  answer = "",
  type: CardType = "basic",
): Card {
  const card = createCard(question, answer, type);
  note.cards.push(card);
  note.updatedAt = Date.now();
  return card;
}

/** 删除一张卡 */
export function removeCard(note: Note, cardId: string): boolean {
  const idx = note.cards.findIndex((c) => c.id === cardId);
  if (idx < 0) return false;
  note.cards.splice(idx, 1);
  note.updatedAt = Date.now();
  return true;
}

/** 更新卡的问题（正面） */
export function updateCardQuestion(note: Note, cardId: string, question: string): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  card.question = question;
  note.updatedAt = Date.now();
  return true;
}

/** 更新卡的要点（背面 / 挖空原文） */
export function updateCardAnswer(note: Note, cardId: string, answer: string): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  card.answer = answer;
  note.updatedAt = Date.now();
  return true;
}

/** 切换卡片类型（basic ↔ cloze） */
export function setCardType(note: Note, cardId: string, type: CardType): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  if (type === "cloze") card.type = "cloze";
  else delete card.type;
  note.updatedAt = Date.now();
  return true;
}

/** 切换卡的星标 */
export function toggleCardStar(note: Note, cardId: string): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  if (card.star) delete card.star;
  else card.star = 1;
  note.updatedAt = Date.now();
  return true;
}

/** 移动卡的位置（上移 / 下移） */
export function moveCard(note: Note, cardId: string, direction: -1 | 1): boolean {
  const idx = note.cards.findIndex((c) => c.id === cardId);
  if (idx < 0) return false;
  const next = idx + direction;
  if (next < 0 || next >= note.cards.length) return false;
  const [card] = note.cards.splice(idx, 1);
  note.cards.splice(next, 0, card!);
  note.updatedAt = Date.now();
  return true;
}

// ─────────────────────────── 关联 ───────────────────────────

export function linkNoteToNode(
  subject: Subject,
  chapter: Chapter,
  nodeId: string,
  noteId: string,
): boolean {
  if (!subject.notes[noteId]) return false;
  const node = findNode(chapter, nodeId);
  if (!node) return false;
  node.note = noteId;
  return true;
}

export function unlinkNoteFromNode(chapter: Chapter, nodeId: string): boolean {
  const node = findNode(chapter, nodeId);
  if (!node || !node.note) return false;
  delete node.note;
  return true;
}

/**
 * 删掉一份笔记，并清掉所有指向它的节点引用
 *
 * ★ 关键：先清引用再删笔记，否则界面上会留下点进去就找不到的悬空引用。
 */
export function deleteNote(subject: Subject, noteId: string): boolean {
  if (!subject.notes[noteId]) return false;

  for (const chapter of Object.values(subject.chapters)) {
    forEachMap(chapter, (map) => {
      for (const n of map.nodes) {
        if (n.note === noteId) delete n.note;
      }
    });
  }

  delete subject.notes[noteId];
  return true;
}

/** 查出「哪些节点关联了这份笔记」 */
export function findNodesLinkedTo(
  subject: Subject,
  noteId: string,
): Array<{ chapterId: string; chapterName: string; nodeId: string; nodeText: string }> {
  const out: Array<{ chapterId: string; chapterName: string; nodeId: string; nodeText: string }> = [];

  for (const chapter of Object.values(subject.chapters)) {
    forEachMap(chapter, (map) => {
      for (const n of map.nodes) {
        if (n.note === noteId) {
          out.push({
            chapterId: chapter.id,
            chapterName: chapter.name,
            nodeId: n.id,
            nodeText: n.text,
          });
        }
      }
    });
  }

  return out;
}

// ─────────────────────────── 统计 ───────────────────────────

/** 学科的笔记列表（按更新时间倒序） */
export function listNotes(subject: Subject): Note[] {
  return Object.values(subject.notes).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 笔记是否为空（没有卡，或所有卡的两面都空） */
export function isNoteEmpty(note: Note): boolean {
  return note.cards.every((c) => !c.question.trim() && !c.answer.trim());
}

/** 笔记里有多少张卡 */
export function cardCount(note: Note): number {
  return note.cards.length;
}

export interface NoteStats {
  cards: number;
  basic: number;
  cloze: number;
  holes: number;
  starred: number;
}

/** 笔记统计：卡片数 / 挖空卡数 / 挖空总数 / 星标数 */
export function noteStats(note: Note): NoteStats {
  const stats: NoteStats = { cards: 0, basic: 0, cloze: 0, holes: 0, starred: 0 };
  for (const card of note.cards) {
    stats.cards++;
    if (cardType(card) === "cloze") stats.cloze++;
    else stats.basic++;
    if (card.star) stats.starred++;
    stats.holes += countHoles(card.answer);
  }
  return stats;
}

export interface StudyOrderOptions {
  /** 只背星标卡 */
  starOnly?: boolean;
  /** 打乱顺序 */
  shuffle?: boolean;
  /** 可注入随机源，便于测试 */
  random?: () => number;
}

/**
 * 生成一次背诵的卡片顺序。
 *
 * 每次开始背诵都重新生成，不记录进度——用户明确不要「掌握度」那套。
 */
export function studyCards(note: Note, opts: StudyOrderOptions = {}): Card[] {
  const cards = opts.starOnly ? note.cards.filter((card) => card.star) : note.cards.slice();
  if (!opts.shuffle) return cards;

  const random = opts.random ?? Math.random;
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = cards[i]!;
    cards[i] = cards[j]!;
    cards[j] = tmp;
  }
  return cards;
}
