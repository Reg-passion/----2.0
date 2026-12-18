/**
 * 作用域切换的纯函数（只改传进来的 ViewState，不碰 DOM / store / 存档）
 *
 * 之前在 main.ts 的 boot() 闭包里散落着 7 处手写作用域切换，每处都要记得：
 * 离开旧章先记形状、目标章取自己的形状、清 selectedNodeId、删掉 overview 标记。
 * 漏一处就会出现「目录在章里、画布还在总图」或「切回章里停在菜单没有的形状」。
 */

import type { ViewState } from "../../../packages/core/src/model/db.ts";

export type ScopeTarget = ViewState["current"];
export type LayoutMode = ViewState["layoutMode"];
export type ScopeLayoutMap = Map<string, LayoutMode>;

/** 章形状的记号：`学科|章` */
export function scopeKey(c: ScopeTarget): string {
  return `${c.subjectId ?? ""}|${c.chapterId ?? ""}`;
}

export function rememberLayout(
  layouts: ScopeLayoutMap,
  c: ScopeTarget,
  mode: LayoutMode,
): void {
  if (c.chapterId && mode !== "timeline") layouts.set(scopeKey(c), mode);
}

export function layoutFor(layouts: ScopeLayoutMap, c: ScopeTarget): LayoutMode {
  return layouts.get(scopeKey(c)) ?? "right";
}

/**
 * 切到章作用域：记下旧章形状 → 取目标章形状 → 换 current、清 overview、清选中
 */
export function enterChapterScope(
  v: ViewState,
  current: ScopeTarget,
  layouts: ScopeLayoutMap,
): void {
  rememberLayout(layouts, v.current, v.layoutMode);
  v.layoutMode = current.chapterId ? layoutFor(layouts, current) : "right";
  v.current = { ...current };
  delete v.current.overview;
  v.selectedNodeId = null;
}

export interface ScopeOptions {
  /** true = 切到学科级关联总图（总图固定时间线） */
  overview?: boolean;
  /** 切换后要选中的节点（undefined = 不额外指定，走默认清空） */
  focusNodeId?: string | null;
}

/** 通用作用域切换入口：总图 / 章两种作用域走同一套收尾 */
export function setScope(
  v: ViewState,
  current: ScopeTarget,
  layouts: ScopeLayoutMap,
  opts: ScopeOptions = {},
): void {
  if (opts.overview) {
    rememberLayout(layouts, v.current, v.layoutMode);
    v.current = { ...current, overview: 1 };
    v.layoutMode = "timeline";
    v.selectedNodeId = opts.focusNodeId ?? null;
    return;
  }
  enterChapterScope(v, current, layouts);
  if (opts.focusNodeId !== undefined) v.selectedNodeId = opts.focusNodeId;
}
