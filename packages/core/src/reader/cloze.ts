/**
 * 旧阅读器挖空区间清洗 —— 仅供旧档兼容
 *
 * 旧数据里挖空只存字符区间，这里负责把越界 / 倒置 / 重叠的区间修回正文范围。
 * 新卡片的挖空走 cloze/parse.ts（按括号解析），不再使用这套引擎。
 */

import type { ClozeRange } from "./model.ts";

/** 合并重叠 / 相邻的区间（相邻也合并，视觉上算一处） */
function mergeRanges(ranges: readonly ClozeRange[]): ClozeRange[] {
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
