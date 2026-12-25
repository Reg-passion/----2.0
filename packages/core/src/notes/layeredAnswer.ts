/**
 * 分层问答卡答案 —— 规范纯文本 ↔ 结构对象 的无损双向转换（零 DOM）
 *
 * 为什么真源仍是 Card.answer 字符串而不是给 Card 加 points 字段：
 *   normalizeCard 白名单重建卡片，cardIdentity / cardForTransfer / dedupe 也只认现有字段；
 *   把分层结构用一套有严格语法的普通文本存进 answer，就能原样穿过存档、备份、查重与跨科搬卡。
 *
 * 规范格式（行序固定：总纲 → 各点及其展开 → 补充）：
 *   一句话：先给出最核心的定性
 *   ①根本标准：让群众满意是价值取向和根本标准
 *   展开：这里放这一段的长论证，支持多行（每行一个「展开：」）
 *   ②正确政绩观：打基础、利长远
 *   补充：例子或易混提示（每行一个「补充：」）
 *
 * 严格规则：
 *   - parseLayeredAnswer 只认上面四种行首格式；普通未分层的旧答案一律返回 null（走原文编辑/原翻面）；
 *   - isLayeredAnswerText 额外要求「解析后再序列化 == 规范化原文」，只有完全规范的文本才触发分层背诵；
 *   - suggestLayeredDraft 把旧纯文本整理成一份建议草稿（不修改输入、不落库），由界面预览确认后才采用。
 */

import { countHoles } from "../cloze/parse.ts";
import { countHides } from "../cloze/keywords.ts";

export interface AnswerPoint {
  label: string;
  core: string;
  detail: string;
}

export interface LayeredAnswer {
  summary: string;
  points: AnswerPoint[];
  extra: string;
}

export interface LayerDraftSuggestion {
  draft: LayeredAnswer;
  /** true = 从非规范纯文本整理出的建议稿；false = 原本就已经是分层文本（只做规范化） */
  fromPlain: boolean;
}

const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳"];

const SUMMARY_LINE_RX = /^一句话[：:](.*)$/;
const DETAIL_LINE_RX = /^展开[：:](.*)$/;
const EXTRA_LINE_RX = /^补充[：:](.*)$/;
const CANON_POINT_RX = /^(?:[①-⑳]|\d{1,3}[.、])(.*)$/;

/** 单行字段（总纲 / 核心句）里不允许换行；标签里不允许冒号（冒号是标签与正句的分隔符） */
function inlineText(s: string, isLabel = false): string {
  const oneLine = (s || "").replace(/\s*\r?\n\s*/g, " ").trim();
  return isLabel ? oneLine.replace(/[：:]/g, "、") : oneLine;
}

function multiLines(s: string): string[] {
  return (s || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function markerOf(index: number): string {
  return index < CIRCLED.length ? CIRCLED[index]! : `${index + 1}.`;
}

function normalizeRawText(text: string): string {
  return (text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

/** 结构对象 → 规范纯文本（幂等：序列化结果再解析、再序列化保持不变） */
export function serializeLayeredAnswer(data: LayeredAnswer): string {
  const out: string[] = [];
  const summary = inlineText(data.summary);
  if (summary) out.push(`一句话：${summary}`);

  const cleanPoints = (data.points || []).filter(
    (p) => p && (inlineText(p.label, true) || inlineText(p.core) || multiLines(p.detail).length > 0),
  );
  cleanPoints.forEach((p, i) => {
    const label = inlineText(p.label, true);
    const core = inlineText(p.core);
    out.push(`${markerOf(i)}${label ? `${label}：` : "："}${core}`);
    for (const line of multiLines(p.detail)) out.push(`展开：${line}`);
  });

  for (const line of multiLines(data.extra)) out.push(`补充：${line}`);
  return out.join("\n");
}

/**
 * 解析规范分层文本；只要有一行不属于规范格式（或乱序）就返回 null，绝不丢弃用户文字。
 */
export function parseLayeredAnswer(text: string): LayeredAnswer | null {
  const norm = normalizeRawText(text);
  if (!norm) return null;
  const out: LayeredAnswer = { summary: "", points: [], extra: "" };
  const summaryParts: string[] = [];
  const extraParts: string[] = [];
  let seenPoint = false;
  let seenExtra = false;

  for (const line of norm.split("\n")) {
    const sum = line.match(SUMMARY_LINE_RX);
    if (sum) {
      if (seenPoint || seenExtra) return null;
      summaryParts.push(sum[1]!.trim());
      continue;
    }

    const pointMatch = line.match(CANON_POINT_RX);
    if (pointMatch) {
      if (seenExtra) return null;
      seenPoint = true;
      const body = pointMatch[1] ?? "";
      const mColon = body.search(/[：:]/);
      let label = "";
      let core = body.trim();
      if (mColon > 0) {
        const before = body.slice(0, mColon).trim();
        // 规范序列化的标签不含冒号且较短；超过 40 字说明是把长句写在了标签位，保守整行当核心句
        if ([...before].length <= 40) {
          label = before;
          core = body.slice(mColon + 1).trim();
        }
      } else if (body.startsWith("：") || body.startsWith(":")) {
        label = "";
        core = body.slice(1).trim();
      }
      out.points.push({ label, core, detail: "" });
      continue;
    }

    const det = line.match(DETAIL_LINE_RX);
    if (det) {
      if (!seenPoint || seenExtra || out.points.length === 0) return null;
      const last = out.points[out.points.length - 1]!;
      last.detail = last.detail ? `${last.detail}\n${det[1]!.trim()}` : det[1]!.trim();
      continue;
    }

    const ext = line.match(EXTRA_LINE_RX);
    if (ext) {
      seenExtra = true;
      extraParts.push(ext[1]!.trim());
      continue;
    }

    // 非规范行：宁可退回原文模式，也不把用户正文吞掉
    return null;
  }

  out.summary = summaryParts.filter(Boolean).join(" ");
  out.extra = extraParts.filter(Boolean).join("\n");
  if (!out.summary && out.points.length === 0 && !out.extra) return null;
  return out;
}

/** 只有严格规范、且含至少一个得分点的文本才在背诵/阅读卡里走「分层渐进揭示」 */
export function isLayeredAnswerText(text: string): boolean {
  const parsed = parseLayeredAnswer(text);
  if (!parsed || parsed.points.length === 0) return false;
  return serializeLayeredAnswer(parsed) === normalizeRawText(text);
}

/** 把一行点正文拆成「标签 + 核心句」：标签须 ≤20 字且不含句读，否则整行作核心句 */
function splitDraftPointBody(body: string): AnswerPoint {
  const colonIdx = body.search(/[：:]/);
  if (colonIdx > 0) {
    const before = body.slice(0, colonIdx).trim();
    if ([...before].length <= 20 && !/[，,。；;]/.test(before)) {
      return { label: before, core: body.slice(colonIdx + 1).trim(), detail: "" };
    }
  }
  return { label: "", core: body.trim(), detail: "" };
}

/**
 * 旧纯文本 → 分层建议草稿（纯函数，不写库）。
 * 原则：原文的实质字词一个不丢（只剥编号壳与「一句话：」「展开：」「补充」这类引导词），
 * 解析结果保证通过 serializeLayeredAnswer 无损往返，供界面弹预览确认后再采用。
 */
export function suggestLayeredDraft(text: string): LayerDraftSuggestion {
  const canon = parseLayeredAnswer(text);
  if (canon && serializeLayeredAnswer(canon) === normalizeRawText(text)) {
    return { draft: canon, fromPlain: false };
  }

  const rawNorm = (text || "").replace(/\r\n?/g, "\n");
  const segments: string[] = [];
  for (const rawLine of rawNorm.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    // 支持一段里连写的 ①…②…：在圈号前切开（lookahead 在 Chrome 80 稳定支持）
    for (const part of trimmed.split(/(?=[①-⑳])/)) {
      if (part.trim()) segments.push(part.trim());
    }
  }

  let summary = "";
  let extra = "";
  const points: AnswerPoint[] = [];
  const extraLines: string[] = [];

  for (const seg of segments) {
    const sum = seg.match(/^(?:一句话|总纲)[：:]\s*(.*)$/);
    if (sum && !summary) {
      summary = sum[1]!.trim();
      continue;
    }
    if (/^补充[：:·\s]/.test(seg)) {
      const body = seg.replace(/^补充[：:·\s]+\s*/, "").trim();
      extraLines.push(body || seg);
      continue;
    }
    const det = seg.match(/^展开[：:]\s*(.*)$/);
    if (det && points.length > 0) {
      const last = points[points.length - 1]!;
      last.detail = last.detail ? `${last.detail}\n${det[1]!.trim()}` : det[1]!.trim();
      continue;
    }
    const numbered = seg.match(/^(?:[①-⑳]|\d{1,2}[.、]|[（(]\d{1,2}[)）]|[一二三四五六七八九十]+[、.．])\s*(.*)$/);
    if (numbered) {
      points.push(splitDraftPointBody(numbered[1] ?? ""));
      continue;
    }
    // 没有编号、也没有引导词的普通段落：单独成为一个要点核心句，不埋进别的点的补充里
    points.push(splitDraftPointBody(seg));
  }

  if (points.length === 0 && summary) {
    points.push({ label: "", core: summary, detail: "" });
    summary = "";
  }
  extra = extraLines.join("\n");
  const draft: LayeredAnswer = { summary, points, extra };
  return { draft, fromPlain: true };
}

/** 开启 parenOpen 时只有显式自测遮词（默认遮的隐藏段）算自测点；否则统计（）洞 */
export function selfTestCountOf(text: string, parenOpen: boolean): number {
  return parenOpen ? countHides(text) : countHoles(text);
}

/** 分层编辑器的统计文案（给人看的，不写内部符号黑话） */
export function layeredSummaryText(draft: LayeredAnswer, selfTestCount: number): string {
  const n = draft.points.filter((p) => p.core.trim() || p.label.trim()).length;
  const parts = [`${n} 个得分点`];
  if (selfTestCount > 0) parts.push(`${selfTestCount} 个自测点`);
  if (draft.extra.trim()) parts.push("有补充（完整展开时显示）");
  return parts.join(" · ");
}
