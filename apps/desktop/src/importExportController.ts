import { type DB, type ViewState } from "../../../packages/core/src/model/db.ts";
import { type Store } from "../../../packages/core/src/store/createStore.ts";
import { collectExportCollapsed, collectLegacyCollapsed, isFutureVersion, normalizeDB } from "../../../packages/core/src/model/normalize.ts";
import { collectExportReview, countContent, countsLine, exportFileName, makePreImportSnapshot, parsePreImportSnapshots, serializeExport, snapshotTimeLabel, type PreImportSnapshot } from "../../../packages/core/src/model/export.ts";
import { mergeIntoDB, type MergeResult } from "../../../packages/core/src/model/merge.ts";
import { KEYS, loadJSON, saveJSON, type StorageLike } from "../../../packages/core/src/store/persist.ts";
import { mergeReviewBooks, normalizeReviewBook, type ReviewBook, type ReviewEntry } from "../../../packages/core/src/notes/reviewSchedule.ts";
import { alertDialog, choiceDialog, confirmDialog, showTextDialog } from "../../../packages/ui/src/ui/dialogs.ts";
import { copyText, saveTextFile } from "../../../packages/ui/src/ui/exportFile.ts";
import { setScope } from "./scope.ts";
import { snapshotChars, storageBudgetChars } from "./dataHelpers.ts";

const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

export interface ImportExportDeps {
  noteView: { flush(): void };
  dbStore: Store<DB>;
  viewStore: Store<ViewState>;
  mutateDB: (recipe: (db: DB) => void, record?: boolean, opts?: { subjectId?: string; overviewSync?: boolean }) => boolean;
  refreshDbBytes: () => void;
  reviewUndoStack: Array<{ cardId: string; prev: ReviewEntry | undefined }>;
  saveReviewBook: () => void;
  batchRender: (run: () => void) => void;
  chapterLayoutModes: Map<string, ViewState["layoutMode"]>;
  pruneCollapsed: () => void;
  ensureSelection: () => void;
  saver: { schedule(key: "db" | "view"): void };
  canvas: { fit(): void; overview(): void };
  storage: StorageLike;
  getReviewBook: () => ReviewBook;
  setReviewBook: (next: ReviewBook) => void;
  getImportInput: () => HTMLInputElement | null;
  setImportInput: (el: HTMLInputElement | null) => void;
}

/** 备份导入导出与撤回流程（整块从 main.ts boot 抽出；reviewBook/importInput 经 getter/setter 双向同步） */
export function createImportExportController(deps: ImportExportDeps) {
  const { noteView, dbStore, viewStore, mutateDB, refreshDbBytes, reviewUndoStack, saveReviewBook, batchRender, chapterLayoutModes, pruneCollapsed, ensureSelection, saver, canvas, storage } = deps;
/**
 * 导出全部内容成一个 json
 *
 * 带内容库 + 折叠快照；当前章、缩放各在视图态键里，不带出去。
 */
async function exportDataFile(): Promise<void> {
    // 卡片文字在笔记面板里压着 220ms 才回写，不先冲一下导出的就是旧文本
    noteView.flush();
    const db = dbStore.get();
    const counts = countContent(db);
    if (counts.subjects === 0) {
        await alertDialog("还没有学科，导出来只会是个空文件。", "没东西可导出");
        return;
    }
    const name = exportFileName(new Date());
    const text = serializeExport(db, viewStore.get().collapsed, deps.getReviewBook());
    const saved = await saveTextFile(name, text);
    if (saved.ok) {
        await alertDialog(`${countsLine(counts)}\n\n已存到${saved.where}：${saved.name ?? name}\n\n` +
            "折叠状态和回炉排期一起带走；当前章和缩放不带。\n" +
            "在别的浏览器或手机上打开「导入数据文件…」读回来即可。", "导出完成");
        return;
    }
    // 落盘失败（宿主没给下载通道）→ 复制 + 把整段文本摊出来让人自己带走
    const copied = await copyText(text);
    await showTextDialog({
        title: `导出：${name}`,
        message: `${saved.reason}\n\n` +
            (copied
                ? "已复制到剪贴板，粘进任意文本文件存成 .json 即可。\n"
                : "剪贴板也没能用，请长按下面文本框全选复制。\n") +
            `完整内容（${(new Blob([text]).size / 1024).toFixed(0)} KB）：`,
        value: text,
        // 剪贴板已经装上了就别再聚焦：118KB 全选一次，手机上还会把软键盘顶出来
        selectValue: !copied,
    });
}
function pickImportFile(): void {
    if (!deps.getImportInput()) {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "application/json,.json";
        input.style.display = "none";
        input.addEventListener("change", () => {
            const file = input.files?.[0];
            input.value = "";
            if (file)
                void importDataFile(file);
        });
        document.body.append(input);
        deps.setImportInput(input);
    }
    const inputEl = deps.getImportInput();
    if (inputEl) {
        inputEl.value = "";
        inputEl.click();
    }
}
async function importDataFile(file: File): Promise<void> {
    // 覆盖前先把笔记面板压着的改动落进库里，不然这份底里少最后一次编辑
    noteView.flush();
    // 手机从微信/文件管理器挑的是 content:// 授权：文件可能还在下载、已被移走，或压根读不到
    if (file.size > MAX_IMPORT_BYTES) {
        await alertDialog(`「${file.name}」有 ${(file.size / 1024 / 1024).toFixed(1)} MB，` +
            `比备份该有的大得多（上限 ${MAX_IMPORT_BYTES / 1024 / 1024} MB）。\n\n` +
            "请确认挑的是这个应用「导出备份」出来的 .json 文件。", "导入失败");
        return;
    }
    let text: string;
    try {
        text = await file.text();
    }
    catch (e) {
        await alertDialog(`读不到「${file.name}」：${e instanceof Error ? e.message : String(e)}\n\n` +
            "文件可能还在下载、已经被移走，或者这个窗口没拿到它的读取权限。", "导入失败");
        return;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    }
    catch {
        await alertDialog(`「${file.name}」不是有效的 JSON 文件。`, "导入失败");
        return;
    }
    // 更高版本的备份：当前版本读不全它的结构，落盘就等于用旧版重写新档，宁可拒收
    if (isFutureVersion(parsed)) {
        await alertDialog(`「${file.name}」来自更高版本的应用，现在导入会把新数据改坏。先升级应用再导入。`, "版本太高");
        return;
    }
    const next = normalizeDB(parsed);
    if (next.subjectOrder.length === 0) {
        await alertDialog("文件里没有找到可识别的学科 / 章节。", "导入失败");
        return;
    }
    // 折叠态在 2.0 是视图态：旧备份写在节点上，本机备份放在顶层快照里，两种都捞
    const collapsed = { ...collectExportCollapsed(parsed), ...collectLegacyCollapsed(parsed) };
    // 可选的回炉排期：老备份没有 review 键或字段损坏时返回 undefined，保留本机现有排期不覆盖
    const importedReview = collectExportReview(parsed);
    const counts = countContent(next);
    const had = countContent(dbStore.get());
    // 空库没有「保住现状」可言，走老路直接进
    if (had.subjects === 0) {
        const ok = await confirmDialog({
            title: "导入数据",
            message: `将导入 ${countsLine(counts)}。`,
            okText: "导入",
        });
        if (!ok)
            return;
        applyWholeDB(next, collapsed, importedReview ? mergeReviewBooks(deps.getReviewBook(), importedReview) : undefined);
        await alertDialog(`已导入 ${countsLine(counts)}。`, "导入完成");
        return;
    }
    // 库里有内容：合并是推荐落点（不丢东西），覆盖留给「换库」的场合
    const choice = await choiceDialog({
        title: "导入数据",
        message: `将导入 ${countsLine(counts)}，当前库里已有 ${countsLine(had)}。\n\n` +
            "「合并进来」：备份里多出来的学科 / 章 / 笔记加到现有内容后面，" +
            "同 ID 的内容两边都有时保持现状不动（回炉排期取两边较早到期合并）。\n" +
            "「整库覆盖」：现在库里的全部换成备份内容；覆盖前自动留一份底，" +
            "之后可在「学科 / 章管理」里撤回。",
        okText: "合并进来",
        altText: "整库覆盖",
    });
    if (!choice)
        return;
    // 两条路都先钉底：合并也可能并进一大堆不想要的东西，撤回是同一条退路
    const stashed = writePreImportSnapshot();
    // 钉不上必须说：那句「可以撤回」是用户点整库覆盖的唯一理由
    const noBackupCover = "\n\n注意：本机存储写不进去，覆盖前的底没能留下，这一步之后撤回不了。";
    // 合并这条还有会话内的撤销栈兜着，别说成「完全退不回去」
    const noBackupMerge = "\n\n注意：本机存储写不进去，并入前的底没能留下，「学科 / 章管理」里的撤回用不了；" +
        "本次会话内按 Ctrl+Z 还能退这一步。";
    if (choice === "alt") {
        // 备份自带 review 才替换本机排期；旧版无 review 的备份覆盖内容库时不动本机排期
        applyWholeDB(next, collapsed, importedReview);
        await alertDialog(`已导入 ${countsLine(counts)}。` + (stashed ? "" : noBackupCover), "导入完成");
        return;
    }
    const result: MergeResult = {
        subjects: 0,
        chapters: 0,
        cards: 0,
        same: 0,
        renamedChapters: 0,
    };
    mutateDB((db) => {
        Object.assign(result, mergeIntoDB(db, next));
    });
    refreshDbBytes();
    if (importedReview) {
        deps.setReviewBook(mergeReviewBooks(deps.getReviewBook(), importedReview));
        reviewUndoStack.length = 0;
        saveReviewBook();
    }
    await alertDialog(`已并入：新增 ${result.subjects} 个学科、${result.chapters} 章、${result.cards} 张卡` +
        (result.same > 0 ? `；${result.same} 处两边重复，保持现状。` : "。") +
        // 同 id 但名字不同的章节：备份里改过的名字没并进来，得让用户知道
        (result.renamedChapters > 0
            ? `\n${result.renamedChapters} 个章节 id 相同但名字不同，已保留本地那份名字。`
            : "") +
        (stashed
            ? "\n并错了可到「学科 / 章管理」撤回，或按 Ctrl+Z。"
            : noBackupMerge), "合并完成");
}
/** 整库换内容 + 回到干净的一章：导入和撤回走同一条落库路径；reviewNext 给了才替换回炉排期 */
function applyWholeDB(next: DB, collapsed: Record<string, true>, reviewNext?: ReviewBook): void {
    batchRender(() => {
        mutateDB((db) => {
            db.subjects = next.subjects;
            db.subjectOrder = next.subjectOrder;
        });
        refreshDbBytes();
        viewStore.update((v) => {
            // 整库换掉，旧的章形状记忆也一起清掉（避免换回同名章时串档）
            chapterLayoutModes.clear();
            setScope(v, { subjectId: null, chapterId: null, subMapId: null }, chapterLayoutModes);
            v.notesView = "home";
            v.noteChapter = null;
            v.collapsed = collapsed;
            v.pane = "map";
            v.mode = "edit";
        });
        // 换进来的折叠快照可能带着旧库里已删节点的死键，按新库清一遍
        pruneCollapsed();
        ensureSelection();
        saver.schedule("view");
    });
    if (reviewNext !== undefined) {
        deps.setReviewBook(normalizeReviewBook(reviewNext));
        reviewUndoStack.length = 0;
        saveReviewBook();
    }
    requestAnimationFrame(() => canvas.fit());
}
/**
 * 覆盖 / 合并前钉一份底
 *
 * @returns 有没有真的钉上。钉不上（配额满）时调用方必须如实说，
 *          不能继续讲「可撤回」——那正是用户唯一退路没了的时候。
 */
/**
 * 本地存储的总配额（字符数，粗算）
 * 桌面 Chrome 每个源约 5MiB（1024×1024×5 个字符），安卓 WebView 不定；用保守值，
 * 留底和正常存档抢的是同一个池子——只按「份数」留的话，库一大、留底一齐全，
 * 先被挤掉的是正常存盘
 */
/** 库里已占的字符数（全部键，含键名） */
function usedStorageChars(): number {
    let n = 0;
    try {
        const keys: string[] = [];
        if (storage.keys)
            for (const k of storage.keys())
                keys.push(k);
        else {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k)
                    keys.push(k);
            }
        }
        for (const k of keys)
            n += k.length + (storage.getItem(k)?.length ?? 0);
    }
    catch {
        n = 0;
    }
    return n;
}
/** 一份留底序列化后大概多少字符（序列化失败按 0 算，宁可多留一份） */
function writePreImportSnapshot(): boolean {
    const snap = makePreImportSnapshot(dbStore.get(), viewStore.get().collapsed, Date.now(), deps.getReviewBook());
    const prev = readPreImportSnapshots();
    // 留底总共最多占配额的 60%：先看这一份新底 + 之前已有的留底会不会把池子吃掉
    const budget = Math.floor(storageBudgetChars() * 0.6);
    const used = usedStorageChars();
    const oldChars = prev.reduce((sum, p) => sum + snapshotChars(p), 0);
    let list = [snap, ...prev].slice(0, 2);
    // 贪心：从「最新两份」开始，放不下更旧的就只留最新的；
    // used 里已经含旧的留底，这里只加新的一份
    if (list.length > 1 && used - oldChars + snapshotChars(snap) + snapshotChars(list[1]!) > budget) {
        list = list.slice(0, 1);
    }
    if (used - oldChars + snapshotChars(snap) > budget) {
        // 连一份新底都放不下：不留，如实告诉调用方
        return false;
    }
    try {
        // 新底排最前，旧的往里挤：只留一份的话，连着试错两个文件时第二次覆盖就把唯一退路顶掉了
        saveJSON(storage, KEYS.preimport, list);
        return true;
    }
    catch {
        // 两份一起写更容易顶到配额：退化成只留最新这份，也别挡住导入
        try {
            saveJSON(storage, KEYS.preimport, snap);
            return true;
        }
        catch {
            // 留底写不下（配额满）也不该挡住导入：用户已经明确点过「导入并覆盖」
            return false;
        }
    }
}
function readPreImportSnapshots(): PreImportSnapshot[] {
    return parsePreImportSnapshots(loadJSON<unknown>(storage, KEYS.preimport).value);
}
/** 留底那几项的文案：新的一份叫「上次」，更旧的叫「更早一次」 */
function preImportEntries(): Array<{
    label: string;
    snap: PreImportSnapshot;
}> {
    const names = ["上次", "更早一次"];
    const now = new Date();
    return readPreImportSnapshots().map((snap, i) => ({
        label: `撤回${names[i] ?? "更早"}导入（${snapshotTimeLabel(snap.at, now)}留底）`,
        snap,
    }));
}
/**
 * 换回导入前那份底
 *
 * 换之前把当前内容再钉一次底，所以撤错了还能再撤一次换回来。
 */
async function revertImportFlow(snap: PreImportSnapshot): Promise<void> {
    const back = countContent(snap.db);
    const now = countContent(dbStore.get());
    const ok = await confirmDialog({
        title: "撤回上次导入",
        message: `换回 ${snapshotTimeLabel(snap.at, new Date())} 留的底：${countsLine(back)}。\n\n` +
            `现在库里的 ${countsLine(now)} 会顶掉这份底；撤错了可以再撤一次换回来。`,
        okText: "换回去",
        danger: true,
    });
    if (!ok)
        return;
    noteView.flush();
    const stashed = writePreImportSnapshot();
    applyWholeDB(snap.db, snap.collapsed, snap.review);
    await alertDialog(`已换回 ${countsLine(back)}。` +
        (stashed
            ? ""
            : "\n\n注意：本机存储写不进去，换回来之前那份内容没能钉底；" +
                "想再换回去只能靠「导出备份」了。"), "撤回完成");
}
  return { exportDataFile, pickImportFile, importDataFile, preImportEntries, revertImportFlow, writePreImportSnapshot };
}
