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
  const stepBytes = dbBytes * SNAPSHOT_HEAP_RATIO;
  while (
    stack.length > 1 &&
    (stack.length > UNDO_STEPS || stack.length * stepBytes > UNDO_BUDGET_BYTES)
  ) {
    stack.shift();
  }
}
