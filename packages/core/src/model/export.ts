/**
 * 导出 —— 内容库（+ 折叠快照）→ 备份文件
 *
 * 平时各键分开存：内容在 mindmap2-db-v1，折叠 / 当前章 / 缩放在视图态键里。
 * 备份带内容 + 折叠快照：换设备导进来既不用重画，也不会满屏展开；
 * 当前章、缩放仍然不带——那是「这台怎么看」，不是图的一部分。
 */

import type { DB } from "./db.ts";
import { collectExportCollapsed, isDBLike, isFutureVersion, normalizeDB } from "./normalize.ts";
import { collectAliveNodeIds } from "./traverse.ts";
import {
  isReviewBookShape,
  normalizeReviewBook,
  type ReviewBook,
} from "../notes/reviewSchedule.ts";

export interface ContentCounts {
  subjects: number;
  chapters: number;
  subMaps: number;
  nodes: number;
  /** 随身记里的卡片总数（每科一本随身记，本数没有信息量） */
  cards: number;
}

export function countContent(db: DB): ContentCounts {
  let chapters = 0;
  let subMaps = 0;
  let nodes = 0;
  let cards = 0;
  for (const subject of Object.values(db.subjects)) {
    chapters += Object.keys(subject.chapters).length;
    for (const note of Object.values(subject.notes)) cards += note.cards.length;
    if (subject.overview) nodes += subject.overview.nodes.length;
    for (const chapter of Object.values(subject.chapters)) {
      nodes += chapter.map.nodes.length;
      subMaps += Object.keys(chapter.subMaps).length;
      for (const sub of Object.values(chapter.subMaps)) nodes += sub.nodes.length;
    }
  }
  return { subjects: Object.keys(db.subjects).length, chapters, subMaps, nodes, cards };
}

/** 一句人话，导入确认和导出完成共用 */
export function countsLine(c: ContentCounts): string {
  const head = `${c.subjects} 个学科、${c.chapters} 章、${c.subMaps} 张子图、${c.nodes} 个节点`;
  return c.cards > 0 ? `${head}、${c.cards} 张卡` : head;
}

/**
 * 文件名按本地日期，不用 UTC
 *
 * 旧版用 toISOString()，晚上 8 点后导出的文件会写成「昨天」——
 * 一天几份备份时看不出哪份最新。
 */
export function exportFileName(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `复习数据_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/**
 * 备份文件 = 内容库 + 一份折叠快照
 *
 * 折叠不属于内容库（平时存在视图态键里），但备份如果不带它，
 * 换设备导进来就是一张全展开的图，几十上百张卡糊成一片。
 * 读侧（normalizeDB）不认这个字段，所以别的宿主读到也不受影响。
 */
export interface ExportFile extends DB {
  collapsed?: Record<string, true>;
  /** 可选：回炉排期簿（独立键 mindmap2-review-v1 的快照）。老版本不认识会原样忽略，不影响 normalizeDB */
  review?: ReviewBook;
}

/** 缩进 1 空格：备份要能 diff，但 145KB 的图压成一行没法看 */
export function serializeExport(
  db: DB,
  collapsed: Record<string, boolean>,
  review?: ReviewBook,
): string {
  const known = collectAliveNodeIds(db);

  const snapshot: Record<string, true> = {};
  for (const [id, isCollapsed] of Object.entries(collapsed)) {
    // 只留还存在的节点：删掉的卡不该在备份里越积越多
    if (isCollapsed && known.has(id)) snapshot[id] = true;
  }

  const cleanReview = review ? normalizeReviewBook(review) : undefined;
  const file: ExportFile = { ...db };
  if (Object.keys(snapshot).length > 0) file.collapsed = snapshot;
  if (cleanReview && Object.keys(cleanReview.items).length > 0) file.review = cleanReview;
  return JSON.stringify(file, null, 1);
}

/** 从备份 JSON 里读回炉排期：没有 review 键或字段形状坏了返回 undefined（调用方据此保留本地排期，绝不误清空） */
export function collectExportReview(input: unknown): ReviewBook | undefined {
  if (input == null || typeof input !== "object") return undefined;
  if (!Object.prototype.hasOwnProperty.call(input, "review")) return undefined;
  const raw = (input as { review?: unknown }).review;
  return isReviewBookShape(raw) ? normalizeReviewBook(raw) : undefined;
}

// ─────────────────────── 导入前的留底 ───────────────────────

/**
 * 整库覆盖之前钉的一份底
 *
 * 内存里的撤销栈刷新就没了，而「导入」恰恰是重启之后才发现选错文件的那种操作，
 * 所以覆盖前把内容 + 折叠单独写一个键，跨刷新、跨重启都还在。
 */
export interface PreImportSnapshot {
  /** 存底的时刻（毫秒），用来说「今天 11:03 那份」 */
  at: number;
  db: DB;
  collapsed: Record<string, true>;
  /** 导入前的回炉排期：撤回导入时一并退回（旧留底没这个字段则不动排期） */
  review?: ReviewBook;
}

export function makePreImportSnapshot(
  db: DB,
  collapsed: Record<string, boolean>,
  at: number,
  review?: ReviewBook,
): PreImportSnapshot {
  const folded: Record<string, true> = {};
  for (const [id, isCollapsed] of Object.entries(collapsed)) if (isCollapsed) folded[id] = true;
  const snap: PreImportSnapshot = { at, db, collapsed: folded };
  if (review !== undefined) snap.review = normalizeReviewBook(review);
  return snap;
}

/** 留底留几份：只留一份的话，第二次整库覆盖就把唯一退路顶掉了，而选错文件往往正是连着试两次 */
export const PRE_IMPORT_KEEP = 2;

/**
 * 读留底：现在存的是「最近几份」的数组（新的在前），旧版只有单独一份对象。
 * 两种形状都要认——用户库里可能正躺着上一版留的那一份，不能当他不存在。
 */
export function parsePreImportSnapshots(raw: unknown): PreImportSnapshot[] {
  if (Array.isArray(raw)) {
    const out: PreImportSnapshot[] = [];
    for (const item of raw) {
      const snap = parsePreImportSnapshot(item);
      if (snap) out.push(snap);
    }
    return out;
  }
  const single = parsePreImportSnapshot(raw);
  return single ? [single] : [];
}

/** 压一份新底进去：新的排最前，超出的从最旧那份扔掉 */
export function pushPreImportSnapshot(
  list: PreImportSnapshot[],
  snap: PreImportSnapshot,
): PreImportSnapshot[] {
  return [snap, ...list].slice(0, PRE_IMPORT_KEEP);
}

/** 读底：形状不认识就当没有，别让一份脏留底把管理菜单卡死 */
export function parsePreImportSnapshot(raw: unknown): PreImportSnapshot | null {
  if (raw == null || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  // 光看「是个对象」不够：{} / [] 会被 normalizeDB 补成空库，
  // 在管理菜单里显示成一份 0 内容的假底，恢复它等于清库
  if (!isDBLike(v.db)) return null;
  // 更高版本的留底：normalizeDB 会剥字段，撤回它等于把新数据改坏
  if (isFutureVersion(v.db)) return null;
  const folded = v.collapsed;
  const snap: PreImportSnapshot = {
    at: typeof v.at === "number" ? v.at : 0,
    db: normalizeDB(v.db),
    collapsed:
      folded != null && typeof folded === "object"
        ? collectExportCollapsed({ collapsed: folded })
        : {},
  };
  if (isReviewBookShape(v.review)) snap.review = normalizeReviewBook(v.review);
  return snap;
}

/** 留底时间说人话：当天只报时分，跨天再补日期 */
export function snapshotTimeLabel(at: number, now: Date): string {
  if (!Number.isFinite(at) || at <= 0) return "更早";
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? `今天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
