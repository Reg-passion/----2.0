/**
 * 关键词高亮层的两条规矩：正文什么时候重建、让位宽度怎么算
 *
 * 为什么单独拎出来：这两条直接决定打字时的开销，而它们本身都是纯计算。
 * 留在 NoteView 里就只能靠真 DOM 验（这个仓库的测试没有 jsdom），
 * 挪到纯模块后单测能直接锁住口径，NoteView 只管照着做。
 */

/**
 * 一块高亮层的状态：正文变没变、让位宽度要不要写
 *
 * 为什么要有这个类：重建一次 innerHTML = 一次 HTML 解析 + 一次布局，
 * 改一次 style.right 也会让浏览器重排。两条都是「值没变就别碰 DOM」：
 *   - 正文：只有被改的那一张才重建，别的卡一块都不碰（打字路径上最贵的一步）
 *   - 让位宽度：量出来的值跟上次一样就不写（省一次重排）
 */
export class KwLayer {
  /** 上次画过的正文（null = 还没画过） */
  #value: string | null = null;
  /** 上次写进显示层的 html */
  #html = "";
  /** 上次写进显示层的让位宽度（px），-1 = 还没写过 */
  #inset = -1;

  /**
   * 记下新正文；返回正文是不是变了
   *
   * 口径：变了才要重建显示层。没变时调用方只同步滚动位置，不碰 DOM。
   */
  commit(value: string): boolean {
    if (this.#value === value) return false;
    this.#value = value;
    return true;
  }

  /** 显示层要写的 html：跟上次一样就不写（省一次解析 + 一次布局） */
  htmlToWrite(html: string): string | null {
    if (html === this.#html) return null;
    this.#html = html;
    return html;
  }

  /** 让位宽度要写的值：跟上次一样就不写（省一次重排）；负数表示没法量（手机端） */
  insetToWrite(px: number): string | null {
    if (px < 0 || px === this.#inset) return null;
    this.#inset = px;
    return `${px}px`;
  }
}

/**
 * 让位宽度（px）：右边框 + 纵向滚动条占掉的那条
 *
 * 为什么：textarea 出现纵向滚动条后正文变窄，垫在下面那层高亮显示层
 * 不跟着让的话，折行位置就和 textarea 对不上（字一行行错开，光标看着跑偏）。
 * offsetWidth - clientWidth = 边框 + 滚动条，扣掉左右边框才是滚动条本身。
 */
export function insetPx(
  borderLeft: number,
  borderRight: number,
  offsetWidth: number,
  clientWidth: number,
): number {
  const gutter = Math.max(0, offsetWidth - clientWidth - borderLeft - borderRight);
  return borderRight + gutter;
}

/**
 * 量一批：先全部量完，再全部写回去
 *
 * 为什么分两相：量是读布局，写会让布局失效。
 * 一张一张「量→写」的话，下一张的读就被上一张的写逼出一次强制回流 ——
 * 200 张卡就是 200 次强制布局，整屏滚动会明显发涩。
 * 分两相（先全读后全写）只强制一次布局，量与写的条数不变。
 */
export function measureThenApply<T>(
  items: T[],
  measure: (item: T) => number,
  apply: (item: T, px: number) => void,
): void {
  const measured: { item: T; px: number }[] = [];
  for (const item of items) measured.push({ item, px: measure(item) });
  for (const { item, px } of measured) apply(item, px);
}

/**
 * 布局代号：任何会改布局的输入都 +1
 *
 * 为什么用代号不用时间戳：时间戳会撞（同一毫秒里改两次）。
 * 代号是单调递增的整数，改一次必不一样；代号一换，之前量过的让位宽度
 * 就不作数了（缓存过期），下一次必须重新读布局。
 */
export class KwGeometryEpoch {
  #epoch = 0;

  /** 当前代号 */
  get current(): number {
    return this.#epoch;
  }

  /** 布局变了：代号 +1，所有几何缓存作废 */
  invalidate(): number {
    this.#epoch += 1;
    return this.#epoch;
  }
}

/**
 * 这一批里哪些还得重量：只留缓存过期的那几张
 *
 * 口径：stamp 是这一张上次量的时代号；跟当前代号对不上就必须重量
 * （正文变过的那张 stamp 记成 -1，布局变过时整批都过期）。
 */
export function staleAreas<T>(
  areas: T[],
  stampOf: (area: T) => number,
  epoch: number,
): T[] {
  return areas.filter((area) => stampOf(area) !== epoch);
}
