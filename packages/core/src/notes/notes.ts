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
import { cloneCardMap } from "./cardMapTree.ts";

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
/**
 * 缓存按「正反面原文」而不是 Card 对象身份做键：
 * store 每次写库都会深拷贝整库、换一批新的 Card 对象；若只按对象缓存，220ms 打字防抖一落库，
 * 全库几千张卡的检索缓存就集体失效，下一次搜索又得把每张卡重跑一遍正则。
 * 设上限防止无限增长（键带 q 的长度前缀，不会因为原文里含分隔符而撞键）。
 */
const SEARCH_CACHE_MAX = 2500;
const haystackCache = new Map<string, { hay: string; qPlain: string; aPlain: string }>();

function searchEntryOf(card: Card): { hay: string; qPlain: string; aPlain: string } {
  const key = `${card.question.length}\n${card.question}\n${card.answer}`;
  const hit = haystackCache.get(key);
  if (hit) return hit;
  const qPlain = plainForSearch(card.question);
  const aPlain = plainForSearch(card.answer);
  const entry = { qPlain, aPlain, hay: `${qPlain}\n${aPlain}` };
  if (haystackCache.size >= SEARCH_CACHE_MAX) haystackCache.clear();
  haystackCache.set(key, entry);
  return entry;
}

export function cardHaystack(card: Card): string {
  return searchEntryOf(card).hay;
}

/**
 * 卡面（问题）的检索形态（去【】、小写）
 *
 * 搜索要单判「命中在不在问题里」（决定排序分 2 还是 1）。跟 cardHaystack
 * 共用同一份缓存：问题没变就不重算一遍正则。
 */
export function cardQuestionPlain(card: Card): string {
  return searchEntryOf(card).qPlain;
}

/**
 * 卡背（答案）的检索形态（去【】、小写）
 *
 * 选卡弹层要标出「标题没中、答案里提到」的卡命中在哪，跟 cardHaystack 共用同一份缓存。
 */
export function cardAnswerPlain(card: Card): string {
  return searchEntryOf(card).aPlain;
}

/**
 * 答案里命中关键词的那一小段（前后各留几个字，截断了加省略号）
 *
 * 只在答案里找，找不到返回 null；用于选卡弹层给「答案里提到」的卡一行说明。
 */
export function cardAnswerSnippet(
  card: Card,
  keyword: string,
  before = 14,
  after = 26,
): { before: string; hit: string; after: string } | null {
  const kw = keyword.toLowerCase();
  if (!kw) return null;
  const plain = cardAnswerPlain(card);
  const at = plain.indexOf(kw);
  if (at < 0) return null;
  // 检索用的小写串用来定位；切片切回保留原大小写的文本，避免英文答案变成全小写
  const display = toPlainText(card.answer).replace(/[【】〖〗]/g, "");
  // 个别 Unicode 字符（如 İ）toLowerCase 后长度会变，长度不一致时退回原串按忽略大小写找
  const pos = display.length === plain.length ? at : display.toLowerCase().indexOf(kw);
  if (pos < 0) return null;
  const from = Math.max(0, pos - before);
  const to = Math.min(display.length, pos + kw.length + after);
  return {
    before: (from > 0 ? "…" : "") + display.slice(from, pos),
    hit: display.slice(pos, pos + kw.length),
    after: display.slice(pos + kw.length, to) + (to < display.length ? "…" : ""),
  };
}

/** 搜索词归一化；返回空串表示没在搜 */
export function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

function plainForSearch(text: string): string {
  return toPlainText(text).replace(/[【】〖〗]/g, "").toLowerCase();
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
  if (note.cardMaps && Object.prototype.hasOwnProperty.call(note.cardMaps, cardId)) {
    delete note.cardMaps[cardId];
    if (Object.keys(note.cardMaps).length === 0) delete note.cardMaps;
  }
  note.updatedAt = Date.now();
  return true;
}

/** 更新卡的问题（正面） */
export function updateCardQuestion(note: Note, cardId: string, question: string): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  if (card.question === question) return true;
  card.question = question;
  note.updatedAt = Date.now();
  return true;
}

/** 更新卡的要点（背面 / 挖空原文） */
export function updateCardAnswer(note: Note, cardId: string, answer: string): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  if (card.answer === answer) return true;
  card.answer = answer;
  note.updatedAt = Date.now();
  return true;
}

/** 切换卡片类型（basic ↔ cloze） */
export function setCardType(note: Note, cardId: string, type: CardType): boolean {
  const card = note.cards.find((c) => c.id === cardId);
  if (!card) return false;
  if (cardType(card) === type) return true;
  if (type === "cloze") card.type = "cloze";
  else delete card.type;
  note.updatedAt = Date.now();
  return true;
}

/**
 * 切换卡的星标档位：无星 → 星标 → 双星标 → 无星
 *
 * 只改档位、不动位置：卡库的顺序是用户自己排的，点一下星标就挪卡会把人排好的顺序打乱。
 * 星标卡想集中到顶上，用 sortCardsByStar（卡库的「一键整理」）。
 */
export function toggleCardStar(note: Note, cardId: string): boolean {
  const idx = note.cards.findIndex((c) => c.id === cardId);
  if (idx < 0) return false;
  const card = note.cards[idx]!;
  if (card.star === 2) delete card.star;
  else if (card.star === 1) card.star = 2;
  else card.star = 1;
  note.updatedAt = Date.now();
  return true;
}

/**
 * 按星标数整理卡库：双星标 → 星标 → 无星，同档内保持原有相对顺序
 *
 * 只重排 note.cards，不改星标档位、不改章节归属。
 * 顺序本来就是这样（没星标 / 已经整理过）→ 返回 false，不动 updatedAt。
 */
export function sortCardsByStar(note: Note): boolean {
  const cards = note.cards;
  const sorted = cards
    .map((card, i) => ({ card, i }))
    .sort((a, b) => (b.card.star ?? 0) - (a.card.star ?? 0) || a.i - b.i)
    .map((entry) => entry.card);
  let changed = false;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i] !== cards[i]) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  for (let i = 0; i < sorted.length; i += 1) cards[i] = sorted[i]!;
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
  // NaN / Infinity 不是有效落点：直接不动，别被 Math.trunc 夹到 0 把卡悄悄挪走
  if (!Number.isFinite(toIndex)) return false;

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
  if (!note.chapters) note.chapters = [];
  note.chapters.push(chapter);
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

// ─────────────────────────── 跨科目复制 / 转移 ───────────────────────────

/** 跨本子的卡：章节归属只在本科有意义，换了本子一律回到未分章 */
function cardForTransfer(card: Card): Card {
  const out: Card = { id: card.id, question: card.question, answer: card.answer };
  if (card.type) out.type = card.type;
  if (card.star) out.star = card.star;
  if (card.parenOpen) out.parenOpen = 1;
  return out;
}

/**
 * 把卡从一本随身记复制或搬到另一本
 *
 *   copy：目标库里放独立副本（新 id），源库原样保留 —— 两边各改各的
 *   move：卡整体搬过去（保留 id），源库删除
 *
 * 两种都不带 chapterId：章节是本科的分组，章 id 到别的本子里对不上。
 * 返回真正处理的卡数；同一本、没选中、选中 id 都已不在库里都返回 0。
 */
export function transferCards(
  source: Note,
  target: Note,
  cardIds: Iterable<string>,
  mode: "copy" | "move",
): number {
  if (source === target) return 0;
  const ids = new Set(cardIds);
  const picked = source.cards.filter((card) => ids.has(card.id));
  if (picked.length === 0) return 0;

  const now = Date.now();
  if (mode === "move") {
    source.cards = source.cards.filter((card) => !ids.has(card.id));
    for (const id of ids) {
      if (source.cardMaps && Object.prototype.hasOwnProperty.call(source.cardMaps, id)) {
        const map = source.cardMaps[id];
        if (map) {
          if (!target.cardMaps) target.cardMaps = {};
          target.cardMaps[id] = map;
        }
        delete source.cardMaps[id];
      }
    }
    if (source.cardMaps && Object.keys(source.cardMaps).length === 0) delete source.cardMaps;
    source.updatedAt = now;
    target.cards.push(...picked.map(cardForTransfer));
  } else {
    // copy 不改源笔记：源内容一字未动，updatedAt 也不该动
    for (const card of picked) {
      const newId = makeBlockId();
      const map = source.cardMaps?.[card.id];
      if (map) {
        if (!target.cardMaps) target.cardMaps = {};
        target.cardMaps[newId] = cloneCardMap(map);
      }
      target.cards.push({ ...cardForTransfer(card), id: newId });
    }
  }
  target.updatedAt = now;
  return picked.length;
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
  const looksLikeQuestion = isHeading || looksLikeQuestionText(first);

  if (looksLikeQuestion) {
    return createCard(first, lines.slice(1).join("\n"), "basic");
  }
  return createCard("", t, "basic");
}

/**
 * 一行字像不像问句 —— 「首行当问题、其余当答案」的唯一判定
 *
 * ★ 以前有两份：快捷成卡 / 粘贴导入用一份（认「分析|论述」），
 *   旧结构迁移用另一份（少这两个词，还多一个 40 字上限），
 *   同一段「分析社会主义本质是什么？」从快捷输入进来是问答卡，从旧档迁移进来是答案卡。
 */
export function looksLikeQuestionText(first: string): boolean {
  const t = first.trim();
  if (!t) return false;
  if (/[？?]$/.test(t)) return true;
  return /^(简述|为什么|如何|怎样|谈谈|试述|说明|分析|论述)/.test(t);
}

// ─────────────────────────── 统计 ───────────────────────────

export interface NoteStats {
  cards: number;
  basic: number;
  cloze: number;
  holes: number;
  /** 星标卡数（含双星标） */
  starred: number;
  /** 双星标卡数 */
  doubleStarred: number;
}

/** 随身记统计：卡片数 / 挖空卡数 / 挖空总数 / 星标数 / 双星标数 */
export function noteStats(note: Note): NoteStats {
  const stats: NoteStats = {
    cards: 0,
    basic: 0,
    cloze: 0,
    holes: 0,
    starred: 0,
    doubleStarred: 0,
  };
  for (const card of note.cards) {
    stats.cards++;
    if (cardType(card) === "cloze") {
      stats.cloze++;
      // basic 答案里的普通括号不是挖空，只有挖空卡才计洞
      stats.holes += holesOfAnswer(card.answer);
    } else stats.basic++;
    if (card.star) stats.starred++;
    if (card.star === 2) stats.doubleStarred++;
  }
  return stats;
}

/** 挖空数只取决于答案文本：同一段答案反复统计时不必重跑正则（上限防止无限增长） */
const holesCache = new Map<string, number>();
function holesOfAnswer(answer: string): number {
  let n = holesCache.get(answer);
  if (n === undefined) {
    n = countHoles(answer);
    if (holesCache.size >= 2000) holesCache.clear();
    holesCache.set(answer, n);
  }
  return n;
}

export interface StudyOrderOptions {
  /** 只背星标卡（含双星标） */
  starOnly?: boolean;
  /** 只背双星标卡（比星标更重要） */
  doubleStarOnly?: boolean;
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
  let cards: Card[];
  if (opts.doubleStarOnly) cards = pool.filter((card) => card.star === 2);
  else if (opts.starOnly) cards = pool.filter((card) => card.star);
  else cards = pool.slice();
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
