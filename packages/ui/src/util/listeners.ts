/**
 * 常驻监听的登记簿 —— 拆视图时一次性摘干净
 *
 * 为什么不用 AbortController 的 `signal` 选项（原生就有一套「一次 abort 全摘」）：
 *   老版本 Chromium / WebView 上这个选项可能不认（按 addeventlistener 的标准支持
 *   也是后来的事），传过去会被**静默忽略** ——
 *   监听照样挂着，而 abort() 一句不吭，看着像拆干净了其实没拆。
 *   这里老老实实记住 (target, type, fn, opts) 四个要素，拆的时候原样还回去。
 *
 * ★ opts 必须原样还：removeEventListener 只看 opts 里的 capture，
 *   用 `{}` 去摘一个 `{ capture: true }` 装的监听是**摘不掉的**。
 */

/** addEventListener / removeEventListener 都收这个形状 */
export type ListenerOptions = boolean | AddEventListenerOptions;

/**
 * 目标类型 → 事件表
 *
 * 直接抄 DOM 的那几张表（WindowEventMap / DocumentEventMap / …），
 * 这样 `(e) => e.clientX` 里的 e 依然是 MouseEvent，不是被抹平成 Event。
 */
export type EventMapFor<T> = T extends Window
  ? WindowEventMap
  : T extends Document
    ? DocumentEventMap
    : T extends FontFaceSet
      ? FontFaceSetEventMap
      : T extends MediaQueryList
        ? MediaQueryListEventMap
        : T extends VisualViewport
          ? VisualViewportEventMap
          : T extends SVGElement
            ? SVGElementEventMap
            : T extends HTMLElement
              ? HTMLElementEventMap
              : ElementEventMap;

/**
 * 某个目标上的某个事件 → 事件类型
 *
 * 目标不落在上面那几张表里（测试替身、以后新加的对象）就退化成 Event ——
 * 宁可宽一点，也不要因为「不认识这个目标」就把调用挡在门外。
 */
export type EventFor<T, K extends string> = K extends keyof EventMapFor<T>
  ? EventMapFor<T>[K]
  : Event;

interface Registered {
  target: EventTarget;
  type: string;
  fn: EventListener;
  opts?: ListenerOptions;
}

export class ListenerBag {
  #items: Registered[] = [];

  /** 挂上并记一笔；fn 要是同一个引用，dispose 靠它摘 */
  listen<T extends EventTarget, K extends string>(
    target: T,
    type: K,
    fn: (ev: EventFor<T, K>) => void,
    opts?: ListenerOptions,
  ): void {
    target.addEventListener(type as string, fn as EventListener, opts);
    this.#items.push({ target, type: type as string, fn: fn as EventListener, opts });
  }

  /** 摘掉记过的全部；摘完再摘一次是空动作（不会对同一个监听重复 remove） */
  dispose(): void {
    const items = this.#items;
    this.#items = [];
    for (const { target, type, fn, opts } of items) {
      target.removeEventListener(type, fn, opts);
    }
  }

  /** 现在还挂着几个（自检与测试用） */
  get size(): number {
    return this.#items.length;
  }
}
