/**
 * 轻量回炉排期 —— 纯函数，零 DOM，独立存储
 *
 * 设计原则（尊重用户「不要掌握度那套」的明确决定）：
 *   - 不做四档掌握度打分，不显示任何百分比掌握度；
 *   - 只有「想起来了 / 卡壳了」两个动作，按固定阶梯 1天 → 3天 → 7天 → 15天 → 之后每30天 排下次日期；
 *   - 日期一律用本地日历日串 "YYYY-MM-DD" 比较（ISO 日期串字典序 = 时间先后），
 *     避免按毫秒时间戳把「早上 8 点背的」拖到「晚上 8 点才到期」以及夏令时误差；
 *   - 「今日回炉」只放今天到期且尚未处理的卡；「顽固池」放当前 stuck > 0 的卡（可主动加练）；
 *   - 存在独立的 mindmap2-review-v1 键：不进内容库、不进 Ctrl+Z 撤销栈、不参与备份合并冲突。
 */

import type { Card } from "../model/db.ts";

/** 固定间隔阶梯（天）：level 0→1天，1→3天，2→7天，3→15天，4→30天（封顶） */
export const REVIEW_STEPS_DAYS: readonly number[] = [1, 3, 7, 15, 30];

export const REVIEW_STORAGE_KEY = "mindmap2-review-v1";

/** 回炉偏好（独立键，不进内容库）：retryGap < 0 = 卡壳回队尾（默认），0..10 = 隔 N 张重考 */
export const REVIEW_PREFS_STORAGE_KEY = "mindmap2-review-prefs-v1";
export const DEFAULT_REVIEW_RETRY_GAP = -1;

export interface ReviewPrefs {
  retryGap: number;
}

/** 容错规范化回炉偏好：坏值回默认 -1，合法值夹在 [-1, 10] 整数区间 */
export function normalizeReviewPrefs(raw: unknown): ReviewPrefs {
  if (!raw || typeof raw !== "object") return { retryGap: DEFAULT_REVIEW_RETRY_GAP };
  const v = (raw as { retryGap?: unknown }).retryGap;
  if (typeof v !== "number" || !Number.isFinite(v)) return { retryGap: DEFAULT_REVIEW_RETRY_GAP };
  return { retryGap: Math.min(10, Math.max(-1, Math.floor(v))) };
}

/** 顽固池阈值：stuck > 0 即在顽固池（卡壳 1 次进来，后来想起来 1 次走出） */
export const STUCK_THRESHOLD = 1;

export interface ReviewEntry {
  /** 已完成到的阶梯档位：-1 = 刚入池还没完成第 1 轮；0..4 对应 REVIEW_STEPS_DAYS */
  level: number;
  /** 下次到期日 YYYY-MM-DD */
  due: string;
  /** 最近一次处理日期 YYYY-MM-DD；从未处理为空串 */
  lastDay: string;
  /** 当前未消化的卡壳次数（卡壳 +1，想起来 -1，下限 0）；>0 即在顽固池 */
  stuck: number;
}

export interface ReviewBook {
  schema: 1;
  items: Record<string, ReviewEntry>;
}

const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;

/** 严格校验 YYYY-MM-DD 且是真实存在的日历日（排除 2026-02-30 这类假日期） */
export function isValidDayStr(v: unknown): v is string {
  if (typeof v !== "string" || !DAY_RX.test(v)) return false;
  const y = Number(v.slice(0, 4));
  const m = Number(v.slice(5, 7));
  const d = Number(v.slice(8, 10));
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 本地日历日 → YYYY-MM-DD（不用 toISOString，避免 UTC 把东八区凌晨算成前一天） */
export function formatDay(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function todayDayStr(now: Date = new Date()): string {
  return formatDay(now);
}

/** 在合法 YYYY-MM-DD 上加 N 个日历日（支持跨月、跨年、闰年） */
export function addDaysToDayStr(day: string, days: number): string {
  if (!isValidDayStr(day)) throw new Error(`非法日期串: ${day}`);
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  return formatDay(new Date(y, m - 1, d + days));
}

export function emptyReviewBook(): ReviewBook {
  return { schema: 1, items: {} };
}

/** 容错读取：坏存档返回空簿而不是抛错导致应用起不来 */
export function normalizeReviewBook(raw: unknown): ReviewBook {
  const out = emptyReviewBook();
  if (!raw || typeof raw !== "object") return out;
  const itemsRaw = (raw as { items?: unknown }).items;
  if (!itemsRaw || typeof itemsRaw !== "object") return out;
  const maxLevel = REVIEW_STEPS_DAYS.length - 1;
  for (const [id, val] of Object.entries(itemsRaw)) {
    if (!id || id === "__proto__" || !val || typeof val !== "object") continue;
    const r = val as Record<string, unknown>;
    const levelNum = typeof r.level === "number" && Number.isFinite(r.level) ? Math.floor(r.level) : 0;
    const level = Math.min(Math.max(-1, levelNum), maxLevel);
    const due = isValidDayStr(r.due) ? r.due : "";
    const lastDay = isValidDayStr(r.lastDay) ? r.lastDay : "";
    const stuckNum = typeof r.stuck === "number" && Number.isFinite(r.stuck) ? Math.floor(r.stuck) : 0;
    const stuck = Math.max(0, stuckNum);
    if (!due) continue; // 没有合法到期日的条目是废条目，丢掉
    out.items[id] = { level, due, lastDay, stuck };
  }
  return out;
}

/** 点「想起来了」后的新条目（不修改原对象） */
export function entryAfterKnown(entry: ReviewEntry | undefined, today: string): ReviewEntry {
  const prevLevel = entry ? entry.level : -1;
  const nextLevel = Math.min(prevLevel + 1, REVIEW_STEPS_DAYS.length - 1);
  const days = REVIEW_STEPS_DAYS[nextLevel] ?? 1;
  const prevStuck = entry ? entry.stuck : 0;
  return {
    level: nextLevel,
    due: addDaysToDayStr(today, days),
    lastDay: today,
    stuck: Math.max(0, prevStuck - 1),
  };
}

/** 点「卡壳了」后的新条目：明天再排到，同时在本次会话内由队列末尾重考一次 */
export function entryAfterStuck(entry: ReviewEntry | undefined, today: string): ReviewEntry {
  const prevStuck = entry ? entry.stuck : 0;
  return {
    level: -1,
    due: addDaysToDayStr(today, 1),
    lastDay: today,
    stuck: prevStuck + 1,
  };
}

/** 撤销一次回炉判断：把某张卡的排期恢复成判断前的样子（prev 为 undefined 表示此前未入池） */
export function restoreReviewEntry(
  book: ReviewBook,
  cardId: string,
  prev: ReviewEntry | undefined,
): ReviewBook {
  if (!cardId || cardId === "__proto__") return book;
  const items: Record<string, ReviewEntry> = { ...book.items };
  if (prev) items[cardId] = { ...prev };
  else delete items[cardId];
  return { schema: 1, items };
}

/** 应用一次回炉结果，返回新的 ReviewBook（旧对象不动） */
export function applyReviewResult(
  book: ReviewBook,
  cardId: string,
  result: "known" | "stuck",
  today: string,
): ReviewBook {
  if (!cardId) return book;
  const prev = book.items[cardId];
  const next = result === "known" ? entryAfterKnown(prev, today) : entryAfterStuck(prev, today);
  return { schema: 1, items: { ...book.items, [cardId]: next } };
}

/**
 * 把一批卡加入回炉池（幂等）：已经在池里的卡一律保持原排期不动，只给还没入池的卡建初始条目。
 * when = "today"：今天就能在「今日回炉」里见到它；when = "tomorrow"：明天首次到期。
 */
export function enrollCards(
  book: ReviewBook,
  cardIds: readonly string[],
  today: string,
  when: "today" | "tomorrow" = "today",
): ReviewBook {
  const due = when === "today" ? today : addDaysToDayStr(today, 1);
  const items = { ...book.items };
  let changed = false;
  for (const id of cardIds) {
    if (!id || items[id]) continue;
    items[id] = { level: -1, due, lastDay: "", stuck: 0 };
    changed = true;
  }
  return changed ? { schema: 1, items } : book;
}

/** 某卡当前是否属于「今日到期」：到期日 ≤ 今天，且今天还没处理过 */
export function isDueToday(entry: ReviewEntry | undefined, today: string): boolean {
  if (!entry) return false;
  return entry.due <= today && entry.lastDay !== today;
}

/** 今日到期队列的卡 id：按到期日早的优先、其次卡壳次数多的优先，再按卡库原顺序稳定排 */
export function selectDueCardIds(
  book: ReviewBook,
  cards: readonly Card[],
  today: string,
  chapterId?: string | null,
): string[] {
  const withIdx: Array<{ id: string; due: string; stuck: number; idx: number }> = [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i]!;
    if (chapterId && c.chapterId !== chapterId) continue;
    const e = book.items[c.id];
    if (isDueToday(e, today)) withIdx.push({ id: c.id, due: e!.due, stuck: e!.stuck, idx: i });
  }
  withIdx.sort((a, b) => {
    if (a.due !== b.due) return a.due < b.due ? -1 : 1;
    if (a.stuck !== b.stuck) return b.stuck - a.stuck;
    return a.idx - b.idx;
  });
  return withIdx.map((x) => x.id);
}

/** 顽固池卡 id（stuck > 0，可主动加练，不受今天是否已处理限制）：卡壳多的优先 */
export function selectStuckCardIds(
  book: ReviewBook,
  cards: readonly Card[],
  chapterId?: string | null,
): string[] {
  const withIdx: Array<{ id: string; stuck: number; idx: number }> = [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i]!;
    if (chapterId && c.chapterId !== chapterId) continue;
    const e = book.items[c.id];
    if (e && e.stuck >= STUCK_THRESHOLD) withIdx.push({ id: c.id, stuck: e.stuck, idx: i });
  }
  withIdx.sort((a, b) => (a.stuck !== b.stuck ? b.stuck - a.stuck : a.idx - b.idx));
  return withIdx.map((x) => x.id);
}

/** 一次遍历同时算出今日到期 / 顽固卡 / 未入池张数：给页头概览用，不排序、不建 3 份中间数组 */
export function summarizeReviewScope(
  book: ReviewBook,
  cards: readonly Card[],
  today: string,
): { due: number; stuck: number; unenrolled: number } {
  let due = 0;
  let stuck = 0;
  let unenrolled = 0;
  for (let i = 0; i < cards.length; i++) {
    const id = cards[i]!.id;
    const e = Object.prototype.hasOwnProperty.call(book.items, id) ? book.items[id] : undefined;
    if (!e) {
      unenrolled++;
      continue;
    }
    if (isDueToday(e, today)) due++;
    if (e.stuck >= STUCK_THRESHOLD) stuck++;
  }
  return { due, stuck, unenrolled };
}

/** 默认每次推荐入池的新卡张数（不强制；界面给“先加这批”与“全部一次加完”两个选择） */
export const DEFAULT_DAILY_NEW_CARDS = 30;

/**
 * 挑选本次要新入池的卡 id：星标优先（★★ → ★ → 无星），同档保持卡库原顺序；
 * limit 不传或非法表示不限制（全部未入池卡）。只挑还没在 book.items 里的卡。
 */
export function selectNewCardIdsToEnroll(
  book: ReviewBook,
  cards: readonly Card[],
  limit?: number,
): string[] {
  const pool: Array<{ id: string; star: number; idx: number }> = [];
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i]!;
    if (!c.id || Object.prototype.hasOwnProperty.call(book.items, c.id)) continue;
    const star = c.star === 2 ? 2 : c.star === 1 ? 1 : 0;
    pool.push({ id: c.id, star, idx: i });
  }
  pool.sort((a, b) => (a.star !== b.star ? b.star - a.star : a.idx - b.idx));
  const capped =
    limit !== undefined && Number.isFinite(limit) && limit >= 0
      ? pool.slice(0, Math.floor(limit))
      : pool;
  return capped.map((p) => p.id);
}

/** 截止某日（含当天）到期日 ≤ day 的卡张数：给「明天预计回炉多少张」做估算，不读 lastDay */
export function countCardsDueByDay(
  book: ReviewBook,
  cards: readonly Card[],
  day: string,
): number {
  let n = 0;
  for (let i = 0; i < cards.length; i++) {
    const id = cards[i]!.id;
    const e = Object.prototype.hasOwnProperty.call(book.items, id) ? book.items[id] : undefined;
    if (e && e.due <= day) n++;
  }
  return n;
}

/** 范围内未入池的卡 id（给「一键加入今日回炉」用） */
export function unenrolledCardIds(
  book: ReviewBook,
  cards: readonly Card[],
  chapterId?: string | null,
): string[] {
  const out: string[] = [];
  for (const c of cards) {
    if (chapterId && c.chapterId !== chapterId) continue;
    if (!book.items[c.id]) out.push(c.id);
  }
  return out;
}

/** 两条排期并成一条：due 取更早的那天（不推迟复习）；stuck 取最大值（不丢卡壳历史） */
function mergeTwoEntries(a: ReviewEntry, b: ReviewEntry): ReviewEntry {
  let base = a;
  if (b.due < a.due) base = b;
  else if (b.due === a.due) {
    if (b.stuck !== a.stuck) base = b.stuck > a.stuck ? b : a;
    else if (b.level !== a.level) base = b.level > a.level ? b : a;
  }
  const other = base === a ? b : a;
  return {
    level: base.level,
    due: base.due,
    lastDay: base.lastDay > other.lastDay ? base.lastDay : other.lastDay,
    stuck: Math.max(a.stuck, b.stuck),
  };
}

/**
 * 两份回炉簿合并（备份合并导入 / 跨设备汇总用）：可交换、幂等、不修改入参。
 *
 * 逐条走 mergeTwoEntries（与查重同一口径）：due 取更早（绝不推迟复习）、stuck 取最大（不丢卡壳历史）、
 * level 取更早到期那条（卡壳回退的那条更保守）、lastDay 取更晚（今天已背过的别因合并再冒出来）。
 */
export function mergeReviewBooks(a: ReviewBook, b: ReviewBook): ReviewBook {
  const items: Record<string, ReviewEntry> = {};
  const ids = new Set<string>([...Object.keys(a.items), ...Object.keys(b.items)]);
  for (const id of ids) {
    if (!id || id === "__proto__") continue;
    const ea = Object.prototype.hasOwnProperty.call(a.items, id) ? a.items[id] : undefined;
    const eb = Object.prototype.hasOwnProperty.call(b.items, id) ? b.items[id] : undefined;
    if (ea && eb) items[id] = mergeTwoEntries(ea, eb);
    else if (ea || eb) items[id] = { ...(ea ?? eb)! };
  }
  return { schema: 1, items };
}

/** 合法回炉簿的最小形状；用来区分「备份里没有 review 字段」和「review 字段被写坏了」，防止坏字段把本地排期清光 */
export function isReviewBookShape(raw: unknown): raw is { items: Record<string, unknown> } {
  if (!raw || typeof raw !== "object") return false;
  const items = (raw as { items?: unknown }).items;
  return Boolean(items && typeof items === "object" && !Array.isArray(items));
}

/**
 * 查重合并删卡后迁移回炉排期（纯函数，返回新簿，不修改入参）：
 * 被删卡的排期并到保留卡名下；被删卡名下的键删除，不留孤儿。
 */
export function mergeReviewEntriesOnDedupe(
  book: ReviewBook,
  keepId: string,
  removedIds: readonly string[],
): ReviewBook {
  const items: Record<string, ReviewEntry> = { ...book.items };
  for (const rid of removedIds) {
    if (!rid || rid === keepId) continue;
    const src = items[rid];
    if (!src) continue;
    const dst = items[keepId];
    items[keepId] = dst ? mergeTwoEntries(dst, src) : src;
    delete items[rid];
  }
  return { schema: 1, items };
}
