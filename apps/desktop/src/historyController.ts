import { type Store } from "../../../packages/core/src/store/createStore.ts";
import { type DB, type ViewState } from "../../../packages/core/src/model/db.ts";
import { deepClone } from "../../../packages/core/src/util/clone.ts";
import { freshDbBytes, markDbChanged, trimUndoStack, type DbSizeState } from "../../../packages/core/src/store/undo.ts";
import { syncOverviewSnapshots, type RefIndexCache } from "../../../packages/core/src/graph/overview.ts";
import { sameValue } from "../../../packages/core/src/util/sameValue.ts";

export type UndoScope = "map" | "note";

export interface HistoryStep {
  db: DB;
  collapsed: Record<string, boolean>;
}

export interface HistoryControllerDeps {
  dbStore: Store<DB>;
  viewStore: Store<ViewState>;
  activeUndoScope: () => UndoScope;
  batchRender: (run: () => void) => void;
  saver: { schedule(key: "db" | "view"): void };
  ensureSelection: () => void;
  noteView: {
    undoReviewJudgment(): boolean;
    isReviewing(): boolean;
    flush(): void;
  };
}

/** 内容库撤销/重做栈与 mutateDB 写入控制器（整块从 main.ts boot 抽出，逻辑未改） */
export function createHistoryController(deps: HistoryControllerDeps) {
const { dbStore, viewStore, activeUndoScope, batchRender, saver, ensureSelection, noteView } = deps;
const dbSize: DbSizeState = { bytes: 0, stale: false };
const undoStacks: Record<UndoScope, HistoryStep[]> = { map: [], note: [] };
const redoStacks: Record<UndoScope, HistoryStep[]> = { map: [], note: [] };
function stepNow(): HistoryStep {
  return { db: dbStore.get(), collapsed: viewStore.get().collapsed };
}
function trimUndo(): void {
  // 一步是一份整库对象图，预算按堆内存折算（见 core/store/undo.ts）；至少留一步
  // ★ 预算按「改完」的库算：库刚改过（dbSize.stale）就现量一次 ——
  //   否则 400ms 存盘窗口里还在按改之前的尺寸放行，历史栈会超出堆预算。
  const bytes = freshDbBytes(dbSize, () => JSON.stringify(dbStore.get()).length);
  trimUndoStack(undoStacks.map, bytes);
  trimUndoStack(undoStacks.note, bytes);
  trimUndoStack(redoStacks.map, bytes);
  trimUndoStack(redoStacks.note, bytes);
}
function refreshDbBytes(): void {
  dbSize.bytes = JSON.stringify(dbStore.get()).length;
  dbSize.stale = false;
  trimUndo();
}
function pushHistory(step: HistoryStep, scope: UndoScope): void {
  undoStacks[scope].push(step);
  trimUndo();
  redoStacks[scope].length = 0;
}
function mutateDB(
  recipe: (db: DB) => void,
  record = true,
  opts?: { subjectId?: string; overviewSync?: boolean },
): boolean {
  const before = dbStore.get();
  // 历史里的折叠态必须是「改之前」那一份：toggleFold 之类的动作会先改折叠字典再改库，
  // 到这里再取就只剩改完后的状态，撤销回来卡片坐标对、折叠却还折着
  const collapsedBefore = viewStore.get().collapsed;
  const scope = activeUndoScope();
  let changed = false;
  // 渲染要按栈里有没有东西来决定撤销键可用态；一圈 batchRender 把「改库 + 记账」
  // 合并成一次刷新，记账挪到确认有变更之后，空操作不再入栈也不再清 redo
  // 传了 subjectId 的 recipe 已逐处审计只改这一科的卡本（不动其他科与 subjectOrder）：
  // 只深克隆这一科的子树，其他学科与导图分支共享旧 state 不可变引用（历史快照仍靠后续 update 先克隆保护），
  // 既省掉整库克隆，也让未改学科的节点/卡片对象引用不变、WeakMap 缓存不失效。
  const scopeSidOpt = opts?.subjectId;
  const scopedCloner =
    scopeSidOpt && before.subjects[scopeSidOpt]
      ? (prev: DB): DB => ({
          ...prev,
          subjects: { ...prev.subjects, [scopeSidOpt]: deepClone(prev.subjects[scopeSidOpt]!) },
        })
      : undefined;
  batchRender(() => {
    dbStore.update((db) => {
      recipe(db);
      // ★ 「变了没有」和「要不要记历史」是两件事，这里分开：
      //   变了没有 → 决定要不要刷总图快照、要不要落盘（两条路径都要判）
      //   要不要记历史 → 只由 record 决定
      // 以前写的是 `!record || !sameValue(db, before)`：record=false（逐字笔记提交）
      // 时 changed 恒为 true，于是每次按键都会白刷一遍全学科总图快照 + 强制落盘整库，
      // recipe 早退的空操作（笔记找不到、点同一个章节）也照样走全套。
      // 卡片类写操作传了 subjectId：只深比这一科，不必把其它学科的导图节点与连线全树递归比一遍
      const scopeSid = opts?.subjectId;
      changed = scopeSid
        ? !sameValue(db.subjects[scopeSid], before.subjects[scopeSid])
        : !sameValue(db, before);
      // 空操作返回 false 让 store 丢弃 draft：保持原 db 引用（引用相等缓存不失效）且不触发订阅刷新
      if (!changed) return false;
      // ★ 库变了：之前量到的整库尺寸就作数了（存盘有 400ms 防抖，这期间量到的还是旧尺寸）。
      //   标一下过期，裁剪历史栈时现量一次，预算按改完的尺寸算。
      markDbChanged(dbSize);
      // 内容写入的收口处：总图上引用卡的兜底快照跟着刷成最后一稿。
      // 纯卡片文字/星标/类型/顺序改动不影响导图节点 text/sides/cards 快照，传 overviewSync:false 直接跳过；
      // 会动节点或挂卡引用的写入默认按相关科目刷（跨科搬卡 / 删科时退回全学科扫描）。
      if (opts?.overviewSync !== false) {
        const indexCache: RefIndexCache = new Map();
        const ids = scopeSid && db.subjects[scopeSid] ? [scopeSid] : db.subjectOrder;
        for (const sid of ids) {
          const s = db.subjects[sid];
          if (s?.overview) syncOverviewSnapshots(s, db, indexCache);
        }
      }
    }, scopedCloner);
    if (record && changed) pushHistory({ db: before, collapsed: collapsedBefore }, scope);
  });
  if (changed) saver.schedule("db");
  return changed;
}
function restoreDB(step: HistoryStep): void {
  batchRender(() => {
    // C6：整份换回去直接交还历史快照的 subjects 引用即可，不再先深克隆现状库再覆盖。
    // 之后任何修改都走 store.update（先克隆再改），不会原地动到快照里的对象。
    dbStore.set({
      schemaVersion: step.db.schemaVersion,
      subjects: step.db.subjects,
      subjectOrder: [...step.db.subjectOrder],
    });
    // 整库换回去了：尺寸按新库重算（跟导入 / 整库替换同一条路）
    markDbChanged(dbSize);
    viewStore.update((v) => {
      v.collapsed = { ...step.collapsed };
    });
    ensureSelection();
    saver.schedule("db");
    saver.schedule("view");
  });
}
function undo(): void {
  // 回炉背诵进行中按 Ctrl+Z / 顶栏撤销：优先撤销刚才那一题判分，不动内容库，避免界面题序与内容快照错位
  if (noteView.undoReviewJudgment()) return;
  if (noteView.isReviewing()) return;
  // 笔记面板里压着 220ms 没回写的字要先落进库：不然快照一盖回来，那一下编辑就凭空没了
  noteView.flush();
  const scope = activeUndoScope();
  const prev = undoStacks[scope].pop();
  if (!prev) return;
  redoStacks[scope].push(stepNow());
  restoreDB(prev);
}
function redo(): void {
  noteView.flush();
  const scope = activeUndoScope();
  const next = redoStacks[scope].pop();
  if (!next) return;
  // 走 pushHistory 之外的路：重做要把现状记回撤销栈，但不能清掉 redoStack 自己
  undoStacks[scope].push(stepNow());
  trimUndo();
  restoreDB(next);
}
  return {
    dbSize,
    undoStacks,
    redoStacks,
    stepNow,
    trimUndo,
    refreshDbBytes,
    pushHistory,
    mutateDB,
    restoreDB,
    undo,
    redo,
  };
}
