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

/** 一段原文切出来的一个块 */
export interface ParsedBlock {
  text: string;
  /** 是否是标题行（短、无句末标点、不含逗号） */
  isHeading: boolean;
  /** 这一块有几个挖空 */
  holeCount: number;
}

/** 编号开头的模式 */
const NUMBERING_RX =
  /^\s*(?:[0-9０-９]+[.、．)）]|[（(][0-9０-９]+[)）]|[一二三四五六七八九十百]+[、.．]|第[一二三四五六七八九十百0-9]+[，,、.]|[①②③④⑤⑥⑦⑧⑨⑩]|[-*•·])\s*/;

/** 句末标点 */
const SENTENCE_END_RX = /[。！？；]$/;

/** 单个块的最大长度（超过就按句号再切） */
const MAX_BLOCK_LEN = 300;

/** 标题行判定：短、无句号 */
function isHeadingLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (t.length > 40) return false;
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
  if (text.length <= MAX_BLOCK_LEN) return [text];

  // 按句号/问号/感叹号切，保留标点
  const parts = text.split(/(?<=[。！？])/);
  const out: string[] = [];
  let buf = "";

  // 单句本身超过上限（OCR 丢标点）时也要硬切，不能整段留成一张巨卡
  const flush = (): void => {
    let rest = buf;
    while (rest.length > MAX_BLOCK_LEN) {
      let cut = MAX_BLOCK_LEN;
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut--; // 不切在代理对中间
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    if (rest.trim()) out.push(rest);
    buf = "";
  };

  for (const p of parts) {
    if (!p.trim()) continue;
    if (buf.length + p.length > MAX_BLOCK_LEN && buf) flush();
    buf += p;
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
