/**
 * 阅读器模型 —— 一页文本 = 若干文本块
 *
 * 复刻目标（截图里的笔记页）：
 *   一页 OCR / 导入文本 → 按规则切成块 → 每块一张卡片
 *   卡片有标题（可 AI 生成、可手改）、正文、挖空
 *
 * ★ 挖空只存字符区间，不存「替换后的文本」。
 *   这样改正文、重新渲染、导出，都不会把挖空和原文错位。
 */

import type { BlockId } from "../model/db.ts";

/** 挖空来源 */
export type ClozeMode = "ai" | "rule" | "template" | "manual" | "brush";

/**
 * 挖空区间（UTF-16 下标，与 String.slice 一致）
 *
 * [start, end) —— end 不含。
 * 符号类规则（如「(内容)」）只挖括号内的内容，括号本身留在正文里，
 * 所以揭示态看起来就是截图里的「（工业化建设）」。
 */
export interface ClozeRange {
  start: number;
  end: number;
  mode: ClozeMode;
}

/** 标题生成状态（标题可能是异步生成且失败的） */
export type TitleStatus = "none" | "generating" | "ready" | "failed";

/** 切块规则 */
export type SplitRule = "paragraph" | "blankLine" | "period";

export interface TextBlock {
  id: BlockId;
  /** 块所在页（当前只做单页，先固定 1） */
  pageNo: number;
  text: string;
  /** 块标题；缺省时显示占位「文本块」 */
  title?: string;
  titleStatus: TitleStatus;
  clozes: ClozeRange[];
}

export interface ReaderPage {
  id: string;
  title: string;
  /** 这一页的原文；重新切块时以它为准 */
  text: string;
  splitRule: SplitRule;
  pageNo: number;
  blocks: TextBlock[];
  createdAt: number;
  updatedAt: number;
}

/** 标题还没生成（或生成失败）时的占位 */
export const DEFAULT_BLOCK_TITLE = "文本块";

export const CLOZE_MODES: readonly ClozeMode[] = ["ai", "rule", "template", "manual", "brush"];

export const SPLIT_RULES: readonly SplitRule[] = ["paragraph", "blankLine", "period"];

export function isClozeMode(v: unknown): v is ClozeMode {
  return typeof v === "string" && (CLOZE_MODES as readonly string[]).includes(v);
}

export function isSplitRule(v: unknown): v is SplitRule {
  return typeof v === "string" && (SPLIT_RULES as readonly string[]).includes(v);
}

export function isTitleStatus(v: unknown): v is TitleStatus {
  return v === "none" || v === "generating" || v === "ready" || v === "failed";
}
