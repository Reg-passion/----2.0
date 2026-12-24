/**
 * 撤销栈的裁剪策略
 *
 * 一步 = 一份整库对象图。除了步数封顶，再按堆内存预算收口：
 * 大库在手机上先撞预算，就丢最老的几步；但永远至少留一步 ——
 * 「撤销」不能在库一大之后就变成死的按钮。
 */

/** 最多记几步 */
export const UNDO_STEPS = 80;

/** 快照合计的堆内存预算 */
export const UNDO_BUDGET_BYTES = 24 * 1024 * 1024;

/**
 * 整库 JSON 长度 → 快照堆占用的系数
 *
 * 桌面 V8 实测：199KB 的库，一步快照约占 484KB 堆（2.48×）。字符数没算对象头
 * 和字符串元数据，直接当字节用会低估约 2.5 倍。移动端同为 V8，先按同一系数收口。
 */
export const SNAPSHOT_HEAP_RATIO = 2.5;

/**
 * 从最老的开始丢，直到步数和堆预算都进线
 *
 * @param dbBytes 最近一次实测的整库 JSON 字符数（0 表示还没量过，只按步数封顶）
 */
export function trimUndoStack<T>(stack: T[], dbBytes: number): void {
  const len = stack.length;
  if (len <= 1) return;
  const stepBytes = dbBytes * SNAPSHOT_HEAP_RATIO;
  // 先按上限算保留几条，再对浮点边界做邻位校正，最后一次性 splice
  //（以前循环 shift 每次 O(n) 搬数组，超预算几十步就要搬几千个元素）
  let keep = Math.min(len, UNDO_STEPS);
  if (stepBytes > 0) keep = Math.min(keep, Math.floor(UNDO_BUDGET_BYTES / stepBytes));
  keep = Math.max(1, keep);
  while (keep > 1 && (keep > UNDO_STEPS || keep * stepBytes > UNDO_BUDGET_BYTES)) keep--;
  while (keep + 1 <= len && keep + 1 <= UNDO_STEPS && (keep + 1) * stepBytes <= UNDO_BUDGET_BYTES) keep++;
  if (keep < len) stack.splice(0, len - keep);
}

/**
 * 库大小的「新鲜度」
 *
 * 库改了，之前量到的整库 JSON 长度就作数了：预算还按老尺寸算，历史栈就会超出堆预算
 *（一步是一份整库对象图，手机上超预算就是 OOM）。存盘有 400ms 防抖，大改动之后到
 * 下次存盘之间，量到的还是改之前的尺寸 —— 库已经胀了一倍，预算却放行。
 * 所以库一改就标一下过期，真要裁剪的时候现量一次。
 */
export interface DbSizeState {
  /** 最近一次量到的整库 JSON 字符数（0 = 还没量过，只按步数封顶） */
  bytes: number;
  /** 这个值是不是已经过期（库改过了，还没重新量） */
  stale: boolean;
}

/** 库改了：把量到的尺寸标成过期（下次裁剪时现量） */
export function markDbChanged(state: DbSizeState): void {
  state.stale = true;
}

/**
 * 拿「当前」库大小去算预算：过期就现量一次，没过期就用上次量的
 *
 * @param measure 量库大小的办法（整库 stringify 一遍）
 */
export function freshDbBytes(state: DbSizeState, measure: () => number): number {
  if (!state.stale) return state.bytes;
  state.bytes = measure();
  state.stale = false;
  return state.bytes;
}
