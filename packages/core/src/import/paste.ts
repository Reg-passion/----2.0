/**
 * 讲义导入 —— 把粘贴进来的原文自动切成笔记块
 *
 * 用户实际的原文形态（来自截图）：
 *
 *   2. 资本主义工商业的社会主义改造
 *   第一，用（　　）的方法改造资本主义工商业。
 *   第二，采取从低级到高级的（国家资本主义）的过渡形式。
 *   初级形式的国家资本主义是……；高级形式是（公私合营，包括个别企业的公私合营和全行业公私合营）。
 *   三个步骤：……、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。
 *
 * 切块策略（按优先级）：
 *   1. 空行分段 —— 最明确的信号
 *   2. 编号开头（第一/第二/1./2./①②/一、二、）—— 每个编号开始一个新块
 *   3. 句号结尾 —— 兜底，按句子切
 *
 * 不切的情况：
 *   - 标题行（很短、没有句号、后面紧跟内容）单独成块并标记
 *   - 过长的段落（> 300 字）按句号再切，避免一个块大得没法背
 */

/** 挖空判据和渲染共用同一套（超长的（……）不算挖空），别在这儿另写一份正则 */
import { countHoles } from "../cloze/parse.ts";
import type { Card } from "../model/db.ts";
import { createCard, looksLikeQuestionText } from "../notes/notes.ts";

/** 一段原文切出来的一个块 */
export interface ParsedBlock {
  text: string;
  /** 是否是标题行（短、无句末标点、不含逗号） */
  isHeading: boolean;
  /** 这一块有几个挖空 */
  holeCount: number;
  /** 「一行一卡」模式下的正面（可空，空 = 整行当题干/原文） */
  question?: string;
  /** 「一行一卡」模式下的背面 */
  answer?: string;
  /** 「一行一卡」模式下这一行被分成了几列（≥2 才是 正面 | 背面） */
  columns?: number;
}

/** 粘贴模式：自动分块（默认）/ 一行一卡 */
export type PasteMode = "blocks" | "lines";

/**
 * 把一行切成列：按 |、全角 ｜、制表符切，去首尾空白
 *
 * 兼容「| 正面 | 背面 |」这种带前导/尾随竖线的 Markdown 表格行；
 * 只剥最外侧的边框竖线，中间的空列必须保留（否则「| | 答案 |」或「问题 || 答案」会串列）。
 */
export function splitColumns(line: string): string[] {
  if (!/[|｜]/.test(line)) {
    const cols = line.split("\t").map((c) => c.trim());
    return cols.some(Boolean) ? cols : [];
  }
  let body = line.trim();
  if (body.startsWith("|") || body.startsWith("｜")) body = body.slice(1);
  if (body.endsWith("|") || body.endsWith("｜")) body = body.slice(0, -1);
  const cols = body.split(/[|｜]/).map((c) => c.trim());
  return cols.some(Boolean) ? cols : [];
}

/** Markdown 表格分隔行（如 |---|:---:|）不是知识点，导入时应跳过 */
function isMarkdownSeparatorRow(cols: readonly string[]): boolean {
  return cols.length > 0 && cols.every((c) => /^:?-{2,}:?$/.test(c));
}

/** 「一行一卡」：每行一张卡 */
export function parseLineBlocks(raw: string): ParsedBlock[] {
  if (!raw || !raw.trim()) return [];
  const text = raw.replace(/\r\n?/g, "\n");
  const out: ParsedBlock[] = [];
  const rawLines = text.split("\n");
  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    if (!rawLine.trim()) continue;
    const cols = splitColumns(rawLine);
    if (cols.length === 0 || isMarkdownSeparatorRow(cols)) continue;
    // Markdown 表头（「| 列名 | 列名 |」紧跟分隔行）：表头是字段名不是考点，跳过不生成卡片
    let j = i + 1;
    while (j < rawLines.length && !rawLines[j]!.trim()) j++;
    if (j < rawLines.length && isMarkdownSeparatorRow(splitColumns(rawLines[j]!))) continue;
    if (cols.length >= 2) {
      const question = cols.slice(0, -1).join(" · ");
      const answer = cols[cols.length - 1]!;
      out.push({
        text: rawLine.trim(),
        isHeading: false,
        holeCount: countHoles(answer),
        question,
        answer,
        columns: cols.length,
      });
    } else {
      const answer = cols[0]!;
      out.push({
        text: rawLine.trim(),
        isHeading: false,
        holeCount: countHoles(answer),
        question: "",
        answer,
        columns: 1,
      });
    }
  }
  return out;
}

/** 按模式解析粘贴内容 */
export function parsePastedTextWithMode(raw: string, mode: PasteMode): ParsedBlock[] {
  return mode === "lines" ? parseLineBlocks(raw) : parsePastedText(raw);
}

/** 陈述句没有现成问题时给一个能直接抽背的正面试题（背面始终是完整原文，绝不落空） */
function promptForStatement(text: string): string {
  const firstLine = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const chars = [...firstLine];
  const short = chars.length > 18 ? chars.slice(0, 18).join("") + "…" : firstLine;
  return short ? `请默写：${short}` : "请回忆并默写本卡内容";
}

/**
 * 「一行一卡」的块 → 卡片
 *
 *   背面含（…）挖空           → 挖空卡，正面列只作语境提示（可空）
 *   两列以上且正面非空        → 问答卡（正面问题、背面答案）
 *   单列且像问句              → 问答卡（正面问题、背面留空待补）
 *   单列陈述句 / 正面为空     → 自动生成「请默写：…」正面 + 原文背面，避免翻面看到空答案
 */
export function lineBlockToCard(block: ParsedBlock): Card {
  const question = (block.question ?? "").trim();
  const answer = (block.answer ?? block.text).trim();
  if (countHoles(answer) > 0) return createCard(question, answer, "cloze");
  if (!answer) return createCard(question, "", "basic");
  if (!question && looksLikeQuestionText(answer)) return createCard(answer, "", "basic");
  if (!question) return createCard(promptForStatement(answer), answer, "basic");
  return createCard(question, answer, "basic");
}

/** 编号开头的模式 */
const NUMBERING_RX =
  /^\s*(?:[0-9０-９]+[.、．)）]|[（(][0-9０-９]+[)）]|[一二三四五六七八九十百]+[、.．]|第[一二三四五六七八九十百0-9]+[，,、.]|[①②③④⑤⑥⑦⑧⑨⑩]|[-*•·])\s*/;

/** 句末标点 */
const SENTENCE_END_RX = /[。！？；]$/;

/** 单个块的最大长度（超过就按句号再切） */
const MAX_BLOCK_LEN = 300;

/**
 * 码点长度
 *
 * ★ emoji 这类非 BMP 字符在 UTF-16 里占 2 个单元：按 `.length` 算，
 *   200 个 emoji 是 400，会被当成超长段落拦腰切开。按码点算才是「用户看到几个字」。
 */
function cpLen(s: string): number {
  let n = 0;
  for (const _ of s) n += 1;
  return n;
}

/**
 * 前 n 个码点结束处的 UTF-16 下标
 *
 * 硬切时用它定位，保证不会切在代理对中间（把一个 emoji 劈成两半）。
 */
function cpCut(s: string, n: number): number {
  let i = 0;
  let count = 0;
  for (const ch of s) {
    if (count >= n) break;
    count += 1;
    i += ch.length;
  }
  return i;
}

/**
 * 按句末标点切，保留标点
 *
 * ★ 不用 lookbehind（`(?<=...)`）：老版本 WebView 的正则引擎不认这种写法，
 *   解析到就抛 SyntaxError —— 整个模块连带应用都起不来（不是「切错」，是「打不开」）。
 *   这里改成手写扫描，线性、不回溯。
 * ★ 英文句点后必须跟空白或文本结束才算一句结束，否则 3.14 / e.g. 会被拦腰切开。
 */
function splitBySentenceEnd(text: string): string[] {
  const out: string[] = [];
  let buf = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    buf += ch;
    if (ch === "。" || ch === "！" || ch === "？" || ch === "；" || ch === "!" || ch === "?" || ch === ";") {
      out.push(buf);
      buf = "";
      continue;
    }
    if (ch === ".") {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) {
        out.push(buf);
        buf = "";
      }
    }
  }
  if (buf) out.push(buf);
  return out;
}

/** 标题行判定：短、无句号 */
function isHeadingLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (cpLen(t) > 40) return false;
  if (SENTENCE_END_RX.test(t)) return false;
  // 有逗号说明是句子片段，不是标题
  if (/[，,]/.test(t)) return false;
  return true;
}

/**
 * 超长段落按句号再切
 *
 * 只在「没有任何编号」的纯长段上调用，避免把正常段落切碎。
 */
function splitLongParagraph(text: string): string[] {
  if (cpLen(text) <= MAX_BLOCK_LEN) return [text];

  // 按句末标点（中文全角 + 英文半角）切，保留标点
  const parts = splitBySentenceEnd(text);
  const out: string[] = [];
  let buf = "";
  let bufLen = 0; // buf 的码点数

  // 单句本身超过上限（OCR 丢标点）时也要硬切，不能整段留成一张巨卡
  const flush = (): void => {
    let rest = buf;
    while (cpLen(rest) > MAX_BLOCK_LEN) {
      // 按码点切，emoji 不会被劈成半个代理对
      const cut = cpCut(rest, MAX_BLOCK_LEN);
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest.trim()) out.push(rest);
    buf = "";
    bufLen = 0;
  };

  for (const p of parts) {
    if (!p.trim()) continue;
    const plen = cpLen(p);
    if (buf && bufLen + plen > MAX_BLOCK_LEN) flush();
    buf += p;
    bufLen += plen;
  }
  if (buf) flush();

  return out.length ? out : [text];
}

/**
 * 把粘贴的原文切成块
 *
 * @param raw 粘贴进来的原文
 */
export function parsePastedText(raw: string): ParsedBlock[] {
  if (!raw || !raw.trim()) return [];

  // 统一换行符
  const text = raw.replace(/\r\n?/g, "\n");

  const blocks: ParsedBlock[] = [];

  // 第一步：按空行分段
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

  for (const para of paragraphs) {
    const lines = para.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    // 单行段落：直接处理
    if (lines.length === 1) {
      blocks.push(...makeBlocksFromLine(lines[0]!));
      continue;
    }

    // 多行段落：逐行看，标题与编号开头的另起一块
    let buf: string[] = [];
    for (const line of lines) {
      // 标题行前面如果有内容，先收掉；标题本身永远单独成块，
      // 哪怕它是段落第一行 —— 否则后面没有编号的正文会把它一起吞进卡片
      if (isHeadingLine(line)) {
        if (buf.length > 0) {
          blocks.push(...makeBlocksFromText(buf.join("\n")));
          buf = [];
        }
        blocks.push({
          text: line,
          isHeading: true,
          holeCount: countHoles(line),
        });
        continue;
      }
      const startsNew = NUMBERING_RX.test(line);
      if (startsNew && buf.length > 0) {
        blocks.push(...makeBlocksFromText(buf.join("\n")));
        buf = [];
      }
      buf.push(line);
    }
    if (buf.length > 0) blocks.push(...makeBlocksFromText(buf.join("\n")));
  }

  return blocks.filter((b) => b.text.trim());
}

/** 从单行生成块 */
function makeBlocksFromLine(line: string): ParsedBlock[] {
  if (isHeadingLine(line)) {
    return [{ text: line, isHeading: true, holeCount: countHoles(line) }];
  }
  return makeBlocksFromText(line);
}

/** 从一段文字生成块（超长的按句号切） */
function makeBlocksFromText(text: string): ParsedBlock[] {
  const parts = splitLongParagraph(text);
  return parts.map((t) => {
    const trimmed = t.trim();
    return {
      text: trimmed,
      isHeading: isHeadingLine(trimmed),
      holeCount: countHoles(trimmed),
    };
  });
}

/**
 * 估算导入结果
 *
 * 在用户确认前预览：「将生成 12 个块，其中 8 个含挖空，共 23 处挖空」。
 */
export function summarizeBlocks(blocks: ParsedBlock[]): {
  total: number;
  withHoles: number;
  totalHoles: number;
  headings: number;
} {
  let withHoles = 0;
  let totalHoles = 0;
  let headings = 0;

  for (const b of blocks) {
    if (b.isHeading) headings++;
    if (b.holeCount > 0) {
      withHoles++;
      totalHoles += b.holeCount;
    }
  }

  return { total: blocks.length, withHoles, totalHoles, headings };
}
