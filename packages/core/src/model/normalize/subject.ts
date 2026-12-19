/**
 * 学科 / 章规范化
 *
 * 负责清洗一门学科、章节、子图、随身记合并和悬空引用；不涉及顶层 DB 与视图态。
 */

import type {
  Card,
  Chapter,
  ChapterId,
  MapDoc,
  Note,
  NoteChapter,
  SubMap,
  Subject,
} from "../db.ts";
import { makeBlockId, makeNoteChapterId } from "../ids.ts";
import { CardIndex, sameCard } from "../cardIdentity.ts";
import { collectAliveNotes, walkChapterNodes } from "../traverse.ts";
import type { ReaderPage } from "../../reader/model.ts";
import { normalizeMap } from "./map.ts";
import { normalizeNote } from "./notes.ts";
import { normalizeReaderPage } from "./reader.ts";
import { hasRecord, isUnsafeKey, toStringValue } from "./common.ts";

// ─────────────────────────── 随身记合并（旧多笔记 → 一本） ───────────────────────────

/**
 * 把多份旧笔记并成一本随身记（2026-10-26 起每科恰好一本）
 *
 * 按 createdAt 升序拼卡（最旧的排最前，笔记内部顺序不变），卡一张不丢，
 * 只去掉「笔记标题」这层分组。留最旧那份的 id 当随身记 id——它被节点
 * 引用得最早，留下的悬空引用最少；其余 id 的引用就地重指。
 * 只有一本（或没有）时原样通过，重复加载不会越并越乱。
 */
function coalesceNotebooks(
  chapters: Record<string, Chapter>,
  notes: Record<string, Note>,
  overview?: MapDoc,
): { keepId: string; mergedAway: Set<string> } | null {
  const list = Object.values(notes);
  if (list.length <= 1) return null;

  list.sort((a, b) => a.createdAt - b.createdAt);
  const keep = list[0]!;
  const index = new CardIndex();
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
      const prev = index.getById(card.id);
      // 同上：并本只去「同一 id + 同一内容」的真重复，不按内容孪生删卡
      if (prev && sameCard(prev, card)) continue;
      // 旧卡没 id 时两本的第 0 张会撞成同一个 b_0，内容却是两张不同的卡：
      // 重发一个 id 都留下，按 id 去重只能用来去真重复
      if (prev) card.id = makeBlockId();
      index.add(card);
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

  // 总图节点挂的 note 引用也一起重指：总图里的卡同样可能指着被并掉的那本。
  // 不重指的话，末尾的 sweepOverviewRefs 会把它当死链删掉（总图上凭空少一张卡）。
  if (overview) {
    for (const n of overview.nodes) {
      if (typeof n.note === "string" && mergedAway.has(n.note)) n.note = keep.id;
    }
  }
  return { keepId: keep.id, mergedAway };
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

  const subMapOrder: string[] = [];
  if (Array.isArray(c.subMapOrder)) {
    for (const f of c.subMapOrder) {
      if (typeof f === "string" && hasRecord(subMaps, f) && !subMapOrder.includes(f)) {
        subMapOrder.push(f);
      }
    }
  }
  // 补齐漏登记的子图
  for (const fid of Object.keys(subMaps)) {
    if (!subMapOrder.includes(fid)) subMapOrder.push(fid);
  }

  // 只补字段、不删字段（节点层同口径）：不认识的扩展字段原样留着
  const out = { ...(c as Record<string, unknown>) } as unknown as Chapter;
  out.id = id as Chapter["id"];
  out.name = toStringValue(c.name) || "未命名章节";
  out.map = normalizeMap(c.map);
  out.subMaps = subMaps;
  out.subMapOrder = subMapOrder;
  return out;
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

export function normalizeSubject(id: string, input: unknown): Subject | null {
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
  // 总图先归一：旧多本并成一本时，总图节点挂的 note 引用要跟着重指 ——
  // 这件事交给 coalesceNotebooks 一起做，函数自己收尾，不留给调用方补。
  const overview =
    s.overview != null && typeof s.overview === "object" ? normalizeMap(s.overview) : undefined;
  coalesceNotebooks(chapters, notes, overview);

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
  //   活卡集合一科只建一次：每章重建一遍就是 O(章数 × 总卡数)
  const aliveCards = collectAliveNotes(Object.values(notes)).cardIds;
  for (const ch of Object.values(chapters)) {
    sweepChapter(ch, notes, aliveCards);
  }

  // 总图单独一份：它跨章（还能跨学科），死引用的清洗要等全库拼好再做，
  // 见 normalizeDB 末尾的 sweepOverviewRefs —— 这里手上一科，判不了别学科的引用死活
  // 只补字段、不删字段（节点层同口径）：不认识的扩展字段原样留着，
  // 免得「给学科加字段」这个计划被旧版 app 一读一写就抹掉
  const subject = { ...(s as Record<string, unknown>) } as unknown as Subject;
  subject.id = id as Subject["id"];
  subject.name = toStringValue(s.name) || "未命名学科";
  subject.order = [];
  subject.chapters = chapters;
  subject.notes = notes;
  subject.readerPages = readerPages;
  if (overview) subject.overview = overview;
  else delete subject.overview;

  let order = Array.isArray(s.order)
    ? s.order.filter((cid) => typeof cid === "string" && hasRecord(chapters, cid))
    : [];
  order = [...new Set(order)];
  const orderSet = new Set(order);
  for (const cid of Object.keys(chapters)) {
    if (!orderSet.has(cid)) order.push(cid);
  }
  subject.order = order;

  return subject;
}

/** 清洗一章里所有图（主图 + 子图）的悬空引用 */
function sweepChapter(
  chapter: Chapter,
  notes: Record<string, Note>,
  aliveCards?: Set<string>,
): void {
  const aliveFiles = new Set(Object.keys(chapter.subMaps));
  const alive = aliveCards ?? new Set<string>();
  if (!aliveCards) {
    for (const note of Object.values(notes)) {
      for (const card of note.cards) alive.add(card.id);
    }
  }

  const sweep = (map: MapDoc): void => {
    for (const n of map.nodes) {
      if (n.note != null && !hasRecord(notes, n.note)) delete n.note;
      if (n.child != null && !aliveFiles.has(n.child)) delete n.child;
      if (n.cards) {
        const kept = n.cards.filter((id) => alive.has(id));
        if (kept.length === 0) delete n.cards;
        else n.cards = kept;
      }
    }
  };

  sweep(chapter.map);
  for (const sub of Object.values(chapter.subMaps)) sweep(sub);
}
