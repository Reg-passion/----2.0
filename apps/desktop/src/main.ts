/**
 * 电脑端应用 —— 思维导图 2.0
 *
 * 两个模块，各自完整，又能接上：
 *   导图：学科 / 章 / 节点，自动排版、撤销重做、遮字复习
 *   文字笔记：笔记库 + 问答卡 / 挖空卡 + 翻面背诵
 *
 * 节点可挂随身记卡片（多对多，只存 id）：图上点徽标就地看卡，
 * 改卡仍回「文字笔记」，不出现第二个编辑器。
 */

import type {
  Card,
  CardType,
  Chapter,
  DB,
  MapDoc,
  Node,
  Note,
  Settings,
  Subject,
  SubMap,
  ViewState,
} from "../../../packages/core/src/model/db.ts";
import {
  emptyChapter,
  emptyDB,
  emptyMapDoc,
  emptySubject,
} from "../../../packages/core/src/model/db.ts";
import {
  makeChapterId,
  makeFileId,
  makeNodeId,
  makeSubjectId,
} from "../../../packages/core/src/model/ids.ts";
import {
  collectExportCollapsed,
  collectLegacyCollapsed,
  isDBLike,
  isFutureVersion,
  normalizeDB,
  normalizeSettings,
  normalizeViewState,
  pruneViewCollapsed,
} from "../../../packages/core/src/model/normalize.ts";
import {
  countContent,
  countsLine,
  exportFileName,
  makePreImportSnapshot,
  parsePreImportSnapshots,
  pushPreImportSnapshot,
  serializeExport,
  snapshotTimeLabel,
  type PreImportSnapshot,
} from "../../../packages/core/src/model/export.ts";
import { mergeIntoDB, type MergeResult } from "../../../packages/core/src/model/merge.ts";
import { createStore } from "../../../packages/core/src/store/createStore.ts";
import { trimUndoStack } from "../../../packages/core/src/store/undo.ts";
import {
  KEYS,
  createDebouncedSaver,
  loadJSON,
  saveJSON,
  saveJSONMeasured,
  stashBrokenRaw,
  type SaveKey,
  type StorageLike,
} from "../../../packages/core/src/store/persist.ts";
import { buildAdjacency } from "../../../packages/core/src/graph/adjacency.ts";
import { descendantSet } from "../../../packages/core/src/graph/descendants.ts";
import {
  addRelationLink,
  canAddRelationLink,
} from "../../../packages/core/src/graph/relation.ts";
import {
  attachAsChild,
  canAttachAsChild,
  detachToRelation,
} from "../../../packages/core/src/graph/parentage.ts";
import {
  placeRevealedBranch,
  suggestChildPosition,
  suggestSiblingPosition,
  tidyLayout,
  type NodePosition,
} from "../../../packages/core/src/graph/layout.ts";
import {
  hiddenByCollapse,
  isFoldedIn,
  withCollapsedView,
} from "../../../packages/core/src/graph/collapse.ts";
import {
  activateMask,
  computeMaskMap,
  createMaskState,
  deactivateMask,
  findCenterId,
  hideAll,
  maskProgress,
  revealAll,
  revealBranch,
  revealNode,
} from "../../../packages/core/src/mask/mask.ts";
import {
  addCard,
  assignToChapter,
  cardFromText,
  createCard,
  createChapter,
  createNote,
  // boot() 里已有删「导图章」的 deleteChapter，这是删「笔记章」的，别名分开
  deleteChapter as deleteNoteChapter,
  ensureNotebook,
  moveCard,
  moveCardTo,
  notebookOf,
  removeCard,
  renameChapter,
  setCardType,
  toggleCardStar,
  updateCardAnswer,
  updateCardQuestion,
} from "../../../packages/core/src/notes/notes.ts";
import {
  cardIdsOf,
  cardsOfNode,
  dropCardRefs,
  setNodeCards,
} from "../../../packages/core/src/notes/links.ts";
import type { ParsedBlock } from "../../../packages/core/src/import/paste.ts";
import { CanvasView } from "../../../packages/ui/src/canvas/CanvasView.ts";
import type {
  CanvasViewSnapshot,
  InlineEditCommit,
  InlineEditNext,
  NodeCardsAnchor,
} from "../../../packages/ui/src/canvas/CanvasView.ts";
import { CardPeek } from "../../../packages/ui/src/note/CardPeek.ts";
import { openCardPicker } from "../../../packages/ui/src/note/CardPicker.ts";
import { NoteView } from "../../../packages/ui/src/note/NoteView.ts";
import { ContextMenu, type MenuItem } from "../../../packages/ui/src/ui/ContextMenu.ts";
import { PasteImport } from "../../../packages/ui/src/ui/PasteImport.ts";
import {
  alertDialog,
  askText,
  choiceDialog,
  closeTopDialog,
  confirmDialog,
  showTextDialog,
} from "../../../packages/ui/src/ui/dialogs.ts";
import { copyText, saveTextFile } from "../../../packages/ui/src/ui/exportFile.ts";

// ─────────────────────────── 图标 ───────────────────────────

type IconName =
  | "undo"
  | "redo"
  | "back"
  | "more"
  | "plus"
  | "minus"
  | "fit"
  | "layout"
  | "shape"
  | "eye"
  | "rail"
  | "center"
  | "sun"
  | "moon";

const ICONS: Record<IconName, string[]> = {
  undo: ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  redo: ["m15 14 5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
  // 直箭头：和弧形的撤销箭头拉开，不会被当成「退一步操作」
  back: ["M19 12H5", "m11 18-6-6 6-6"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  plus: ["M12 5v14", "M5 12h14"],
  minus: ["M5 12h14"],
  fit: [
    "M8 3H5a2 2 0 0 0-2 2v3",
    "M16 3h3a2 2 0 0 1 2 2v3",
    "M8 21H5a2 2 0 0 1-2-2v-3",
    "M16 21h3a2 2 0 0 0 2-2v-3",
  ],
  layout: [
    "M3 3h7v9H3z",
    "M14 3h7v5h-7z",
    "M14 12h7v9h-7z",
    "M3 16h7v5H3z",
  ],
  // 一级缩进的三行：排版方式的入口
  shape: ["M4 6h8", "M8 12h11", "M12 18h7"],
  eye: [
    "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z",
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  ],
  sun: [
    "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
    "M12 2v2.5",
    "M12 19.5V22",
    "M2 12h2.5",
    "M19.5 12H22",
    "M4.9 4.9l1.8 1.8",
    "M17.3 17.3l1.8 1.8",
    "M17.3 6.7l1.8-1.8",
    "M4.9 19.1l1.8-1.8",
  ],
  moon: ["M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"],
  rail: ["M3.5 6.5A2.5 2.5 0 0 1 6 4h12a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5Z", "M9.5 4v16"],
  center: ["M12 3.5V6", "M12 18v2.5", "M3.5 12H6", "M18 12h2.5", "M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z"],
};

/**
 * 字号档 → 字阶倍率
 *
 * CSS 里七档字阶都写成 calc(<基准> * var(--fs-k))，所以搬一个数就整条阶梯等比平移。
 * 倍率必须以行内自定义属性的方式落到 <html> 上：改成 :root[data-font=...] 规则去覆盖，
 * Chromium 不会重算 body 自己的 font-size，正文会停在旧倍率。
 */
const FONT_SCALE: Record<Settings["fontSize"], string> = {
  sm: "0.92",
  md: "1",
  lg: "1.12",
};

/** 整理排版的三档形状，顺序就是菜单里的顺序 */
const LAYOUT_MODES: Array<{
  value: ViewState["layoutMode"];
  name: string;
  hint: string;
}> = [
  { value: "right", name: "从左到右", hint: "分支都挂在中心卡右边，图往右下长" },
  { value: "radial", name: "放射", hint: "一级分支摊到左右两侧，每深一层往右加一列" },
  { value: "down", name: "从上到下", hint: "子卡缩进排在父卡下面，长句卡多时图不会拉成横带" },
];

function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICONS[name]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

// ─────────────────────────── 示例数据 ───────────────────────────

function demoDB(): DB {
  const db = emptyDB();
  const sid = makeSubjectId();
  const cid = makeChapterId();

  const subject = emptySubject(sid, "政治");
  const chapter = emptyChapter(cid, "导论 马克思主义中国化时代化");

  const rootId = makeNodeId();
  const aId = makeNodeId();
  const a2Id = makeNodeId();
  const bId = makeNodeId();
  const b2Id = makeNodeId();
  const cId = makeNodeId();

  chapter.map = {
    nodes: [
      {
        id: rootId,
        text: "为什么要马克思主义中国化时代化",
        x: 60,
        y: 300,
        raw: 1,
        side: "中心卡 · 题干",
      },
      { id: aId, text: "是马克思主义理论本身发展的内在要求", x: 420, y: 165 },
      {
        id: a2Id,
        text: "马克思主义只有实现中国化时代化，才能不断发展自身，始终保持蓬勃生机和旺盛活力",
        x: 780,
        y: 140,
      },
      { id: bId, text: "是解决中国实际问题的客观需要", x: 420, y: 340 },
      {
        id: b2Id,
        text: "只有与中国国情相结合，与时代发展同进步，马克思主义才能真正解决中国实际问题",
        x: 780,
        y: 320,
      },
      {
        id: cId,
        text: "时代不同，国情不同：马克思主义诞生于 19 世纪发达资本主义国家，传到中国时是 20 世纪落后的农业大国",
        x: 420,
        y: 500,
      },
    ],
    links: [
      { from: rootId, to: aId },
      { from: aId, to: a2Id },
      { from: rootId, to: bId },
      { from: bId, to: b2Id },
      { from: rootId, to: cId },
    ],
  };

  // 随身记：一科一本，问答 + 挖空混排
  const book = createNote("随身记");
  const c1 = createCard(
    "为什么要马克思主义中国化时代化？",
    "第一，是马克思主义理论本身发展的内在要求。\n第二，是解决中国实际问题的客观需要。",
    "basic",
  );
  c1.star = 1;
  const c2 = createCard(
    "资本主义工商业的社会主义改造采取了什么方法？",
    "用（和平赎买）的方法，采取从低级到高级的（国家资本主义）过渡形式。",
    "basic",
  );
  c2.star = 1;
  book.cards.push(
    c1,
    createCard(
      "内在要求",
      "马克思主义只有实现（中国化时代化），才能不断发展（自身），始终保持蓬勃生机和旺盛活力。",
      "cloze",
    ),
    createCard(
      "客观需要",
      "只有与（中国国情）相结合，与（时代发展）同进步，马克思主义才能真正解决中国实际问题。",
      "cloze",
    ),
    createCard(
      "资本主义工商业的改造",
      "第一，用（　　）的方法改造资本主义工商业。\n第二，采取从低级到高级的（国家资本主义）的过渡形式。\n第三，把资本主义工商业者改造成为自食其力的社会主义劳动者。",
      "cloze",
    ),
    c2,
  );
  book.updatedAt = Date.now();

  subject.notes[book.id] = book;
  subject.chapters[cid] = chapter;
  subject.order = [cid];

  db.subjects[sid] = subject;
  db.subjectOrder = [sid];
  return db;
}

// ─────────────────────────── 导入上限 ───────────────────────────

/**
 * 备份文件的大小闸（32MB ≈ 一千两百年节点的库还要多两百倍）
 *
 * 挑文件这一步在安卓上是系统选择器，accept 拦不住人从「微信文件」里选中视频或 PDF；
 * 整份读进内存再 JSON.parse， WebView 会直接冻死在那一下，看起来像应用崩了。
 */
const MAX_IMPORT_BYTES = 32 * 1024 * 1024;

// ─────────────────────────── 启动 ───────────────────────────

function boot(): void {
  // 启动提示先攒着：下面的骨架重建会 document.body.innerHTML = ""，早期弹的框会被一起抹掉
  const startupAlerts: Array<{ message: string; title: string }> = [];
  const queueAlert = (message: string, title: string): void => {
    startupAlerts.push({ message, title });
  };

  const { storage, durable } = getStorage();
  if (!durable) {
    queueAlert(
      "这个窗口不让用本地存储，本次改动关掉页面就没了。请换普通窗口打开，或清理浏览器的存储空间。",
      "改动无法保存",
    );
  }

  const loaded = loadJSON<unknown>(storage, KEYS.db);
  if (!loaded.ok && loaded.error) queueAlert(loaded.error, "存档读不出来");

  /** 认不出的存档：先留底、再提示，最后才退回示例库（当空库直接落盘会把原字节覆盖掉） */
  const stashUnreadable = (why: string): DB => {
    try {
      const raw = storage.getItem(KEYS.db);
      const backupKey = raw == null ? null : stashBrokenRaw(storage, KEYS.db, raw);
      queueAlert(
        backupKey
          ? `${why}，原始数据已留底到 ${backupKey}。先别导入新数据，回电脑端重新导出一份备份。`
          : `${why}。先别导入新数据。`,
        "存档读不出来",
      );
    } catch {
      queueAlert(`${why}，且留底也写不进去（存储空间不足？）。先别导入新数据。`, "存档读不出来");
    }
    return demoDB();
  };

  let initialDB: DB;
  if (loaded.value == null) {
    initialDB = demoDB();
  } else if (isFutureVersion(loaded.value)) {
    // 比当前 app 更高版本的存档：normalizeDB 会把新字段剥光、第一次落盘就打残它
    initialDB = stashUnreadable("这份存档来自更高版本的应用，当前版本打不开");
  } else if (isDBLike(loaded.value)) {
    initialDB = normalizeDB(loaded.value);
  } else {
    // JSON 能解析、结构却认不出来
    initialDB = stashUnreadable("存档结构认不出来");
  }

  const loadedView = loadJSON<unknown>(storage, KEYS.view);
  const initialView = normalizeViewState(loadedView.ok ? loadedView.value : null);
  // 旧档把折叠写在节点上，而 normalizeDB 的白名单里没有 isCollapsed（剥掉了就不再落盘）。
  // 导入那条路早就捞了一次，boot 没捞：view 键里没记到的节点会全展开，第一次存盘把底抹平。
  if (loaded.ok && isDBLike(loaded.value)) {
    initialView.collapsed = { ...collectLegacyCollapsed(loaded.value), ...initialView.collapsed };
  }

  const mask = createMaskState();

  const dbStore = createStore<DB>(initialDB);
  /**
   * 视图态走浅拷贝：字段全是原始值，只有 current / collapsed 是两层字典。
   *
   * 手机上一张一张点卡片、开关折叠、切页，每次都只改 viewStore，深克隆整份视图态
   * 在这条最热的路径上是纯浪费（DB 才是那个几百 KB 的对象图，它仍然是深克隆）。
   * 代价是 recipe 里「只换不改」：要改 collapsed / current 必须整个换新对象。
   */
  const viewStore = createStore<ViewState>(initialView, {
    clone: "shallow",
    // current / collapsed 都是扁平字典（值全是 string / boolean / null），展开一层就是完整副本：
    // 比 JSON 往返快一个数量级（实测每趟 0.40µs vs 3.27µs，深拷贝是 5.01µs）。
    cloneNested: (value) => ({ ...(value as Record<string, unknown>) }),
  });

  // 设置是独立存档：读坏了不该弹「存档读不出来」，认不出的值默默回默认
  const initialSettings = normalizeSettings(loadJSON<unknown>(storage, KEYS.settings).value);
  const settingsStore = createStore<Settings>(initialSettings);

  let saveFailureNotified = false;
  let saveFailed = false;
  /** 最近一次「界面上某一步没做成」的原因；手机上没有控制台，只能留在顶栏 */
  let lastError: string | null = null;
  /** 最近一次没被接住的异常原文，点开徽标才看 */
  let lastErrorDetail = "";
  /**
   * 最近一次量到的整库 JSON 字符数：撤销栈的内存预算按它乘系数估。
   *
   * ★ 初始值故意是 0（= 还没量过），不再为了量长度在首帧前把整个库 stringify 一遍。
   *   core/store/undo.ts:26 约定 0 表示「只按步数封顶」，trimUndoStack 里 stepBytes 会是 0、
   *   预算那条永不触发，所以不会误删撤销栈；真值在第一次写库时由 saveJSONMeasured 带回，
   *   导入 / 整库替换另有 refreshDbBytes() 立即补量。
   */
  let dbBytes = 0;
  const saver = createDebouncedSaver((dirtyKeys: ReadonlySet<SaveKey>) => {
    try {
      // 只写这一趟脏的键：点一下卡片只该写 view 那几十字节，不该把整库重序列化一遍。
      // 三个键仍然各写各的，绝不混库（见 persist.ts 顶部铁律）。
      if (dirtyKeys.has("db")) {
        // 只有真要写库时才量长度，量一次顺手把真值交给撤销预算
        dbBytes = saveJSONMeasured(storage, KEYS.db, dbStore.get());
      }
      if (dirtyKeys.has("view")) saveJSON(storage, KEYS.view, viewStore.get());
      if (dirtyKeys.has("settings")) saveJSON(storage, KEYS.settings, settingsStore.get());
      saveFailed = false;
    } catch (e) {
      // 重试交给 saver；弹窗只在头一次打断用户，之后由顶栏那颗常驻徽标继续提示
      if (!saveFailureNotified) {
        saveFailureNotified = true;
        void alertDialog(
          "改动没能写进本机存储（空间可能满了）。先别关页面，导出一份备份或清理空间。",
          "保存失败",
        );
      }
      saveFailed = true;
      throw e;
    } finally {
      // doSave 要在本趟返回后才把 dirty 清掉，所以这一画排到微任务里
      queueMicrotask(paintSaveState);
    }
  }, 400);

  // ── 撤销 / 重做（内容级快照；逐字符改卡不进历史，批量导入进） ──
  const undoStack: HistoryStep[] = [];
  const redoStack: HistoryStep[] = [];

  // ── 当前定位 ──
  function subjectNow(db: DB = dbStore.get()): Subject | null {
    const id = viewStore.get().current.subjectId;
    return id ? db.subjects[id] ?? null : null;
  }

  function chapterNow(db: DB = dbStore.get()): Chapter | null {
    const subject = subjectNow(db);
    const id = viewStore.get().current.chapterId;
    return subject && id ? subject.chapters[id] ?? null : null;
  }

  /** 当前正在看的那份图：subMapId 指到子图就看图，否则看章主图 */
  function subMapNow(db: DB = dbStore.get()): SubMap | null {
    const chapter = chapterNow(db);
    const id = viewStore.get().current.subMapId;
    return chapter && id ? chapter.subMaps[id] ?? null : null;
  }

  function mapNow(db: DB = dbStore.get()): MapDoc | null {
    const chapter = chapterNow(db);
    if (!chapter) return null;
    const subId = viewStore.get().current.subMapId;
    return (subId ? chapter.subMaps[subId] : null) ?? chapter.map;
  }

  /** 当前科目的卡库（每科恰好一本；没记过 = null） */
  function currentNote(db: DB = dbStore.get()): Note | null {
    const subject = subjectNow(db);
    return subject ? notebookOf(subject) : null;
  }

  /**
   * 卡所属那一科的卡库。卡片改动有 220ms 防抖，落笔时用户可能已经换科，
   * 所以由 NoteView 把「敲下这一下时显示的是哪一科」一起带过来，按 id 定位；
   * 这里绝不能用 subjectNow()——那等于赌「这 220ms 里没人动过选择」。
   */
  function subjectOf(sid: string, db: DB = dbStore.get()): Subject | null {
    return db.subjects[sid] ?? null;
  }

  function noteOf(sid: string, db: DB = dbStore.get()): Note | null {
    const subject = db.subjects[sid];
    return subject ? notebookOf(subject) : null;
  }

  function ensureSelection(): void {
    const db = dbStore.get();
    const v = viewStore.get();

    let sid: string | null = v.current.subjectId;
    if (!sid || !db.subjects[sid]) sid = db.subjectOrder[0] ?? null;

    const subject = sid ? db.subjects[sid] ?? null : null;
    let cid: string | null = null;

    if (subject) {
      cid =
        v.current.chapterId && subject.chapters[v.current.chapterId]
          ? v.current.chapterId
          : subject.order[0] ?? null;
    }

    const chapter = subject && cid ? subject.chapters[cid] ?? null : null;
    // 子图可能被删掉、也可能停在另一章的子图上，两种都要退回章主图
    const fid =
      v.current.subMapId && chapter?.subMaps[v.current.subMapId] ? v.current.subMapId : null;
    const doc = fid && chapter ? chapter.subMaps[fid] : chapter?.map;
    const sel = v.selectedNodeId;
    const selOk = sel && doc?.nodes.some((n) => n.id === sel) ? sel : null;

    if (
      sid !== v.current.subjectId ||
      cid !== v.current.chapterId ||
      fid !== v.current.subMapId ||
      selOk !== v.selectedNodeId
    ) {
      viewStore.update((draft) => {
        // 浅拷贝模式下嵌套对象必须整个换新，不能原地改（见 createStore 的 CloneMode）
        draft.current = { subjectId: sid, chapterId: cid, subMapId: fid };
        draft.selectedNodeId = selOk;
      });
    }
  }

  ensureSelection();

  // ── DOM 骨架 ──
  document.body.innerHTML = "";

  const topbar = document.createElement("header");
  topbar.className = "mm-topbar";

  const railToggle = document.createElement("button");
  railToggle.type = "button";
  railToggle.className = "mm-icon-btn mm-rail-toggle";
  railToggle.title = "显示 / 隐藏学科导轨";
  railToggle.setAttribute("aria-label", "显示或隐藏学科导轨");
  railToggle.setAttribute("aria-pressed", "true");

  const brand = document.createElement("div");
  brand.className = "mm-brand";

  const seal = document.createElement("span");
  seal.className = "mm-seal";
  seal.textContent = "图";
  seal.setAttribute("aria-hidden", "true");

  const title = document.createElement("h1");
  title.className = "mm-title";
  title.textContent = "思维导图";
  const subTitle = document.createElement("small");
  subTitle.textContent = "2.0";
  title.append(subTitle);
  brand.append(seal, title);

  const tabs = document.createElement("nav");
  tabs.className = "mm-module-tabs";
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "模块");

  const mapTab = document.createElement("button");
  mapTab.type = "button";
  mapTab.className = "mm-tab active";
  mapTab.textContent = "导图";
  mapTab.setAttribute("role", "tab");
  mapTab.setAttribute("aria-selected", "true");

  const noteTab = document.createElement("button");
  noteTab.type = "button";
  noteTab.className = "mm-tab";
  noteTab.textContent = "文字笔记";
  noteTab.setAttribute("role", "tab");
  noteTab.setAttribute("aria-selected", "false");

  tabs.append(mapTab, noteTab);

  // 当前路径：只在导轨收起时出现，导轨开着就由导轨自己表态
  const crumb = document.createElement("div");
  crumb.className = "mm-crumb";
  const crumbPath = document.createElement("span");
  const crumbLeaf = document.createElement("strong");
  crumb.append(crumbPath, crumbLeaf);

  // 故障徽标：平时不出现，只有存不住 / 没得存 / 界面抛错时才常驻
  const saveState = document.createElement("span");
  saveState.className = "mm-save-state";
  saveState.hidden = true;

  /**
   * 顶栏那颗徽标：平时不出现，只有「用户该知道但没人管」的故障才常驻
   *
   * 配额满之后要一直留着证据，而不是开头弹一次就安静下来——
   * 否则用户会带着几十分钟的改动关页面，还以为都存住了。
   * 「未落盘」那半截不显示：防抖只有 400ms，跟着每次敲字闪一下只会让顶栏发抖，
   * 真正要盯的是写失败。
   *
   * 三档按紧急程度排：
   *  - 存不进去 —— 写了但写失败（改动还在内存里）
   *  - 没在存 —— 这个窗口根本不让用本地存储，写一定「成功」，所以永远等不到写失败
   *  - 出错了 —— 抛到顶层没人接的异常。界面有一半没画对，而安卓 WebView 里没有控制台，
   *    静默失败在用户眼里就是「点了没反应」，他会一遍一遍按下去
   */
  function paintSaveState(): void {
    const label = saveFailed ? "存不进去" : !durable ? "没在存" : lastError ? "出错了" : "";
    saveState.hidden = label === "";
    saveState.textContent = label;
    saveState.title = saveFailed
      ? "改动没能写进本机存储：先导出备份或清理空间，别关页面（系统会自己隔几秒再试一次）· 点此看详情"
      : !durable
        ? "这个窗口不让用本地存储，改动只留在内存里，关掉页面就没了 · 点此看详情"
        : "界面上有一步没做成：数据已经写进本机存储，但这一屏可能没画对 · 点此看详情";
  }

  /**
   * 把没人接住的异常落到徽标上
   *
   * 只负责「让人看见」：不改状态、不重试。同一趟动作里几个订阅者一起崩也只留最新一条
   * ——要给用户的是「现在这个界面不可信」这个信号，不是一份异常清单。
   */
  function reportFailure(where: string, e: unknown): void {
    console.error(`[${where}]`, e);
    lastError = where;
    lastErrorDetail = e instanceof Error ? e.message : String(e);
    paintSaveState();
  }

  saveState.addEventListener("click", () => {
    void alertDialog(
      saveFailed
        ? "改动没能写进本机存储（空间可能满了）。先别关页面，导出一份备份或清理空间。\n系统会自己隔几秒再试一次。"
        : !durable
          ? "这个窗口不让用本地存储，本次改动关掉页面就没了。\n请换普通窗口打开，或清理浏览器的存储空间。"
          : `${lastError}：${lastErrorDetail}\n\n界面可能有一半没画对。数据已经写进本机存储，刷新页面就能恢复。`,
      saveFailed ? "保存失败" : !durable ? "改动无法保存" : "出错了",
    );
  });

  const spacer = document.createElement("div");
  spacer.className = "mm-spacer";

  const reviewBtn = document.createElement("button");
  reviewBtn.type = "button";
  reviewBtn.className = "mm-btn primary mm-review-btn";
  reviewBtn.title = "遮住文字，按结构回忆";
  reviewBtn.setAttribute("aria-pressed", "false");
  const reviewLabel = document.createElement("span");
  reviewLabel.className = "mm-btn-label";
  reviewLabel.textContent = "复习模式";
  reviewBtn.append(icon("eye"), reviewLabel);

  const tools = document.createElement("div");
  tools.className = "mm-tools";

  const historyGroup = document.createElement("div");
  historyGroup.className = "mm-tool-group";

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "mm-icon-btn";
  undoBtn.title = "撤销（Ctrl+Z）";
  undoBtn.setAttribute("aria-label", "撤销");
  undoBtn.append(icon("undo"));
  undoBtn.disabled = true;

  const redoBtn = document.createElement("button");
  redoBtn.type = "button";
  redoBtn.className = "mm-icon-btn";
  redoBtn.title = "重做（Ctrl+Y）";
  redoBtn.setAttribute("aria-label", "重做");
  redoBtn.append(icon("redo"));
  redoBtn.disabled = true;

  historyGroup.append(undoBtn, redoBtn);

  const sep1 = document.createElement("div");
  sep1.className = "mm-header-sep";

  const tidyBtn = document.createElement("button");
  tidyBtn.type = "button";
  tidyBtn.className = "mm-btn";
  tidyBtn.title = "按层级重新排布整张图";
  const tidyLabel = document.createElement("span");
  tidyLabel.className = "mm-btn-label";
  tidyLabel.textContent = "整理排版";
  tidyBtn.append(icon("layout"), tidyLabel);

  const shapeBtn = document.createElement("button");
  shapeBtn.type = "button";
  shapeBtn.className = "mm-btn";
  const shapeLabel = document.createElement("span");
  shapeLabel.className = "mm-btn-label";
  shapeBtn.append(icon("shape"), shapeLabel);

  const sep2 = document.createElement("div");
  sep2.className = "mm-header-sep";

  const zoomGroup = document.createElement("div");
  zoomGroup.className = "mm-zoom-group";

  const zoomOutBtn = document.createElement("button");
  zoomOutBtn.type = "button";
  zoomOutBtn.className = "mm-icon-btn";
  zoomOutBtn.title = "缩小";
  zoomOutBtn.setAttribute("aria-label", "缩小");
  zoomOutBtn.append(icon("minus"));

  const zoomLabel = document.createElement("span");
  zoomLabel.className = "mm-zoom-label";
  zoomLabel.textContent = "100%";

  const zoomInBtn = document.createElement("button");
  zoomInBtn.type = "button";
  zoomInBtn.className = "mm-icon-btn";
  zoomInBtn.title = "放大";
  zoomInBtn.setAttribute("aria-label", "放大");
  zoomInBtn.append(icon("plus"));

  zoomGroup.append(zoomOutBtn, zoomLabel, zoomInBtn);

  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "mm-btn";
  fitBtn.title = "适应窗口";
  const fitLabel = document.createElement("span");
  fitLabel.className = "mm-btn-label";
  fitLabel.textContent = "适应窗口";
  fitBtn.append(icon("fit"), fitLabel);

  // 导图专属工具单独成组：笔记面板只留撤销 / 重做可见
  const mapTools = document.createElement("div");
  mapTools.className = "mm-map-tools";
  mapTools.append(sep1, tidyBtn, shapeBtn, sep2, zoomGroup, fitBtn);

  // 外观对两个模块都生效，所以放在 mapTools 外面，切到笔记页也留着
  const appearance = document.createElement("div");
  appearance.className = "mm-tool-group";

  const themeBtn = document.createElement("button");
  themeBtn.type = "button";
  themeBtn.className = "mm-icon-btn";
  themeBtn.setAttribute("aria-label", "切换深浅色");

  const fontField = document.createElement("label");
  fontField.className = "mm-field";
  const fontFieldLabel = document.createElement("span");
  fontFieldLabel.className = "mm-field-label";
  fontFieldLabel.textContent = "字号";
  const fontSelect = document.createElement("select");
  fontSelect.className = "mm-select mm-select-font";
  fontSelect.setAttribute("aria-label", "界面字号");
  fontSelect.append(new Option("小", "sm"), new Option("标准", "md"), new Option("大", "lg"));
  fontField.append(fontFieldLabel, fontSelect);
  appearance.append(themeBtn, fontField);

  tools.append(mapTools, historyGroup, appearance);
  topbar.append(railToggle, brand, tabs, crumb, saveState, spacer, reviewBtn, tools);

  const main = document.createElement("div");
  main.className = "mm-main";

  // 左侧导轨：学科 → 章 → 子图，三层用缩进和竖线表层级，不铺底色
  const rail = document.createElement("nav");
  rail.className = "mm-rail";
  rail.setAttribute("aria-label", "学科 / 章 / 子图");

  const railHead = document.createElement("div");
  railHead.className = "mm-rail-head";
  const railLabel = document.createElement("span");
  railLabel.className = "mm-rail-label";
  railLabel.textContent = "学科";
  const newSubjectBtn = document.createElement("button");
  newSubjectBtn.type = "button";
  newSubjectBtn.className = "mm-icon-btn";
  newSubjectBtn.title = "新建学科";
  newSubjectBtn.setAttribute("aria-label", "新建学科");
  newSubjectBtn.append(icon("plus"));
  const manageBtn = document.createElement("button");
  manageBtn.type = "button";
  manageBtn.className = "mm-icon-btn";
  manageBtn.title = "学科 / 章管理";
  manageBtn.setAttribute("aria-label", "学科 / 章管理");
  manageBtn.append(icon("more"));
  railHead.append(railLabel, newSubjectBtn, manageBtn);

  const railScroll = document.createElement("div");
  railScroll.className = "mm-rail-scroll";

  const railFoot = document.createElement("div");
  railFoot.className = "mm-rail-foot";

  rail.append(railHead, railScroll, railFoot);

  const mapPane = document.createElement("div");
  mapPane.className = "mm-map-pane";

  const maskToolbar = document.createElement("div");
  maskToolbar.className = "mm-mask-toolbar";
  maskToolbar.style.display = "none";

  const maskAllBtn = document.createElement("button");
  maskAllBtn.className = "mm-btn";
  maskAllBtn.textContent = "全部遮住";
  maskAllBtn.addEventListener("click", () => {
    hideAll(mask);
    syncFromView();
  });

  const revealAllBtn = document.createElement("button");
  revealAllBtn.className = "mm-btn";
  revealAllBtn.textContent = "全部揭示";
  revealAllBtn.addEventListener("click", () => {
    const map = mapNow();
    if (map) revealAll(mask, map);
    syncFromView();
  });

  const maskInfo = document.createElement("span");
  maskInfo.className = "mm-mask-info";

  const maskHint = document.createElement("span");
  maskHint.className = "mm-mask-hint";
  maskHint.textContent = "单击揭示 · 长按揭示整支";

  maskToolbar.append(maskAllBtn, revealAllBtn, maskInfo, maskHint);

  const emptyHint = document.createElement("div");
  emptyHint.className = "mm-map-empty-hint";
  const emptyMark = document.createElement("span");
  emptyMark.className = "mm-empty-mark";
  emptyMark.append(icon("plus"));
  const emptyText = document.createElement("div");
  emptyText.className = "mm-empty-text";
  const emptyTitle = document.createElement("strong");
  emptyTitle.textContent = "双击空白处";
  const emptySub = document.createElement("span");
  emptySub.textContent = "写下第一个知识点";
  emptyText.append(emptyTitle, emptySub);
  emptyHint.append(emptyMark, emptyText);

  mapPane.append(maskToolbar, emptyHint);
  main.append(rail, mapPane);

  // ── 手机端：底部操作条 + 导轨抽屉遮罩 ──
  // 操作条是 body 的 flex 子项，不浮在画布上，键盘弹出时也不会挡住内容。
  const mobileBar = document.createElement("nav");
  mobileBar.className = "mm-mobile-bar";
  mobileBar.setAttribute("aria-label", "移动端操作");

  function mobileBtn(name: IconName, label: string, extra = ""): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = extra ? `mm-mobile-btn ${extra}` : "mm-mobile-btn";
    btn.setAttribute("aria-label", label);
    const text = document.createElement("span");
    text.className = "mm-mobile-label";
    text.textContent = label;
    btn.append(icon(name), text);
    return btn;
  }

  const mobileRailBtn = mobileBtn("rail", "目录");
  const mobileUndoBtn = mobileBtn("undo", "撤销");
  const mobileRedoBtn = mobileBtn("redo", "重做");
  const mobileAddBtn = mobileBtn("plus", "添加", "primary mm-mobile-fab");
  const mobileAddLabel = mobileAddBtn.querySelector<HTMLElement>(".mm-mobile-label")!;
  const mobileMoreBtn = mobileBtn("more", "更多");
  mobileUndoBtn.disabled = true;
  mobileRedoBtn.disabled = true;
  mobileBar.append(mobileRailBtn, mobileUndoBtn, mobileAddBtn, mobileRedoBtn, mobileMoreBtn);

  // 手机上图总是比屏幕大：看全局、回到正在看的那张卡，得有个常驻出口，
  // 不能藏进菜单里（藏进去就等于没有）。
  function phoneNavBtn(name: IconName, label: string, on: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mm-phone-nav-btn";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(icon(name));
    b.addEventListener("click", on);
    return b;
  }

  const phoneNav = document.createElement("div");
  phoneNav.className = "mm-phone-nav";
  phoneNav.append(
    phoneNavBtn("center", "回到中心", () => {
      const id = viewStore.get().selectedNodeId;
      if (id) canvas.centerOnNode(id);
      else canvas.fit();
    }),
    phoneNavBtn("fit", "全览", () => canvas.overview()),
  );
  mapPane.append(phoneNav);

  // 进子图后的常驻出口：回章主图不再需要翻目录。
  // 桌面上导轨可能收着、手机上是抽屉，都得先翻出来再点「章主图」，把一次返回拆成三步。
  const mapUpBtn = document.createElement("button");
  mapUpBtn.type = "button";
  mapUpBtn.className = "mm-map-up";
  mapUpBtn.title = "返回章主图（Esc）";
  mapUpBtn.setAttribute("aria-label", "返回章主图");
  const mapUpLabel = document.createElement("span");
  mapUpLabel.textContent = "章主图";
  mapUpBtn.append(icon("back"), mapUpLabel);
  mapUpBtn.style.display = "none";
  mapUpBtn.addEventListener("click", () => openSubMap(null));
  mapPane.append(mapUpBtn);

  const railScrim = document.createElement("div");
  railScrim.className = "mm-rail-scrim";
  railScrim.setAttribute("aria-hidden", "true");

  document.body.append(topbar, main, railScrim, mobileBar);

  // 骨架已经搭好，启动阶段攒下的提示现在才弹，按顺序一条一条来
  void (async () => {
    for (const item of startupAlerts) await alertDialog(item.message, item.title);
  })();

  // ── 画布 ──
  let pendingCenterNodeId: string | null = null;

  const canvas = new CanvasView({
    root: mapPane,
    callbacks: {
      onCreateNode: (x, y) => {
        if (!mapNow()) {
          void alertDialog("先建一个学科和一章，导图才有地方落。", "还没有章");
          return;
        }
        canvas.startNewNode(x, y);
      },
      onSelectNode: (id) => {
        viewStore.update((v) => {
          v.selectedNodeId = id;
        });
        // 只脏 view：选中框属于视图态，内容库一个字节都没变，不该跟着整库重写。
        // 选中态本来就不必落盘也能自洽（重开时 ensureSelection() 会兜底选一个）。
        saver.schedule("view");
      },
      onEditNode: (id) => {
        canvas.startEditNode(id);
      },
      onNodeMoved: (id, x, y) => {
        mutateDB((db) => {
          const n = mapNow(db)?.nodes.find((item) => item.id === id);
          if (n && (n.x !== x || n.y !== y)) {
            n.x = x;
            n.y = y;
          }
        });
      },
      onToggleFold: (id) => {
        toggleFold(id);
      },
      onZoomChange: (z) => {
        zoomLabel.textContent = `${Math.round(z * 100)}%`;
      },
      onNodeContextMenu: (id, clientX, clientY) => openNodeMenu(id, clientX, clientY),
      onOpenNodeCards: (id, anchor) => openNodeCards(id, anchor),
      onOpenNodeSubmap: (_id, childId) => {
        if (chapterNow()?.subMaps[childId]) openSubMap(childId);
      },
      onCreateLinks: (from, targets) => createRelationLinks(from, targets),
      onCreateChildAt: (parentId, x, y) => {
        if (!mapNow()) return;
        canvas.startNewNode(x, y, parentId);
      },
      onAttachChild: (parentId, childId) => attachChild(parentId, childId),
      onLinkContextMenu: (from, to, clientX, clientY) =>
        openLinkMenu(from, to, clientX, clientY),
      onRevealNode: (id) => {
        revealNode(mask, id);
        syncFromView();
      },
      onRevealBranch: (id) => {
        const map = mapNow();
        if (map) revealBranch(mask, map, id);
        syncFromView();
      },
      onInlineEditCommit: (edit) => commitInlineEdit(edit),
    },
  });

  if (viewStore.get().mode === "review") activateMask(mask);

  // ── 卡库模块 ──
  const noteView = new NoteView({
    root: main,
    callbacks: {
      onSelectSubject: (sid) => {
        const subject = dbStore.get().subjects[sid];
        if (!subject) return;
        noteView.flush();
        // 只切科目不换页：造卡台始终是笔记首页
        viewStore.update((v) => {
          v.current = { subjectId: sid, chapterId: subject.order[0] ?? null, subMapId: null };
          v.selectedNodeId = null;
        });
        saver.schedule();
      },
      onCreateSubject: () => void createSubjectFlow(),
      onRenameSubject: (sid) => void renameSubjectFlow(sid),
      onSubjectMenu: (sid, anchor) => {
        const subject = dbStore.get().subjects[sid];
        if (!subject) return;
        const rect = anchor.getBoundingClientRect();
        openMenu(rect.left, rect.bottom + 6, [
          { label: "重命名科目…", onClick: () => void renameSubjectFlow(sid) },
          { label: "删除科目", danger: true, onClick: () => void deleteSubject(sid) },
        ]);
      },
      onBackToHome: () => {
        noteView.flush();
        viewStore.update((v) => {
          v.notesView = "home";
        });
        saver.schedule();
      },
      onOpenCards: () => {
        noteView.flush();
        viewStore.update((v) => {
          v.notesView = "book";
        });
        saver.schedule();
      },
      onSaveCard: (question, answer, type, subjectId) => {
        mutateDB((db) => {
          // 用造卡台发起那一刻的科，不用 subjectNow()：飞卡动画里用户可能已经切了科
          const subject = db.subjects[subjectId];
          if (!subject) return;
          const book = ensureNotebook(subject);
          book.cards.push(createCard(question, answer, type));
          book.updatedAt = Date.now();
        }, false);
      },
      onQuickAdd: (text, chapterId) => {
        mutateDB((db) => {
          const subject = subjectNow(db);
          if (!subject) return;
          const book = ensureNotebook(subject);
          // 章节视图里补的卡直接归这一章；「全部」里仍是未分章
          const card = cardFromText(text);
          book.cards.push(card);
          if (chapterId) assignToChapter(book, [card.id], chapterId);
          book.updatedAt = Date.now();
        }, false);
      },
      onAddCard: (type, chapterId) => {
        mutateDB((db) => {
          const subject = subjectNow(db);
          if (!subject) return;
          const book = ensureNotebook(subject);
          const card = addCard(book, "", "", type);
          if (chapterId) assignToChapter(book, [card.id], chapterId);
        }, false);
      },
      onRemoveCard: (cardId, subjectId) => {
        cardPeek.close();
        mutateDB((db) => {
          const subject = subjectOf(subjectId, db);
          if (!subject) return;
          const note = notebookOf(subject);
          if (note) removeCard(note, cardId);
          // 卡没了，本科所有节点上的引用一起摘掉，不留悬空 id
          dropCardRefs(subject, cardId);
        }, false);
      },
      onUpdateCard: (cardId, patch, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (!note) return;
          if (patch.question !== undefined) updateCardQuestion(note, cardId, patch.question);
          if (patch.answer !== undefined) updateCardAnswer(note, cardId, patch.answer);
        }, false);
      },
      onSetCardType: (cardId, type, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) setCardType(note, cardId, type);
        }, false);
      },
      onToggleStar: (cardId, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) toggleCardStar(note, cardId);
        }, false);
      },
      onMoveCard: (cardId, direction, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) moveCard(note, cardId, direction);
        }, false);
      },
      onReorderCard: (cardId, toIndex, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) moveCardTo(note, cardId, toIndex);
        }, false);
      },
      onCreateChapter: (name, cardIds, subjectId) => {
        let id = "";
        mutateDB((db) => {
          const subject = subjectOf(subjectId, db);
          const note = subject ? notebookOf(subject) : null;
          if (!note) return;
          id = createChapter(note, name, cardIds).id;
        }, false);
        return id;
      },
      onRenameChapter: (chapterId, name, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) renameChapter(note, chapterId, name);
        }, false);
      },
      onDeleteChapter: (chapterId, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) deleteNoteChapter(note, chapterId);
        }, false);
      },
      onAssignChapter: (cardIds, chapterId, subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) assignToChapter(note, cardIds, chapterId);
        }, false);
      },
      onImport: (chapterId) => importIntoNote(chapterId),
    },
  });

  // ── 浮层 ──
  const contextMenu = new ContextMenu();
  const pasteImport = new PasteImport();
  const cardPeek = new CardPeek();

  // ─────────────────────────── 数据写入 ───────────────────────────

  /**
   * 一步历史 = 整库快照 + 那一刻的折叠态。
   * 折叠/展开会把整支子树让位、坐标跟着变（写进库、record=false），而折叠字典存在视图态：
   * 只回滚几何的话，撤销回来的是「折叠前的坐标 + 折叠后的状态」，卡片大面积重叠、连线穿卡。
   */
  interface HistoryStep {
    db: DB;
    collapsed: Record<string, boolean>;
  }

  /**
   * 快照直接借「更新前的那个 state 对象」，不再自己 structuredClone 一遍。
   *
   * store.update 是「深克隆出草稿 → 改草稿 → 整个换掉引用」，旧 state 从这一刻起只有
   * 这里还指着；全项目对数据的写都在 recipe 里（改的是克隆出来的草稿），界面层只读不写，
   * 所以旧 state 天然就是一份不会动的快照 —— 少一整份整库深拷贝。
   * ★ 谁要是绕开 mutateDB / viewStore.update 原地改库里的对象，历史会跟着一起坏。
   */
  function stepNow(): HistoryStep {
    return { db: dbStore.get(), collapsed: viewStore.get().collapsed };
  }

  function trimUndo(): void {
    // 一步是一份整库对象图，预算按堆内存折算（见 core/store/undo.ts）；至少留一步
    trimUndoStack(undoStack, dbBytes);
  }

  /** 导入 / 整库替换后立即重新量一次，让撤销预算按新库收紧，不等 400ms 存盘 */
  function refreshDbBytes(): void {
    dbBytes = JSON.stringify(dbStore.get()).length;
    trimUndo();
  }

  function pushHistory(step: HistoryStep): void {
    undoStack.push(step);
    trimUndo();
    redoStack.length = 0;
  }

  function mutateDB(recipe: (db: DB) => void, record = true): void {
    // 先记账再改：渲染要按栈里有没有东西来决定撤销键的可用态
    if (record) pushHistory(stepNow());
    dbStore.update(recipe);
    saver.schedule();
  }

  function restoreDB(step: HistoryStep): void {
    batchRender(() => {
      dbStore.update((db) => {
        db.schemaVersion = step.db.schemaVersion;
        db.subjects = step.db.subjects;
        db.subjectOrder = step.db.subjectOrder;
      });
      viewStore.update((v) => {
        v.collapsed = { ...step.collapsed };
      });
      ensureSelection();
      saver.schedule();
    });
  }

  function undo(): void {
    // 笔记面板里压着 220ms 没回写的字要先落进库：不然快照一盖回来，那一下编辑就凭空没了
    noteView.flush();
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push(stepNow());
    restoreDB(prev);
  }

  function redo(): void {
    noteView.flush();
    const next = redoStack.pop();
    if (!next) return;
    // 走 pushHistory 之外的路：重做要把现状记回撤销栈，但不能清掉 redoStack 自己
    undoStack.push(stepNow());
    trimUndo();
    restoreDB(next);
  }

  // ─────────────────────────── 导图操作 ───────────────────────────

  function selectNode(id: string | null): void {
    viewStore.update((v) => {
      v.selectedNodeId = id;
    });
    // 同上：换选中框只写视图键。手机端点卡片是最高频动作，别让它整库序列化 + 同步写盘。
    saver.schedule("view");
  }

  function beginChildEditor(parentId: string): void {
    const map = mapNow();
    if (!map || !map.nodes.some((n) => n.id === parentId)) return;
    const pos = suggestChildPosition(map, parentId, {
      sizes: canvas.cardSizes(),
      mode: viewStore.get().layoutMode,
    });
    canvas.startNewNode(pos.x, pos.y, parentId);
  }

  function beginSiblingEditor(siblingId: string): void {
    const map = mapNow();
    if (!map || !map.nodes.some((n) => n.id === siblingId)) return;
    const parentId = buildAdjacency(map).parents.get(siblingId)?.[0] ?? null;
    const pos = suggestSiblingPosition(map, siblingId, {
      sizes: canvas.cardSizes(),
      mode: viewStore.get().layoutMode,
    });
    canvas.startNewNode(pos.x, pos.y, parentId);
  }

  /** 内联编辑提交：新节点只在这里写库，一次创建 = 一步撤销 */
  function commitInlineEdit(edit: InlineEditCommit): InlineEditNext | null {
    if (!mapNow()) return null;
    if (edit.nodeId == null && !edit.text.trim()) return null;

    let nodeId = edit.nodeId;

    if (nodeId == null) {
      const id = makeNodeId();
      nodeId = id;
      mutateDB((db) => {
        const m = mapNow(db);
        if (!m) return;
        m.nodes.push({
          id,
          text: edit.text,
          x: Math.round(edit.x),
          y: Math.round(edit.y),
        });
        if (edit.parentId && m.nodes.some((n) => n.id === edit.parentId)) {
          m.links.push({ from: edit.parentId, to: id });
        }
      });
      selectNode(id);
    } else {
      const current = mapNow()?.nodes.find((n) => n.id === nodeId);
      if (!current) return null;
      if (current.text !== edit.text) {
        mutateDB((db) => {
          const n = mapNow(db)?.nodes.find((item) => item.id === nodeId);
          if (n) n.text = edit.text;
        });
      }
    }

    if (!nodeId) return null;

    if (edit.action === "outdent") {
      outdentNode(nodeId);
      selectNode(nodeId);
      return null;
    }
    if (edit.action === "done") return null;

    const map = mapNow();
    if (!map) return null;

    if (edit.action === "child") {
      const pos = suggestChildPosition(map, nodeId, {
        sizes: canvas.cardSizes(),
        mode: viewStore.get().layoutMode,
      });
      return { x: pos.x, y: pos.y, parentId: nodeId };
    }

    const parentId = buildAdjacency(map).parents.get(nodeId)?.[0] ?? null;
    const pos = suggestSiblingPosition(map, nodeId, {
      sizes: canvas.cardSizes(),
      mode: viewStore.get().layoutMode,
    });
    return { x: pos.x, y: pos.y, parentId };
  }

  /** Shift+Tab：把节点提到父节点的同一级（防环） */
  function outdentNode(id: string): void {
    const map = mapNow();
    if (!map) return;

    const adj = buildAdjacency(map);
    const parentId = adj.parents.get(id)?.[0];
    if (!parentId) return;

    const grandId = adj.parents.get(parentId)?.[0] ?? null;
    if (grandId && (grandId === id || descendantSet(map, id).has(grandId))) return;

    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      m.links = m.links.filter((l) => !(l.from === parentId && l.to === id));
      if (grandId) m.links.push({ from: grandId, to: id });

      const pos = suggestSiblingPosition(m, parentId, {
        sizes: canvas.cardSizes(),
        mode: viewStore.get().layoutMode,
      });
      const n = m.nodes.find((item) => item.id === id);
      if (n) {
        n.x = Math.round(pos.x);
        n.y = Math.round(pos.y);
      }
    });
  }

  async function editSideNote(id: string): Promise<void> {
    const node = mapNow()?.nodes.find((n) => n.id === id);
    if (!node) return;

    const text = await askText({
      title: "答案 / 补充文字",
      value: node.side ?? "",
      placeholder: "折叠在卡片里的内容：答案、解释、出处、易错点…",
      multiline: true,
      hint: "回车换行 · Ctrl/⌘+回车保存；留空并保存 = 删除答案区",
      okText: "保存",
    });
    if (text == null) return;

    mutateDB((db) => {
      const n = mapNow(db)?.nodes.find((item) => item.id === id);
      if (!n) return;
      if (text.trim()) n.side = text;
      else delete n.side;
    });
  }

  /** 删完节点 / 章 / 子图后，清掉折叠字典里指向已删节点的死键 */
  function pruneCollapsed(): void {
    if (Object.keys(viewStore.get().collapsed).length === 0) return;
    const db = dbStore.get();
    viewStore.update((v) => {
      // pruneViewCollapsed 是原地删键，而 viewStore 走浅拷贝：必须先换一份自己的副本，
      // 否则删的是上一份 state 的那本字典（撤销回去时折叠状态会莫名其妙少一片）。
      pruneViewCollapsed(db, (v.collapsed = { ...v.collapsed }));
    });
  }

  async function deleteNode(id: string): Promise<void> {
    const node = mapNow()?.nodes.find((n) => n.id === id);
    if (!node) return;
    const ok = await confirmDialog({
      title: "删除节点",
      message: `删除节点「${node.text || "（空）"}」及其连线？`,
      okText: "删除",
      danger: true,
    });
    if (!ok) return;

    const selected = viewStore.get().selectedNodeId;
    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      m.nodes = m.nodes.filter((n) => n.id !== id);
      m.links = m.links.filter((l) => l.from !== id && l.to !== id);
    });
    if (selected === id) selectNode(null);
    pruneCollapsed();
  }

  function toggleCenter(id: string): void {
    const node = mapNow()?.nodes.find((n) => n.id === id);
    if (!node) return;

    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      const target = m.nodes.find((n) => n.id === id);
      if (!target) return;
      const wasCenter = Boolean(target.raw);
      for (const n of m.nodes) delete n.raw;
      if (!wasCenter) target.raw = 1;
    });
  }

  function toggleBold(id: string): void {
    mutateDB((db) => {
      const target = mapNow(db)?.nodes.find((n) => n.id === id);
      if (!target) return;
      if (target.bold) delete target.bold;
      else target.bold = 1;
    });
  }

  function toggleFold(id: string): void {
    const map = mapNow();
    const collapsedBefore = map ? { ...viewStore.get().collapsed } : {};
    const expanding = Boolean(map && collapsedBefore[id]);
    // 只有展开要算「这一趟露出哪些卡」；收起一张不牵动别的位置，什么都不用准备
    const hiddenBefore =
      map && expanding
        ? hiddenByCollapse(withCollapsedView(map, collapsedBefore))
        : new Set<string>();
    // 折叠字典和这一支让出来的坐标是同一次动作：分两趟渲会先闪一帧卡叠卡
    batchRender(() => {
      viewStore.update((v) => {
        // 只留「真的折着」的键：写回 false 会让视图存档里堆满指向已删节点的死键。
        // ★ 必须整个换新对象：viewStore 是浅拷贝模式，原位 delete 会连上一份 state
        //   （撤销栈里的 collapsed 快照可能就指着它）一起改掉。
        const next = { ...v.collapsed };
        if (next[id]) delete next[id];
        else next[id] = true;
        v.collapsed = next;
      });
      saver.schedule();
      if (map && expanding) {
        const hiddenAfter = hiddenByCollapse(withCollapsedView(map, viewStore.get().collapsed));
        const revealed = [...hiddenBefore].filter((hid) => !hiddenAfter.has(hid));
        // 只有展开才自动排序：收起就是把这一支藏起来，别的卡留在原地
        if (viewStore.get().layoutMode === "down") reflowAfterFold(map, revealed);
        else tidyAfterExpand(id, revealed);
      }
    });
  }

  /**
   * 展开后只安顿刚露出来的这一支，其余一张不动（旧版 expandAutoLayout 的口径）
   *
   * 展开那张卡自己不跳：露出来的一支按「父卡右侧贴一列、父卡在块里垂直居中」
   * 排好，压到看得见的卡就上下就近挪、整列满了换一列（placeRevealedBranch）。
   * 这批卡的位置历来是机器算的（藏着的时候用户碰不到），x 的旧账在这里顺手清掉；
   * 别的卡横竖都不写，一次展开不该推平手工摆的位置。
   * 整理是展开的副作用，不进撤销栈。
   */
  function tidyAfterExpand(expandId: string, revealed: string[]): void {
    const map = mapNow();
    if (!map || revealed.length === 0) return;
    const stillHidden = hiddenByCollapse(withCollapsedView(map, viewStore.get().collapsed));
    const positions = placeRevealedBranch(
      map,
      expandId,
      new Set(revealed),
      stillHidden,
      // 这批卡此刻还没进 DOM，直接 cardSizes() 会退回按文字估的块头，缝就忽大忽小
      canvas.measureNodes(map, revealed),
      viewStore.get().layoutMode,
    );
    writePositions(positions, true, false);
  }

  /**
   * 纵向那一档：展开时整张图重排一遍
   *
   * 这一档每张卡的 x 就是「第几层 × 缩进」，没有手工摆的横向位置要护着；
   * 局部补位那套（只把露出来的一支往下挪）是为横排设计的，
   * 换成大纲会留下大段虚位。整张重排在这里不会推平任何东西，因为位置本来就是算出来的。
   */
  function reflowAfterFold(map: MapDoc, revealed: string[]): void {
    writePositions(
      tidyLayout(map, {
        mode: "down",
        collapsed: viewStore.get().collapsed,
        sizes: canvas.measureNodes(map, revealed),
      }),
      true,
      false,
    );
  }

  /**
   * 菜单唯一的开口。
   *
   * 手机上不管锚点在哪，一律换成底部弹层：长按点弹在指尖的小方块，一半会掉出屏幕下沿，
   * 而且单手根本按不到；底部整宽那一条才是拇指的落点。
   */
  function openMenu(x: number, y: number, items: MenuItem[]): void {
    if (phoneQuery.matches) contextMenu.open(0, 0, items, { sheet: true });
    else contextMenu.open(x, y, items);
  }

  function openNodeMenu(nodeId: string, clientX: number, clientY: number): void {
    const map = mapNow();
    const node = map?.nodes.find((n) => n.id === nodeId);
    if (!map || !node) return;

    const collapsible = (buildAdjacency(map).children.get(nodeId)?.length ?? 0) > 0;
    const collapsed = isFoldedIn(node, viewStore.get().collapsed);

    const items: MenuItem[] = [
      { label: "编辑文字", onClick: () => canvas.startEditNode(nodeId) },
      { label: node.bold ? "取消加粗" : "加粗", onClick: () => toggleBold(nodeId) },
      { label: "新建子节点", onClick: () => beginChildEditor(nodeId) },
      { label: "新建同级", onClick: () => beginSiblingEditor(nodeId) },
      {
        label: node.side ? "编辑答案 / 补充…" : "添加答案 / 补充…",
        divider: true,
        onClick: () => void editSideNote(nodeId),
      },
    ];

    if (node.side?.trim()) {
      items.push({
        label: canvas.isDetailOpen(nodeId) ? "收起答案" : "展开答案",
        onClick: () => canvas.toggleDetail(nodeId),
      });
    }

    items.push({
      label: node.cards?.length ? `笔记卡（${node.cards.length} 张）…` : "关联笔记卡…",
      onClick: () => void editNodeCards(nodeId),
    });

    if (collapsible) {
      items.push({
        label: collapsed ? "展开分支" : "折叠分支",
        onClick: () => toggleFold(nodeId),
      });
    }

    items.push({
      label: node.raw ? "取消中心卡" : "设为中心卡",
      onClick: () => toggleCenter(nodeId),
    });

    const childSub = node.child ? chapterNow()?.subMaps[node.child] : null;
    if (childSub) {
      items.push(
        {
          label: `打开子图「${childSub.name}」`,
          divider: true,
          onClick: () => openSubMap(childSub.id),
        },
        { label: "重命名子图…", onClick: () => void renameSubMapFlow(childSub.id) },
        { label: "删除子图", danger: true, onClick: () => void deleteSubMap(childSub.id) },
      );
    } else {
      items.push({
        label: "建子图…",
        divider: true,
        onClick: () => void createSubMapFlow(nodeId),
      });
    }

    items.push({
      label: "删除节点",
      divider: true,
      danger: true,
      onClick: () => void deleteNode(nodeId),
    });

    openMenu(clientX, clientY, items);
  }

  /** 点节点上的卡片徽标：把本科室挂在这颗节点上的卡就地列出来 */
  function openNodeCards(nodeId: string, anchor: NodeCardsAnchor): void {
    const subject = subjectNow();
    const node = mapNow()?.nodes.find((item) => item.id === nodeId);
    if (!subject || !node) return;
    const cards = cardsOfNode(subject, node);
    if (cards.length === 0) return;
    cardPeek.open({
      nodeText: node.text || "未命名节点",
      cards,
      anchor,
      // 复习模式先遮关键词，答案仍要点开才看
      review: viewStore.get().mode === "review",
    });
  }

  /** 右键「关联笔记卡」：手工多选，不做任何文字匹配 */
  async function editNodeCards(nodeId: string): Promise<void> {
    const subject = subjectNow();
    const node = mapNow()?.nodes.find((item) => item.id === nodeId);
    if (!subject || !node) return;

    const book = notebookOf(subject);
    const picked = await openCardPicker({
      title: `关联笔记卡 · ${node.text || "未命名节点"}`,
      cards: book?.cards ?? [],
      selected: cardIdsOf(node),
    });
    if (picked === null) return;

    const current = cardIdsOf(node);
    if (picked.length === current.length && picked.every((id, i) => id === current[i])) return;

    mutateDB((db) => {
      const n = mapNow(db)?.nodes.find((item) => item.id === nodeId);
      if (n) setNodeCards(n, picked);
    });
  }

  /** 拖圆点 / Ctrl 批量连线：一次写入，一次撤销 */
  function createRelationLinks(from: string, targets: string[]): void {
    const map = mapNow();
    if (!map) return;
    const valid = targets.filter((to) => canAddRelationLink(map, from, to));
    if (valid.length === 0) return;

    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      for (const to of valid) addRelationLink(m, from, to);
    });
  }

  /**
   * 把一张卡收编成另一张卡的子卡（拖圆点落在它身上 / 关系线转正）
   *
   * 先问一句再落库：不合法的那一次不该在撤销栈里留下空改动。
   */
  function attachChild(parentId: string, childId: string): void {
    const map = mapNow();
    if (!map) return;

    const reason = canAttachAsChild(map, parentId, childId);
    if (reason) {
      void alertDialog(reason, "挂不过去");
      return;
    }

    mutateDB((db) => {
      const m = mapNow(db);
      if (m) attachAsChild(m, parentId, childId);
    });
  }

  /** 父子线降级成关系线：这一支就此脱离主树，位置归用户自己摆 */
  function detachLinkToRelation(from: string, to: string): void {
    mutateDB((db) => {
      const m = mapNow(db);
      if (m) detachToRelation(m, from, to);
    });
  }

  function openLinkMenu(from: string, to: string, clientX: number, clientY: number): void {
    const link = mapNow()?.links.find((l) => l.from === from && l.to === to);
    if (!link) return;
    const relation = link.kind === "relation";
    const dashed = link.dashed ?? relation;

    openMenu(clientX, clientY, [
      {
        label: link.label ? "编辑连线标签…" : "添加连线标签…",
        onClick: () => void editLinkLabel(from, to),
      },
      {
        label: dashed ? "改为实线" : "改为虚线",
        divider: true,
        onClick: () => toggleLinkDashed(from, to),
      },
      {
        label: relation ? "转为父子连线" : "转为关系线",
        onClick: () =>
          relation ? attachChild(from, to) : detachLinkToRelation(from, to),
      },
      {
        label: relation ? "删除关系线" : "删除父子连线",
        danger: true,
        onClick: () => void deleteLink(from, to),
      },
    ]);
  }

  /** 虚线 / 实线只是画法，不动 kind：父子线照样定层级，关系线照样不参与折叠 */
  function toggleLinkDashed(from: string, to: string): void {
    mutateDB((db) => {
      const l = mapNow(db)?.links.find((item) => item.from === from && item.to === to);
      if (!l) return;
      const next = !(l.dashed ?? l.kind === "relation");
      // 转回缺省样子就把字段删掉，数据里不留和 kind 同义的冗余
      if (next === (l.kind === "relation")) delete l.dashed;
      else l.dashed = next;
    });
  }

  async function editLinkLabel(from: string, to: string): Promise<void> {
    const link = mapNow()?.links.find((l) => l.from === from && l.to === to);
    if (!link) return;

    const label = await askText({
      title: link.kind === "relation" ? "关系线标签" : "连线标签",
      value: link.label ?? "",
      placeholder: "例如：前提 / 对立统一 / 区别 / 应用",
      hint: "留空并保存 = 去掉标签",
      okText: "保存",
    });
    if (label == null) return;

    mutateDB((db) => {
      const l = mapNow(db)?.links.find((item) => item.from === from && item.to === to);
      if (!l) return;
      const text = label.trim();
      if (text) l.label = text;
      else delete l.label;
    });
  }

  async function deleteLink(from: string, to: string): Promise<void> {
    const link = mapNow()?.links.find((l) => l.from === from && l.to === to);
    if (!link) return;
    if (link.kind !== "relation") {
      const ok = await confirmDialog({
        title: "删除父子连线",
        message: "删除这条父子连线？子节点会保留，但层级关系会断开。",
        okText: "删除",
        danger: true,
      });
      if (!ok) return;
    }
    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      m.links = m.links.filter((l) => !(l.from === from && l.to === to));
    });
  }

  /** 把排版结果写回节点；both=false 只改 y —— 横向位置是用户手工摆的 */
  function writePositions(
    positions: Map<string, NodePosition>,
    both = true,
    undo = true,
  ): void {
    if (positions.size === 0) return;
    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      for (const n of m.nodes) {
        const p = positions.get(n.id);
        if (!p) continue;
        if (both) {
          n.x = p.x;
          n.y = p.y;
        } else {
          n.y = p.y;
        }
      }
    }, undo);
  }

  function tidyMap(): void {
    const map = mapNow();
    if (!map || map.nodes.length === 0) {
      void alertDialog("当前章还没有节点。", "没东西可整理");
      return;
    }

    writePositions(
      tidyLayout(map, {
        mode: viewStore.get().layoutMode,
        collapsed: viewStore.get().collapsed,
        sizes: canvas.cardSizes(),
      }),
    );

    // 写回坐标那一趟已经把整层重绘过了，这里只要把镜头拉回来；
    // 再来一次 resize 等于同一动作画两遍全图（大图上多花一倍）
    requestAnimationFrame(() => canvas.fit());
  }

  /**
   * 换整图形状，换完顺手重排一次
   *
   * 挑形状的人就是想看这张图换成那个形状长什么样，所以不等下次点整理排版。
   * 档位记在视图态里：手机和电脑各存各的，同一台设备上换章不用重挑。
   */
  function setLayoutMode(mode: ViewState["layoutMode"]): void {
    if (viewStore.get().layoutMode === mode) return;
    batchRender(() => {
      viewStore.update((v) => {
        v.layoutMode = mode;
      });
      saver.schedule();
      tidyMap();
    });
  }

  // ─────────────────────────── 学科 / 章 ───────────────────────────

  /** 菜单永远贴着触发它的那个按钮长出来（导轨行尾的 ⋯ 也用它） */
  function openManageMenu(anchor: HTMLElement): void {
    const subject = subjectNow();
    const chapter = chapterNow();
    const rect = anchor.getBoundingClientRect();

    const items: MenuItem[] = [{ label: "新建学科…", onClick: () => void createSubjectFlow() }];

    if (subject) {
      items.push(
        {
          label: "重命名当前学科…",
          divider: true,
          onClick: () => void renameSubjectFlow(subject.id),
        },
        { label: "删除当前学科", danger: true, onClick: () => void deleteSubject(subject.id) },
        { label: "新建章…", divider: true, onClick: () => void createChapterFlow(subject.id) },
      );
    }
    if (chapter) {
      items.push(
        {
          label: "重命名当前章…",
          onClick: () => void renameChapterFlow(subject?.id ?? "", chapter.id),
        },
        {
          label: "删除当前章",
          danger: true,
          onClick: () => void deleteChapter(subject?.id ?? "", chapter.id),
        },
      );
    }

    items.push(
      {
        label: "导出数据文件…",
        divider: true,
        onClick: () => void exportDataFile(),
      },
      {
        label: "导入数据文件…",
        onClick: () => pickImportFile(),
      },
    );

    // 留着底才给这一项：它是「导入」专属的退路
    for (const entry of preImportEntries()) {
      items.push({
        label: entry.label,
        divider: true,
        danger: true,
        onClick: () => void revertImportFlow(entry.snap),
      });
    }

    openMenu(rect.left, rect.bottom + 6, items);
  }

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
    const text = serializeExport(db, viewStore.get().collapsed);
    const saved = await saveTextFile(name, text);
    if (saved.ok) {
      await alertDialog(
        `${countsLine(counts)}\n\n已存到${saved.where}：${saved.name ?? name}\n\n` +
          "折叠状态一起带走，导过去还是这个样子；当前章和缩放不带。\n" +
          "在别的浏览器或手机上打开「导入数据文件…」读回来即可。",
        "导出完成",
      );
      return;
    }

    // 落盘失败（宿主没给下载通道）→ 复制 + 把整段文本摊出来让人自己带走
    const copied = await copyText(text);
    await showTextDialog({
      title: `导出：${name}`,
      message:
        `${saved.reason}\n\n` +
        (copied
          ? "已复制到剪贴板，粘进任意文本文件存成 .json 即可。\n"
          : "剪贴板也没能用，请长按下面文本框全选复制。\n") +
        `完整内容（${(new Blob([text]).size / 1024).toFixed(0)} KB）：`,
      value: text,
      // 剪贴板已经装上了就别再聚焦：118KB 全选一次，手机上还会把软键盘顶出来
      selectValue: !copied,
    });
  }

  /**
   * 选一个备份文件
   *
   * 常驻复用同一个 input：取消选择不会触发 change，每点一次新建一个的话
   * 那个隐藏节点就永远留在 DOM 里（实测取消三次就攒了三个）。
   * 复用带来的代价是每次要先清 value，否则重复选同一个文件不触发 change。
   */
  let importInput: HTMLInputElement | null = null;
  function pickImportFile(): void {
    if (!importInput) {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "application/json,.json";
      input.style.display = "none";
      input.addEventListener("change", () => {
        const file = input.files?.[0];
        input.value = "";
        if (file) void importDataFile(file);
      });
      document.body.append(input);
      importInput = input;
    }
    importInput.value = "";
    importInput.click();
  }

  async function importDataFile(file: File): Promise<void> {
    // 覆盖前先把笔记面板压着的改动落进库里，不然这份底里少最后一次编辑
    noteView.flush();
    // 手机从微信/文件管理器挑的是 content:// 授权：文件可能还在下载、已被移走，或压根读不到
    if (file.size > MAX_IMPORT_BYTES) {
      await alertDialog(
        `「${file.name}」有 ${(file.size / 1024 / 1024).toFixed(1)} MB，` +
          `比备份该有的大得多（上限 ${MAX_IMPORT_BYTES / 1024 / 1024} MB）。\n\n` +
          "请确认挑的是这个应用「导出备份」出来的 .json 文件。",
        "导入失败",
      );
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch (e) {
      await alertDialog(
        `读不到「${file.name}」：${e instanceof Error ? e.message : String(e)}\n\n` +
          "文件可能还在下载、已经被移走，或者这个窗口没拿到它的读取权限。",
        "导入失败",
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      await alertDialog(`「${file.name}」不是有效的 JSON 文件。`, "导入失败");
      return;
    }

    // 更高版本的备份：normalizeDB 会剥掉它不认识的新字段，落盘就等于把新档打残，宁可拒收
    if (isFutureVersion(parsed)) {
      await alertDialog(
        `「${file.name}」来自更高版本的应用，现在导入会把新数据改坏。先升级应用再导入。`,
        "版本太高",
      );
      return;
    }

    const next = normalizeDB(parsed);
    if (next.subjectOrder.length === 0) {
      await alertDialog("文件里没有找到可识别的学科 / 章节。", "导入失败");
      return;
    }
    // 折叠态在 2.0 是视图态：旧备份写在节点上，本机备份放在顶层快照里，两种都捞
    const collapsed = { ...collectExportCollapsed(parsed), ...collectLegacyCollapsed(parsed) };

    const counts = countContent(next);
    const had = countContent(dbStore.get());

    // 空库没有「保住现状」可言，走老路直接进
    if (had.subjects === 0) {
      const ok = await confirmDialog({
        title: "导入数据",
        message: `将导入 ${countsLine(counts)}。`,
        okText: "导入",
      });
      if (!ok) return;
      applyWholeDB(next, collapsed);
      await alertDialog(`已导入 ${countsLine(counts)}。`, "导入完成");
      return;
    }

    // 库里有内容：合并是推荐落点（不丢东西），覆盖留给「换库」的场合
    const choice = await choiceDialog({
      title: "导入数据",
      message:
        `将导入 ${countsLine(counts)}，当前库里已有 ${countsLine(had)}。\n\n` +
        "「合并进来」：备份里多出来的学科 / 章 / 笔记加到现有内容后面，" +
        "同 ID 的内容两边都有时保持现状不动。\n" +
        "「整库覆盖」：现在库里的全部换成备份内容；覆盖前自动留一份底，" +
        "之后可在「学科 / 章管理」里撤回。",
      okText: "合并进来",
      altText: "整库覆盖",
    });
    if (!choice) return;

    // 两条路都先钉底：合并也可能并进一大堆不想要的东西，撤回是同一条退路
    const stashed = writePreImportSnapshot();
    // 钉不上必须说：那句「可以撤回」是用户点整库覆盖的唯一理由
    const noBackupCover =
      "\n\n注意：本机存储写不进去，覆盖前的底没能留下，这一步之后撤回不了。";
    // 合并这条还有会话内的撤销栈兜着，别说成「完全退不回去」
    const noBackupMerge =
      "\n\n注意：本机存储写不进去，并入前的底没能留下，「学科 / 章管理」里的撤回用不了；" +
      "本次会话内按 Ctrl+Z 还能退这一步。";

    if (choice === "alt") {
      applyWholeDB(next, collapsed);
      await alertDialog(`已导入 ${countsLine(counts)}。` + (stashed ? "" : noBackupCover), "导入完成");
      return;
    }

    const result: MergeResult = { subjects: 0, chapters: 0, cards: 0, same: 0 };
    mutateDB((db) => {
      Object.assign(result, mergeIntoDB(db, next));
    });
    refreshDbBytes();
    await alertDialog(
      `已并入：新增 ${result.subjects} 个学科、${result.chapters} 章、${result.cards} 张卡` +
        (result.same > 0 ? `；${result.same} 处两边重复，保持现状。` : "。") +
        (stashed
          ? "\n并错了可到「学科 / 章管理」撤回，或按 Ctrl+Z。"
          : noBackupMerge),
      "合并完成",
    );
  }

  /** 整库换内容 + 回到干净的一章：导入和撤回走同一条落库路径 */
  function applyWholeDB(next: DB, collapsed: Record<string, true>): void {
    batchRender(() => {
      mutateDB((db) => {
        db.subjects = next.subjects;
        db.subjectOrder = next.subjectOrder;
      });
      refreshDbBytes();
      viewStore.update((v) => {
        v.current = { subjectId: null, chapterId: null, subMapId: null };
        v.selectedNodeId = null;
        v.notesView = "home";
        v.collapsed = collapsed;
        v.pane = "map";
        v.mode = "edit";
      });
      // 换进来的折叠快照可能带着旧库里已删节点的死键，按新库清一遍
      pruneCollapsed();
      ensureSelection();
      saver.schedule();
    });
    requestAnimationFrame(() => canvas.fit());
  }

  /**
   * 覆盖 / 合并前钉一份底
   *
   * @returns 有没有真的钉上。钉不上（配额满）时调用方必须如实说，
   *          不能继续讲「可撤回」——那正是用户唯一退路没了的时候。
   */
  function writePreImportSnapshot(): boolean {
    const snap = makePreImportSnapshot(dbStore.get(), viewStore.get().collapsed, Date.now());
    try {
      // 新底排最前，旧的往里挤：只留一份的话，连着试错两个文件时第二次覆盖就把唯一退路顶掉了
      saveJSON(storage, KEYS.preimport, pushPreImportSnapshot(readPreImportSnapshots(), snap));
      return true;
    } catch {
      // 两份一起写更容易顶到配额：退化成只留最新这份，也别挡住导入
      try {
        saveJSON(storage, KEYS.preimport, snap);
        return true;
      } catch {
        // 留底写不下（配额满）也不该挡住导入：用户已经明确点过「导入并覆盖」
        return false;
      }
    }
  }

  function readPreImportSnapshots(): PreImportSnapshot[] {
    return parsePreImportSnapshots(loadJSON<unknown>(storage, KEYS.preimport).value);
  }

  /** 留底那几项的文案：新的一份叫「上次」，更旧的叫「更早一次」 */
  function preImportEntries(): Array<{ label: string; snap: PreImportSnapshot }> {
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
      message:
        `换回 ${snapshotTimeLabel(snap.at, new Date())} 留的底：${countsLine(back)}。\n\n` +
        `现在库里的 ${countsLine(now)} 会顶掉这份底；撤错了可以再撤一次换回来。`,
      okText: "换回去",
      danger: true,
    });
    if (!ok) return;

    noteView.flush();
    const stashed = writePreImportSnapshot();
    applyWholeDB(snap.db, snap.collapsed);
    await alertDialog(
      `已换回 ${countsLine(back)}。` +
        (stashed
          ? ""
          : "\n\n注意：本机存储写不进去，换回来之前那份内容没能钉底；" +
            "想再换回去只能靠「导出备份」了。"),
      "撤回完成",
    );
  }

  async function createSubjectFlow(): Promise<void> {
    const name = await askText({
      title: "新建学科",
      placeholder: "例如：政治 / 英语 / 信息技术",
      okText: "创建",
    });
    if (!name?.trim()) return;

    const sid = makeSubjectId();
    const cid = makeChapterId();
    const subject = emptySubject(sid, name.trim());
    const chapter = emptyChapter(cid, "新章");
    subject.chapters[cid] = chapter;
    subject.order = [cid];

    batchRender(() => {
      mutateDB((db) => {
        db.subjects[sid] = subject;
        db.subjectOrder.push(sid);
      });
      viewStore.update((v) => {
        v.current = { subjectId: sid, chapterId: cid, subMapId: null };
        v.selectedNodeId = null;
        // 从造卡台里建的科目直接落到造卡台；导图页建的留在导图
        if (v.pane === "note") v.notesView = "home";
      });
      saver.schedule();
    });
    requestAnimationFrame(() => canvas.fit());
  }

  async function renameSubjectFlow(sid: string): Promise<void> {
    const subject = dbStore.get().subjects[sid];
    if (!subject) return;
    const name = await askText({
      title: "重命名学科",
      value: subject.name,
      okText: "保存",
    });
    if (!name?.trim() || name.trim() === subject.name) return;
    mutateDB((db) => {
      const s = db.subjects[sid];
      if (s) s.name = name.trim();
    });
  }

  async function deleteSubject(sid: string): Promise<void> {
    const subject = dbStore.get().subjects[sid];
    if (!subject) return;
    // 先落下这一科卡库里压着的改动：本科马上就没了，那 220ms 再回写就找不到本子
    noteView.flush();
    const book = notebookOf(subject);
    const cardCount = book?.cards.length ?? 0;
    const ok = await confirmDialog({
      title: "删除科目",
      message:
        `删除科目「${subject.name}」？\n` +
        `${subject.order.length} 章、卡库里 ${cardCount} 张卡会一起删除。`,
      okText: "删除",
      danger: true,
    });
    if (!ok) return;
    batchRender(() => {
      mutateDB((db) => {
        delete db.subjects[sid];
        db.subjectOrder = db.subjectOrder.filter((id) => id !== sid);
      });
      viewStore.update((v) => {
        if (v.current.subjectId === sid) {
          v.current = { subjectId: null, chapterId: null, subMapId: null };
          v.selectedNodeId = null;
        }
      });
      pruneCollapsed();
      ensureSelection();
      saver.schedule();
    });
    requestAnimationFrame(() => canvas.fit());
  }

  async function createChapterFlow(sid: string): Promise<void> {
    const subject = dbStore.get().subjects[sid];
    if (!subject) {
      await alertDialog("先建一个学科，章挂在学科下面。", "还没有学科");
      return;
    }
    const name = await askText({
      title: "新建章",
      value: "新章",
      placeholder: "例如：第三章 社会主义改造理论",
      okText: "创建",
    });
    if (!name?.trim()) return;

    const cid = makeChapterId();
    batchRender(() => {
      mutateDB((db) => {
        const s = db.subjects[sid];
        if (!s) return;
        s.chapters[cid] = emptyChapter(cid, name.trim());
        s.order.push(cid);
      });
      viewStore.update((v) => {
        v.current = { subjectId: sid, chapterId: cid, subMapId: null };
        v.selectedNodeId = null;
      });
      saver.schedule();
    });
    requestAnimationFrame(() => canvas.fit());
  }

  async function renameChapterFlow(sid: string, cid: string): Promise<void> {
    const chapter = dbStore.get().subjects[sid]?.chapters[cid];
    if (!chapter) return;
    const name = await askText({
      title: "重命名章",
      value: chapter.name,
      okText: "保存",
    });
    if (!name?.trim() || name.trim() === chapter.name) return;
    mutateDB((db) => {
      const ch = db.subjects[sid]?.chapters[cid];
      if (ch) ch.name = name.trim();
    });
  }

  async function deleteChapter(sid: string, cid: string): Promise<void> {
    const subject = dbStore.get().subjects[sid];
    const chapter = subject?.chapters[cid];
    if (!subject || !chapter) return;
    const ok = await confirmDialog({
      title: "删除章",
      message: `删除章「${chapter.name}」？\n章里的节点和连线会一起删除（笔记不受影响）。`,
      okText: "删除",
      danger: true,
    });
    if (!ok) return;

    batchRender(() => {
      mutateDB((db) => {
        const s = db.subjects[sid];
        if (!s) return;
        delete s.chapters[cid];
        s.order = s.order.filter((id) => id !== cid);
      });
      viewStore.update((v) => {
        if (v.current.chapterId === cid) {
          v.current = { ...v.current, chapterId: null, subMapId: null };
          v.selectedNodeId = null;
        }
      });
      pruneCollapsed();
      ensureSelection();
      saver.schedule();
    });
    requestAnimationFrame(() => canvas.fit());
  }

  // ─────────────────────────── 子图 ───────────────────────────

  // 每张图各记一份视口：从子图退回、或去别的章转一圈再回来，画面停在离开时的位置
  const mapViews = new Map<string, CanvasViewSnapshot>();

  function mapKey(): string {
    const c = viewStore.get().current;
    return `${c.chapterId ?? ""}#${c.subMapId ?? ""}`;
  }

  /**
   * 换图：先记下旧图视口，改完视图态，下一帧再还原新图视口
   *
   * 一步回到离开时的位置，比「整图适配后再自己找刚才那张卡」少一次定位动作；
   * 第一次进这张图没有快照，restoreView 会退回整图适配。
   */
  function switchMap(apply: () => void): void {
    const from = mapKey();
    const snap = canvas.captureView();
    if (snap) mapViews.set(from, snap);
    apply();
    const to = mapKey();
    // setData 已经同步重建过 DOM；下一帧才量得到新卡的真实尺寸
    requestAnimationFrame(() => canvas.restoreView(mapViews.get(to) ?? null));
  }

  function openSubMap(fid: string | null): void {
    if (viewStore.get().current.subMapId === fid) return;
    switchMap(() => {
      viewStore.update((v) => {
        v.current = { ...v.current, subMapId: fid };
        v.selectedNodeId = null;
      });
      saver.schedule();
    });
  }

  /** 在某个节点上开一张子图：挂在当前章下面，节点用 child 指过去 */
  async function createSubMapFlow(nodeId: string): Promise<void> {
    const chapter = chapterNow();
    const node = mapNow()?.nodes.find((n) => n.id === nodeId);
    if (!chapter || !node) return;

    const guess = node.text.trim().replace(/\s+/g, " ").slice(0, 20) || "子图";
    const name = await askText({
      title: "新建子图",
      value: guess,
      placeholder: "例如：新民主主义革命理论",
      okText: "创建",
    });
    if (!name?.trim()) return;

    const fid = makeFileId();
    mutateDB((db) => {
      const ch = chapterNow(db);
      if (!ch) return;
      ch.subMaps[fid] = { id: fid, name: name.trim(), owner: null, nodes: [], links: [] };
      if (!ch.subMapOrder.includes(fid)) ch.subMapOrder.push(fid);
      const n = mapNow(db)?.nodes.find((x) => x.id === nodeId);
      if (n) n.child = fid;
    });
    openSubMap(fid);
  }

  /** 导轨上的「新建子图」：不挂在节点上，独立一张图，照样挂在当前章下面 */
  async function createLooseSubMapFlow(): Promise<void> {
    if (!chapterNow()) {
      await alertDialog("先建一章，子图挂在章下面。", "还没有章");
      return;
    }
    const name = await askText({
      title: "新建子图",
      placeholder: "例如：新民主主义革命理论",
      okText: "创建",
    });
    if (!name?.trim()) return;

    const fid = makeFileId();
    mutateDB((db) => {
      const ch = chapterNow(db);
      if (!ch) return;
      ch.subMaps[fid] = { id: fid, name: name.trim(), owner: null, nodes: [], links: [] };
      if (!ch.subMapOrder.includes(fid)) ch.subMapOrder.push(fid);
    });
    openSubMap(fid);
  }

  async function renameSubMapFlow(fid: string): Promise<void> {
    const sub = chapterNow()?.subMaps[fid];
    if (!sub) return;
    const name = await askText({
      title: "重命名子图",
      value: sub.name,
      okText: "保存",
    });
    if (!name?.trim() || name.trim() === sub.name) return;
    mutateDB((db) => {
      const s = chapterNow(db)?.subMaps[fid];
      if (s) s.name = name.trim();
    });
  }

  async function deleteSubMap(fid: string): Promise<void> {
    const chapter = chapterNow();
    const sub = chapter?.subMaps[fid];
    if (!chapter || !sub) return;
    const ok = await confirmDialog({
      title: "删除子图",
      message:
        `删除子图「${sub.name}」？\n` +
        `里面的 ${sub.nodes.length} 个节点会一起删除，章主图不受影响。`,
      okText: "删除",
      danger: true,
    });
    if (!ok) return;

    batchRender(() => {
      mutateDB((db) => {
        const ch = chapterNow(db);
        if (!ch) return;
        delete ch.subMaps[fid];
        ch.subMapOrder = ch.subMapOrder.filter((x) => x !== fid);
        // 指过来的节点要一起清掉，否则节点菜单点进去是空的
        for (const doc of [ch.map, ...Object.values(ch.subMaps)]) {
          for (const n of doc.nodes) if (n.child === fid) delete n.child;
        }
      });
      if (viewStore.get().current.subMapId === fid) openSubMap(null);
      pruneCollapsed();
      saver.schedule();
    });
  }

  // ─────────────────────────── 随身记操作 ───────────────────────────

  function blocksToCards(blocks: ParsedBlock[]): Card[] {
    return blocks.map((block) => cardFromText(block.text, block.isHeading));
  }

  function importIntoNote(chapterId?: string | null): void {
    const subject = subjectNow();
    if (!subject) return;

    pasteImport.open({
      defaultTitle: subject.name,
      hideTitle: true,
      onConfirm: async ({ blocks }) => {
        const cards = blocksToCards(blocks);
        if (cards.length === 0) {
          await alertDialog("切出来的块都是空的。", "没什么可导入");
          return;
        }
        // ★ 记一次历史：批量灌卡是有分量的动作，错了要能一步退回，
        //   而逐字符改卡仍然不记（否则每敲一个字压一帧快照）。
        mutateDB((db) => {
          const s = subjectNow(db);
          if (!s) return;
          const book = ensureNotebook(s);
          book.cards.push(...cards);
          // 从章节视图导入的，整批直接归进这一章
          if (chapterId) assignToChapter(book, cards.map((card) => card.id), chapterId);
          book.updatedAt = Date.now();
        });
      },
      onCancel: () => {},
    });
  }

  // ─────────────────────────── 导轨 ───────────────────────────

  /**
   * 导轨行：外层只是排版盒，选中 / 更多各是一个平级按钮 ——
   * button 套 button 是非法嵌套，读屏会把两个动作糊成一个。
   * 左轨由 .active 画在行上，点哪儿都算选中这一行。
   */
  function railRow(
    label: string,
    active: boolean,
    onPick: () => void,
    menu?: () => MenuItem[],
  ): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-rail-item" + (active ? " active" : "");

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-rail-pick";
    if (active) pick.setAttribute("aria-current", "true");

    const text = document.createElement("span");
    text.className = "mm-rail-text";
    text.textContent = label;
    text.title = label;
    pick.append(text);
    pick.addEventListener("click", onPick);
    row.append(pick);

    if (menu) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mm-rail-more";
      more.setAttribute("aria-label", `${label} 的更多操作`);
      more.append(icon("more"));
      more.addEventListener("click", () => {
        const rect = more.getBoundingClientRect();
        openMenu(rect.left, rect.bottom + 6, menu());
      });
      row.append(more);
    }
    return row;
  }

  function railAddRow(label: string, onPick: () => void): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-rail-item mm-rail-add";
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-rail-pick";
    const text = document.createElement("span");
    text.className = "mm-rail-text";
    text.textContent = label;
    pick.append(icon("plus"), text);
    pick.addEventListener("click", onPick);
    row.append(pick);
    return row;
  }

  function subjectMenu(s: Subject): MenuItem[] {
    return [
      { label: "新建章…", onClick: () => void createChapterFlow(s.id) },
      { label: "重命名学科…", divider: true, onClick: () => void renameSubjectFlow(s.id) },
      { label: "删除学科", danger: true, onClick: () => void deleteSubject(s.id) },
    ];
  }

  function chapterMenu(sid: string, c: Chapter): MenuItem[] {
    return [
      { label: "新建子图…", onClick: () => void createLooseSubMapFlow() },
      { label: "重命名章…", divider: true, onClick: () => void renameChapterFlow(sid, c.id) },
      { label: "删除章", danger: true, onClick: () => void deleteChapter(sid, c.id) },
    ];
  }

  function subMapMenu(fid: string): MenuItem[] {
    return [
      { label: "重命名子图…", onClick: () => void renameSubMapFlow(fid) },
      { label: "删除子图", danger: true, onClick: () => void deleteSubMap(fid) },
    ];
  }

  function openSubject(sid: string): void {
    const subject = dbStore.get().subjects[sid];
    if (!subject) return;
    noteView.flush();
    switchMap(() => {
      viewStore.update((v) => {
        v.current = { subjectId: sid, chapterId: subject.order[0] ?? null, subMapId: null };
        v.selectedNodeId = null;
      });
      saver.schedule();
    });
  }

  function openChapter(cid: string): void {
    const v = viewStore.get();
    if (v.current.chapterId === cid && !v.current.subMapId) return;
    switchMap(() => {
      viewStore.update((draft) => {
        draft.current = { ...draft.current, chapterId: cid, subMapId: null };
        draft.selectedNodeId = null;
      });
      saver.schedule();
    });
  }

  let railSig = "";

  function railParts() {
    const db = dbStore.get();
    const v = viewStore.get();
    const subjects = db.subjectOrder
      .map((id) => db.subjects[id])
      .filter((s): s is Subject => Boolean(s));
    const subject = v.current.subjectId ? db.subjects[v.current.subjectId] ?? null : null;
    const chapters = subject
      ? subject.order.map((id) => subject.chapters[id]).filter((c): c is Chapter => Boolean(c))
      : [];
    const chapter = subject && v.current.chapterId
      ? subject.chapters[v.current.chapterId] ?? null
      : null;
    const subs = chapter
      ? chapter.subMapOrder
          .map((fid) => chapter.subMaps[fid])
          .filter((f): f is SubMap => Boolean(f))
      : [];
    return { v, subjects, subject, chapters, chapter, subs };
  }

  function renderRail(): void {
    const { v, subjects, subject, chapters, chapter, subs } = railParts();

    const sig = [
      v.current.subjectId,
      v.current.chapterId,
      v.current.subMapId,
      subjects.map((s) => `${s.id}:${s.name}`).join("|"),
      chapters.map((c) => `${c.id}:${c.name}`).join("|"),
      subs.map((f) => `${f.id}:${f.name}`).join("|"),
    ].join("#");

    if (sig === railSig) return;
    railSig = sig;
    railScroll.innerHTML = "";

    if (subjects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-rail-empty";
      empty.textContent = "还没有学科，点上面的 ＋ 建一个。";
      railScroll.append(empty);
      return;
    }

    for (const s of subjects) {
      railScroll.append(railRow(s.name, s.id === v.current.subjectId, () => openSubject(s.id), () => subjectMenu(s)));
      if (s.id !== v.current.subjectId || !subject) continue;

      const groupBox = document.createElement("div");
      groupBox.className = "mm-rail-sub mm-rail-map-only";
      for (const c of chapters) {
        const active = c.id === v.current.chapterId;
        groupBox.append(
          railRow(c.name, active, () => openChapter(c.id), () => chapterMenu(subject.id, c)),
        );
        if (!active || !chapter || c.id !== chapter.id) continue;

        const subBox = document.createElement("div");
        subBox.className = "mm-rail-sub";
        subBox.append(railRow("章主图", !v.current.subMapId, () => openSubMap(null)));
        for (const f of subs) {
          subBox.append(
            railRow(f.name, f.id === v.current.subMapId, () => openSubMap(f.id), () => subMapMenu(f.id)),
          );
        }
        subBox.append(railAddRow("新建子图", () => void createLooseSubMapFlow()));
        groupBox.append(subBox);
      }
      groupBox.append(railAddRow("新建章", () => void createChapterFlow(subject.id)));
      railScroll.append(groupBox);
    }
  }

  function renderCrumb(): void {
    const { v, subject, chapter } = railParts();
    const sub = v.current.subMapId && chapter ? chapter.subMaps[v.current.subMapId] ?? null : null;
    crumbPath.textContent = subject
      ? chapter
        ? `${subject.name} · ${chapter.name}`
        : subject.name
      : "还没有学科";
    crumbLeaf.textContent = sub ? sub.name : chapter ? "章主图" : "—";
    crumb.title = `${crumbPath.textContent} / ${crumbLeaf.textContent}`;
  }

  let lastPane: "map" | "note" | null = null;
  // 若启动时停在笔记页，画布处于隐藏状态，首次切回导图需要主动适配一次
  let mapShownOnce = initialView.pane === "map";

  // ── 手机端布局状态 ──
  const phoneQuery = window.matchMedia("(max-width: 760px)");
  // 抽屉是临时态：桌面上「导轨常开」的偏好不该让手机一进来就挡住画布
  let mobileRailOpen = false;

  function railIsOpen(): boolean {
    return phoneQuery.matches ? mobileRailOpen : viewStore.get().railOpen;
  }

  function applyRailState(): void {
    const open = railIsOpen();
    document.body.dataset.rail = open ? "on" : "off";
    railToggle.setAttribute("aria-pressed", String(open));
    mobileRailBtn.setAttribute("aria-expanded", String(phoneQuery.matches && mobileRailOpen));
    railScrim.setAttribute("aria-hidden", String(!(phoneQuery.matches && mobileRailOpen)));
  }

  function setMobileRail(open: boolean): void {
    if (mobileRailOpen === open) return;
    mobileRailOpen = open;
    applyRailState();
  }

  function toggleRail(): void {
    if (phoneQuery.matches) {
      setMobileRail(!mobileRailOpen);
      return;
    }
    viewStore.update((v) => {
      v.railOpen = !v.railOpen;
    });
    saver.schedule();
    // 导轨占的宽度一变，画布可用区域就跟着变，不重算一次会留白或裁切
    requestAnimationFrame(() => canvas.resize());
  }

  /**
   * 一趟动作只渲一次
   *
   * db / view 两个 store 都订阅了 syncFromView，一次动作连着改库和视图态就渲两三趟
   * （每张卡重建、整列卡库重排）。batchRender 期间把渲染先记账，退出时统一补一趟。
   * ★ 只包住「改数据」那一段：后面紧跟 canvas.fit / refocusMap 之类要读现成 DOM 的
   *   调用必须留在窗口外面，否则它们量到的是上一趟的卡。
   */
  let renderHold = 0;
  let renderQueued = false;

  function batchRender(run: () => void): void {
    renderHold++;
    try {
      run();
    } finally {
      renderHold--;
      if (renderHold === 0 && renderQueued) {
        renderQueued = false;
        syncFromView();
      }
    }
  }

  /** 渲染入口：订阅、手动补渲都走这里，被 batchRender 圈住时只记账 */
  function syncFromView(): void {
    if (renderHold > 0) {
      renderQueued = true;
      return;
    }
    renderNow();
  }

  /**
   * 「值变了才写」的小工具
   *
   * renderNow() 每趟无条件写十几个属性，可多数趟里这些值根本没变：写 textContent 会重建
   * 该节点的文本，写 style.display / disabled 会碰内联样式与属性，都可能带出一趟样式重算。
   * 这里先读现值、相同就跳过。
   *
   * ★ 用「读 DOM 现值」而不是自己缓存一份：同一个元素会被别处直接改（onZoomChange 写
   *   zoomLabel、fit 之后也写），缓存一份迟早跟真实态脱节，然后该写的写不进去。
   *   读 textContent / style.display / disabled 都是属性读，不触发强制布局。
   */
  function setText(el: HTMLElement, next: string): void {
    if (el.textContent !== next) el.textContent = next;
  }

  function setDisplay(el: HTMLElement, next: string): void {
    if (el.style.display !== next) el.style.display = next;
  }

  function setDisabled(el: HTMLButtonElement, next: boolean): void {
    if (el.disabled !== next) el.disabled = next;
  }

  function renderNow(): void {
    const st = viewStore.get();
    const db = dbStore.get();
    const showMap = st.pane === "map";

    document.body.dataset.mode = st.mode;
    document.body.dataset.pane = st.pane;

    mapTab.classList.toggle("active", showMap);
    noteTab.classList.toggle("active", !showMap);
    mapTab.setAttribute("aria-selected", String(showMap));
    noteTab.setAttribute("aria-selected", String(!showMap));
    // 导轨开关的按下态直接交给 aria-pressed，CSS 认它，不必再维护第二个类
    applyRailState();
    // 撤销 / 重做对两个模块都有意义（笔记的批量导入要能退），所以两个面板都留着
    setDisplay(mapTools, showMap ? "" : "none");
    setDisplay(reviewBtn, showMap ? "" : "none");

    // 顶栏在手机上只够放「印章 + 页签 + 路径」，四个字的按钮会把路径挤没，所以走短标签
    const editing = st.mode === "edit";
    setText(
      reviewLabel,
      phoneQuery.matches
        ? editing
          ? "复习"
          : "退出"
        : editing
          ? "复习模式"
          : "退出复习",
    );
    reviewBtn.setAttribute("aria-pressed", String(st.mode === "review"));
    reviewBtn.classList.toggle("primary", editing);
    // 手机上标签会收掉，档名还得能从 title 里读到
    const shape = LAYOUT_MODES.find((m) => m.value === st.layoutMode) ?? LAYOUT_MODES[0]!;
    setText(shapeLabel, shape.name);
    shapeBtn.title = `整理排版的方式：${shape.name} —— ${shape.hint}`;
    setDisabled(undoBtn, undoStack.length === 0);
    setDisabled(redoBtn, redoStack.length === 0);
    setDisabled(mobileUndoBtn, undoStack.length === 0);
    setDisabled(mobileRedoBtn, redoStack.length === 0);
    paintSaveState();
    // 中间那颗 FAB 是「就地新建」：导图态加节点，笔记卡库页加卡。
    // 复习时不给加节点，避免把抽背现场改成编辑现场（笔记态仍可新建，背到一半想记下来是常事）。
    const onNotesHome = !showMap && phoneQuery.matches && st.notesView === "home";
    // 造卡台自己就是创建入口，＋在这页是多余的，整颗收掉
    setDisplay(mobileAddBtn, onNotesHome ? "none" : "");
    setText(mobileAddLabel, showMap ? "添加" : onNotesHome ? "科目" : "笔记");
    mobileAddBtn.setAttribute(
      "aria-label",
      showMap ? "添加节点" : onNotesHome ? "新建科目" : "新建笔记",
    );
    setDisabled(mobileAddBtn, showMap && st.mode === "review");
    // 手机上笔记首页是造卡台，导轨抽屉（学科/章）在笔记页没有用武之地
    setDisplay(mobileRailBtn, phoneQuery.matches && !showMap ? "none" : "");

    renderRail();
    renderCrumb();

    const subject = st.current.subjectId ? db.subjects[st.current.subjectId] ?? null : null;
    const book = subject ? notebookOf(subject) : null;
    const chapter = chapterNow(db);
    setText(
      railFoot,
      showMap
        ? chapter
          ? `${mapNow(db)?.nodes.length ?? 0} 节点 · ${chapter.subMapOrder.length} 子图`
          : "还没有章"
        : book
          ? `卡库 · ${book.cards.length} 张卡`
          : `${db.subjectOrder.length} 个科目`,
    );

    setDisplay(mapPane, showMap ? "" : "none");
    setDisplay(noteView.pane, showMap ? "none" : "");
    setDisplay(mapUpBtn, showMap && st.current.subMapId ? "" : "none");

    if (showMap) {
      const map = mapNow(db) ?? emptyMapDoc();
      canvas.setData(map, st.collapsed, st.selectedNodeId);
      zoomLabel.textContent = `${Math.round(canvas.zoom * 100)}%`;
      setDisplay(emptyHint, map.nodes.length === 0 ? "" : "none");

      if (st.mode === "review" && mask.active) {
        const centerId = findCenterId(map);
        canvas.setMask(computeMaskMap(mask, map, centerId));
        const p = maskProgress(mask, map, centerId);
        setText(maskInfo, `已揭示 ${p.revealed} / ${p.total}`);
        setDisplay(maskToolbar, "");
      } else {
        canvas.setMask(null);
        setText(maskInfo, "");
        setDisplay(maskToolbar, "none");
      }
    } else {
      setDisplay(maskToolbar, "none");
    }

    noteView.setSubjects(
      db.subjectOrder.map((id) => db.subjects[id]!).filter(Boolean),
      st.current.subjectId,
      { home: st.notesView === "home" },
    );

    const paneChanged = lastPane !== st.pane;
    lastPane = st.pane;
    if (showMap && paneChanged) {
      const centerId = pendingCenterNodeId;
      const needsInitialView = !mapShownOnce;
      mapShownOnce = true;
      pendingCenterNodeId = null;
      requestAnimationFrame(() => {
        canvas.resize();
        if (needsInitialView) canvas.fit();
        else if (centerId) canvas.centerOnNode(centerId);
      });
    }
  }

  // ─────────────────────────── 顶栏交互 ───────────────────────────

  function setPane(pane: "map" | "note"): void {
    if (viewStore.get().pane === pane) return;
    cardPeek.close();
    if (phoneQuery.matches) setMobileRail(false);
    noteView.flush();
    if (pane === "map") {
      pendingCenterNodeId = viewStore.get().selectedNodeId;
    }
    viewStore.update((v) => {
      v.pane = pane;
    });
    saver.schedule();
  }

  mapTab.addEventListener("click", () => setPane("map"));
  noteTab.addEventListener("click", () => setPane("note"));

  // ── 导轨：开合 + 新建学科 + 管理 ──
  railToggle.addEventListener("click", toggleRail);

  // ── 手机底部操作条 ──
  mobileRailBtn.addEventListener("click", toggleRail);
  mobileUndoBtn.addEventListener("click", undo);
  mobileRedoBtn.addEventListener("click", redo);
  railScrim.addEventListener("click", () => setMobileRail(false));

  // 抽屉里点中条目就收起来；只认「选中」那一下，⋯ 菜单不在此列
  railScroll.addEventListener("click", (e) => {
    if (!phoneQuery.matches || !mobileRailOpen) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(".mm-rail-pick")) {
      // 让本行的打开动作先落地：renderRail 可能当场把这行换掉
      setTimeout(() => setMobileRail(false), 0);
    }
  });

  // ── 手机「＋」：双段式弹层（瓷砖 = 高频创建，列表 = 低频工具）──
  // 照记录类 App 的做法：常用的给大目标、一眼可辨的色彩，剩下的收进列表行；
  // 遮罩背后保持当前页可见——记什么要看上下文，弹层不遮断它。
  let addSheetOpen = false;

  function closeAddSheet(): void {
    if (!addSheetOpen) return;
    addSheetOpen = false;
    document.querySelector(".mm-sheet-mask")?.remove();
    mobileAddBtn.setAttribute("aria-expanded", "false");
    mobileAddBtn.focus();
  }

  function openAddSheet(): void {
    if (addSheetOpen) return;
    const st = viewStore.get();
    // 复习模式里没有「创建」可言，＋维持原来的静默
    if (st.pane === "map" && st.mode === "review") return;
    noteView.flush();

    addSheetOpen = true;
    mobileAddBtn.setAttribute("aria-expanded", "true");

    const mask = document.createElement("div");
    mask.className = "mm-sheet-mask";

    const sheet = document.createElement("div");
    sheet.className = "mm-add-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", st.pane === "note" ? "笔记操作" : "导图操作");

    const grip = document.createElement("div");
    grip.className = "mm-sheet-grip";
    grip.setAttribute("aria-hidden", "true");

    const tiles = document.createElement("div");
    tiles.className = "mm-sheet-tiles";
    const tile = (glyph: string, label: string, onClick: () => void): void => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-sheet-tile";
      const dot = document.createElement("span");
      dot.className = "mm-tile-dot";
      dot.textContent = glyph;
      const cap = document.createElement("span");
      cap.className = "mm-tile-label";
      cap.textContent = label;
      b.append(dot, cap);
      b.addEventListener("click", () => {
        closeAddSheet();
        onClick();
      });
      tiles.append(b);
    };

    const rows = document.createElement("div");
    rows.className = "mm-sheet-rows";
    const row = (label: string, onClick: () => void, danger = false): void => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-sheet-row" + (danger ? " danger" : "");
      const dot = document.createElement("span");
      dot.className = "mm-row-dot";
      const cap = document.createElement("span");
      cap.textContent = label;
      b.append(dot, cap);
      b.addEventListener("click", () => {
        closeAddSheet();
        onClick();
      });
      rows.append(b);
    };

    /** 新卡落库重渲染后，把光标送进它的第一个输入框（笔记面板 ＋ 的既有习惯） */
    const focusLastCard = (): void => {
      requestAnimationFrame(() => {
        const cards = document.querySelectorAll(".mm-note-card");
        cards[cards.length - 1]?.querySelector<HTMLElement>("textarea, input")?.focus();
      });
    };

    if (st.pane === "note") {
      // 卡库页正筛着某一章时，弹层里补的卡和导入都直接归这一章；
      // 和页头「＋」、快捷输入条同一口径（「全部」里仍是未分章）
      const chapterId = noteView.activeChapterId();
      // 卡库还没有建（一科一卡都没记过）时，瓷砖先惰性建本再落卡
      const addCardTile = (type: CardType, label: string): void =>
        tile("＋", label, () => {
          mutateDB((db) => {
            const subject = subjectNow(db);
            if (!subject) return;
            const book = ensureNotebook(subject);
            const card = addCard(book, "", "", type);
            if (chapterId) assignToChapter(book, [card.id], chapterId);
          }, false);
          focusLastCard();
        });
      addCardTile("basic", "问答卡");
      addCardTile("cloze", "挖空卡");
      tile("⇪", "粘贴导入", () => importIntoNote(chapterId));
    } else {
      if (st.selectedNodeId) {
        tile("＋", "新建子节点", () => beginChildEditor(st.selectedNodeId!));
        tile("＋", "新建同级节点", () => beginSiblingEditor(st.selectedNodeId!));
      }
      tile("⊕", "在画布中央新建", () => canvas.startNewNodeAtCenter());
      tile("▶", "复习模式", () => toggleReview());
    }

    // 工具行：备份三件套两个面板共用，导图再补一个排版
    if (st.pane === "map") row("整理排版", tidyMap);
    row("导出备份…", () => void exportDataFile());
    row("导入备份…", () => pickImportFile());
    for (const entry of preImportEntries()) {
      row(entry.label, () => void revertImportFlow(entry.snap), true);
    }
    row(
      themeActionLabel(),
      toggleTheme,
    );

    sheet.append(grip, tiles, rows);
    mask.append(sheet);
    mask.addEventListener("click", (e) => {
      if (e.target === mask) closeAddSheet();
    });
    document.body.append(mask);
    sheet.querySelector<HTMLButtonElement>("button")?.focus();
  }

  mobileAddBtn.addEventListener("click", () => {
    if (addSheetOpen) closeAddSheet();
    else openAddSheet();
  });

  mobileMoreBtn.addEventListener("click", () => {
    const st = viewStore.get();
    const settings = settingsStore.get();
    const items: MenuItem[] = [];
    if (st.pane === "map") {
      items.push(
        { label: "全览整张图", onClick: () => canvas.overview() },
        { label: "放大", onClick: () => canvas.setZoom(canvas.zoom * 1.15) },
        { label: "缩小", onClick: () => canvas.setZoom(canvas.zoom / 1.15) },
        { label: "还原到 100%", onClick: () => canvas.setZoom(1) },
        { label: "整理排版", divider: true, onClick: tidyMap },
        // 形状在手机上更要紧：长句卡串成链时，放射会画成一条没法读的横带
        ...LAYOUT_MODES.map((m) => ({
          label: `${st.layoutMode === m.value ? "✓ " : ""}排版：${m.name}`,
          onClick: () => setLayoutMode(m.value),
        })),
        {
          label: st.mode === "review" ? "退出复习模式" : "进入复习模式",
          onClick: toggleReview,
        },
      );
    }
    items.push({
      label: themeActionLabel(settings),
      divider: st.pane === "map",
      onClick: toggleTheme,
    });
    for (const [value, label] of [
      ["sm", "小"],
      ["md", "标准"],
      ["lg", "大"],
    ] as const) {
      items.push({
        label: `${settings.fontSize === value ? "✓ " : ""}字号：${label}`,
        onClick: () => {
          settingsStore.update((s) => {
            s.fontSize = value;
          });
        },
      });
    }
    openMenu(0, 0, items);
  });

  // 跨断点时收起抽屉与「＋」弹层，并按另一套规则恢复导轨显隐
  phoneQuery.addEventListener("change", () => {
    mobileRailOpen = false;
    closeAddSheet();
    applyRailState();
    // 复习按钮的短/长标签是按断点选的，不重跑一次会留着上一侧的写法
    syncFromView();
    requestAnimationFrame(() => canvas.resize());
  });

  newSubjectBtn.addEventListener("click", () => void createSubjectFlow());
  manageBtn.addEventListener("click", () => openManageMenu(manageBtn));

  undoBtn.addEventListener("click", undo);
  redoBtn.addEventListener("click", redo);
  tidyBtn.addEventListener("click", tidyMap);

  shapeBtn.addEventListener("click", () => {
    const current = viewStore.get().layoutMode;
    const rect = shapeBtn.getBoundingClientRect();
    openMenu(
      rect.left,
      rect.bottom + 6,
      LAYOUT_MODES.map((m) => ({
        label: `${current === m.value ? "✓ " : ""}排版：${m.name}`,
        onClick: () => setLayoutMode(m.value),
      })),
    );
  });

  // ── 外观：主题与字号 ──
  function applySettings(s: Settings): void {
    const root = document.documentElement;
    root.dataset.theme = s.theme;
    root.dataset.font = s.fontSize;
    root.style.setProperty("--fs-k", FONT_SCALE[s.fontSize]);
    // 图标画的是「现在是哪一种」，动作交给 title
    themeBtn.innerHTML = "";
    themeBtn.append(icon(s.theme === "dark" ? "moon" : "sun"));
    themeBtn.title = themeActionLabel(s);
    themeBtn.setAttribute("aria-pressed", String(s.theme === "dark"));
    fontSelect.value = s.fontSize;
  }

  /** 深浅色只有这一处口径：顶栏、手机「＋」弹层、更多菜单都调它 */
  function toggleTheme(): void {
    settingsStore.update((s) => {
      s.theme = s.theme === "dark" ? "light" : "dark";
    });
  }

  function themeActionLabel(s: Settings = settingsStore.get()): string {
    return s.theme === "dark" ? "切换到浅色" : "切换到深色";
  }

  themeBtn.addEventListener("click", toggleTheme);

  fontSelect.addEventListener("change", () => {
    const next = fontSelect.value as Settings["fontSize"];
    settingsStore.update((s) => {
      s.fontSize = next;
    });
  });

  settingsStore.subscribe((s) => {
    applySettings(s);
    saver.schedule();
  });

  applySettings(settingsStore.get());

  fitBtn.addEventListener("click", () => canvas.fit());
  zoomInBtn.addEventListener("click", () => canvas.setZoom(canvas.zoom * 1.15));
  zoomOutBtn.addEventListener("click", () => canvas.setZoom(canvas.zoom / 1.15));

  function toggleReview(): void {
    const next = viewStore.get().mode === "edit" ? "review" : "edit";
    cardPeek.close();
    // 遮字态不在视图态里：分开两趟渲的话，第一趟渲的是「按钮已改成退出、卡还没遮」
    batchRender(() => {
      viewStore.update((v) => {
        v.mode = next;
      });
      if (next === "review") activateMask(mask);
      else deactivateMask(mask);
      saver.schedule();
    });
  }

  reviewBtn.addEventListener("click", toggleReview);

  /**
   * 安卓返回键 / 系统返回手势的唯一落点：从最上面那层往下退一格。
   *
   * 顺序照「谁盖在谁上面」排。一格都退不了才返回 false，交给原生继续（有历史就回退，
   * 没有才退出应用）—— 否则用户会觉得返回键坏了，因为第一下总是先收浮层。
   */
  function backOneStep(): boolean {
    if (closeTopDialog()) return true;
    if (cardPeek.isOpen) {
      cardPeek.close();
      return true;
    }
    if (addSheetOpen) {
      closeAddSheet();
      return true;
    }
    if (pasteImport.isOpen) {
      pasteImport.close();
      return true;
    }
    if (contextMenu.isOpen) {
      contextMenu.close();
      return true;
    }
    if (phoneQuery.matches && mobileRailOpen) {
      setMobileRail(false);
      return true;
    }
    if (canvas.cancelEditing()) return true;
    if (noteView.closeStudy()) return true;
    if (noteView.closeSubjectSheet()) return true;
    const st = viewStore.get();
    // 卡库页 → 造卡台（手机两级页面的下层）
    if (st.pane === "note" && phoneQuery.matches && st.notesView === "book") {
      noteView.flush();
      viewStore.update((v) => {
        v.notesView = "home";
      });
      saver.schedule();
      return true;
    }
    if (st.pane === "map" && st.mode === "review") {
      toggleReview();
      return true;
    }
    // 子图也是「下一层页面」：返回键先回章主图，别一步退到桌面
    if (st.pane === "map" && st.current.subMapId) {
      openSubMap(null);
      return true;
    }
    return false;
  }

  // MainActivity 只认这一个全局入口；桌面上用不到（Esc 走的是同一套关闭逻辑）
  (window as unknown as { __mmBack?: () => boolean }).__mmBack = backOneStep;

  // ── 键盘 ──
  window.addEventListener("keydown", (e) => {
    // 弹层自己的 Esc 要赶在「有浮层就全局让路」之前：它没有独立的 keydown 监听
    if (e.key === "Escape" && addSheetOpen) {
      closeAddSheet();
      return;
    }
    if (document.querySelector(".mm-modal-mask, .mm-context-menu, .mm-sheet-mask, .mm-card-peek")) return;

    if (e.key === "Escape" && mobileRailOpen) {
      setMobileRail(false);
      return;
    }

    // target 不一定是元素（programmatic dispatch 会落在 window / document 上），
    // 按 NoteView 的同款写法先判定，别对着非元素调 closest。
    const target = e.target instanceof HTMLElement ? e.target : null;
    const typing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
    const mod = e.ctrlKey || e.metaKey;

    // 正在输入框里打字时，快捷键（含 Ctrl+Z）交给输入框自己处理
    if (typing) return;

    // 撤销 / 重做：两个面板都要能用（笔记的批量导入同样要能退）
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
      return;
    }

    // 以下是画布专属键位
    if (viewStore.get().pane !== "map") return;

    const selected = viewStore.get().selectedNodeId;

    // Ctrl/⌘+B：和编辑器里一样的手感，对选中卡切换加粗
    if (mod && e.key.toLowerCase() === "b") {
      if (!selected) return;
      e.preventDefault();
      toggleBold(selected);
      return;
    }

    if (e.key === "Tab") {
      if (!selected) return;
      e.preventDefault();
      beginChildEditor(selected);
      return;
    }
    if (e.key === "Enter") {
      if (!selected) return;
      e.preventDefault();
      beginSiblingEditor(selected);
      return;
    }
    if (e.key === "F2") {
      if (!selected) return;
      e.preventDefault();
      canvas.startEditNode(selected);
      return;
    }
    if (e.key === "Delete") {
      if (!selected) return;
      e.preventDefault();
      void deleteNode(selected);
      return;
    }
    if (e.key === "Escape") {
      if (viewStore.get().mode === "review") toggleReview();
      else if (selected) selectNode(null);
      else if (viewStore.get().current.subMapId) openSubMap(null);
    }
  });

  // ── 初次渲染 ──
  // 渲染抛错必须留证据：库已经改完、只是这一屏没画对，用户看不出来就会以为「点了没反应」
  const onStoreChange = (): void => {
    try {
      syncFromView();
    } catch (e) {
      reportFailure("界面刷新", e);
      return;
    }
    // 下一趟画干净了，徽标就收起来：常驻一条早就过去的错误，只会教会人忽略它
    if (lastError) {
      lastError = null;
      lastErrorDetail = "";
      paintSaveState();
    }
  };
  dbStore.subscribe(onStoreChange);
  viewStore.subscribe(onStoreChange);
  // 首屏也走同一条兜底：坏档把渲染顶穿时至少徽标立起来，后面的存盘/退出钩子照样挂得上
  onStoreChange();

  /**
   * 开场那几下「适应画布」只在没人动过视野时才补。
   *
   * 补 fit 排到 120ms 和字体就绪之后，是等卡片真量得出尺寸；可慢设备 / 慢字体时
   * 用户多半已经自己拖过图了，这时候再把整张图拉回居中就是「我拖它抢」。
   */
  let viewTouched = false;
  for (const kind of ["pointerdown", "wheel", "touchstart"] as const) {
    mapPane.addEventListener(
      kind,
      () => {
        viewTouched = true;
      },
      { capture: true, passive: true },
    );
  }

  /**
   * 开场「适应画布」：首帧一次 + 等尺寸稳定后最多再补一次
   *
   * 原先排了三趟：0ms、120ms、以及 document.fonts.ready 之后各一趟。每趟 resize()/fit()
   * 都要读 wrap.clientWidth/clientHeight（强制布局）再把整张图重算一遍；而项目字体全是
   * 系统字体（styles/main.css 里没有 @font-face），fonts.ready 那趟基本是白做。
   *
   * 现在：0ms 那趟留着（首帧就得是居中的，删了会先闪一下未适配的画面），
   * 之后的「补量」只跑一次 —— 120ms 与 fonts.ready 谁先到谁执行，另一次看到 done 直接跳过。
   * viewTouched 守卫原样保留（用户已经拖过图就不再抢视野）。
   */
  let refitDone = false;
  /** 尺寸稳定后的补量：只跑一次，且用户动过视野就不抢 */
  const refitOnce = (): void => {
    if (refitDone || viewTouched) return;
    refitDone = true;
    canvas.resize();
    canvas.fit();
    // 缩放标签的副作用不能因为合并弄丢：fit 会改 zoom，标签得跟着走
    zoomLabel.textContent = `${Math.round(canvas.zoom * 100)}%`;
  };

  /** 首帧适配：不等尺寸稳定，保证第一眼看到的是整图而不是左上角 */
  const fitFirstPaint = (): void => {
    requestAnimationFrame(() => {
      setTimeout(() => {
        if (viewTouched) return;
        canvas.resize();
        canvas.fit();
        zoomLabel.textContent = `${Math.round(canvas.zoom * 100)}%`;
      }, 0);
    });
  };

  fitFirstPaint();
  // 等卡片真量得出尺寸的补量，只排一次
  requestAnimationFrame(() => {
    setTimeout(refitOnce, 120);
  });

  if (document.fonts?.ready) {
    // 与 120ms 那趟二选一：字体先就绪就它来补量，慢字体则由 120ms 那趟兜住
    void document.fonts.ready.then(refitOnce);
  }

  // 拖窗口边缘、手机弹出键盘时 resize 每帧连发：合到下一帧一次就够
  let resizeQueued = false;
  window.addEventListener("resize", () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => {
      resizeQueued = false;
      canvas.resize();
    });
  });
  // 笔记那边一抛就把落盘那一步顶掉了，而且正好挑在退出这一刻 —— 改动就这么没了
  window.addEventListener("beforeunload", () => {
    try {
      noteView.flush();
    } finally {
      saver.flush();
    }
  });
  // 安卓 WebView 被系统回收时常常只给 pagehide，不给 beforeunload
  window.addEventListener("pagehide", () => {
    try {
      noteView.flush();
    } finally {
      saver.flush();
      paintSaveState();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      try {
        noteView.flush();
      } finally {
        saver.flush();
      }
    }
  });

  // 事件回调里抛的、Promise 里抛的，兜到最后都落到这里 —— APK 里没有控制台，徽标是唯一的出口
  window.addEventListener("error", (e) => {
    // 图片/脚本这类资源加载失败也会派发 error，那时没有 error 对象，别当成界面故障
    if (!e.error) return;
    reportFailure("出错", e.error);
  });
  window.addEventListener("unhandledrejection", (e) => {
    reportFailure("出错", e.reason);
  });
}

// ─────────────────────────── 存储 ───────────────────────────

function getStorage(): { storage: StorageLike; durable: boolean } {
  try {
    const test = "__mm_test__";
    localStorage.setItem(test, "1");
    localStorage.removeItem(test);
    // Storage 上没有 keys()，用 length/key(i) 现搭一个：坏档留底要靠它清掉历史那一份
    return {
      storage: {
        getItem: (k) => localStorage.getItem(k),
        setItem: (k, v) => void localStorage.setItem(k, v),
        removeItem: (k) => void localStorage.removeItem(k),
        keys: () => {
          const out: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k !== null) out.push(k);
          }
          return out;
        },
      },
      durable: true,
    };
  } catch {
    // 内存兜底只为让界面还能用；必须让用户知道这次改动不会落盘
    const mem = new Map<string, string>();
    return {
      storage: {
        getItem: (k) => mem.get(k) ?? null,
        setItem: (k, v) => void mem.set(k, v),
        removeItem: (k) => void mem.delete(k),
        keys: () => [...mem.keys()],
      },
      durable: false,
    };
  }
}

// 启动
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
