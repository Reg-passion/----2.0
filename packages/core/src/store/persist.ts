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
  /** 键根本不存在（区别于「存了 JSON null」） */
  absent?: boolean;
  /** 原文合法但就是 JSON 字面量 null：对 db/view 而言等于坏档 */
  parsedNull?: boolean;
  /** 解析失败时的备份键名 */
  backupKey?: string;
  /** 失败原因（给用户看的） */
  error?: string;
}

/**
 * 把坏档的原始字节留成 `<key>.broken-<时间戳>-<序号>`，再清掉多余的旧坏档底
 *
 * ★ 顺序必须先写后清：反过来的话，新底写不进去（配额满）时旧底已经被删了，
 *   两头落空；写完再清，最坏是这次没多留一份，上一次的底还在。
 *
 * @returns 新底所在的键
 */

/** 坏档留底保留几份（连着坏几次才不至于把最早那份真数据清掉） */
const BROKEN_KEEP = 3;

/**
 * 坏档留底总共最多占存储配额的多少（字符数）
 *
 * 坏档是「原始串」原样留的，往往和正常库差不多大；只按份数留的话，连着坏几次，
 * 几份整库底就把 localStorage 塞满，正常存档反而存不进去。留底不该把正主挤死。
 */
const BROKEN_BUDGET_RATIO = 0.5;

/** 本地存储配额（字符数，粗算）：桌面 Chrome 每个源约 5MiB 字符 */
function storageQuotaChars(storage: StorageLike): number {
  const q = (storage as unknown as { __MM_STORAGE_QUOTA?: number }).__MM_STORAGE_QUOTA;
  return typeof q === "number" && q > 0 ? q : 5 * 1024 * 1024;
}

/** 全部键占了多少字符（含键名） */
function usedChars(storage: StorageLike): number {
  let n = 0;
  const keys = storage.keys?.() ?? [];
  for (const k of keys) n += k.length + (storage.getItem(k)?.length ?? 0);
  return n;
}

/**
 * 同一毫秒里连着留底时，键名要能分开
 *
 * 只用 Date.now() 的话，两次留底会撞成同一个键，后一份把前一份盖掉 ——
 * 而这正是最需要留底的情况（用户连着坏了两回）。
 */
let stashSeq = 0;
function nextStashSeq(): string {
  stashSeq = (stashSeq + 1) % 1000;
  return stashSeq.toString().padStart(3, "0");
}

/** 从留底键名里取出时间戳（排新旧用）；认不出就当最旧 */
function brokenRank(key: string, prefix: string): number {
  const m = /^(\d+)/.exec(key.slice(prefix.length));
  return m ? Number(m[1]) : 0;
}

export function stashBrokenRaw(storage: StorageLike, key: string, raw: string): string {
  const backupKey = `${key}.broken-${Date.now()}-${nextStashSeq()}`;
  storage.setItem(backupKey, raw);
  try {
    // 只留最近 BROKEN_KEEP 份：只留一份的话，连续两次坏档就把第一次的原始字节删掉了，
    // 而第一次那往往才是用户真正想救的。
    const prefix = `${key}.broken-`;
    const olds = (storage.keys?.() ?? [])
      .filter((k) => k.startsWith(prefix) && k !== backupKey)
      .sort((a, b) => brokenRank(a, prefix) - brokenRank(b, prefix) || (a < b ? -1 : a > b ? 1 : 0));
    // 算上刚写下的新底一共 BROKEN_KEEP 份，多出来的从最旧的一份开始删；
    // 再按「坏档留底总字符」卡预算：超过配额的 BROKEN_BUDGET_RATIO 就继续从最旧的删，
    // 但最新这份永远保留（它是刚写下的、最可能被救的那份）
    const budget = Math.floor(storageQuotaChars(storage) * BROKEN_BUDGET_RATIO);
    const dropCount = Math.max(0, olds.length + 1 - BROKEN_KEEP);
    const drop = olds.slice(0, dropCount);
    const kept = olds.slice(dropCount);
    let live =
      usedChars(storage) -
      drop.reduce((n, k) => n + k.length + (storage.getItem(k)?.length ?? 0), 0);
    // 先按份数删掉超出的旧底，再按预算从剩余里从旧到新删
    for (const k of drop) storage.removeItem(k);
    for (const k of kept) {
      if (live < budget) break;
      const len = k.length + (storage.getItem(k)?.length ?? 0);
      storage.removeItem(k);
      live -= len;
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

  if (raw == null) return { ok: true, value: null, absent: true };

  try {
    const value = JSON.parse(raw) as T | null;
    if (value === null) return { ok: true, value: null, parsedNull: true };
    return { ok: true, value };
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
 * 可以单独标脏的存档键
 *
 * 三个键（内容库 / 视图态 / 设置）本来就各写各的，落盘时也只该碰脏的那几个：
 * 手机上「点一下卡片」只是换选中框，却会顺手把整个内容库 stringify 一遍 + 同步写盘，
 * 那是这个应用最高频的动作，代价不该由整库来付。
 */
export type SaveKey = "db" | "view" | "settings";

/**
 * 防抖保存器
 *
 * 页面上的高频操作（拖卡、打字）合并成一次写盘。
 * ★ 原版的教训：写失败要保持「还没落盘」状态并重试，
 *   不能先把 dirty 清掉——那样失败后不再重试，用户直接退出就丢改动。
 *   按 key 记脏之后这条仍然成立：失败那趟脏的键一个都不清，5s 后整批重试。
 */
export interface DebouncedSaver {
  /**
   * 安排一次保存（delay 毫秒内的多次调用合并）
   *
   * key 必填：只把那一个键标脏，落盘时别的键一个字节都不碰。
   *
   * ★ 以前可以不传 key，含义是「三个键全都脏」。现在这层没了 ——
   *   无参调用会退化成整库 stringify + 三个键一起写盘，而调用点写错了却看不出来。
   *   真要全脏，就显式写三个键。
   */
  schedule(key: SaveKey): void;
  /** 立刻保存：把当前所有脏的键都写掉（切后台 / 关页 / 撤销重做前用） */
  flush(): void;
  /** 是否有未落盘的改动；传 key 就只问那一个键 */
  isDirty(key?: SaveKey): boolean;
  /** 取消待执行的定时器（测试 / 组件销毁时用） */
  dispose(): void;
}

export function createDebouncedSaver(
  /**
   * 落盘回调：参数是「这一趟要写的键」
   *
   * 只写交过来的键，别顺手把另外两个也写了——否则脏标记白记。
   */
  save: (dirty: ReadonlySet<SaveKey>) => void,
  delayMs = 400,
  retryDelayMs = 5000,
): DebouncedSaver {
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** 还没落盘的键；空集 = 干净。用集合而不是布尔，是为了只重写真的变了的那几个键 */
  const dirty = new Set<SaveKey>();
  let disposed = false;

  const doSave = (): void => {
    if (disposed || dirty.size === 0) return;
    // 先拍快照再写：失败时一个键都不清，下一次重试还是这一批（外加期间新脏的）
    const pending = new Set(dirty);
    try {
      save(pending);
      for (const key of pending) dirty.delete(key);
    } catch (e) {
      // 保持 dirty，稍后重试
      console.error("[persist] 保存失败，稍后重试：", e);
      if (timer) clearTimeout(timer);
      timer = setTimeout(doSave, retryDelayMs);
    }
  };

  return {
    schedule(key: SaveKey) {
      dirty.add(key);
      if (timer) clearTimeout(timer);
      timer = setTimeout(doSave, delayMs);
    },
    flush() {
      if (timer) clearTimeout(timer);
      doSave();
    },
    isDirty: (key?: SaveKey) => (key ? dirty.has(key) : dirty.size > 0),
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
