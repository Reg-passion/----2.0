/**
 * 随身记操作 —— 纯函数，不碰 DOM
 *
 * 结构（2026-10-26 用户确定）：
 *
 *   科目（如「政治」）
 *     └─ 一本随身记 = 多张单问题卡连续排列，不分份
 *
 *   单问题卡
 *     ├─ 正面：question（问题）
 *     └─ 背面：answer（要点，白板）
 *
 * 旧数据的多份笔记由 normalizeDB 按 createdAt 升序并成本科随身记，卡一张不丢。
 *
 * 设计原则：
 *   1. 随身记是独立功能，不依附节点
 *   2. 节点上的 note 字段只是遗留的快捷引用，不参与本模块逻辑
 */

import type { Card, CardType, Note, NoteChapter, Subject } from "../model/db.ts";
import { makeBlockId, makeNoteChapterId, makeNoteId } from "../model/ids.ts";
import { countHoles, toPlainText } from "../cloze/parse.ts";

// ─────────────────────────── 随身记定位 ───────────────────────────

/** 科目的随身记（每科恰好一本，normalizeDB 保证；没有 = 还没记过） */
export function notebookOf(subject: Subject): Note | null {
  for (const note of Object.values(subject.notes)) return note;
  return null;
}

/** 没有就建一本（惰性：首卡落库才出现，导出里不至于人手一本空随身记） */
export function ensureNotebook(subject: Subject): Note {
  const existing = notebookOf(subject);
  if (existing) return existing;
  const note = createNote("随身记");
  subject.notes[note.id] = note;
  return note;
}

// ─────────────────────────── 卡片 CRUD ───────────────────────────

/** 新建一本随身记 */
export function createNote(title: string): Note {
  const now = Date.now();
  return {
    id: makeNoteId(),
    title: title.trim() || "随身记",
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

/**
 * 一张卡拿来比字的样子：正面 + 背面，扒掉（）【】标记再小写
 *
 * 卡库页内搜和「节点挂卡」选择器共用这一份，两个入口搜同一个词才会有同一个结果。
 *
 * ★ 结果按卡对象缓存（WeakMap），键是正反面原文。
 * 搜索是「每 160ms 抖一次，每次把所有卡重算一遍」，而 plainForSearch 要跑正则 + 小写；
 * 一张卡在两次按键之间根本没变，重算纯属白烧。缓存键取原文，所以卡被就地改过也会自动失效；
 * 卡对象换了新引用（store 的写时复制）就自然丢掉旧缓存，不用手动清。
 */
const haystackCache = new WeakMap<Card, { q: string; a: string; hay: string }>();

export function cardHaystack(card: Card): string {
  const hit = haystackCache.get(card);
  if (hit && hit.q === card.question && hit.a === card.answer) return hit.hay;
  const hay = `${plainForSearch(card.question)}\n${plainForSearch(card.answer)}`;
  haystackCache.set(card, { q: card.question, a: card.answer, hay });
  return hay;
}

/** 搜索词归一化；返回空串表示没在搜 */
export function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

function plainForSearch(text: string): string {
  return toPlainText(text).replace(/[【】]/g, "").toLowerCase();
}

/** 往随身记里加一张卡 */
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

/**
 * 把卡挪到绝对位置（拖拽排序用）
 *
 * toIndex 是「抽出来之后」的目标下标，和 DOM 里 insertBefore 的直觉一致：
 * 3 张卡把第 1 张拖到末尾，toIndex = 2。越界一律夹回有效区间，
 * 拖拽落点算出来带小数、或列表刚被并发改过时，调用方不用自己再夹。
 */
export function moveCardTo(note: Note, cardId: string, toIndex: number): boolean {
  const idx = note.cards.findIndex((c) => c.id === cardId);
  if (idx < 0) return false;

  const last = note.cards.length - 1;
  const target = Math.max(0, Math.min(last, Math.trunc(toIndex)));
  if (target === idx) return false;

  const [card] = note.cards.splice(idx, 1);
  note.cards.splice(target, 0, card!);
  note.updatedAt = Date.now();
  return true;
}

// ─────────────────────────── 章节细分 ───────────────────────────

/**
 * 章节是「总卡库之上的分组名」，不是另一本笔记：
 * 卡仍按原顺序住在 note.cards 里，chapterId 只是一个归属标记。
 *
 * 一张卡最多归一 章 —— 按章背诵和芯片计数都靠这一条才不用去重。
 * 旧卡不强制分章（用户 2026-10-30 明确「跳过」），「未分章」随时能筛。
 */

/** 已有章节；没分过章时是空数组 */
export function chaptersOf(note: Note): NoteChapter[] {
  return note.chapters ?? [];
}

/** 建一章，可顺带把挑中的卡归进去 */
export function createChapter(
  note: Note,
  name: string,
  cardIds: Iterable<string> = [],
): NoteChapter {
  const chapter: NoteChapter = { id: makeNoteChapterId(), name: name.trim() || "未命名章节" };
  (note.chapters ??= []).push(chapter);
  assignToChapter(note, cardIds, chapter.id);
  note.updatedAt = Date.now();
  return chapter;
}

/** 改名；空名不落库（由调用方提示） */
export function renameChapter(note: Note, chapterId: string, name: string): boolean {
  const chapter = chaptersOf(note).find((c) => c.id === chapterId);
  const next = name.trim();
  if (!chapter || !next) return false;
  chapter.name = next;
  note.updatedAt = Date.now();
  return true;
}

/** 删章不删卡：成员卡摘掉归属标记，回到「未分章」 */
export function deleteChapter(note: Note, chapterId: string): boolean {
  const list = note.chapters;
  if (!list) return false;
  const idx = list.findIndex((c) => c.id === chapterId);
  if (idx < 0) return false;
  list.splice(idx, 1);
  if (list.length === 0) delete note.chapters;
  for (const card of note.cards) {
    if (card.chapterId === chapterId) delete card.chapterId;
  }
  note.updatedAt = Date.now();
  return true;
}

/**
 * 批量归章；chapterId = null 表示移出（回到未分章）
 *
 * 返回真正改了几张卡：已经在该章的不重复写，章节不存在则一张不动。
 */
export function assignToChapter(
  note: Note,
  cardIds: Iterable<string>,
  chapterId: string | null,
): number {
  if (chapterId !== null && !chaptersOf(note).some((c) => c.id === chapterId)) return 0;
  const ids = new Set(cardIds);
  let changed = 0;
  for (const card of note.cards) {
    if (!ids.has(card.id)) continue;
    if ((card.chapterId ?? null) === chapterId) continue;
    if (chapterId === null) delete card.chapterId;
    else card.chapterId = chapterId;
    changed++;
  }
  if (changed > 0) note.updatedAt = Date.now();
  return changed;
}

/** 这一章里的卡（保持总库顺序） */
export function cardsInChapter(note: Note, chapterId: string): Card[] {
  return note.cards.filter((card) => card.chapterId === chapterId);
}

// ─────────────────────────── 快捷成卡 ───────────────────────────

/**
 * 一段随手写下的文字 → 一张卡（快捷输入条和粘贴导入共用同一套判断）
 *
 *   含（…）挖空           → 挖空卡，整段是原文
 *   首行像问句 / 是标题   → 问答卡，首行当问题、其余当答案
 *   其余                  → 问答卡，整段当答案（问题之后补）
 */
export function cardFromText(text: string, isHeading = false): Card {
  const t = text.trim();
  if (countHoles(t) > 0) return createCard("", t, "cloze");

  const lines = t
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines[0] ?? "";
  const looksLikeQuestion =
    /[？?]$/.test(first) ||
    isHeading ||
    /^(简述|为什么|如何|怎样|谈谈|试述|说明|分析|论述)/.test(first);

  if (looksLikeQuestion) {
    return createCard(first, lines.slice(1).join("\n"), "basic");
  }
  return createCard("", t, "basic");
}

// ─────────────────────────── 统计 ───────────────────────────

export interface NoteStats {
  cards: number;
  basic: number;
  cloze: number;
  holes: number;
  starred: number;
}

/** 随身记统计：卡片数 / 挖空卡数 / 挖空总数 / 星标数 */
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
  /** 只背这一章；缺省 / null = 整库 */
  chapterId?: string | null;
  /** 可注入随机源，便于测试 */
  random?: () => number;
}

/**
 * 生成一次背诵的卡片顺序。
 *
 * 每次开始背诵都重新生成，不记录进度——用户明确不要「掌握度」那套。
 */
export function studyCards(note: Note, opts: StudyOrderOptions = {}): Card[] {
  const pool = opts.chapterId
    ? note.cards.filter((card) => card.chapterId === opts.chapterId)
    : note.cards;
  const cards = opts.starOnly ? pool.filter((card) => card.star) : pool.slice();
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
