/**
 * 手机卡库「一屏一张」自适应缩字号的纯算法（零 DOM，可单测）。
 *
 * 老写法从估出的字号开始按 0.04 步长线性往下试，每次改样式再读 scrollHeight 都触发一次同步布局；
 * 长政治简答题一页往往要试 8～15 次。改成二分逼近，最多 8 次测量即可收敛到 0.015 精度。
 */
export function shrinkScaleToFit(
  room: number,
  full: number,
  minScale: number,
  measure: (scale: number) => number,
): number {
  if (!(room > 0) || !(full > room) || !(minScale > 0) || minScale >= 1) return 1;
  let lo = minScale;
  let hi = 1;
  let best = minScale;
  for (let i = 0; i < 8 && hi - lo > 0.015; i += 1) {
    const mid = (lo + hi) / 2;
    if (measure(mid) <= room) {
      // mid 放得下：可以试着再放大一点
      best = mid;
      lo = mid;
    } else {
      // mid 太高：往下压
      hi = mid;
    }
  }
  // 向下取整到 3 位小数，保证不会四舍五入成比实测最好值还大的字号
  return Math.floor(best * 1000) / 1000;
}

/** 在移动滚动容器里按 offsetTop 二分找最靠近 y 的页下标：O(log N) 次几何读取，不再每帧全量扫 N 页 */
export function nearestPageIndex(offsetTopAt: (index: number) => number, count: number, y: number): number {
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsetTopAt(mid) < y) lo = mid + 1;
    else hi = mid;
  }
  const right = lo;
  const left = Math.max(0, lo - 1);
  return Math.abs(offsetTopAt(left) - y) <= Math.abs(offsetTopAt(right) - y) ? left : right;
}
