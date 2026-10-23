/**
 * 极简状态管理
 *
 * 原版有 30+ 个模块级 let（RO / MODE / DB / subj / store / cur / curFile / selId /
 * drag / linking / quizOn / masked / ...），任何函数都能改，无法推理哪里变了。
 *
 * 2.0 改成：
 *   - 内容数据 DB 和 视图态 ViewState 分开存
 *   - 只能通过 update() 改，且改完自动通知订阅者
 *   - 每次 update 用 structuredClone 隔离，避免「改了 A 顺带影响 B」
 */

export type Listener<T> = (state: T) => void;

export interface Store<T> {
  get(): T;
  /** 订阅变化，返回取消订阅函数 */
  subscribe(fn: Listener<T>): () => void;
  /** 用 recipe 原地修改副本，然后替换 state 并通知 */
  update(recipe: (draft: T) => void): void;
}

/**
 * 深拷贝
 *
 * 优先用 structuredClone（Node 17+ / 现代浏览器都有），
 * 兜底用 JSON 往返（会丢 undefined / Date，但我们的数据全是 JSON 安全的）。
 */
function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // 含不可克隆内容时退回 JSON
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function createStore<T extends object>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<Listener<T>>();

  return {
    get: () => state,

    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    update(recipe) {
      const draft = deepClone(state);
      recipe(draft);
      state = draft;
      for (const fn of listeners) {
        try {
          fn(state);
        } catch (e) {
          // 一个订阅者抛错不能影响其它订阅者
          console.error("[store] 订阅者抛错：", e);
        }
      }
    },
  };
}
