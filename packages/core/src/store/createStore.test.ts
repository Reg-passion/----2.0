import { createStore } from "./createStore.ts";

describe("createStore", () => {
  it("get 返回初始值", () => {
    const s = createStore({ n: 1 });
    expect(s.get().n).toBe(1);
  });

  it("update 修改并通知订阅者", () => {
    const s = createStore({ n: 1 });
    let notified = 0;
    s.subscribe(() => notified++);
    s.update((d) => {
      d.n = 2;
    });
    expect(s.get().n).toBe(2);
    expect(notified).toBe(1);
  });

  it("取消订阅后不再收到通知", () => {
    const s = createStore({ n: 1 });
    let notified = 0;
    const unsub = s.subscribe(() => notified++);
    s.update((d) => {
      d.n = 2;
    });
    unsub();
    s.update((d) => {
      d.n = 3;
    });
    expect(notified).toBe(1);
  });

  it("update 拿到的是副本，不会影响原 state", () => {
    const s = createStore({ arr: [1, 2] });
    const before = s.get();
    s.update((d) => {
      d.arr.push(3);
    });
    expect(before.arr).toEqual([1, 2]); // 原对象没变
    expect(s.get().arr).toEqual([1, 2, 3]);
  });

  it("一次 update 只通知一次（不是每个字段一次）", () => {
    const s = createStore({ a: 1, b: 2 });
    let notified = 0;
    s.subscribe(() => notified++);
    s.update((d) => {
      d.a = 10;
      d.b = 20;
    });
    expect(notified).toBe(1);
  });

  it("一个订阅者抛错不影响其它订阅者", () => {
    const s = createStore({ n: 1 });
    let ok = 0;
    s.subscribe(() => {
      throw new Error("boom");
    });
    s.subscribe(() => ok++);
    s.update((d) => {
      d.n = 2;
    });
    expect(ok).toBe(1);
  });

  it("订阅者能拿到最新 state", () => {
    const s = createStore({ n: 1 });
    let seen = 0;
    s.subscribe((st) => {
      seen = st.n;
    });
    s.update((d) => {
      d.n = 42;
    });
    expect(seen).toBe(42);
  });
});
