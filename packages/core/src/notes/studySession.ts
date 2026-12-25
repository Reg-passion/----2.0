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
 *   - 卡壳了：重考一次（若这张卡本轮已经重考过一次，不再追加，防死循环）。
 *     retryGap < 0（默认）追加到本轮末尾；retryGap >= 0 插在「隔 retryGap 张别的卡」之后
 *     （retryGap=0 即下一张就重考；队列剩余不足这么多张时自然落在队尾）。
 * 对空卡或不存在的 cardId 调用视为跳过当前位置，不动统计（防御性）。不修改入参 q。
 */
export function stepReviewQueue(
  q: ReviewQueueState,
  cardId: string,
  result: "known" | "stuck",
  retryGap: number = -1,
): ReviewQueueState {
  if (q.index >= q.ids.length) return q;
  const ids = [...q.ids];
  const requeued = { ...q.requeued };
  if (result === "stuck" && cardId && !requeued[cardId]) {
    const gap = Number.isFinite(retryGap) ? Math.floor(retryGap) : -1;
    const insertAt = gap < 0 ? ids.length : Math.min(ids.length, q.index + 1 + gap);
    ids.splice(insertAt, 0, cardId);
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

/** 当前位置对应的卡 id（队列走完返回 undefined）。显示与判分都必须用它，避免各算各的下标 */
export function currentReviewCardId(q: ReviewQueueState): string | undefined {
  return q.index < q.ids.length ? q.ids[q.index] : undefined;
}

/**
 * 剔除已被删掉的卡：同步压缩 ids 并平移 index（删的是当前或已答过的位置时）。
 * 保证「画面上正在显示的卡」与「按 1/2 判分的那张卡」永远是同一个 id。
 */
export function pruneReviewQueue(
  q: ReviewQueueState,
  aliveIds: ReadonlySet<string>,
): ReviewQueueState {
  const ids: string[] = [];
  let removedBeforeIndex = 0;
  for (let i = 0; i < q.ids.length; i++) {
    const id = q.ids[i]!;
    if (aliveIds.has(id)) ids.push(id);
    else if (i < q.index) removedBeforeIndex++;
  }
  if (ids.length === q.ids.length) return q;
  const requeued: Record<string, true> = {};
  for (const key of Object.keys(q.requeued)) {
    if (aliveIds.has(key)) requeued[key] = true;
  }
  return {
    ids,
    index: Math.min(q.index - removedBeforeIndex, ids.length),
    requeued,
    knownCount: q.knownCount,
    stuckCount: q.stuckCount,
  };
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
