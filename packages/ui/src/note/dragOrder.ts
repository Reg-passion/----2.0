/**
 * 筛选视图里的拖拽落点换算 —— 屏上的行号不是库里的行号
 *
 * moveCardTo 先摘下这张卡再往目标位插，所以下标要按摘掉之后的数组算：
 * 往下拖时参照物在模型里的位置比原位置靠后，摘卡会让它前移一格，直接 +1 就会多落一位。
 *
 * 可见位置没动（只是按了一下拖拽手柄）就直接回原位：中间被筛掉的卡会让换算结果
 * 差一位，一次轻点就把卡挪到看不见的卡后面。
 */
export function dropIndexForFilteredRow(
  modelIds: readonly string[],
  visibleIds: readonly string[],
  cardId: string,
  pos: number,
  startPos: number,
): number {
  const from = modelIds.indexOf(cardId);
  if (from < 0 || pos < 0) return from;
  if (pos === startPos) return from;

  const next = visibleIds[pos + 1];
  if (next !== undefined) {
    const to = modelIds.indexOf(next);
    if (to >= 0) return to > from ? to - 1 : to;
  }

  // 拖到可见末尾：落在前一行之后（只剩这一行时原地不动）
  const prev = visibleIds[pos - 1];
  const prevIdx = prev !== undefined ? modelIds.indexOf(prev) : -1;
  if (prevIdx < 0) return from;
  return prevIdx > from ? prevIdx : prevIdx + 1;
}

/**
 * 按缓存好的「其余可见行的垂直中点（视口坐标）」求目标插入位（0..mids.length），零 DOM 读取：
 * 指针 Y 落在第 i 行中点之上就插到第 i 位，否则顺延，越过上末行则落到末尾。
 * 纯数值计算，方便单测钉住边界，拖动时调用方只在 DOM 真的换位后重读一次中点。
 */
export function dropPosFromMids(mids: readonly number[], y: number): number {
  for (let i = 0; i < mids.length; i++) {
    if (y < mids[i]!) return i;
  }
  return mids.length;
}

