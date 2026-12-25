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

  it("update 返回 false 时丢弃草稿：不换 state 引用也不通知订阅者", () => {
    const s = createStore({ n: 1 });
    const before = s.get();
    let notified = 0;
    s.subscribe(() => notified++);
    s.update((d) => {
      d.n = 99;
      return false;
    });
    expect(s.get()).toBe(before);
    expect(s.get().n).toBe(1);
    expect(notified).toBe(0);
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

describe("createStore 选择器订阅与批量通知", () => {
  it("selector 选出的值没变就不通知，变了才拿到新值", () => {
    const s = createStore({ n: 1, other: 0 });
    const seen: number[] = [];
    s.subscribe((n: number) => seen.push(n), (st) => st.n);
    s.update((d) => {
      d.other = 1;
    });
    s.update((d) => {
      d.n = 2;
    });
    expect(seen).toEqual([2]);
  });

  it("batch 把多次 update 合并成一次通知（按最终值）", () => {
    const s = createStore({ a: 1, b: 1 });
    let calls = 0;
    let lastB = 0;
    s.subscribe(
      () => {
        calls++;
      },
      (st) => st.a,
    );
    s.subscribe(
      (b: number) => {
        lastB = b;
      },
      (st) => st.b,
    );
    s.batch(() => {
      s.update((d) => {
        d.a = 2;
      });
      s.update((d) => {
        d.a = 3;
        d.b = 9;
      });
    });
    expect(calls).toBe(1);
    expect(lastB).toBe(9);
  });

  it("batch 期间取消订阅的监听器不会再被叫醒", () => {
    const s = createStore({ n: 0 });
    let calls = 0;
    const unsub = s.subscribe(() => calls++);
    s.batch(() => {
      s.update((d) => {
        d.n = 1;
      });
      unsub();
    });
    expect(calls).toBe(0);
  });

  it("replace 只换传入的字段", () => {
    const s = createStore({ a: 1, b: 2 });
    s.replace({ b: 5 });
    expect(s.get()).toEqual({ a: 1, b: 5 });
  });

  it("replace 的嵌套对象按克隆模式再克隆一次，不跟 patch 共享引用", () => {
    const s = createStore<{ a: { n: number }; b: number }>(
      { a: { n: 1 }, b: 0 },
      { clone: "shallow", cloneNested: (v) => ({ ...(v as object) }) },
    );
    const patch = { a: { n: 2 } };
    s.replace(patch);
    // 进了 state 的不能就是 patch 里那个对象
    expect(s.get().a).toEqual({ n: 2 });
    expect(s.get().a === patch.a).toBe(false);
    // 调用方之后再改 patch，state 不许跟着变
    patch.a.n = 99;
    expect(s.get().a.n).toBe(2);
  });

  it("replace 在 deep 模式下也不共享引用", () => {
    const s = createStore<{ a: { n: number } }>({ a: { n: 1 } });
    const patch = { a: { n: 2 } };
    s.replace(patch);
    expect(s.get().a).toEqual({ n: 2 });
    expect(s.get().a === patch.a).toBe(false);
    patch.a.n = 99;
    expect(s.get().a.n).toBe(2);
  });

  it("update 可选自定义 cloner：只复制要改的分支，只读兄弟引用保留、旧 state 快照不被改动", () => {
    const s = createStore({
      subjects: { s1: { note: "旧值", nested: { n: 1 } }, s2: { note: "别科不动", nested: { n: 2 } } },
      subjectOrder: ["s1", "s2"],
    });
    const before = s.get();
    const subjectBefore = before.subjects.s1;
    let clonerCalls = 0;
    s.update(
      (draft) => {
        draft.subjects.s1.note = "新值";
      },
      (prev) => {
        clonerCalls++;
        return {
          ...prev,
          subjects: {
            ...prev.subjects,
            s1: {
              ...prev.subjects.s1,
              nested: { ...prev.subjects.s1.nested },
            },
          },
        };
      },
    );
    const after = s.get();
    expect(clonerCalls).toBe(1);
    expect(after.subjects.s1.note).toBe("新值");
    // 只读兄弟学科保持引用相等（WeakMap 缓存不失效）；改了的分支换了新引用
    expect(after.subjects.s2).toBe(before.subjects.s2);
    expect(after.subjects.s1).not.toBe(subjectBefore);
    expect(after.subjects.s1.nested).not.toBe(subjectBefore.nested);
    // 历史快照（before）原封不动
    expect(before.subjects.s1.note).toBe("旧值");
    expect(subjectBefore.note).toBe("旧值");
  });

  it("自定义 cloner 下 recipe 返回 false 仍丢弃 draft（不换引用、不通知）", () => {
    const s = createStore({ list: [{ n: 1 }] });
    const before = s.get();
    let calls = 0;
    s.subscribe(() => { calls++; });
    const ret = s.update(
      (draft) => {
        draft.list[0]!.n = 99;
        return false;
      },
      (prev) => ({ list: prev.list.map((x) => ({ ...x })) }),
    );
    void ret;
    expect(s.get()).toBe(before);
    expect(s.get().list[0]!.n).toBe(1);
    expect(calls).toBe(0);
  });

  it("set 不克隆直接替换引用并通知，batch 内合并通知；旧引用不被后续 update 原地改", () => {
    const s = createStore<{ box: { v: number } }>({ box: { v: 1 } });
    let calls = 0;
    s.subscribe(() => { calls++; });
    const snapshot = s.get();
    const incoming = { box: { v: 42 } };
    s.batch(() => {
      s.set({ box: { v: 10 } });
      s.set(incoming);
    });
    expect(calls).toBe(1);
    expect(s.get()).toBe(incoming); // 确实没克隆
    // 之后再走普通 update（深克隆），不会回头改到 incoming / snapshot
    s.update((d) => { d.box.v = 43; });
    expect(incoming.box.v).toBe(42);
    expect(snapshot.box.v).toBe(1);
  });
});
