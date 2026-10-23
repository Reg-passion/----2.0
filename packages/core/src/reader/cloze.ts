/**
 * 挖空引擎 —— 纯函数，零 DOM
 *
 * 对应目标 App 的五种挖空方式中「可本地实现」的四种：
 *   template  模板挖空：字 / 词 / 段 × 固定 / 随机间隔
 *   rule      规则挖空：数字 / 年份 / 英文 / 自定义词 / 括号符号
 *   brush     挖空刷：选区 → 区间，再次选中取消
 *   manual    手动挖空：本质上也是一段选区
 *   ai        暂时只留接口（density），不假装有模型
 *
 * 输出一律是 ClozeRange[]（字符区间），不返回替换后的文本。
 */

import type { ClozeMode, ClozeRange } from "./model.ts";

// ─────────────────────────── 区间基础运算 ───────────────────────────

/**
 * 合并重叠 / 相邻的区间
 *
 * 相邻也合并：挖空刷分两次划了两个紧挨着的区间，视觉上应该是一处。
 */
export function mergeRanges(ranges: readonly ClozeRange[]): ClozeRange[] {
  const sorted = ranges
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
    .map((r) => ({ start: Math.trunc(r.start), end: Math.trunc(r.end), mode: r.mode }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out: ClozeRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** 把区间修到 [0, text.length]、丢掉空区间，并合并重叠 */
export function sanitizeClozes(text: string, ranges: readonly ClozeRange[]): ClozeRange[] {
  const len = text.length;
  const fixed: ClozeRange[] = [];

  for (const r of ranges) {
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end)) continue;
    let start = Math.max(0, Math.min(len, Math.trunc(r.start)));
    let end = Math.max(0, Math.min(len, Math.trunc(r.end)));
    if (start > end) [start, end] = [end, start];
    if (end <= start) continue;
    fixed.push({ start, end, mode: r.mode });
  }

  return mergeRanges(fixed);
}

/**
 * 「覆盖 / 补充」策略
 *
 * overwrite = true  → 新挖空完全替换旧的（目标 App 的「覆盖原有挖空」）
 * overwrite = false → 在旧挖空上补充（默认策略）
 */
export function diffClozes(
  existing: readonly ClozeRange[],
  incoming: readonly ClozeRange[],
  overwrite: boolean,
): ClozeRange[] {
  if (overwrite) return mergeRanges(incoming);
  return mergeRanges([...existing, ...incoming]);
}

/**
 * 挖空刷：选区落成区间 / 再次选中取消
 *
 * - 选中的正好是一个已有区间 → 取消它
 * - 选区完全落在某个已有区间内 → 取消那个区间
 * - 否则新增，并与相邻区间合并
 */
export function toggleBrushRange(
  existing: readonly ClozeRange[],
  start: number,
  end: number,
): ClozeRange[] {
  let a = Math.min(start, end);
  let b = Math.max(start, end);
  if (b <= a) return existing.slice();

  const exact = existing.find((r) => r.start === a && r.end === b);
  const containing = exact ?? existing.find((r) => r.start <= a && b <= r.end);
  if (containing) return existing.filter((r) => r !== containing);

  return mergeRanges([...existing, { start: a, end: b, mode: "brush" }]);
}

/** 渲染用切片：文字 / 挖空交替 */
export type ClozeSegment =
  | { type: "text"; text: string }
  | { type: "hole"; text: string; range: ClozeRange; index: number };

export function clozeSegments(text: string, ranges: readonly ClozeRange[]): ClozeSegment[] {
  const clean = sanitizeClozes(text, ranges);
  const out: ClozeSegment[] = [];
  let cursor = 0;

  clean.forEach((range, index) => {
    if (range.start > cursor) {
      out.push({ type: "text", text: text.slice(cursor, range.start) });
    }
    out.push({ type: "hole", text: text.slice(range.start, range.end), range, index });
    cursor = range.end;
  });

  if (cursor < text.length) out.push({ type: "text", text: text.slice(cursor) });
  return out;
}

// ─────────────────────────── 字符单位 ───────────────────────────

interface Unit {
  start: number;
  end: number;
}

const PUNCT_RX =
  /[\s\u3000，。！？；：、,.!?;:…—\-—_（）()\[\]【】《》〈〉“”"'‘’·~～]/u;

function isPunctuation(ch: string): boolean {
  return PUNCT_RX.test(ch);
}

function charUnits(text: string): Unit[] {
  const units: Unit[] = [];
  let offset = 0;
  for (const ch of text) {
    const start = offset;
    offset += ch.length;
    if (isPunctuation(ch)) continue;
    units.push({ start, end: offset });
  }
  return units;
}

interface SegmenterLike {
  segment(input: string): Iterable<{ segment: string; index: number; isWordLike?: boolean }>;
}

type SegmenterCtor = new (
  locale?: string,
  options?: { granularity: "word" },
) => SegmenterLike;

function wordUnits(text: string): Unit[] {
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (typeof Ctor === "function") {
    try {
      const seg = new Ctor("zh", { granularity: "word" });
      const out: Unit[] = [];
      for (const part of seg.segment(text)) {
        if (part.isWordLike === false) continue;
        const value = part.segment;
        // 纯标点 / 空白不算词
        if (!value.trim() || isPunctuation(value)) continue;
        out.push({ start: part.index, end: part.index + value.length });
      }
      return out;
    } catch {
      // 环境不支持中文分词 → 走兜底
    }
  }

  // 兜底：英文整词 + 每个汉字
  const out: Unit[] = [];
  const rx = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*|[\u3400-\u9fff]/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** 段：按换行切；每段是一个整体 */
function segmentUnits(text: string): Unit[] {
  const out: Unit[] = [];
  const rx = /[^\n]+/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    if (!m[0].trim()) continue;
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function buildUnits(text: string, unit: ClozeUnit): Unit[] {
  if (unit === "char") return charUnits(text);
  if (unit === "word") return wordUnits(text);
  return segmentUnits(text);
}

// ─────────────────────────── 模板挖空 ───────────────────────────

export type ClozeUnit = "char" | "word" | "segment";

export interface FixedInterval {
  kind: "fixed";
  /** 每间隔 N 个字 */
  every: number;
  /** 隐藏 M 个字 */
  hide: number;
}

export interface RandomInterval {
  kind: "random";
  everyMin: number;
  everyMax: number;
  hideMin: number;
  hideMax: number;
}

export type ClozeInterval = FixedInterval | RandomInterval;

export interface TemplateClozeOptions {
  unit: ClozeUnit;
  interval: ClozeInterval;
  /** 随机间隔的种子；不给就用文本哈希（同一段文本结果稳定） */
  seed?: number;
}

const MAX_SPAN = 200;

function clampInt(v: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(v)));
}

/** FNV-1a 32 位，用于把文本映射成稳定种子 */
export function hashSeed(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 —— 小而稳的确定性随机数 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/**
 * 模板挖空
 *
 * 固定间隔「每间隔 3 个字，隐藏 3 个字」= 先留 3 个字，再藏 3 个字，
 * 循环下去。所以开头永远露着，标题/首句不会被挖掉。
 *
 * 随机间隔每一轮重新抽「间隔」和「隐藏长度」。
 */
export function templateCloze(text: string, opts: TemplateClozeOptions): ClozeRange[] {
  const units = buildUnits(text, opts.unit);
  if (units.length === 0) return [];

  const rng = makeRng(opts.seed ?? hashSeed(text));
  const mode: ClozeMode = "template";
  const out: ClozeRange[] = [];

  let cursor = 0;
  while (cursor < units.length) {
    let every: number;
    let hide: number;

    if (opts.interval.kind === "fixed") {
      every = clampInt(opts.interval.every, 1, MAX_SPAN, 3);
      hide = clampInt(opts.interval.hide, 1, MAX_SPAN, 3);
    } else {
      const everyMin = clampInt(opts.interval.everyMin, 1, MAX_SPAN, 1);
      const everyMax = clampInt(opts.interval.everyMax, 1, MAX_SPAN, 3);
      const hideMin = clampInt(opts.interval.hideMin, 1, MAX_SPAN, 1);
      const hideMax = clampInt(opts.interval.hideMax, 1, MAX_SPAN, 3);
      every = randomInt(rng, everyMin, everyMax);
      hide = randomInt(rng, hideMin, hideMax);
    }

    const startUnit = cursor + every;
    if (startUnit >= units.length) break;
    const endUnit = Math.min(units.length, startUnit + hide);

    // 相邻字之间有标点/空白 → 断开成两个区间，别把标点也遮掉
    let runStart = units[startUnit]!.start;
    let prevEnd = units[startUnit]!.end;

    for (let i = startUnit + 1; i < endUnit; i++) {
      const u = units[i]!;
      if (u.start !== prevEnd) {
        out.push({ start: runStart, end: prevEnd, mode });
        runStart = u.start;
      }
      prevEnd = u.end;
    }
    out.push({ start: runStart, end: prevEnd, mode });

    cursor = endUnit;
  }

  return mergeRanges(out);
}

// ─────────────────────────── 规则挖空 ───────────────────────────

export interface RuleContentOptions {
  /** 数字（含小数） */
  digits?: boolean;
  /** 年份（18xx / 19xx / 20xx） */
  years?: boolean;
  /** 英文单词 */
  english?: boolean;
  /** 自定义词语，可多个 */
  customWords?: readonly string[];
}

export interface RuleSymbolOptions {
  /** (内容) 与 （内容） */
  paren?: boolean;
  /** [内容] */
  square?: boolean;
  /** 【内容】 */
  lenticular?: boolean;
  /** “内容” 与 "内容" */
  quotes?: boolean;
  /** 自定义「以 X 开始，以 Y 结束」 */
  custom?: { start: string; end: string } | null;
}

export interface RuleClozeOptions {
  content?: RuleContentOptions;
  symbols?: RuleSymbolOptions;
}

const YEAR_RX = /(?:18|19|20)\d{2}/g;
const DIGIT_RX = /\d+(?:[.．]\d+)*/g;
const ENGLISH_RX = /[A-Za-z][A-Za-z'’\-]*/g;

const PAREN_RX = /[（(]([^（）()\n]{1,60})[）)]/g;
const SQUARE_RX = /[\[［]([^\[\]［］\n]{1,60})[\]］]/g;
const LENTICULAR_RX = /【([^【】\n]{1,60})】/g;
const QUOTE_CN_RX = /“([^“”\n]{1,60})”/g;
const QUOTE_EN_RX = /"([^"\n]{1,60})"/g;

const MAX_CUSTOM_WORD_LEN = 100;

function pushRegexMatches(
  text: string,
  rx: RegExp,
  group: number,
  out: ClozeRange[],
): void {
  rx.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const value = m[group];
    if (!value) continue;
    const start = m.index + m[0].indexOf(value);
    out.push({ start, end: start + value.length, mode: "rule" });
    if (m[0].length === 0) rx.lastIndex++;
  }
}

function pushLiteral(text: string, word: string, out: ClozeRange[]): void {
  if (!word) return;
  let from = 0;
  for (;;) {
    const idx = text.indexOf(word, from);
    if (idx < 0) break;
    out.push({ start: idx, end: idx + word.length, mode: "rule" });
    from = idx + word.length;
  }
}

function pushCustomSymbols(
  text: string,
  startToken: string,
  endToken: string,
  out: ClozeRange[],
): void {
  if (!startToken || !endToken) return;
  let from = 0;
  while (from < text.length) {
    const s = text.indexOf(startToken, from);
    if (s < 0) break;
    const innerStart = s + startToken.length;
    const e = text.indexOf(endToken, innerStart);
    if (e < 0) break;
    if (e > innerStart) {
      out.push({ start: innerStart, end: e, mode: "rule" });
    }
    from = e + endToken.length;
  }
}

/**
 * 规则挖空
 *
 * 按内容：数字 / 年份 / 英文 / 自定义词语
 * 按符号：(内容) [内容] 【内容】 “内容” 自定义起止符
 *
 * 符号规则只挖「内容」，不挖符号本身 —— 揭示后括号还在，
 * 和截图里「（工业化建设）」的样子一致。
 */
export function ruleCloze(text: string, opts: RuleClozeOptions): ClozeRange[] {
  const out: ClozeRange[] = [];
  const content = opts.content;
  const symbols = opts.symbols;

  if (content) {
    if (content.digits) pushRegexMatches(text, DIGIT_RX, 0, out);
    if (content.years) pushRegexMatches(text, YEAR_RX, 0, out);
    if (content.english) pushRegexMatches(text, ENGLISH_RX, 0, out);

    if (content.customWords?.length) {
      for (const raw of content.customWords) {
        const word = raw.trim().slice(0, MAX_CUSTOM_WORD_LEN);
        pushLiteral(text, word, out);
      }
    }
  }

  if (symbols) {
    if (symbols.paren) pushRegexMatches(text, PAREN_RX, 1, out);
    if (symbols.square) pushRegexMatches(text, SQUARE_RX, 1, out);
    if (symbols.lenticular) pushRegexMatches(text, LENTICULAR_RX, 1, out);
    if (symbols.quotes) {
      pushRegexMatches(text, QUOTE_CN_RX, 1, out);
      pushRegexMatches(text, QUOTE_EN_RX, 1, out);
    }
    if (symbols.custom) {
      pushCustomSymbols(text, symbols.custom.start, symbols.custom.end, out);
    }
  }

  return mergeRanges(out);
}

// ─────────────────────────── 标题（本地摘取） ───────────────────────────

/**
 * 从正文摘一个标题
 *
 * 目标 App 的「AI生成标题」提示词未知；这里的本地兜底规则是取第一句，
 * 去掉标点，超过 18 字截断。接口留好，之后换成模型调用即可。
 */
export function suggestTitle(text: string, maxLen = 18): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const first = clean.split(/[。！？!?；;]/)[0]?.trim() ?? "";
  const base = first || clean;
  return base.length > maxLen ? base.slice(0, maxLen) + "…" : base;
}
