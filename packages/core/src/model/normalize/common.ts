/**
 * 规范化公共小工具
 *
 * 标签拆分与文本 / 数字收敛：各层规范化共用的基础规则，不依赖具体数据结构。
 */

/** 一张卡最多挂几条栏目标签（画布上一条栏目就是一组横带，太多等于没有栏目） */
export const MAX_TAGS_PER_NODE = 6;

/** 一条标签最多几个字（横带左端那行小字，长一点就挤） */
export const MAX_TAG_LEN = 12;

/**
 * 把输入框里那一行拆成标签
 *
 * 逗号、顿号、分号、空格都算分隔 —— 中文输入法下这几种人都会混着打。
 * 规则和 normalize 里读文件时的一致，手输和读盘不会变成两个口径。
 */
export function splitTags(input: string): string[] {
  const parts = input
    .split(/[,，、;；\s]+/)
    .map((t) => t.trim())
    .filter((t) => t !== "");
  const uniq: string[] = [];
  for (const t of parts) {
    const cut = t.slice(0, MAX_TAG_LEN);
    if (!uniq.includes(cut)) uniq.push(cut);
    if (uniq.length >= MAX_TAGS_PER_NODE) break;
  }
  return uniq;
}

/** 坐标缺失 / 非法时的兜底值 */
const FALLBACK_COORD = 0;

export function toFiniteNumber(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : FALLBACK_COORD;
}

export function toStringValue(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/**
 * 外部 JSON 带进来的 "__proto__" 键
 *
 * 直接写进普通对象会换掉整张记录表的原型：键值成了新原型，Object.keys / JSON
 * 都看不到它，界面上就像这个学科 / 章凭空消失了。程序生成的 id 永远不会是它。
 */
export function isUnsafeKey(key: string): boolean {
  return key === "__proto__";
}

/** 记录表查活只看自有键，别让继承来的 "__proto__" 被当成已有记录 */
export function hasRecord<T>(record: Record<string, T>, key: string): boolean {
  // 不用 Object.hasOwn（Chrome 93+）：老 Android WebView 上读档直接白屏（A5）
  return Object.prototype.hasOwnProperty.call(record, key);
}
