/**
 * 极简状态管理
 *
 * 原版有 30+ 个模块级 let（RO / MODE / DB / subj / store / cur / curFile / selId /
 * drag / linking / quizOn / masked / ...），任何函数都能改，无法推理哪里变了。
 *
 * 2.0 改成：
 *   - 内容数据 DB 和 视图态 ViewState 分开存
 *   - 只能通过 update() 改，且改完自动通知订阅者
 *   - 默认每次 update 用 structuredClone 隔离，避免「改了 A 顺带影响 B」
 *   - 形状规整的状态可以走 shallow 模式：只复制第一层，少一次整库克隆
 */

import { deepClone } from "../util/clone.ts";

export type Listener<T> = (state: T) => void;
export type Selector<T, S> = (state: T) => S;

/**
 * 克隆模式
 *
 * - deep（默认）：deepClone 整份。内容库 DB 默认用它 —— 里面嵌着
 *   学科 → 章 → 图 → 节点/连线 多层对象图，整份克隆才能保证「改草稿不会碰到旧 state」。
 *   调用方能严格保证 recipe 只改某棵子树时，可给 update 传自定义 cloner 只克隆那一支、
 *   其余只读分支共享旧 state 引用（如 main.ts 按 subjectId 局部克隆卡本编辑）。
 * - shallow：只复制第一层。适合 ViewState 这种「全是原始值 + 两个一层字典」的状态，
 *   代价是要按一份规矩来用：recipe 里不能原地改 draft 里的嵌套对象（见 Store.update）。
 */
export type CloneMode = "deep" | "shallow";

export interface Store<T> {
  get(): T;
  /**
   * 订阅变化，返回取消订阅函数
   *
   * 传 selector 时只在选出的值变化（Object.is 比较）后才回调，回调拿到的是选出的值：
   *   store.subscribe(render, (st) => st.selectedNodeId)
   */
  subscribe(fn: Listener<T>): () => void;
  subscribe<S>(fn: Listener<S>, selector: Selector<T, S>): () => void;
  /** 把多次 update 合并成一次通知（嵌套调用在最外层结束时统一发） */
  batch(run: () => void): void;
  /** 只换字段的受控写法：shallow 模式下嵌套对象请整体替换，别原位改 */
  replace(patch: Partial<T>): void;
  /**
   * 用 recipe 原地修改副本，然后替换 state 并通知
   *
   * recipe 返回 `false` 表示放弃本次修改：丢弃 draft，不换 state 引用、不通知订阅者。
   *
   * shallow 模式下 draft 与旧 state 共享嵌套对象，想改它们必须换成一个新对象
   * （`v.collapsed = { ...v.collapsed, [id]: true }`），不能 `delete v.collapsed[id]`。
   * 会变异的部分自己写个 `clone` 告诉我们怎么复制。
   *
   * 可选第二参 `cloner`：本次 update 专用的克隆函数（默认按 clone 模式深克隆/浅拷贝）。
   * 契约：recipe 会改到的路径必须全部复制隔离，不能改到旧 state（含撤销栈里保存的旧 state 引用）；
   * 不改的只读分支允许与旧 state 共享引用，省掉整库克隆。调用方须对 recipe 改动范围有严格约束。
   */
  update(recipe: (draft: T) => void | boolean, cloner?: (state: T) => T): void;
  /**
   * 不克隆、直接换掉整个 state 引用并通知（尊重 batch）。
   * 专供「撤销/重做恢复历史快照」这类马上要整份换掉的场景：省掉先深克隆现状再整个覆盖的白克隆。
   * 调用方传入后不得再原地修改 next（后续 store.update 仍会先克隆 state 再改，历史快照安全）。
   */
  set(next: T): void;
}

export interface StoreOptions<T> {
  /**
   * 克隆模式，默认 deep
   *
   * 开 shallow 等于把「recipe 只换不改」这条规矩交给调用方守，收益是每次 update
   * 少一次整份克隆（手机上点一下卡片就是一次 view 更新）。
   */
  clone?: CloneMode;
  /**
   * shallow 模式下怎么复制嵌套对象，默认 `deepClone`（structuredClone，失败退回 JSON 往返）
   *
   * 传进来的东西必须是真的新对象：返回值会被直接写进 draft。
   * ⚠ 默认是**深**拷贝（不是「只复制一层」）：写错了会让人以为 shallow 模式省掉了深拷贝，
   *   其实是每个第一层对象都被完整克隆一遍。shallow 模式真正省掉的是「整份 state 的克隆」，
   *   只对「嵌套对象都是浅字典」的状态划算（比如 ViewState）。
   */
  cloneNested?: (value: unknown) => unknown;
}

function shallowCopy<T extends object>(value: T, cloneNested?: (v: unknown) => unknown): T {
  const out = { ...(value as Record<string, unknown>) };
  if (!cloneNested) return out as T;
  // 只到第一层为止：再深就不是「复制一层」了，那是 deep 模式的活
  for (const key of Object.keys(out)) {
    const v = out[key];
    if (v !== null && typeof v === "object") out[key] = cloneNested(v);
  }
  return out as T;
}


export function createStore<T extends object>(initial: T, options: StoreOptions<T> = {}): Store<T> {
  let state = initial;
  interface Sub {
    changed: (current: T) => void;
  }
  const listeners = new Set<Sub>();
  let batchDepth = 0;
  const pending = new Set<Sub>();
  const shallow = options.clone === "shallow";
  const cloneNested = options.cloneNested ?? deepClone;

  function flushPending(): void {
    const due = [...pending];
    pending.clear();
    for (const sub of due) {
      if (!listeners.has(sub)) continue;
      try {
        sub.changed(state);
      } catch (e) {
        // 一个订阅者抛错不能影响其它订阅者
        console.error("[store] 订阅者抛错：", e);
      }
    }
  }

  const subscribe = ((
    fn: Listener<unknown>,
    selector?: Selector<T, unknown>,
  ): (() => void) => {
    let last: unknown = selector ? selector(state) : state;
    const sub: Sub = {
      changed(current) {
        if (selector) {
          const next = selector(current);
          if (Object.is(next, last)) return;
          last = next;
          fn(next);
        } else {
          fn(current);
        }
      },
    };
    listeners.add(sub);
    return () => {
      listeners.delete(sub);
      pending.delete(sub);
    };
  }) as unknown as Store<T>["subscribe"];

  function commit(next: T): void {
    state = next;
    if (batchDepth > 0) {
      for (const sub of listeners) pending.add(sub);
      return;
    }
    for (const sub of listeners) {
      try {
        sub.changed(state);
      } catch (e) {
        // 一个订阅者抛错不能影响其它订阅者
        console.error("[store] 订阅者抛错：", e);
      }
    }
  }

  const api: Store<T> = {
    get: () => state,
    subscribe,

    batch(run) {
      batchDepth++;
      try {
        run();
      } finally {
        batchDepth--;
        if (batchDepth === 0) flushPending();
      }
    },

    set(next) {
      commit(next);
    },

    replace(patch) {
      // ★ patch 里的嵌套对象要按当前克隆模式再克隆一次：
      //   直接 Object.assign 等于让 patch 的对象**原样**进 state，
      //   跟旧 state / 旧 DB 共享同一份引用，「只换不改」的契约在这里就破了
      //   （调用方之后再改那个对象，state 就跟着变了）。
      const cloned = shallow ? shallowCopy(patch as T, cloneNested) : deepClone(patch);
      api.update((draft) => {
        Object.assign(draft, cloned);
      });
    },

    update(recipe, cloner) {
      const draft = cloner
        ? cloner(state)
        : shallow
          ? shallowCopy(state, cloneNested)
          : deepClone(state);
      if (recipe(draft) === false) return;
      commit(draft);
    },
  } satisfies Store<T>;
  return api;
}
