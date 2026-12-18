/**
 * 监听登记簿：挂上 → 拆掉，要能证明「摘的是同一个监听」
 *
 * 无 jsdom（仓库零依赖），这里手搓一个只记动作的目标替身：
 * addEventListener / removeEventListener 各记一笔，参数原样存下来。
 * 关键断言是 remove 的 (type, fn, opts) 与 add 时**完全一致** ——
 * opts 里的 capture 对不上，浏览器那边就摘不掉（静默失败）。
 */

import { ListenerBag } from "./listeners.ts";

interface AddCall {
  type: string;
  fn: EventListener;
  opts?: boolean | AddEventListenerOptions;
}

class FakeTarget {
  added: AddCall[] = [];
  removed: AddCall[] = [];

  addEventListener(type: string, fn: EventListener, opts?: boolean | AddEventListenerOptions): void {
    this.added.push({ type, fn, opts });
  }

  removeEventListener(type: string, fn: EventListener, opts?: boolean | AddEventListenerOptions): void {
    this.removed.push({ type, fn, opts });
  }

  /** EventTarget 的另一半：这个替身只关心「挂没挂、摘没摘」 */
  dispatchEvent(): boolean {
    return true;
  }
}

const noop = (): void => {};

describe("ListenerBag", () => {
  it("挂上监听后目标上真的有，且登记簿记着一笔", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    bag.listen(t, "keydown", noop);

    expect(t.added).toHaveLength(1);
    expect(t.added[0]!.type).toBe("keydown");
    expect(bag.size).toBe(1);
  });

  it("dispose 把记过的监听原样摘掉（type / fn / opts 全等）", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    const fn: EventListener = () => {};
    const opts = { passive: true };
    bag.listen(t, "scroll", fn, opts);

    bag.dispose();

    expect(t.removed).toHaveLength(1);
    expect(t.removed[0]!.type).toBe("scroll");
    expect(t.removed[0]!.fn).toBe(fn);
    // opts 必须原样还：capture 对不上就摘不掉
    expect(t.removed[0]!.opts).toBe(opts);
  });

  it("capture 的监听用同一个 opts 对象摘，capture 标志不丢", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    const opts = { capture: true };
    bag.listen(t, "scroll", noop, opts);

    bag.dispose();

    const got = t.removed[0]!.opts as AddEventListenerOptions;
    expect(got.capture).toBe(true);
  });

  it("dispose 之后再 dispose 是空动作（同一个监听不会被摘两次）", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    bag.listen(t, "resize", noop);

    bag.dispose();
    bag.dispose();

    expect(t.removed).toHaveLength(1);
    expect(bag.size).toBe(0);
  });

  it("多个目标 / 多个类型分别记着，拆的时候一条不落", () => {
    const a = new FakeTarget();
    const b = new FakeTarget();
    const bag = new ListenerBag();
    bag.listen(a, "resize", noop);
    bag.listen(a, "keydown", noop);
    bag.listen(b, "scroll", noop);

    bag.dispose();

    expect(a.removed.map((c) => c.type)).toEqual(["resize", "keydown"]);
    expect(b.removed.map((c) => c.type)).toEqual(["scroll"]);
    expect(bag.size).toBe(0);
  });

  it("同一个函数挂在两个类型上 = 两条记录，摘的时候各摘一次", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    const fn: EventListener = () => {};
    bag.listen(t, "keyup", fn);
    bag.listen(t, "keydown", fn);

    bag.dispose();

    expect(t.removed).toHaveLength(2);
    expect(t.removed[0]!.type).toBe("keyup");
    expect(t.removed[1]!.type).toBe("keydown");
    expect(t.removed.every((c) => c.fn === fn)).toBe(true);
  });

  it("没挂过就 dispose：不报错也不产生动作", () => {
    const t = new FakeTarget();
    const bag = new ListenerBag();
    bag.dispose();
    expect(t.removed).toHaveLength(0);
    expect(bag.size).toBe(0);
  });
});
