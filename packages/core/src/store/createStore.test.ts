import { createStore } from "./createStore.ts";

interface TwoLevel {
  current: { a: string | null };
  collapsed: Record<string, boolean>;
  n: number;
}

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

describe("createStore 浅拷贝模式", () => {
  function make(): ReturnType<typeof createStore<TwoLevel>> {
    return createStore<TwoLevel>(
      { current: { a: null }, collapsed: { x: true }, n: 0 },
      { clone: "shallow", cloneNested: (v) => ({ ...(v as Record<string, unknown>) }) },
    );
  }

  it("改第一层原始值：生效且通知", () => {
    const s = make();
    let notified = 0;
    s.subscribe(() => notified++);
    s.update((d) => {
      d.n = 7;
    });
    expect(s.get().n).toBe(7);
    expect(notified).toBe(1);
  });

  it("上一份 state 不会被固定住：新 state 换成了另一个根对象", () => {
    const s = make();
    const before = s.get();
    s.update((d) => {
      d.n = 1;
    });
    expect(before === s.get()).toBe(false);
    expect(before.n).toBe(0);
  });

  it("嵌套对象每次都是新的：能在里面原位改，也碰不到旧 state", () => {
    const s = make();
    const before = s.get();
    s.update((d) => {
      d.collapsed["y"] = true;
    });
    // 浅拷贝模式给每个嵌套对象都复制了一份，所以原位改是安全的
    expect(before.collapsed.y).toBeUndefined();
    expect(s.get().collapsed.y).toBe(true);
    expect(before.collapsed === s.get().collapsed).toBe(false);
  });

  it("整体换字典：写进去的就是传进来的那份（撤销靠它）", () => {
    const s = make();
    const snapshot = s.get().collapsed;
    s.update((d) => {
      d.collapsed = { z: true };
    });
    expect(s.get().collapsed).toEqual({ z: true });
    expect(snapshot).toEqual({ x: true }); // 旧快照还是旧的
  });

  it("一次 update 只通知一次", () => {
    const s = make();
    let notified = 0;
    s.subscribe(() => notified++);
    s.update((d) => {
      d.n = 1;
      d.current.a = "p";
      d.collapsed["q"] = true;
    });
    expect(notified).toBe(1);
  });
});
