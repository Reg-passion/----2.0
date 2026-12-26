/**
 * 笔记 / 卡片规范化
 *
 * 负责清洗单本随身记里的卡片与章节表；不涉及学科、图和总图。
 */

import { isCardType, looksLikeQuestionText } from "../../notes/notes.ts";
import { normalizeSkeletonAnswer } from "../../notes/skeletonAnswer.ts";
import type { Card, MapDoc, Note, NoteChapter } from "../db.ts";
import { makeBlockId, makeNoteChapterId } from "../ids.ts";
import { CardIndex, sameCard } from "../cardIdentity.ts";
import { toStringValue } from "./common.ts";
import { normalizeMap } from "./map.ts";

/** 星标档位归一：2（或更大）→ 双星标，其余真值 → 单星标，假值 → 无星 */
function normalizeStar(raw: unknown): 1 | 2 | undefined {
  if (!raw) return undefined;
  return Number(raw) >= 2 ? 2 : 1;
}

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
      // 骨架卡旧写法（要点行后紧跟的非编号补充行）读入时就规整成句尾 〖…〗 隐藏段，
      // 这样编辑框「先收成 ……，点一下再改原文」对老数据一样成立；非骨架卡原样返回。
      answer: typeof raw.answer === "string" ? normalizeSkeletonAnswer(raw.answer) : "",
    };
    const star = normalizeStar(raw.star);
    if (star) card.star = star;
    if (isCardType(raw.type) && raw.type === "cloze") card.type = "cloze";
    if (raw.parenOpen === 1 || raw.parenOpen === true) card.parenOpen = 1;
    // 归属先原样带过来，normalizeNote 里再对着本章节表清悬空
    if (typeof raw.chapterId === "string" && raw.chapterId !== "") {
      card.chapterId = raw.chapterId;
    }
    // 两面都空 → 丢掉
    if (!card.question.trim() && !card.answer.trim()) return null;
    return card;
  }

  // ★ 旧结构迁移：{ text } → { question, answer }
  //   第一行像问句 → 当问题；其余当答案。
  //   否则整段当答案，问题留空（用户之后补）。
  //   判定跟快捷成卡 / 粘贴导入共用一个函数（looksLikeQuestionText），
  //   以前这里是另一份口径（少「分析|论述」、多一个 40 字上限）→ 同一段话两种卡。
  if (typeof raw.text === "string") {
    const text = raw.text;
    if (!text.trim()) return null;

    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const first = lines[0] ?? "";
    const looksLikeQuestion = looksLikeQuestionText(first);

    const card: Card = looksLikeQuestion
      ? {
          id: id as Card["id"],
          question: first,
          answer: lines.slice(1).join("\n"),
        }
      : { id: id as Card["id"], question: "", answer: text };

    const star = normalizeStar(raw.star);
    if (star) card.star = star;
    return card;
  }

  return null;
}

export function normalizeCards(input: unknown, noteKey?: string): Card[] {
  const raw = Array.isArray(input) ? input : [];
  const out: Card[] = [];
  const index = new CardIndex();

  raw.forEach((item, i) => {
    const card = normalizeCard(item, i, noteKey);
    if (!card) return;
    const prev = index.getById(card.id);
    // ★ 读档口径：只按 id 去真重复（同一 id + 同一内容），**不**按内容孪生去重 ——
    //   用户可能故意留两张一样的卡，读档时删掉一张就是静默丢数据。
    //   内容孪生去重只发生在「合并导入」（merge.ts），那里是用户主动触发的一次性动作。
    if (prev && sameCard(prev, card)) return;
    // id 撞了但内容不同 = 两张不同的卡，重发 id 都留下，别静默丢一张
    if (prev) card.id = makeBlockId();
    index.add(card);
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

export function normalizeNote(id: string, input: unknown): Note | null {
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

  // 只补字段、不删字段：输入里不认识的字段原样留着（节点层同口径），
  // 认识的字段一律用规范化后的值覆盖 / 剔除非法值
  const out = { ...(n as Record<string, unknown>) } as unknown as Note;
  out.id = id as Note["id"];
  out.title = toStringValue(n.title) || "未命名笔记";
  out.cards = cards;
  if (chapters.length > 0) out.chapters = chapters;
  else delete out.chapters;
  out.createdAt = typeof n.createdAt === "number" && Number.isFinite(n.createdAt) ? n.createdAt : now;
  out.updatedAt = typeof n.updatedAt === "number" && Number.isFinite(n.updatedAt) ? n.updatedAt : now;
  if (Array.isArray(n.tags)) out.tags = n.tags.filter((t) => typeof t === "string");
  else delete out.tags;
  // 每卡小导图：只保留当前仍存在的卡 id，逐棵过 normalizeMap 清悬空线/重 id；
  // 一张图连一个节点都不剩就不留空壳
  const rawCardMaps = (n as { cardMaps?: unknown }).cardMaps;
  const cleanCardMaps: Record<string, MapDoc> = {};
  if (rawCardMaps && typeof rawCardMaps === "object" && !Array.isArray(rawCardMaps)) {
    const cardIds = new Set(cards.map((c) => c.id));
    for (const key of Object.keys(rawCardMaps as Record<string, unknown>)) {
      if (!cardIds.has(key)) continue;
      const map = normalizeMap((rawCardMaps as Record<string, unknown>)[key]);
      if (map.nodes.length > 0) cleanCardMaps[key] = map;
    }
  }
  if (Object.keys(cleanCardMaps).length > 0) out.cardMaps = cleanCardMaps;
  else delete out.cardMaps;
  // 旧字段 blocks 已经并进 cards 了，别留一份重复的
  delete (out as unknown as Record<string, unknown>).blocks;
  return out;
}
