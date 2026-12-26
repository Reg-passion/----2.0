/**
 * 顶层存档 / 设置 / 视图态规范化
 *
 * 负责整库组装、版本挡板、设置和视图态的恢复；不涉及具体学科内部结构。
 */

import {
  defaultSettings,
  defaultViewState,
  emptyDB,
  SCHEMA_VERSION,
  type DB,
  type Settings,
  type ViewState,
} from "../db.ts";
import { sweepOverviewRefs, type RefIndexCache } from "../../graph/overview.ts";
import { collectAliveNodeIds } from "../traverse.ts";
import { hasRecord, isUnsafeKey } from "./common.ts";
import { normalizeSubject } from "./subject.ts";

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
  // 没有版本号 = 1.x 老档，正常升级；有版本号却不是能比较的数字（"3" / NaN / {}）= 认不出来源，
  // 一律按「更高版本」挡下留底，别让白名单静默剥字段
  if (v === undefined) return false;
  if (typeof v !== "number" || !Number.isFinite(v)) return true;
  return v > SCHEMA_VERSION;
}

/**
 * 规范化整个 DB
 *
 * 接受任意外部 JSON（可能是旧版本、可能缺字段、可能有脏数据），
 * 输出结构完整、可安全使用的 DB。
 */
export function normalizeDB(input: unknown): DB {
  if (input == null || typeof input !== "object") return emptyDB();
  if (isFutureVersion(input)) {
    throw new Error("存档来自更高版本或版本号无法识别，拒绝规范化以免丢失字段");
  }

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
    ? [...new Set(raw.subjectOrder.filter((sid) => typeof sid === "string" && hasRecord(db.subjects, sid)))]
    : [];
  for (const sid of Object.keys(db.subjects)) {
    if (!subjectOrder.includes(sid)) subjectOrder.push(sid);
  }
  db.subjectOrder = subjectOrder as DB["subjectOrder"];

  // 总图的引用能指到别的学科：全库拼好后再清一遍，删科 / 删章 / 删卡留下的死引用才认得出。
  // 节点索引缓存整趟共用：每个源学科只建一次，别每张引用各扫一遍全科
  const indexCache: RefIndexCache = new Map();
  for (const sid of db.subjectOrder) {
    const subject = db.subjects[sid];
    if (subject?.overview) sweepOverviewRefs(subject, db, indexCache);
  }

  return db;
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
    // 卡库隐藏段默认收成「……」；只有明确存了 true（用户自己打开「显示内容」）才直接露原文
    libShowHidden: raw.libShowHidden === true,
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

  const current: ViewState["current"] = {
    subjectId: idOrNull(rawCurrent.subjectId),
    chapterId: idOrNull(rawCurrent.chapterId),
    subMapId: idOrNull(rawCurrent.subMapId),
    // 总图是学科级的一层，认不出来的值一律当「不在总图」
    ...(rawCurrent.overview === 1 ? { overview: 1 as const } : {}),
  };
  const mode = pickEnum<ViewState["layoutMode"]>(
    raw.layoutMode,
    ["radial", "right", "down", "timeline"],
    d.layoutMode,
  );
  return {
    current,
    collapsed,
    selectedNodeId: idOrNull(raw.selectedNodeId),
    notesView: pickEnum<ViewState["notesView"]>(raw.notesView, ["home", "book"], d.notesView),
    noteChapter: idOrNull(raw.noteChapter),
    mode: pickEnum<ViewState["mode"]>(raw.mode, ["edit", "review"], d.mode),
    pane: pickEnum<ViewState["pane"]>(raw.pane, ["map", "note"], d.pane),
    railOpen: typeof raw.railOpen === "boolean" ? raw.railOpen : d.railOpen,
    // 时间线是总图专属档：章视图 / 子图里不认 timeline，回落成从左到右
    layoutMode: current.overview === 1 || mode !== "timeline" ? mode : "right",
  };
}

/**
 * 清掉折叠字典里指向已删节点的死键
 *
 * 折叠态是视图态，但会跟着每次存盘写进视图键；删节点 / 章 / 子图时不清，
 * 死键只会越积越多。按整库的存活节点扫一遍，顺手把历史遗留的也带掉。
 */
export function pruneViewCollapsed(db: DB, collapsed: Record<string, boolean>): void {
  const alive = collectAliveNodeIds(db);
  for (const id of Object.keys(collapsed)) {
    if (!alive.has(id)) delete collapsed[id];
  }
}
