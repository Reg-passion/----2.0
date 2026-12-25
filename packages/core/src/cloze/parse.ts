/**
 * 挖空解析 —— 思维导图 2.0 的核心
 *
 * 用户的原文形态（来自真实截图）：
 *
 *   2. 资本主义工商业的社会主义改造
 *   第一，用（　　）的方法改造资本主义工商业。
 *   第二，采取从低级到高级的（国家资本主义）的过渡形式。
 *   初级形式的国家资本主义是……；高级形式是（公私合营，包括个别企业的公私合营和全行业公私合营）。
 *   三个步骤：……、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。
 *
 * 规则：
 *   （有内容）  → 有答案的挖空，遮住内容
 *   （　　）    → 空白挖空（只有空格/全角空格），遮成方框
 *   （超长内容）→ 不处理（避免把整段当挖空）
 *   （嵌套）    → 只认内层，外层当普通文本
 *
 * 为什么不用程序猜挖空点（原版 exam.js 的做法）：
 *   程序猜的准确率七八成，用户手工挖的准确率 100%。
 *   2.0 把「挖哪里」的决定权完全交给用户。
 */

/** 一段文本解析后的片段 */
export type Segment =
  | { type: "text"; text: string }
  | { type: "hole"; answer: string; raw: string };

/** 挖空位置信息（用于渲染时定位） */
export interface Hole {
  /** 在原文中的起始下标（含左括号） */
  start: number;
  /** 结束下标（右括号之后的下一位，即 slice(start, end) 取整段括号） */
  end: number;
  /** 括号内的内容；空串 = 空白挖空 */
  answer: string;
  /** 原始的括号文本，如 "（赎买）" */
  raw: string;
}

/** 挖空内容的最大长度：超过就当普通括号（避免把整段文字当挖空） */
const MAX_ANSWER_LEN = 40;

/** 字面量正则每次在函数内新建，避免模块级 g 正则共享 lastIndex 互相干扰 */
const HOLE_RX_SOURCE = "（([^（）]*)）";

/** 按 Unicode 码点计长度：emoji 这类代理对算 1 个字，不按 UTF-16 单元算 2 个 */
function charLength(s: string): number {
  return [...s].length;
}

/** 判定括号内容是否「算一个挖空」 */
function isHoleContent(content: string): boolean {
  // 去掉空白后判断
  const trimmed = content.replace(/[\s\u3000]/g, "");
  if (charLength(trimmed) > MAX_ANSWER_LEN) return false;
  return true;
}

/**
 * 行首的纯编号括号是讲义序号，不是答案
 *
 * `（1）第一项` / `（一）总论` 这类行首编号在导入时会被当成分块标记，
 * 如果又当挖空，整张卡会变成挖空卡、复习时遮住编号本身。
 * 只认行首，正文中间的 `（1）` 仍按挖空处理；四位数按年份/数字答案保留。
 */
const LINE_NUMBERING_RX = /^(?:[0-9０-９]{1,2}|[一二三四五六七八九十百]+)$/;

function isLineStartNumbering(text: string, start: number, content: string): boolean {
  if (!LINE_NUMBERING_RX.test(content.replace(/[\s\u3000]/g, ""))) return false;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return /^[\s\u3000]*$/.test(text.slice(lineStart, start));
}

/**
 * 解析文本，返回片段序列
 *
 * 例：
 *   "第一，用（　　）的方法"        → [text("第一，用"), hole(""), text("的方法")]
 *   "高级形式是（公私合营）"        → [text("高级形式是"), hole("公私合营")]
 */
export function parse(text: string): Segment[] {
  const segments: Segment[] = [];
  let lastIndex = 0;

  const rx = new RegExp(HOLE_RX_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const content = m[1] ?? "";
    if (!isHoleContent(content)) continue;
    if (isLineStartNumbering(text, m.index, content)) continue;

    // 括号前的普通文本
    if (m.index > lastIndex) {
      segments.push({ type: "text", text: text.slice(lastIndex, m.index) });
    }
    // 挖空
    const answer = content.replace(/^[\s\u3000]+|[\s\u3000]+$/g, "");
    segments.push({ type: "hole", answer, raw: m[0] });
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: "text", text: text.slice(lastIndex) });
  }

  return segments;
}

/** 提取所有挖空（带位置），用于需要精确知道位置时 */
export function findHoles(text: string): Hole[] {
  const holes: Hole[] = [];
  const rx = new RegExp(HOLE_RX_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const content = m[1] ?? "";
    if (!isHoleContent(content)) continue;
    if (isLineStartNumbering(text, m.index, content)) continue;
    holes.push({
      start: m.index,
      end: m.index + m[0].length,
      answer: content.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ""),
      raw: m[0],
    });
  }
  return holes;
}

/** countHoles 按原文缓存：查重/统计/工具栏同步会在卡库克隆后反复问同一段文字 */
const HOLE_COUNT_CACHE_MAX = 4000;
const holeCountCache = new Map<string, number>();

/** 这段文本里有几个挖空？ */
export function countHoles(text: string): number {
  const hit = holeCountCache.get(text);
  if (hit !== undefined) return hit;
  const n = findHoles(text).length;
  if (holeCountCache.size >= HOLE_COUNT_CACHE_MAX) holeCountCache.clear();
  holeCountCache.set(text, n);
  return n;
}

/**
 * 把文本还原成「纯文本」（去掉挖空标记，保留答案）
 * 用于搜索、导出
 */
export function toPlainText(text: string): string {
  return parse(text)
    .map((s) => (s.type === "text" ? s.text : s.answer))
    .join("");
}

/**
 * 遮住一个挖空后该显示成什么
 *
 * 挖空在界面上遮住时统一显示成等长的 ▢ 串（空白挖空给两个格），
 * 三处渲染（导出文本、卡库翻卡、背诵浮层）都走这里，别各写一遍。
 */
export function maskHole(answer: string): string {
  return "（" + maskBlocks(charLength(answer)) + "）";
}

/** 遮罩方框：至少 2 格、最多 8 格；关键词和挖空共用这一套口径 */
export function maskBlocks(length: number): string {
  return "▢".repeat(Math.min(Math.max(length, 2), 8));
}

/**
 * 生成「全部遮住」时的展示文本
 * 空白挖空显示为 ▢，有答案的挖空显示为相同长度的 ▢
 */
// 只给测试用：钉住「遮字后行首编号不动」的口径，生产渲染走 maskBlocks
/* test-only */ export function toMaskedText(text: string): string {
  return parse(text)
    .map((s) => (s.type === "text" ? s.text : maskHole(s.answer)))
    .join("");
}
