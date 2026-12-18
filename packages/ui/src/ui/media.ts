/**
 * 手机断点的共用查询
 *
 * 原来 NoteView.ts 和 CardPeek.ts 各写了一份 `(max-width: 760px)` 与 matchMedia：
 * 口径一旦改一处漏一处，就会出现「笔记页按手机排版、看卡浮层还按桌面排版」。
 */

export const PHONE_MEDIA = "(max-width: 760px)";

let phoneQuery: MediaQueryList | null = null;

/** 全局共用一个 MediaQueryList：matchMedia 每次调用都要解析一遍查询串 */
export function phoneMedia(): MediaQueryList {
  phoneQuery ??= window.matchMedia(PHONE_MEDIA);
  return phoneQuery;
}

export function isPhone(): boolean {
  return phoneMedia().matches;
}
