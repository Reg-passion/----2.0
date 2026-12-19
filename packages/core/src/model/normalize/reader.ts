/**
 * 阅读器页面规范化
 *
 * 负责清洗阅读页、文本块和挖空范围；不涉及笔记、学科和导图。
 */

import { createTextBlock, splitBlocks } from "../../reader/blocks.ts";
import { sanitizeClozes } from "../../reader/cloze.ts";
import {
  isClozeMode,
  isSplitRule,
  isTitleStatus,
  type ClozeRange,
  type ReaderPage,
  type TextBlock,
} from "../../reader/model.ts";
import { toStringValue } from "./common.ts";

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

export function normalizeReaderPage(id: string, input: unknown): ReaderPage | null {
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
    createdAt: typeof p.createdAt === "number" && Number.isFinite(p.createdAt) ? p.createdAt : now,
    updatedAt: typeof p.updatedAt === "number" && Number.isFinite(p.updatedAt) ? p.updatedAt : now,
  };
}
