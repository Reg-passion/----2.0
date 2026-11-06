/**
 * 旧阅读器切块 —— 仅供旧档兼容（normalize 补块用）
 *
 * 三种切块规则（对应目标 App 的 reader_dialog_split_block）：
 *   paragraph 按段落：每一行一块（OCR 文本通常一段一行）
 *   blankLine 按空行：连续空行才分块，块内保留换行
 *   period    按句号：每个句子一块，句号留在句尾
 */

import { makeBlockId } from "../model/ids.ts";
import type { SplitRule, TextBlock } from "./model.ts";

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

