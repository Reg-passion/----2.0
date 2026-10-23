/**
 * 文本块操作 —— 切块 / 建页 / 批量挖空
 *
 * 三种切块规则（对应目标 App 的 reader_dialog_split_block）：
 *   paragraph 按段落：每一行一块（OCR 文本通常一段一行）
 *   blankLine 按空行：连续空行才分块，块内保留换行
 *   period    按句号：每个句子一块，句号留在句尾
 */

import { makeBlockId, makeReaderPageId } from "../model/ids.ts";
import type {
  ClozeRange,
  ReaderPage,
  SplitRule,
  TextBlock,
  TitleStatus,
} from "./model.ts";
import {
  diffClozes,
  ruleCloze,
  sanitizeClozes,
  templateCloze,
  toggleBrushRange,
  type RuleClozeOptions,
  type TemplateClozeOptions,
} from "./cloze.ts";

/** 句末标点（中英文；英文句点只在句尾/空白前切，避免切开小数） */
const PERIOD_END_RX = /[。！？!?；;]/;

function splitSentences(text: string): string[] {
  const out: string[] = [];

  for (const line of text.split(/\n+/)) {
    if (!line.trim()) continue;

    let buf = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      buf += ch;
      const isEnglishPeriod =
        ch === "." && (i === line.length - 1 || /\s/.test(line[i + 1] ?? ""));
      if (PERIOD_END_RX.test(ch) || isEnglishPeriod) {
        if (buf.trim()) out.push(buf.trim());
        buf = "";
      }
    }
    if (buf.trim()) out.push(buf.trim());
  }

  return out;
}

/** 把整页文本切成块 */
export function splitBlocks(text: string, rule: SplitRule): string[] {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  if (rule === "paragraph") {
    return normalized
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  if (rule === "blankLine") {
    return normalized
      .split(/\n\s*\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return splitSentences(normalized);
}

export function createTextBlock(text: string, pageNo = 1): TextBlock {
  return {
    id: makeBlockId(),
    pageNo,
    text,
    titleStatus: "none",
    clozes: [],
  };
}

export function createReaderPage(
  title: string,
  text: string,
  rule: SplitRule,
  pageNo = 1,
): ReaderPage {
  const now = Date.now();
  return {
    id: makeReaderPageId(),
    title: title.trim() || "未命名页面",
    text: text.replace(/\r\n?/g, "\n"),
    splitRule: rule,
    pageNo,
    blocks: splitBlocks(text, rule).map((t) => createTextBlock(t, pageNo)),
    createdAt: now,
    updatedAt: now,
  };
}

/** 按新规则重新切块（块标题与挖空会重建） */
export function resplitPage(page: ReaderPage, rule: SplitRule): void {
  page.splitRule = rule;
  page.blocks = splitBlocks(page.text, rule).map((t) => createTextBlock(t, page.pageNo));
  page.updatedAt = Date.now();
}

export function findBlock(page: ReaderPage, blockId: string): TextBlock | null {
  return page.blocks.find((b) => b.id === blockId) ?? null;
}

export function setBlockTitle(
  page: ReaderPage,
  blockId: string,
  title: string,
  status: TitleStatus = "ready",
): boolean {
  const block = findBlock(page, blockId);
  if (!block) return false;
  const trimmed = title.trim();
  if (trimmed) block.title = trimmed;
  else delete block.title;
  block.titleStatus = status;
  page.updatedAt = Date.now();
  return true;
}

export function setBlockTitleStatus(
  page: ReaderPage,
  blockId: string,
  status: TitleStatus,
): boolean {
  const block = findBlock(page, blockId);
  if (!block) return false;
  block.titleStatus = status;
  page.updatedAt = Date.now();
  return true;
}

// ─────────────────────────── 批量挖空 ───────────────────────────

function applyToBlocks(
  page: ReaderPage,
  run: (block: TextBlock) => ClozeRange[],
  overwrite: boolean,
): number {
  let total = 0;
  for (const block of page.blocks) {
    const incoming = sanitizeClozes(block.text, run(block));
    block.clozes = diffClozes(block.clozes, incoming, overwrite);
    total += incoming.length;
  }
  page.updatedAt = Date.now();
  return total;
}

/** 整页套模板挖空；返回本次生成的区间数 */
export function applyTemplateToPage(
  page: ReaderPage,
  opts: TemplateClozeOptions,
  overwrite: boolean,
): number {
  return applyToBlocks(page, (block) => templateCloze(block.text, opts), overwrite);
}

/** 整页套规则挖空；返回本次匹配到的区间数 */
export function applyRulesToPage(
  page: ReaderPage,
  opts: RuleClozeOptions,
  overwrite: boolean,
): number {
  return applyToBlocks(page, (block) => ruleCloze(block.text, opts), overwrite);
}

export function setBlockClozes(
  page: ReaderPage,
  blockId: string,
  ranges: readonly ClozeRange[],
  overwrite = true,
): boolean {
  const block = findBlock(page, blockId);
  if (!block) return false;
  block.clozes = diffClozes(block.clozes, sanitizeClozes(block.text, ranges), overwrite);
  page.updatedAt = Date.now();
  return true;
}

/** 挖空刷落点；返回是否改动了这一块 */
export function brushBlock(
  page: ReaderPage,
  blockId: string,
  start: number,
  end: number,
): boolean {
  const block = findBlock(page, blockId);
  if (!block) return false;
  const next = toggleBrushRange(block.clozes, start, end);
  block.clozes = sanitizeClozes(block.text, next);
  page.updatedAt = Date.now();
  return true;
}

/** 当前页的挖空总数 */
export function countPageClozes(page: ReaderPage): number {
  return page.blocks.reduce((sum, b) => sum + b.clozes.length, 0);
}
