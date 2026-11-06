/**
 * 持久化
 *
 * 存储键分离（原版这一点做对了，保留）：
 *   - 内容库：mindmap2-db-v1        —— 导图 / 笔记 / 章节，可导出备份
 *   - 视图态：mindmap2-view-v1      —— 当前章、当前模块等，不进备份（折叠是唯一例外：
 *                                     备份文件顶部单独带一份 collapsed，换设备后折叠还在）
 *   - 设置：  mindmap2-settings-v1  —— 主题、字号
 *   - 留底：  mindmap2-preimport-v1 —— 整库覆盖前的最近两份底（新的在前），不进备份
 *
 * ★ 铁律（来自原版 AGENTS.md）：
 *   「进度只写自己的键，绝不混进内容 DB（导出备份不带进度）」
 *
 * ★ 坏存档处理（原版踩过）：
 *   解析失败绝不能静默当成「没有数据」——用户下一步就会导入覆盖掉也许还能救的字节。
 *   先把原始值挪到备份键，再明确告诉用户发生了什么。
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** 枚举现有的键；缺实现时留底只覆盖写，不去清历史 */
  keys?(): string[];
}

export const KEYS = {
  db: "mindmap2-db-v1",
  view: "mindmap2-view-v1",
  settings: "mindmap2-settings-v1",
  /** 整库覆盖前的留底：最近两份，新的在前；撤回会把「撤回前的现状」再钉一份顶上去 */
  preimport: "mindmap2-preimport-v1",
} as const;

export interface LoadResult<T> {
  ok: boolean;
  value: T | null;
  /** 解析失败时的备份键名 */
  backupKey?: string;
  /** 失败原因（给用户看的） */
  error?: string;
}

/**
 * 把坏档的原始字节留成 `<key>.broken-<时间戳>`，再清掉旧的坏档底
 *
 * ★ 顺序必须先写后清：反过来的话，新底写不进去（配额满）时旧底已经被删了，
 *   两头落空；写完再清，最坏是这次没多留一份，上一次的底还在。
 *
 * @returns 新底所在的键
 */
export function stashBrokenRaw(storage: StorageLike, key: string, raw: string): string {
  const backupKey = `${key}.broken-${Date.now()}`;
  storage.setItem(backupKey, raw);
  try {
    // 只留最近一份：同一份坏档每次启动都复制一遍，键会一直堆到配额见底
    for (const k of storage.keys?.() ?? []) {
      if (k.startsWith(`${key}.broken-`) && k !== backupKey) storage.removeItem(k);
    }
  } catch {
    // 清旧底失败只是多占点空间，这次留好的底不受影响
  }
  return backupKey;
}

/**
 * 读取并解析
 *
 * 失败时把原始串存到 `<key>.broken-<时间戳>`，返回失败原因。
 */
export function loadJSON<T>(storage: StorageLike, key: string): LoadResult<T> {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch (e) {
    return { ok: false, value: null, error: `读取 ${key} 失败：${(e as Error).message}` };
  }

  if (raw == null) return { ok: true, value: null };

  try {
    return { ok: true, value: JSON.parse(raw) as T };
  } catch (e) {
    let backupKey: string;
    try {
      backupKey = stashBrokenRaw(storage, key, raw);
    } catch {
      return {
        ok: false,
        value: null,
        error: `存档解析失败，且留底也写不进去（存储空间不足？）`,
      };
    }
    return {
      ok: false,
      value: null,
      backupKey,
      error: `存档解析失败，原始数据已留底到 ${backupKey}。先别导入新数据，回电脑端重新导出一份备份。`,
    };
  }
}

/**
 * 写入
 *
 * 失败时抛错，由调用方决定怎么提示用户（并保留 dirty 状态以便重试）。
 */
export function saveJSON(storage: StorageLike, key: string, value: unknown): void {
  storage.setItem(key, JSON.stringify(value));
}

/**
 * 写入并回报序列化后的字节数
 *
 * 序列化本来就要做一次，把长度顺手交出去：撤销栈按「留下多少整库」设预算要用。
 */
export function saveJSONMeasured(storage: StorageLike, key: string, value: unknown): number {
  const text = JSON.stringify(value);
  storage.setItem(key, text);
  return text.length;
}

/**
 * 防抖保存器
 *
 * 页面上的高频操作（拖卡、打字）合并成一次写盘。
 * ★ 原版的教训：写失败要保持「还没落盘」状态并重试，
 *   不能先把 dirty 清掉——那样失败后不再重试，用户直接退出就丢改动。
 */
export interface DebouncedSaver {
  /** 安排一次保存（delay 毫秒内的多次调用合并） */
  schedule(): void;
  /** 立刻保存（切后台 / 关页时用） */
  flush(): void;
  /** 是否有未落盘的改动 */
  isDirty(): boolean;
  /** 取消待执行的定时器（测试 / 组件销毁时用） */
  dispose(): void;
}

export function createDebouncedSaver(
  save: () => void,
  delayMs = 400,
  retryDelayMs = 5000,
): DebouncedSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let disposed = false;

  const doSave = (): void => {
    if (disposed || !dirty) return;
    try {
      save();
      dirty = false;
    } catch (e) {
      // 保持 dirty，稍后重试
      console.error("[persist] 保存失败，稍后重试：", e);
      if (timer) clearTimeout(timer);
      timer = setTimeout(doSave, retryDelayMs);
    }
  };

  return {
    schedule() {
      dirty = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(doSave, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      doSave();
    },
    isDirty: () => dirty,
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
