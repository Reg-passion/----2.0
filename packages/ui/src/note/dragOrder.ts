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
 * moveCardTo 的下标按「摘掉自己之后」算，没有合法落点时它会把任何负数夹成 0。
 * 调用方拿到 -1（卡不在模型里）时不该传下去，改用这个判断。
 */
export function hasDropTarget(index: number): boolean {
  return index >= 0;
}
