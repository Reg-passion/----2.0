/**
 * 回炉队列推进状态机 —— 纯函数，零 DOM
 *
 * 只负责「队列顺序、当前位置、卡壳后队尾重考次数、本轮统计与是否结束」；
 * 卡片正反面是否翻面、洞是否遮住仍由现有视图态管理，保持两者职责分离。
 */

export interface ReviewQueueState {
  /** 本轮要走的卡 id 序列（卡壳的卡会被追加到末尾重考一次） */
  ids: string[];
  /** 下一个要出的位置；index >= ids.length 即整轮完成 */
  index: number;
  /** 本轮已经被重考过的卡 id（每张卡每轮最多额外重考 1 次，防无限死循环） */
  requeued: Record<string, true>;
  /** 累计点「想起来了」的次数 */
  knownCount: number;
  /** 累计点「卡壳了」的次数（同一张卡重考又卡壳会再计一次） */
  stuckCount: number;
}

export function createReviewQueue(initialIds: readonly string[]): ReviewQueueState {
  return {
    ids: [...initialIds],
    index: 0,
    requeued: {},
    knownCount: 0,
    stuckCount: 0,
  };
}

/**
 * 处理一张卡的回炉结果并推进到下一题：
 *   - 想起来了：直接跳下一题；
 *   - 卡壳了：追加到本轮末尾重考一次（若这张卡本轮已经重考过一次，不再追加，防死循环）。
 * 对空卡或不存在的 cardId 调用视为跳过当前位置，不动统计（防御性）。
 */
export function stepReviewQueue(
  q: ReviewQueueState,
  cardId: string,
  result: "known" | "stuck",
): ReviewQueueState {
  if (q.index >= q.ids.length) return q;
  const ids = [...q.ids];
  const requeued = { ...q.requeued };
  if (result === "stuck" && cardId && !requeued[cardId]) {
    ids.push(cardId);
    requeued[cardId] = true;
  }
  return {
    ids,
    index: q.index + 1,
    requeued,
    knownCount: q.knownCount + (result === "known" ? 1 : 0),
    stuckCount: q.stuckCount + (result === "stuck" ? 1 : 0),
  };
}

export function isQueueFinished(q: ReviewQueueState): boolean {
  return q.index >= q.ids.length;
}

/** 当前位置与进度显示：finished 时 current 夹到 total */
export function reviewQueueProgress(q: ReviewQueueState): {
  current: number;
  total: number;
  answeredActions: number;
} {
  return {
    current: Math.min(q.index + 1, q.ids.length),
    total: q.ids.length,
    answeredActions: q.knownCount + q.stuckCount,
  };
}
