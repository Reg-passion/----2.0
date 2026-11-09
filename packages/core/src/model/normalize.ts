/**
 * 数据规范化 normalizeDB
 *
 * 原版在两端各有一份实现（脑图台.html:542 ↔ 手机app/src/data.js:65），
 * AGENTS.md 反复警告「两端同名纯函数必须逐行一致」。2.0 只此一份。
 *
 * 核心原则（原版踩坑换来的）：
 *   ★ 「只补字段、不删字段」—— 新增字段可以自由穿过。
 *   ★ 坐标必须规整成有限数字：外部数据里 x 写成 "abc" 会让后面的几何计算
 *     变成字符串拼接、toFixed 抛 TypeError，而连线渲染是渲染的倒数第二步，
 *     一抛就整图连线不画、缩放/遮字也不生效（不是丢一张卡，是整张图残废）。
 *   ★ x 缺字段会得到 "undefinedpx"（无效 CSS），那些卡全叠在原点。
 *   ★ 悬空引用（child / note 指向已删文件）要清洗，否则点进去就崩。
 *   ★ 父子连线一张卡只留一个爹，多出来的降级成关系线 —— 否则层级/折叠/排版
 *     各认各的第一个父节点，界面上却画着一片实线，看着都能折其实只有一个是真的。
 */

import { isCardType } from "../notes/notes.ts";
import {
  defaultSettings,
  defaultViewState,
  emptyDB,
  SCHEMA_VERSION,
  type Card,
  type Chapter,
  type ChapterId,
  type DB,
  type MapDoc,
  type Node,
  type Note,
  type NoteChapter,
  type Settings,
  type SubMap,
  type Subject,
  type ViewState,
} from "./db.ts";
import { createTextBlock, splitBlocks } from "../reader/blocks.ts";
import { sanitizeClozes } from "../reader/cloze.ts";
import { makeBlockId, makeNoteChapterId } from "./ids.ts";
import {
  isClozeMode,
  isSplitRule,
  isTitleStatus,
  type ClozeRange,
  type ReaderPage,
  type TextBlock,
} from "../reader/model.ts";

/** 坐标缺失 / 非法时的兜底值 */
const FALLBACK_COORD = 0;

function toFiniteNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : FALLBACK_COORD;
}

function toStringValue(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/**
 * 外部 JSON 带进来的 "__proto__" 键
 *
 * 直接写进普通对象会换掉整张记录表的原型：键值成了新原型，Object.keys / JSON
 * 都看不到它，界面上就像这个学科 / 章凭空消失了。程序生成的 id 永远不会是它。
 */
function isUnsafeKey(key: string): boolean {
  return key === "__proto__";
}

/** 记录表查活只看自有键，别让继承来的 "__proto__" 被当成已有记录 */
function hasRecord<T>(record: Record<string, T>, key: string): boolean {
  return Object.hasOwn(record, key);
}

// ─────────────────────────── 节点 / 图 ───────────────────────────

function normalizeMap(input: unknown): MapDoc {
  const raw = (input ?? {}) as Partial<MapDoc>;
  const nodesRaw = Array.isArray(raw.nodes) ? raw.nodes : [];
  const linksRaw = Array.isArray(raw.links) ? raw.links : [];

  const nodes: Node[] = [];
  const seenIds = new Set<string>();

  for (const item of nodesRaw) {
    if (item == null || typeof item !== "object") continue;
    const n = item as Partial<Node>;
    if (typeof n.id !== "string" || n.id === "") continue;
    // 重复 id 只保留第一个（后面的会让连线指向不明）
    if (seenIds.has(n.id)) continue;
    seenIds.add(n.id);

    const out: Node = {
      id: n.id as Node["id"],
      text: toStringValue(n.text),
      x: toFiniteNumber(n.x),
      y: toFiniteNumber(n.y),
    };
    // 可选字段：有就带上，没有就不加（保持数据干净）
    if (n.raw) out.raw = 1;
    if (n.foldable) out.foldable = 1;
    if (n.wide) out.wide = 1;
    if (n.bold) out.bold = 1;
    if (n.side != null) out.side = toStringValue(n.side);
    if (n.note != null) out.note = n.note;
    if (Array.isArray(n.cards)) {
      const ids = n.cards.filter((id): id is string => typeof id === "string" && id !== "");
      const uniq = [...new Set(ids)];
      if (uniq.length > 0) out.cards = uniq as Node["cards"];
    }
    if (n.child != null) out.child = n.child;
    if (n.kind === "mem" || n.kind === "rec") out.kind = n.kind;

    nodes.push(out);
  }

  const links: MapDoc["links"] = [];
  // ★ 一张卡只认一个爹：旧数据（旧版拖圆点能重复挂）里几张父卡同时连向一张卡，
  //   线全画成实线，但排版 / 折叠 / 层级只认第一个访问到它的父节点，
  //   剩下的那些实线看着能折、点了却没反应，整理排版也排不出样子。
  //   后来的降级成关系线（改成虚线，线还在，只是不再撑起层级）。
  const treeParent = new Set<string>();
  for (const item of linksRaw) {
    if (item == null || typeof item !== "object") continue;
    const L = item as Partial<MapDoc["links"][number]>;
    if (typeof L.from !== "string" || typeof L.to !== "string") continue;
    // 自环：自由连线可能连成圈，自环没有意义（原版 buildAdjacency 也忽略）
    if (L.from === L.to) continue;
    // 悬空引用：指向不存在的节点 → 丢弃
    if (!seenIds.has(L.from) || !seenIds.has(L.to)) continue;
    const link: MapDoc["links"][number] = {
      from: L.from as Node["id"],
      to: L.to as Node["id"],
    };
    if (typeof L.label === "string") link.label = L.label;
    if (L.kind === "relation") link.kind = "relation";
    else if (treeParent.has(link.to)) link.kind = "relation";
    else treeParent.add(link.to);
    // 只认布尔：缺省才是「按 kind 走默认」，别的值一律当没写
    if (typeof L.dashed === "boolean") link.dashed = L.dashed;
    links.push(link);
  }

  return { nodes, links };
}

// ─────────────────────────── 笔记 ───────────────────────────

/**
 * 规范化单问题卡
 *
 * 兼容旧结构（旧的 Block 只有 text 一个字段）：
 *   旧：{ id, text }         → 自动拆成 { question: 第一行, answer: 剩余 }
 *   新：{ id, question, answer } → 原样保留
 *
 * noteKey 只用来给缺 id 的旧卡兜底命名：并本时按 id 去重，光用行号的话
 * 两本的第 0 张都叫 b_0，后一本的卡会被当成重复项整片丢掉。
 */
function normalizeCard(item: unknown, index: number, noteKey?: string): Card | null {
  if (item == null || typeof item !== "object") return null;
  const raw = item as Record<string, unknown>;

  const id =
    typeof raw.id === "string" && raw.id !== ""
      ? raw.id
      : noteKey
        ? `b_${noteKey}_${index}`
        : `b_${index}`;

  // 新结构
  if (typeof raw.question === "string" || typeof raw.answer === "string") {
    const card: Card = {
      id: id as Card["id"],
      question: typeof raw.question === "string" ? raw.question : "",
      answer: typeof raw.answer === "string" ? raw.answer : "",
    };
    if (raw.star) card.star = 1;
    if (isCardType(raw.type) && raw.type === "cloze") card.type = "cloze";
    // 归属先原样带过来，normalizeNote 里再对着本章节表清悬空
    if (typeof raw.chapterId === "string" && raw.chapterId !== "") {
      card.chapterId = raw.chapterId;
    }
    // 两面都空 → 丢掉
    if (!card.question.trim() && !card.answer.trim()) return null;
    return card;
  }

  // ★ 旧结构迁移：{ text } → { question, answer }
  //   第一行短且不含句号 → 当问题；其余当答案。
  //   否则整段当答案，问题留空（用户之后补）。
  if (typeof raw.text === "string") {
    const text = raw.text;
    if (!text.trim()) return null;

    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const first = lines[0] ?? "";
    const looksLikeQuestion =
      first.length > 0 &&
      first.length <= 40 &&
      /[？?]$|^简述|^为什么|^如何|^怎样|^谈谈|^试述|^说明/.test(first);

    const card: Card = looksLikeQuestion
      ? {
          id: id as Card["id"],
          question: first,
          answer: lines.slice(1).join("\n"),
        }
      : { id: id as Card["id"], question: "", answer: text };

    if (raw.star) card.star = 1;
    return card;
  }

  return null;
}

/**
 * 两张卡内容是不是一字不差 —— 用来区分「真重复」和「id 撞车的两张卡」。
 * id 与章节归属不参与：调用方先按 id 找到候选，再看内容。
 */
export function sameCard(a: Card, b: Card): boolean {
  return (
    a.question === b.question &&
    a.answer === b.answer &&
    a.type === b.type &&
    a.star === b.star
  );
}

function normalizeCards(input: unknown, noteKey?: string): Card[] {
  const raw = Array.isArray(input) ? input : [];
  const out: Card[] = [];
  const byId = new Map<string, Card>();

  raw.forEach((item, i) => {
    const card = normalizeCard(item, i, noteKey);
    if (!card) return;
    const prev = byId.get(card.id);
    if (prev && sameCard(prev, card)) return;
    // id 撞了但内容不同 = 两张不同的卡，重发 id 都留下，别静默丢一张
    if (prev) card.id = makeBlockId();
    byId.set(card.id, card);
    out.push(card);
  });

  return out;
}

/**
 * 章节表：只认 { id, name }，坏项丢掉、重 id 只留第一份
 *
 * 缺 id 的旧/手写章节目录补一个，名字空的给默认名 —— 宁可留个空章节，
 * 也不让上面挂着的卡突然变成「未分章」。
 */
function normalizeNoteChapters(input: unknown): NoteChapter[] {
  if (!Array.isArray(input)) return [];
  const out: NoteChapter[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (item == null || typeof item !== "object") continue;
    const raw = item as Partial<NoteChapter>;
    const id =
      typeof raw.id === "string" && raw.id !== "" ? raw.id : makeNoteChapterId();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: toStringValue(raw.name).trim() || "未命名章节" });
  }
  return out;
}

function normalizeNote(id: string, input: unknown): Note | null {
  if (input == null || typeof input !== "object") return null;
  const n = input as Partial<Note> & { blocks?: unknown };
  const now = Date.now();

  // 兼容：旧数据用 blocks，新数据用 cards
  const cardsSource = Array.isArray(n.cards) ? n.cards : n.blocks;

  const cards = normalizeCards(cardsSource, id);
  const chapters = normalizeNoteChapters(n.chapters);
  // 章节被删 / 存档被手改过 → 卡上的归属跟着清掉，别留一个筛不出来的幽灵章
  if (chapters.length > 0) {
    const ids = new Set(chapters.map((ch) => ch.id));
    for (const card of cards) {
      if (card.chapterId && !ids.has(card.chapterId)) delete card.chapterId;
    }
  } else {
    for (const card of cards) delete card.chapterId;
  }

  return {
    id: id as Note["id"],
    title: toStringValue(n.title) || "未命名笔记",
    cards,
    ...(chapters.length > 0 ? { chapters } : {}),
    createdAt: typeof n.createdAt === "number" ? n.createdAt : now,
    updatedAt: typeof n.updatedAt === "number" ? n.updatedAt : now,
    ...(Array.isArray(n.tags) ? { tags: n.tags.filter((t) => typeof t === "string") } : {}),
  };
}

// ─────────────────────────── 阅读器 ───────────────────────────

function normalizeClozeRanges(text: string, input: unknown): ClozeRange[] {
  if (!Array.isArray(input)) return [];
  const raw: ClozeRange[] = [];

  for (const item of input) {
    if (item == null || typeof item !== "object") continue;
    const r = item as Partial<ClozeRange>;
    if (typeof r.start !== "number" || typeof r.end !== "number") continue;
    raw.push({
      start: r.start,
      end: r.end,
      mode: isClozeMode(r.mode) ? r.mode : "manual",
    });
  }

  return sanitizeClozes(text, raw);
}

function normalizeTextBlock(item: unknown, index: number, pageNo: number): TextBlock | null {
  if (item == null || typeof item !== "object") return null;
  const b = item as Partial<TextBlock>;
  const text = toStringValue(b.text);
  if (!text.trim()) return null;

  const block: TextBlock = {
    id: (typeof b.id === "string" && b.id !== "" ? b.id : `b_r${index}`) as TextBlock["id"],
    pageNo:
      typeof b.pageNo === "number" && Number.isFinite(b.pageNo)
        ? Math.max(1, Math.trunc(b.pageNo))
        : pageNo,
    text,
    titleStatus: isTitleStatus(b.titleStatus) ? b.titleStatus : "none",
    clozes: normalizeClozeRanges(text, b.clozes),
  };

  if (typeof b.title === "string" && b.title.trim()) block.title = b.title;
  return block;
}

function normalizeReaderPage(id: string, input: unknown): ReaderPage | null {
  if (input == null || typeof input !== "object") return null;
  const p = input as Partial<ReaderPage>;

  const splitRule = isSplitRule(p.splitRule) ? p.splitRule : "blankLine";
  const pageNo =
    typeof p.pageNo === "number" && Number.isFinite(p.pageNo)
      ? Math.max(1, Math.trunc(p.pageNo))
      : 1;
  const sourceText = toStringValue(p.text).replace(/\r\n?/g, "\n");

  const blocks: TextBlock[] = [];
  const seen = new Set<string>();
  if (Array.isArray(p.blocks)) {
    p.blocks.forEach((raw, i) => {
      const block = normalizeTextBlock(raw, i, pageNo);
      if (!block || seen.has(block.id)) return;
      seen.add(block.id);
      blocks.push(block);
    });
  }

  // 有原文但没有块（旧数据 / 手工构造）→ 按规则补切
  if (blocks.length === 0 && sourceText.trim()) {
    for (const t of splitBlocks(sourceText, splitRule)) {
      blocks.push(createTextBlock(t, pageNo));
    }
  }

  if (blocks.length === 0) return null;

  const now = Date.now();
  return {
    id,
    title: toStringValue(p.title) || "未命名页面",
    text: sourceText.trim() ? sourceText : blocks.map((b) => b.text).join("\n"),
    splitRule,
    pageNo,
    blocks,
    createdAt: typeof p.createdAt === "number" ? p.createdAt : now,
    updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : now,
  };
}

// ─────────────────────────── 随身记合并（旧多笔记 → 一本） ───────────────────────────

/** 遍历一章所有图上的节点（主图 + 子图） */
function walkChapterNodes(chapter: Chapter, fn: (node: Node) => void): void {
  const walk = (map: MapDoc): void => {
    for (const n of map.nodes) fn(n);
  };
  walk(chapter.map);
  for (const sub of Object.values(chapter.subMaps)) walk(sub);
}

/**
 * 把多份旧笔记并成一本随身记（2026-10-26 起每科恰好一本）
 *
 * 按 createdAt 升序拼卡（最旧的排最前，笔记内部顺序不变），卡一张不丢，
 * 只去掉「笔记标题」这层分组。留最旧那份的 id 当随身记 id——它被节点
 * 引用得最早，留下的悬空引用最少；其余 id 的引用就地重指。
 * 只有一本（或没有）时原样通过，重复加载不会越并越乱。
 */
function coalesceNotebooks(chapters: Record<string, Chapter>, notes: Record<string, Note>): void {
  const list = Object.values(notes);
  if (list.length <= 1) return;

  list.sort((a, b) => a.createdAt - b.createdAt);
  const keep = list[0]!;
  const byId = new Map<string, Card>();
  const cards: Card[] = [];
  let createdAt = keep.createdAt;
  let updatedAt = keep.updatedAt;
  const mergedChapters: NoteChapter[] = [];
  const chapterIds = new Set<string>();

  for (const note of list) {
    createdAt = Math.min(createdAt, note.createdAt);
    updatedAt = Math.max(updatedAt, note.updatedAt);
    // 章节跟着卡一起搬；id 撞了就换新 id，这一本里卡的归属同步重指
    const chapterRemap = new Map<string, string>();
    for (const chapter of note.chapters ?? []) {
      let cid = chapter.id;
      if (chapterIds.has(cid)) {
        cid = makeNoteChapterId();
        chapterRemap.set(chapter.id, cid);
      }
      chapterIds.add(cid);
      mergedChapters.push(cid === chapter.id ? chapter : { ...chapter, id: cid });
    }
    for (const card of note.cards) {
      const moved = card.chapterId ? chapterRemap.get(card.chapterId) : undefined;
      if (moved) card.chapterId = moved;
      const prev = byId.get(card.id);
      if (prev && sameCard(prev, card)) continue;
      // 旧卡没 id 时两本的第 0 张会撞成同一个 b_0，内容却是两张不同的卡：
      // 重发一个 id 都留下，按 id 去重只能用来去真重复
      if (prev) card.id = makeBlockId();
      byId.set(card.id, card);
      cards.push(card);
    }
  }

  keep.cards = cards;
  if (mergedChapters.length > 0) keep.chapters = mergedChapters;
  else delete keep.chapters;
  keep.createdAt = createdAt;
  keep.updatedAt = updatedAt;
  keep.title = "随身记";

  // 指向被并笔记的节点引用就地重指，别留给 sweepChapter 当悬空引用清掉；
  // 本来就悬空的引用（指向不存在的 id）不动，仍交给 sweepChapter 清洗
  const mergedAway = new Set(list.slice(1).map((note) => note.id));

  for (const nid of Object.keys(notes)) {
    if (nid !== keep.id) delete notes[nid];
  }

  for (const chapter of Object.values(chapters)) {
    walkChapterNodes(chapter, (n) => {
      if (n.note != null && mergedAway.has(n.note)) n.note = keep.id;
    });
  }
}

// ─────────────────────────── 章 / 学科 ───────────────────────────

function normalizeSubMap(id: string, input: unknown): SubMap | null {
  if (input == null || typeof input !== "object") return null;
  const s = input as Partial<SubMap>;
  return {
    id: id as SubMap["id"],
    name: toStringValue(s.name) || "子图",
    owner: (s.owner ?? null) as SubMap["owner"],
    ...normalizeMap(s),
  };
}

function normalizeChapter(id: string, input: unknown): Chapter | null {
  if (input == null || typeof input !== "object") return null;
  const c = input as Partial<Chapter>;

  const subMaps: Record<string, SubMap> = {};
  if (c.subMaps != null && typeof c.subMaps === "object") {
    for (const [fid, val] of Object.entries(c.subMaps)) {
      if (isUnsafeKey(fid)) continue;
      const sub = normalizeSubMap(fid, val);
      if (sub) subMaps[fid] = sub;
    }
  }

  // 子图的 owner 悬空 → 清空（挂回章上）
  for (const sub of Object.values(subMaps)) {
    if (sub.owner != null && !hasRecord(subMaps, sub.owner)) {
      sub.owner = null;
    }
  }

  let subMapOrder = Array.isArray(c.subMapOrder)
    ? c.subMapOrder.filter((f) => typeof f === "string" && hasRecord(subMaps, f))
    : [];
  // 补齐漏登记的子图
  for (const fid of Object.keys(subMaps)) {
    if (!subMapOrder.includes(fid)) subMapOrder.push(fid);
  }

  return {
    id: id as Chapter["id"],
    name: toStringValue(c.name) || "未命名章节",
    map: normalizeMap(c.map),
    subMaps,
    subMapOrder,
  };
}

/**
 * 旧版（1.x）导出结构：学科下直接按章 id 平铺，章名藏在 _meta，子图在 files。
 * 不认版本号，只认形状 —— 旧备份既没有 schemaVersion，也没有 version。
 */
function isLegacySubject(input: object): boolean {
  const s = input as Record<string, unknown>;
  return s.chapters == null && (s._meta != null || s._order != null);
}

function normalizeLegacySubject(id: string, input: object): Subject {
  const raw = input as Record<string, unknown>;
  const meta =
    raw._meta != null && typeof raw._meta === "object"
      ? (raw._meta as Record<string, unknown>)
      : {};

  const chapters: Record<string, Chapter> = {};

  for (const [cid, value] of Object.entries(raw)) {
    if (cid.startsWith("_") || value == null || typeof value !== "object") continue;
    const oldChapter = value as Record<string, unknown>;

    const metaEntry =
      meta[cid] != null && typeof meta[cid] === "object"
        ? (meta[cid] as Record<string, unknown>)
        : {};
    const name =
      toStringValue(metaEntry.name).trim() ||
      toStringValue(metaEntry.title).trim() ||
      cid;

    const files =
      oldChapter.files != null && typeof oldChapter.files === "object"
        ? (oldChapter.files as Record<string, unknown>)
        : {};

    const subMaps: Record<string, SubMap> = {};
    for (const [fid, fileValue] of Object.entries(files)) {
      if (isUnsafeKey(fid)) continue;
      if (fileValue == null || typeof fileValue !== "object") continue;
      const file = fileValue as Record<string, unknown>;
      const owner =
        typeof file.owner === "string" && file.owner !== fid && hasRecord(files, file.owner)
          ? file.owner
          : null;
      subMaps[fid] = {
        id: fid,
        name: toStringValue(file.name) || "子图",
        owner,
        ...normalizeMap(file.canvas),
      };
    }

    const chapter = normalizeChapter(cid, {
      name,
      map: normalizeMap(oldChapter.canvas),
      subMaps,
      subMapOrder: Array.isArray(oldChapter._fOrder)
        ? oldChapter._fOrder.filter((v): v is string => typeof v === "string")
        : [],
    });
    if (chapter) chapters[cid] = chapter;
  }

  const order: ChapterId[] = [];
  if (Array.isArray(raw._order)) {
    for (const cid of raw._order) {
      if (typeof cid === "string" && hasRecord(chapters, cid) && !order.includes(cid)) {
        order.push(cid);
      }
    }
  }
  for (const cid of Object.keys(chapters)) {
    if (!order.includes(cid)) order.push(cid);
  }

  return {
    id,
    name: toStringValue(raw.name).trim() || id,
    order,
    chapters,
    notes: {},
    readerPages: {},
  };
}

function normalizeSubject(id: string, input: unknown): Subject | null {
  if (input == null || typeof input !== "object") return null;
  if (isLegacySubject(input)) return normalizeLegacySubject(id, input);
  const s = input as Partial<Subject>;

  const chapters: Record<string, Chapter> = {};
  if (s.chapters != null && typeof s.chapters === "object") {
    for (const [cid, val] of Object.entries(s.chapters)) {
      if (isUnsafeKey(cid)) continue;
      const ch = normalizeChapter(cid, val);
      if (ch) chapters[cid] = ch;
    }
  }

  const notes: Record<string, Note> = {};
  if (s.notes != null && typeof s.notes === "object") {
    for (const [nid, val] of Object.entries(s.notes)) {
      if (isUnsafeKey(nid)) continue;
      const note = normalizeNote(nid, val);
      if (note) notes[nid] = note;
    }
  }
  coalesceNotebooks(chapters, notes);

  const readerPages: Record<string, ReaderPage> = {};
  if (s.readerPages != null && typeof s.readerPages === "object") {
    for (const [rid, val] of Object.entries(s.readerPages)) {
      if (isUnsafeKey(rid)) continue;
      const page = normalizeReaderPage(rid, val);
      if (page) readerPages[rid] = page;
    }
  }

  // ★ 悬空引用清洗：节点上挂的 note / child 指向已不存在的东西 → 删掉引用
  //   （child 指向的是「本章内的子图」，所以清洗必须按章做，见 sweepChapter）
  for (const ch of Object.values(chapters)) {
    sweepChapter(ch, notes);
  }

  let order = Array.isArray(s.order)
    ? s.order.filter((cid) => typeof cid === "string" && hasRecord(chapters, cid))
    : [];
  for (const cid of Object.keys(chapters)) {
    if (!order.includes(cid)) order.push(cid);
  }

  return {
    id: id as Subject["id"],
    name: toStringValue(s.name) || "未命名学科",
    order,
    chapters,
    notes,
    readerPages,
  };
}

/** 清洗一章里所有图（主图 + 子图）的悬空引用 */
function sweepChapter(chapter: Chapter, notes: Record<string, Note>): void {
  const aliveFiles = new Set(Object.keys(chapter.subMaps));
  const aliveCards = new Set<string>();
  for (const note of Object.values(notes)) {
    for (const card of note.cards) aliveCards.add(card.id);
  }

  const sweep = (map: MapDoc): void => {
    for (const n of map.nodes) {
      if (n.note != null && !hasRecord(notes, n.note)) delete n.note;
      if (n.child != null && !aliveFiles.has(n.child)) delete n.child;
      if (n.cards) {
        const kept = n.cards.filter((id) => aliveCards.has(id));
        if (kept.length === 0) delete n.cards;
        else n.cards = kept;
      }
    }
  };

  sweep(chapter.map);
  for (const sub of Object.values(chapter.subMaps)) sweep(sub);
}

// ─────────────────────────── 顶层 ───────────────────────────

/**
 * 存档根节点是不是一份 DB
 *
 * 只守住「结构完全认不出」这一档（字符串、数组、缺 subjects），字段细节仍交给 normalizeDB。
 * 用来区分「第一次打开还没有存档」和「存档坏了但 JSON 还能解析」——后者必须先留底，
 * 否则空库在第一次落盘时就把原字节覆盖掉了。
 */
export function isDBLike(input: unknown): boolean {
  if (input == null || typeof input !== "object" || Array.isArray(input)) return false;
  const subjects = (input as { subjects?: unknown }).subjects;
  return subjects != null && typeof subjects === "object" && !Array.isArray(subjects);
}

/**
 * 存档是不是出自更高版本的 app
 *
 * normalizeDB 只认形状不认版本号：一份 v3 存档进来会被降级成 v2，新字段全被剥掉，
 * 第一次落盘就把新档打残。而它形状是对的，isDBLike 放行、留底也不触发，坏得无声无息。
 * 所以载入前要单独挡这一道，宁可不开也不改写。
 */
export function isFutureVersion(input: unknown): boolean {
  if (input == null || typeof input !== "object" || Array.isArray(input)) return false;
  const v = (input as { schemaVersion?: unknown }).schemaVersion;
  return typeof v === "number" && Number.isFinite(v) && v > SCHEMA_VERSION;
}

/**
 * 规范化整个 DB
 *
 * 接受任意外部 JSON（可能是旧版本、可能缺字段、可能有脏数据），
 * 输出结构完整、可安全使用的 DB。
 */
export function normalizeDB(input: unknown): DB {
  if (input == null || typeof input !== "object") return emptyDB();

  const raw = input as Partial<DB>;
  const db = emptyDB();

  if (raw.subjects != null && typeof raw.subjects === "object") {
    for (const [sid, val] of Object.entries(raw.subjects)) {
      if (isUnsafeKey(sid)) continue;
      const subject = normalizeSubject(sid, val);
      if (subject) db.subjects[sid] = subject;
    }
  }

  let subjectOrder: string[] = Array.isArray(raw.subjectOrder)
    ? raw.subjectOrder.filter((sid) => typeof sid === "string" && hasRecord(db.subjects, sid))
    : [];
  for (const sid of Object.keys(db.subjects)) {
    if (!subjectOrder.includes(sid)) subjectOrder.push(sid);
  }
  db.subjectOrder = subjectOrder as DB["subjectOrder"];

  return db;
}

export { normalizeCards };

/**
 * 收集旧数据里的折叠点
 *
 * 折叠态在 2.0 属于视图态，不能进内容库；旧备份却把它写在节点上。
 * 导入时先捞出来，交给 ViewState.collapsed，否则整棵树会全部展开。
 */
export function collectLegacyCollapsed(input: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (input == null || typeof input !== "object") return out;

  const subjects = (input as Record<string, unknown>).subjects;
  if (subjects == null || typeof subjects !== "object") return out;

  const scanMap = (map: unknown): void => {
    if (map == null || typeof map !== "object") return;
    const nodes = (map as Record<string, unknown>).nodes;
    if (!Array.isArray(nodes)) return;
    for (const item of nodes) {
      if (item == null || typeof item !== "object") continue;
      const n = item as Record<string, unknown>;
      if (n.foldable && n.isCollapsed && typeof n.id === "string" && !isUnsafeKey(n.id)) {
        out[n.id] = true;
      }
    }
  };

  const scanChapter = (chapter: unknown, legacy: boolean): void => {
    if (chapter == null || typeof chapter !== "object") return;
    const c = chapter as Record<string, unknown>;

    if (legacy) {
      scanMap(c.canvas);
      if (c.files != null && typeof c.files === "object") {
        for (const file of Object.values(c.files)) {
          if (file != null && typeof file === "object") {
            scanMap((file as Record<string, unknown>).canvas);
          }
        }
      }
      return;
    }

    scanMap(c.map);
    if (c.subMaps != null && typeof c.subMaps === "object") {
      for (const sub of Object.values(c.subMaps)) scanMap(sub);
    }
  };

  for (const subject of Object.values(subjects)) {
    if (subject == null || typeof subject !== "object") continue;
    const s = subject as Record<string, unknown>;
    if (s.chapters != null && typeof s.chapters === "object") {
      for (const chapter of Object.values(s.chapters)) scanChapter(chapter, false);
    } else {
      for (const [key, chapter] of Object.entries(s)) {
        if (!key.startsWith("_")) scanChapter(chapter, true);
      }
    }
  }

  return out;
}

/**
 * 读本机备份里的折叠快照
 *
 * 2.0 导出的 json 在顶层多带一个 collapsed（内容库里没有它）。
 * 导入时同样要捞出来交给视图态，否则导过去的图会满屏展开。
 */
export function collectExportCollapsed(input: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (input == null || typeof input !== "object") return out;

  const raw = (input as Record<string, unknown>).collapsed;
  if (raw == null || typeof raw !== "object") return out;

  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && !isUnsafeKey(id)) out[id] = true;
  }
  return out;
}

// ─────────────────────────── 设置 ───────────────────────────
/** 枚举字段取值：不认识的值一律回落，别让一个脏字符串把外观层卡死 */
function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

/**
 * 规范化设置
 *
 * 设置和存档分开存，坏了不该拖住启动，也不该连带丢内容 —— 认不出来的值回默认。
 */
export function normalizeSettings(input: unknown): Settings {
  const d = defaultSettings();
  if (input == null || typeof input !== "object") return d;
  const raw = input as Partial<Settings>;
  return {
    theme: pickEnum<Settings["theme"]>(raw.theme, ["light", "dark"], d.theme),
    fontSize: pickEnum<Settings["fontSize"]>(raw.fontSize, ["sm", "md", "lg"], d.fontSize),
  };
}

// ─────────────────────────── 视图态 ───────────────────────────

/**
 * 规范化视图态
 *
 * 视图态也是独立存档，坏值不该拖住启动。它和设置不同：current / collapsed 是
 * 嵌套结构，浅合并会把 null、数组、错类型的整块原样留下，后面 `collapsed[id]`、
 * `current.subjectId` 一读就崩。所以这里逐个字段认，认不出的回默认。
 */
export function normalizeViewState(input: unknown): ViewState {
  const d = defaultViewState();
  if (input == null || typeof input !== "object" || Array.isArray(input)) return d;
  const raw = input as Record<string, unknown>;

  const idOrNull = (v: unknown): string | null =>
    typeof v === "string" && v !== "" && !isUnsafeKey(v) ? v : null;
  const rawCurrent =
    raw.current != null && typeof raw.current === "object" && !Array.isArray(raw.current)
      ? (raw.current as Record<string, unknown>)
      : {};

  // 节点 id 都是程序生成的，true 之外的值（含旧版误存的 false）一律当展开。
  // 用无原型对象接 + 挡掉 "__proto__"，折叠态转成普通对象后也不会被动原型
  const collapsed: Record<string, boolean> = Object.create(null);
  if (
    raw.collapsed != null &&
    typeof raw.collapsed === "object" &&
    !Array.isArray(raw.collapsed)
  ) {
    for (const [id, value] of Object.entries(raw.collapsed as Record<string, unknown>)) {
      if (value === true && !isUnsafeKey(id)) collapsed[id] = true;
    }
  }

  return {
    current: {
      subjectId: idOrNull(rawCurrent.subjectId),
      chapterId: idOrNull(rawCurrent.chapterId),
      subMapId: idOrNull(rawCurrent.subMapId),
    },
    collapsed,
    selectedNodeId: idOrNull(raw.selectedNodeId),
    notesView: pickEnum<ViewState["notesView"]>(raw.notesView, ["home", "book"], d.notesView),
    mode: pickEnum<ViewState["mode"]>(raw.mode, ["edit", "review"], d.mode),
    pane: pickEnum<ViewState["pane"]>(raw.pane, ["map", "note"], d.pane),
    railOpen: typeof raw.railOpen === "boolean" ? raw.railOpen : d.railOpen,
    layoutMode: pickEnum<ViewState["layoutMode"]>(
      raw.layoutMode,
      ["radial", "right", "down"],
      d.layoutMode,
    ),
  };
}

/**
 * 清掉折叠字典里指向已删节点的死键
 *
 * 折叠态是视图态，但会跟着每次存盘写进视图键；删节点 / 章 / 子图时不清，
 * 死键只会越积越多。按整库的存活节点扫一遍，顺手把历史遗留的也带掉。
 */
export function pruneViewCollapsed(db: DB, collapsed: Record<string, boolean>): void {
  const alive = new Set<string>();
  const walk = (nodes: { id: string }[]): void => {
    for (const n of nodes) alive.add(n.id);
  };
  for (const subject of Object.values(db.subjects)) {
    for (const chapter of Object.values(subject.chapters)) {
      walk(chapter.map.nodes);
      for (const sub of Object.values(chapter.subMaps)) walk(sub.nodes);
    }
  }
  for (const id of Object.keys(collapsed)) {
    if (!alive.has(id)) delete collapsed[id];
  }
}


