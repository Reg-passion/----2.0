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
  NodeRef,
  Note,
  Settings,
  Subject,
  SubMap,
  ViewState,
} from "../../../packages/core/src/model/db.ts";
import { replaceChildren } from "../../../packages/ui/src/util/dom.ts";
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
  splitTags,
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
import {
  type DbSizeState,
  freshDbBytes,
  markDbChanged,
  trimUndoStack,
} from "../../../packages/core/src/store/undo.ts";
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
  attachAsChildren,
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
  addRefNode,
  axisNodes,
  ensureOverview,
  findRefNode,
  JUMP_DEAD,
  refKey,
  refSite,
  refSource,
  resolveOverview,
  seedChapterAxis,
  sweepOverviewRefs,
  syncOverviewSnapshots,
  type RefIndexCache,
  type ResolvedOverview,
} from "../../../packages/core/src/graph/overview.ts";
import {
  activateMask,
  computeMaskMap,
  createMaskState,
  deactivateMask,
  findCenterId,
  hideAll,
  maskProgress,
  outlinePromptIdSet,
  revealAll,
  revealBranch,
  revealNode,
  setMaskMode,
  toggleDirectChildrenReveal,
} from "../../../packages/core/src/mask/mask.ts";
import {
  addCard,
  assignToChapter,
  cardFromText,
  chaptersOf,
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
  sortCardsByStar,
  toggleCardStar,
  transferCards,
  updateCardAnswer,
  updateCardQuestion,
} from "../../../packages/core/src/notes/notes.ts";
import { applyCardRepairs, type CardRepairOp } from "../../../packages/core/src/notes/repair.ts";
import {
  REVIEW_STORAGE_KEY,
  applyReviewResult,
  enrollCards,
  mergeReviewEntriesOnDedupe,
  normalizeReviewBook,
  selectDueCardIds,
  selectStuckCardIds,
  todayDayStr,
  unenrolledCardIds,
  type ReviewBook,
} from "../../../packages/core/src/notes/reviewSchedule.ts";
import {
  applyDuplicateMerge,
  type DedupeMergeChoice,
} from "../../../packages/core/src/notes/dedupe.ts";
import {
  cardIdsOf,
  cardsOfNode,
  dropCardRefs,
  setNodeCards,
} from "../../../packages/core/src/notes/links.ts";
import {
  lineBlockToCard,
  type ParsedBlock,
  type PasteMode,
} from "../../../packages/core/src/import/paste.ts";
import { searchAll, type SearchResult } from "../../../packages/core/src/search/search.ts";
import { CanvasView } from "../../../packages/ui/src/canvas/CanvasView.ts";
import type {
  CanvasViewSnapshot,
  InlineEditCommit,
  InlineEditNext,
  NodeCardsAnchor,
} from "../../../packages/ui/src/canvas/CanvasView.ts";
import { CardPeek } from "../../../packages/ui/src/note/CardPeek.ts";
import { openCardPicker } from "../../../packages/ui/src/note/CardPicker.ts";
import {
  openRefPicker,
  type RefPickSource,
} from "../../../packages/ui/src/canvas/RefPicker.ts";
import { pickJumpTarget } from "../../../packages/ui/src/canvas/JumpPicker.ts";
import { NoteView } from "../../../packages/ui/src/note/NoteView.ts";
import { ContextMenu, type MenuItem } from "../../../packages/ui/src/ui/ContextMenu.ts";
import { PasteImport } from "../../../packages/ui/src/ui/PasteImport.ts";
import { GlobalSearch } from "../../../packages/ui/src/ui/GlobalSearch.ts";
import { focusableIn } from "../../../packages/ui/src/ui/a11y.ts";
import { closeTopLayer, pushLayer, removeLayer } from "../../../packages/ui/src/ui/layerStack.ts";
import {
  alertDialog,
  askSideBlocks,
  askText,
  choiceDialog,
  confirmDialog,
  showTextDialog,
} from "../../../packages/ui/src/ui/dialogs.ts";
import { copyText, saveTextFile } from "../../../packages/ui/src/ui/exportFile.ts";
import {
  enterChapterScope,
  layoutFor,
  rememberLayout,
  setScope,
  type ScopeTarget,
} from "./scope.ts";
import { addChapterToSubject } from "./newChapter.ts";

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
  | "moon"
  | "search";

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
  search: ["M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z", "m15 15 4.5 4.5"],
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

/** 第四档只在关联总图上出现：章主图没有时间轴，给了也用不上 */
const TIMELINE_MODE: (typeof LAYOUT_MODES)[number] = {
  value: "timeline",
  name: "时间线",
  hint: "时间节点横排成一条主轴，各段知识点垂在自己下面",
};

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
        sides: ["中心卡 · 题干"],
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
  if (loaded.absent) {
    // 键根本不存在：第一次打开，回示例库
    initialDB = demoDB();
  } else if (!loaded.ok) {
    // 解析失败：loadJSON 已经把原始字节留底（.broken-…）并给出原因，这里只负责退回示例库。
    // 原字节没丢 —— 它在留底键里；下次导入前先从那儿捞回来。
    initialDB = demoDB();
  } else if (loaded.parsedNull) {
    // 存了 JSON 字面量 null：不是「没存档」，当坏档留底，别让首次保存把原字节覆盖
    initialDB = stashUnreadable("存档内容为空（null）");
  } else if (isFutureVersion(loaded.value)) {
    // 比当前 app 更高版本的存档：当前版本读不懂它，写回去就是降级覆盖
    initialDB = stashUnreadable("这份存档来自更高版本的应用，当前版本打不开");
  } else if (isDBLike(loaded.value)) {
    initialDB = normalizeDB(loaded.value);
  } else {
    // JSON 能解析、结构却认不出来
    initialDB = stashUnreadable("存档结构认不出来");
  }

  const loadedView = loadJSON<unknown>(storage, KEYS.view);
  if (!loadedView.ok && loadedView.error) queueAlert(loadedView.error, "视图存档读不出来");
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

  /**
   * 每章各记一份排版形状
   *
   * 之前只用一个 chapterLayoutMode 变量：A 章设成 down，切到 B 章也跟着 down。
   * 现在按 `学科|章` 分开放，没来过的章用默认 right（时间线是总图专属档，不进这张表）。
   */
  const chapterLayoutModes = new Map<string, ViewState["layoutMode"]>();
  function rememberChapterLayout(c: ViewState["current"], mode: ViewState["layoutMode"]): void {
    rememberLayout(chapterLayoutModes, c, mode);
  }
  function chapterLayoutFor(c: ViewState["current"]): ViewState["layoutMode"] {
    return layoutFor(chapterLayoutModes, c);
  }
  if (initialView.current.overview !== 1) {
    rememberChapterLayout(initialView.current, initialView.layoutMode);
  }

  // 设置是独立存档：值认不出来就默默回默认（主题字号而已），但**读不出来要说一声** ——
  // db / view 两档都有告警，只有设置是哑的，用户只会以为设置被谁改了。
  const loadedSettings = loadJSON<unknown>(storage, KEYS.settings);
  if (!loadedSettings.ok && loadedSettings.error) {
    queueAlert(loadedSettings.error, "设置读不出来");
  } else if (loadedSettings.parsedNull) {
    queueAlert("设置存档内容为空（null），已回默认设置。", "设置读不出来");
  }
  const initialSettings = normalizeSettings(loadedSettings.ok ? loadedSettings.value : null);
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
  /**
   * ★ stale：库改了，这个尺寸就作数。
   *
   *   存盘有 400ms 防抖，大改动之后到下次存盘之间，量到的还是改之前的尺寸 ——
   *   库已经胀了一倍，撤销预算却还按老尺寸放行，历史栈就会超出堆预算
   *   （一步是一份整库对象图，手机上超预算就是 OOM）。
   *   标成过期后，裁剪前现量一次（见 trimUndo）。
   */
  const dbSize: DbSizeState = { bytes: 0, stale: false };
  const saver = createDebouncedSaver((dirtyKeys: ReadonlySet<SaveKey>) => {
    try {
      // 只写这一趟脏的键：点一下卡片只该写 view 那几十字节，不该把整库重序列化一遍。
      // 三个键仍然各写各的，绝不混库（见 persist.ts 顶部铁律）。
      if (dirtyKeys.has("db")) {
        // 只有真要写库时才量长度，量一次顺手把真值交给撤销预算
        dbSize.bytes = saveJSONMeasured(storage, KEYS.db, dbStore.get());
        // 刚量的就是最新的：预算不用再现量
        dbSize.stale = false;
        // 预算按刚量到的真值收紧两栈（redo 之前不受控，大库重做链会一路吃内存）
        trimUndoStack(undoStacks.map, dbSize.bytes);
        trimUndoStack(redoStacks.map, dbSize.bytes);
        trimUndoStack(undoStacks.note, dbSize.bytes);
        trimUndoStack(redoStacks.note, dbSize.bytes);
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
  // 导图与笔记各一条栈：在笔记页按 Ctrl+Z 不该把上一次导图操作退掉
  type UndoScope = "map" | "note";
  const undoStacks: Record<UndoScope, HistoryStep[]> = { map: [], note: [] };
  const redoStacks: Record<UndoScope, HistoryStep[]> = { map: [], note: [] };
  const activeUndoScope = (): UndoScope => (viewStore.get().pane === "note" ? "note" : "map");

  // ── 当前定位 ──
  /** 切到某科时造卡台默认落到哪一章：第一枚章；没章 → null（界面引导建章） */
  function defaultDeckChapter(subject: Subject): string | null {
    const book = notebookOf(subject);
    return book ? chaptersOf(book)[0]?.id ?? null : subject.order[0] ?? null;
  }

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

  /**
   * 正在看学科级关联总图
   *
   * 总图是第四个作用域（学科 / 章主图 / 子图之外），chapterId 仍记着来路，
   * 退出时回那一章 —— 所以判定只看这个标记，不看 chapterId 是否为空。
   */
  function overviewNow(): boolean {
    return viewStore.get().current.overview === 1;
  }

  function mapNow(db: DB = dbStore.get()): MapDoc | null {
    if (overviewNow()) return subjectNow(db)?.overview ?? null;
    const chapter = chapterNow(db);
    if (!chapter) return null;
    const subId = viewStore.get().current.subMapId;
    return (subId ? chapter.subMaps[subId] : null) ?? chapter.map;
  }

  /**
   * 引用索引缓存：按库的身份挂住
   *
   * 总图上的引用卡要现读源卡，源卡又散在各个学科的章和子图里，
   * 所以每解析一次引用就得给那个源学科建一遍全量节点索引。
   * 库一写整份克隆一遍，索引就跟着作废；这里按「库对象身份」挂着：
   * 库没变（选中一张卡、切模式、滚动这类只改视图的刷新）就复用同一份索引，
   * 库一换（写库、撤销、导入）自动重建 —— 不会拿旧库的节点去当新的用。
   */
  let refIndexByDb: { db: DB; cache: RefIndexCache } | null = null;

  function refIndexCache(db: DB): RefIndexCache {
    if (!refIndexByDb || refIndexByDb.db !== db) refIndexByDb = { db, cache: new Map() };
    return refIndexByDb.cache;
  }

  /**
   * 内容该写进哪张卡
   *
   * 总图上的引用节点是源卡的一个视图：改字 / 改答案 / 改加粗都落到源卡，
   * 两边才是同一份内容。位置、折叠、是不是时间节点仍是总图自己的事。
   * 源卡已经被删（sweep 还没跑到）时就写它自己，那张卡此刻已是普通卡。
   * 本地快照不用在这儿管：mutateDB 收尾时统一刷。
   */
  function contentNode(db: DB, id: string): Node | null {
    const node = mapNow(db)?.nodes.find((n) => n.id === id) ?? null;
    if (!node?.ref) return node;
    // 当前学科就是「引用方」：ref 指向别的学科时 ownerOf 会拿 db 去查源学科，
    // 指向本学科时就是它自己（overview.ts 的 ownerOf）
    const subject = subjectNow(db);
    // db 要传：总图能引用别的学科的卡，只拿本学科去查会把跨科引用当成死引用
    return (subject ? refSource(subject, node.ref, db, refIndexCache(db)) : null) ?? node;
  }

  /** 读内容用的那张卡：引用节点读源卡，菜单上的加粗 / 答案 / 卡片数才不会是旧快照 */
  function liveNode(id: string): Node | null {
    return contentNode(dbStore.get(), id);
  }

  /**
   * 节点内容所在的那一科
   *
   * 总图上的引用节点内容来自源卡，卡片挂在源卡所属那一科的卡库里；
   * 拿当前正在看的那一科去查卡库，跨科引用就查不到卡。
   * 源卡已经不在时内容退回本地快照，仍算当前这一科。
   */
  function subjectOfNode(id: string, db: DB = dbStore.get()): Subject | null {
    const cur = subjectNow(db);
    const node = mapNow(db)?.nodes.find((n) => n.id === id) ?? null;
    if (node?.ref?.subjectId && cur && node.ref.subjectId !== cur.id) {
      const owner = db.subjects[node.ref.subjectId] ?? null;
      if (owner && refSource(cur, node.ref, db, refIndexCache(db))) return owner;
    }
    return cur;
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
    // 总图是惰性建的：撤销回到「还没画过总图」的那一步时，这个标记要跟着退掉，
    // 否则画面停在一份不存在的图上，加节点也会被当成「还没有章」。
    const over = v.current.overview === 1 && subject?.overview ? 1 : null;
    const doc = over ? subject!.overview! : fid && chapter ? chapter.subMaps[fid] : chapter?.map;
    const sel = v.selectedNodeId;
    const selOk = sel && doc?.nodes.some((n) => n.id === sel) ? sel : null;

    if (
      sid !== v.current.subjectId ||
      cid !== v.current.chapterId ||
      fid !== v.current.subMapId ||
      over !== (v.current.overview ?? null) ||
      selOk !== v.selectedNodeId
    ) {
      viewStore.update((draft) => {
        const scopeChanged =
          sid !== draft.current.subjectId ||
          cid !== draft.current.chapterId ||
          fid !== draft.current.subMapId ||
          over !== (draft.current.overview ?? null);
        if (scopeChanged) rememberChapterLayout(draft.current, draft.layoutMode);
        // 浅拷贝模式下嵌套对象必须整个换新，不能原地改（见 createStore 的 CloneMode）
        const nextCurrent: ViewState["current"] = {
          subjectId: sid,
          chapterId: cid,
          subMapId: over ? null : fid,
          ...(over ? { overview: 1 as const } : {}),
        };
        if (scopeChanged) {
          setScope(draft, nextCurrent, chapterLayoutModes, {
            overview: over === 1,
            focusNodeId: selOk,
          });
        } else {
          draft.current = nextCurrent;
          draft.selectedNodeId = selOk;
        }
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

  /**
   * 收掉「出错了」这一档徽标
   *
   * 徽标三档里只有「出错了」是过去式（存不进去 / 没在存 是眼下还在发生的状态，
   * 清掉等于骗人），所以只有这一档会在这里收起来。收起来的时机有两处：
   *   - 真画成功一趟（renderNow 跑到底）→ 上一屏的问题已经过去了
   *   - 用户点开徽标看完详情 → 他已经知道了
   */
  function clearLastError(): void {
    if (!lastError) return;
    lastError = null;
    lastErrorDetail = "";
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
    ).then(() => {
      // 用户点开看过详情 = 已知晓：「出错了」这一档收到这里
      // （存盘那两档不受影响：paintSaveState 里它们各有各的档位，不靠 lastError 显示）
      clearLastError();
    });
  });

  const spacer = document.createElement("div");
  spacer.className = "mm-spacer";

  const searchBtn = document.createElement("button");
  searchBtn.type = "button";
  searchBtn.className = "mm-btn mm-search-btn";
  searchBtn.title = "搜索节点和卡片（Ctrl+K）";
  searchBtn.setAttribute("aria-label", "全局搜索");
  const searchBtnLabel = document.createElement("span");
  searchBtnLabel.className = "mm-btn-label";
  searchBtnLabel.textContent = "搜索";
  searchBtn.append(icon("search"), searchBtnLabel);
  searchBtn.addEventListener("click", () => openGlobalSearch());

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
  topbar.append(railToggle, brand, tabs, crumb, saveState, spacer, searchBtn, reviewBtn, tools);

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

  const maskModeSel = document.createElement("select");
  maskModeSel.className = "mm-mask-mode-sel";
  maskModeSel.dataset.role = "mask-mode";
  maskModeSel.title = "复习遮罩方式：全遮抽背 / 露出一级目录骨架";
  maskModeSel.setAttribute("aria-label", "复习遮罩方式");
  const optMaskAll = document.createElement("option");
  optMaskAll.value = "maskAll";
  optMaskAll.textContent = "全遮抽背";
  const optOutline1 = document.createElement("option");
  optOutline1.value = "outline1";
  optOutline1.textContent = "露一级目录";
  maskModeSel.append(optMaskAll, optOutline1);
  maskModeSel.addEventListener("change", () => {
    setMaskMode(mask, maskModeSel.value === "outline1" ? "outline1" : "maskAll");
    syncFromView();
  });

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

  maskToolbar.append(maskModeSel, maskAllBtn, revealAllBtn, maskInfo, maskHint);

  // 关联总图的常驻操作条：这条图怎么长起来，得一眼看得见，不能埋在右键菜单里。
  // 复习时整条收掉 —— 抽背现场不该同时是编辑现场（和手机上那颗 ＋ 同一套口径）。
  const overviewBar = document.createElement("div");
  overviewBar.className = "mm-overview-bar";
  overviewBar.style.display = "none";

  const axisAddBtn = document.createElement("button");
  axisAddBtn.type = "button";
  axisAddBtn.className = "mm-btn";
  axisAddBtn.append(icon("plus"));
  const axisAddLabel = document.createElement("span");
  axisAddLabel.textContent = "时间节点";
  axisAddBtn.append(axisAddLabel);
  axisAddBtn.title = "在时间轴最右边加一段时期";
  axisAddBtn.addEventListener("click", () => beginAxisEditor());

  const refPickBtn = document.createElement("button");
  refPickBtn.type = "button";
  refPickBtn.className = "mm-btn primary";
  refPickBtn.textContent = "挑知识点";
  refPickBtn.title = "从各章的导图里挑知识点，挂到某一段时期下面";
  refPickBtn.addEventListener("click", () => {
    // 选中一段时期就默认挂它下面，没选就让挑选器里再挑
    const sel = viewStore.get().selectedNodeId;
    const map = mapNow();
    const node = sel ? map?.nodes.find((n) => n.id === sel) : null;
    void pickRefsForOverview(node?.axis ? node.id : null);
  });

  const seedAxisBtn = document.createElement("button");
  seedAxisBtn.type = "button";
  seedAxisBtn.className = "mm-btn";
  seedAxisBtn.textContent = "按章节铺时间线";
  seedAxisBtn.title = "一章一段先铺出一条轴，再把时期名改成真正的阶段";
  seedAxisBtn.addEventListener("click", () => seedTimeline());

  const overviewHint = document.createElement("span");
  overviewHint.className = "mm-overview-hint";
  overviewHint.textContent = "拖时期卡换先后 · 点卡片上的章名回到源章";

  overviewBar.append(axisAddBtn, refPickBtn, seedAxisBtn, overviewHint);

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

  mapPane.append(maskToolbar, overviewBar, emptyHint);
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

  // 进子图 / 关联总图后的常驻出口：回上一层不再需要翻目录。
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
  mapUpBtn.addEventListener("click", () => {
    if (overviewNow()) exitOverview();
    else openSubMap(null);
  });
  mapPane.append(mapUpBtn);

  // 章 / 子图里回总图的第二个出口：点一下就回总线，不必翻导轨找学科行
  const mapBusBtn = document.createElement("button");
  mapBusBtn.type = "button";
  mapBusBtn.className = "mm-map-up mm-map-bus";
  mapBusBtn.title = "回到关联总图";
  mapBusBtn.setAttribute("aria-label", "回到关联总图");
  const mapBusLabel = document.createElement("span");
  mapBusLabel.textContent = "总图";
  mapBusBtn.append(icon("back"), mapBusLabel);
  mapBusBtn.style.display = "none";
  mapBusBtn.addEventListener("click", () => openOverview());
  mapPane.append(mapBusBtn);

  const railScrim = document.createElement("div");
  railScrim.className = "mm-rail-scrim";
  railScrim.setAttribute("aria-hidden", "true");

  document.body.append(topbar, main, railScrim, mobileBar);

  // 构建指纹：界面上看得见当前这一版是哪次构建；页面自己再拿 build.json 比对一次，
  // 发现服务器已有更新的构建就提示刷新（只认指纹，不看版本号）。
  const buildId = document.querySelector<HTMLMetaElement>('meta[name="mm-build"]')?.content ?? "";
  if (buildId) {
    const buildBadge = document.createElement("span");
    buildBadge.className = "mm-build-badge";
    buildBadge.textContent = `构建 ${buildId}`;
    // 手机上它缩成一个小圆点（CSS 里 text-indent 把字挪出视口），完整指纹从 title 与
    // aria-label 读 —— 所以 aria-label 不能丢，否则读屏只剩一个空 span。
    buildBadge.title = `构建 ${buildId}`;
    buildBadge.setAttribute("aria-label", `构建 ${buildId}`);
    topbar.append(buildBadge);
    // 启动时比一次，之后页面长时间开着再切回可见时也会复查（3 分钟内节流），
    // 点右上角构建角标可立即手动查一次。本地 file:// 或离线无 build.json 时静默忽略。
    let lastBuildCheckAt = 0;
    let buildCheckInflight = false;
    const checkBuildFreshness = (force = false): void => {
      if (document.querySelector(".mm-build-stale")) return;
      const now = Date.now();
      if (!force && now - lastBuildCheckAt < 3 * 60 * 1000) return;
      if (buildCheckInflight) return;
      lastBuildCheckAt = now;
      buildCheckInflight = true;
      fetch(`./build.json?t=${now}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((info: unknown) => {
          buildCheckInflight = false;
          const latest =
            info && typeof info === "object" && typeof (info as { id?: unknown }).id === "string"
              ? (info as { id: string }).id
              : "";
          if (!latest || latest === buildId || document.querySelector(".mm-build-stale")) return;
          const bar = document.createElement("div");
          bar.className = "mm-build-stale";
          bar.setAttribute("role", "alert");
          bar.textContent = `页面是旧构建 ${buildId}，最新构建是 ${latest}。`;
          const refresh = document.createElement("button");
          refresh.type = "button";
          refresh.className = "mm-build-refresh";
          refresh.textContent = "刷新页面";
          refresh.addEventListener("click", () => location.reload());
          bar.append(refresh);
          document.body.append(bar);
        })
        .catch(() => {
          buildCheckInflight = false;
          lastBuildCheckAt = 0; // 网络抖一下失败后允许下次切回页面马上重试
        });
    };
    buildBadge.style.cursor = "pointer";
    buildBadge.title = `构建 ${buildId}（点击检查是否有新版本）`;
    buildBadge.addEventListener("click", () => checkBuildFreshness(true));
    checkBuildFreshness(true);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") checkBuildFreshness(false);
    });
  }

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
          const m = mapNow(db);
          const n = m?.nodes.find((item) => item.id === id);
          if (!m || !n || (n.x === x && n.y === y)) return;
          n.x = x;
          n.y = y;
          // 拖时期卡 = 换先后。落点只定顺序，整条轴按新顺序重排一遍：
          // 主轴始终是一条直线，段内的卡跟着自己的时期走，两段也不会挤在一起。
          // 时间线本来就是自动大纲档，这里和「整理排版」同一套口径。
          if (n.axis === 1 && viewStore.get().layoutMode === "timeline") reflowTimeline(m);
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
        if (!overviewNow() && chapterNow()?.subMaps[childId]) openSubMap(childId);
      },
      onCreateLinks: (from, targets) => createRelationLinks(from, targets),
      onCreateChildAt: (parentId, x, y) => {
        if (!mapNow()) return;
        canvas.startNewNode(x, y, parentId);
      },
      onAttachChild: (parentId, childId) => attachChild(parentId, childId),
      onAttachChildren: (parentId, childIds) => attachChildren(parentId, childIds),
      onLinkContextMenu: (from, to, clientX, clientY) =>
        openLinkMenu(from, to, clientX, clientY),
      onRevealNode: (id) => {
        const map = mapNow();
        const node = map?.nodes.find((n) => n.id === id);
        // 时期卡本身不遮，点它 = 把这一段下面的知识点一次揭示；
        // 其他遮卡只揭示自己，点它下面的子卡再展开整支（误点整段等于送答案）。
        if (map && node?.axis === 1) revealBranch(mask, map, id);
        else revealNode(mask, id);
        syncFromView();
      },
      onRevealBranch: (id) => {
        const map = mapNow();
        if (map) revealBranch(mask, map, id);
        syncFromView();
      },
      onReviewOutlineClick: (id) => {
        const map = mapNow();
        if (map) toggleDirectChildrenReveal(mask, map, id);
        syncFromView();
      },
      onInlineEditCommit: (edit) => commitInlineEdit(edit),
    },
  });

  if (viewStore.get().mode === "review") activateMask(mask);

  // ── 卡库模块 ──
  // 回炉排期独立存 mindmap2-review-v1：不进内容库、不占内容 Ctrl+Z 撤销栈、不参与备份合并冲突；
  // 卡被删了对应的排期项无害留存（选队列时只扫现存卡 id），以后同 id 恢复时排期也还在。
  let reviewBook: ReviewBook = (() => {
    try {
      const raw = storage.getItem(REVIEW_STORAGE_KEY);
      return normalizeReviewBook(raw ? JSON.parse(raw) : null);
    } catch {
      return normalizeReviewBook(null);
    }
  })();
  const saveReviewBook = (): void => {
    try {
      storage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(reviewBook));
    } catch {
      // 存储满或被禁用时本轮排期留在内存里跑完，下次写库再尝试落盘
    }
  };
  const reviewScopeCards = (subjectId: string, chapterId: string | null) => {
    const note = noteOf(subjectId);
    if (!note) return [];
    return chapterId ? note.cards.filter((c) => c.chapterId === chapterId) : note.cards;
  };

  const noteView = new NoteView({
    root: main,
    callbacks: {
      onSelectSubject: (sid) => {
        const subject = dbStore.get().subjects[sid];
        if (!subject) return;
        noteView.flush();
        // 只切科目不换页：造卡台始终是笔记首页
        viewStore.update((v) => {
          enterChapterScope(
            v,
            { subjectId: sid, chapterId: subject.order[0] ?? null, subMapId: null },
            chapterLayoutModes,
          );
          // 造卡台落到这一科的默认章（没有章 = 还没选，界面会引导建章）
          v.noteChapter = defaultDeckChapter(subject);
        });
        saver.schedule("view");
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
        saver.schedule("view");
      },
      onOpenCards: () => {
        noteView.flush();
        viewStore.update((v) => {
          v.notesView = "book";
        });
        saver.schedule("view");
      },
      onSaveCard: (question, answer, type, subjectId, chapterId) => {
        mutateDB((db) => {
          // 用造卡台发起那一刻的科，不用 subjectNow()：飞卡动画里用户可能已经切了科
          const subject = db.subjects[subjectId];
          if (!subject) return;
          const book = ensureNotebook(subject);
          // 新卡一律落进选中的章；章已被删 / 没选 → 不落未分章，直接放弃
          if (!chapterId || !chaptersOf(book).some((ch) => ch.id === chapterId)) return;
          const card = createCard(question, answer, type);
          book.cards.push(card);
          assignToChapter(book, [card.id], chapterId);
          book.updatedAt = Date.now();
        }, false);
      },
      onSelectDeckChapter: (chapterId) => {
        viewStore.update((v) => {
          v.noteChapter = chapterId;
        });
        saver.schedule("view");
      },
      onAddCard: (type, chapterId) => {
        mutateDB((db) => {
          const subject = subjectNow(db);
          if (!subject) return;
          const book = ensureNotebook(subject);
          if (!chapterId || !chaptersOf(book).some((ch) => ch.id === chapterId)) return;
          const card = addCard(book, "", "", type);
          assignToChapter(book, [card.id], chapterId);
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
      onSortCardsByStar: (subjectId) => {
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) sortCardsByStar(note);
        }, false);
      },
      onRepairCards: (ops: CardRepairOp[], subjectId: string): number => {
        let changed = 0;
        // 记撤销（record 默认 true）：批量修复必须能 Ctrl+Z 一步整批退回
        mutateDB((db) => {
          const note = noteOf(subjectId, db);
          if (note) changed = applyCardRepairs(note, ops);
        });
        return changed;
      },
      onMergeDuplicateCards: (
        choices: DedupeMergeChoice[],
        subjectId: string,
      ): { removedCards: number; migratedRefs: number } => {
        let out = { removedCards: 0, migratedRefs: 0, removedIds: [] as string[] };
        // 记撤销（record 默认 true）：先搬节点挂卡引用再删卡全在这一次 draft 里，Ctrl+Z 一步整体退回
        mutateDB((db) => {
          const subject = subjectOf(subjectId, db);
          const note = noteOf(subjectId, db);
          if (!subject || !note) return;
          out = applyDuplicateMerge(note, subject, choices);
        });
        if (out.removedCards > 0) {
          cardPeek.close();
          // 回炉排期（独立存储）同步并到各组保留卡名下：不丢卡壳记录、不推迟到期
          const removedSet = new Set(out.removedIds);
          for (const ch of choices) {
            const mine = ch.removeIds.filter((id) => removedSet.has(id));
            if (mine.length) {
              reviewBook = mergeReviewEntriesOnDedupe(reviewBook, ch.keepId, mine);
            }
          }
          saveReviewBook();
        }
        return { removedCards: out.removedCards, migratedRefs: out.migratedRefs };
      },
      onReviewSummary: (subjectId: string, chapterId: string | null) => {
        const cards = reviewScopeCards(subjectId, chapterId);
        const today = todayDayStr();
        return {
          due: selectDueCardIds(reviewBook, cards, today).length,
          stuck: selectStuckCardIds(reviewBook, cards).length,
          unenrolled: unenrolledCardIds(reviewBook, cards).length,
        };
      },
      onGetReviewIds: (subjectId: string, chapterId: string | null, mode: "due" | "stuck") => {
        const cards = reviewScopeCards(subjectId, chapterId);
        const today = todayDayStr();
        return mode === "due"
          ? selectDueCardIds(reviewBook, cards, today)
          : selectStuckCardIds(reviewBook, cards);
      },
      onRecordReview: (cardId: string, result: "known" | "stuck", subjectId: string) => {
        const note = noteOf(subjectId);
        if (!note || !note.cards.some((c) => c.id === cardId)) return;
        reviewBook = applyReviewResult(reviewBook, cardId, result, todayDayStr());
        saveReviewBook();
      },
      onEnrollReview: (subjectId: string, chapterId: string | null, when: "today" | "tomorrow") => {
        const cards = reviewScopeCards(subjectId, chapterId);
        const ids = unenrolledCardIds(reviewBook, cards);
        reviewBook = enrollCards(reviewBook, ids, todayDayStr(), when);
        saveReviewBook();
        return ids.length;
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
      onTransferCards: (cardIds, targetSubjectId, mode, subjectId) => {
        let moved = 0;
        mutateDB((db) => {
          const from = subjectOf(subjectId, db);
          const to = subjectOf(targetSubjectId, db);
          if (!from || !to || from === to) return;
          const source = notebookOf(from);
          if (!source) return;
          const ids = cardIds.filter((id) => source.cards.some((card) => card.id === id));
          if (ids.length === 0) return;
          moved = transferCards(source, ensureNotebook(to), ids, mode);
          // 转移走的卡不再属于本科：导图节点上的引用一并摘掉，不留悬空 id。
          // 复制时源库原样保留，源科目节点上的关联当然也不能动。
          if (mode === "move" && moved > 0) {
            for (const id of ids) dropCardRefs(from, id);
          }
        }, false);
        return moved;
      },
      onImport: (chapterId) => importIntoNote(chapterId),
    },
  });

  // ── 浮层 ──
  const contextMenu = new ContextMenu();
  const pasteImport = new PasteImport();
  const cardPeek = new CardPeek();
  const globalSearch = new GlobalSearch({
    search: (query) => {
      const db = dbStore.get();
      if (!query.trim()) return { items: [], nodeTotal: 0, cardTotal: 0 };
      const out = searchAll(db, query, SEARCH_LIMIT);
      return out;
    },
    onPick: (hit) => openSearchResult(hit),
  });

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
    // ★ 预算按「改完」的库算：库刚改过（dbSize.stale）就现量一次 ——
    //   否则 400ms 存盘窗口里还在按改之前的尺寸放行，历史栈会超出堆预算。
    const bytes = freshDbBytes(dbSize, () => JSON.stringify(dbStore.get()).length);
    trimUndoStack(undoStacks.map, bytes);
    trimUndoStack(undoStacks.note, bytes);
    trimUndoStack(redoStacks.map, bytes);
    trimUndoStack(redoStacks.note, bytes);
  }

  /** 导入 / 整库替换后立即重新量一次，让撤销预算按新库收紧，不等 400ms 存盘 */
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

  /**
   * 深比较（只用于 JSON 安全数据）
   *
   * 遇到第一处不同就返回，不分配整库字符串；空操作才走完整棵树。
   */
  function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (!sameValue(a[i], b[i])) return false;
      }
      return true;
    }
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    let countA = 0;
    for (const k in ao) {
      if (!Object.prototype.hasOwnProperty.call(ao, k)) continue;
      countA += 1;
      if (!Object.prototype.hasOwnProperty.call(bo, k)) return false;
      if (!sameValue(ao[k], bo[k])) return false;
    }
    let countB = 0;
    for (const k in bo) {
      if (Object.prototype.hasOwnProperty.call(bo, k)) countB += 1;
    }
    return countA === countB;
  }

  function mutateDB(recipe: (db: DB) => void, record = true): boolean {
    const before = dbStore.get();
    // 历史里的折叠态必须是「改之前」那一份：toggleFold 之类的动作会先改折叠字典再改库，
    // 到这里再取就只剩改完后的状态，撤销回来卡片坐标对、折叠却还折着
    const collapsedBefore = viewStore.get().collapsed;
    const scope = activeUndoScope();
    let changed = false;
    // 渲染要按栈里有没有东西来决定撤销键可用态；一圈 batchRender 把「改库 + 记账」
    // 合并成一次刷新，记账挪到确认有变更之后，空操作不再入栈也不再清 redo
    batchRender(() => {
      dbStore.update((db) => {
        recipe(db);
        // ★ 「变了没有」和「要不要记历史」是两件事，这里分开：
        //   变了没有 → 决定要不要刷总图快照、要不要落盘（两条路径都要判）
        //   要不要记历史 → 只由 record 决定
        // 以前写的是 `!record || !sameValue(db, before)`：record=false（逐字笔记提交）
        // 时 changed 恒为 true，于是每次按键都会白刷一遍全学科总图快照 + 强制落盘整库，
        // recipe 早退的空操作（笔记找不到、点同一个章节）也照样走全套。
        changed = !sameValue(db, before);
        // 空操作返回 false 让 store 丢弃 draft：保持原 db 引用（引用相等缓存不失效）且不触发订阅刷新
        if (!changed) return false;
        // ★ 库变了：之前量到的整库尺寸就作数了（存盘有 400ms 防抖，这期间量到的还是旧尺寸）。
        //   标一下过期，裁剪历史栈时现量一次，预算按改完的尺寸算。
        markDbChanged(dbSize);
        // 内容写入的收口处：总图上引用卡的兜底快照跟着刷成最后一稿。
        // 各科都刷 —— 跨科搬卡时改的是别人那一科的源卡；索引缓存整趟共用，
        // 每个源学科只建一次节点索引。
        const indexCache: RefIndexCache = new Map();
        for (const sid of db.subjectOrder) {
          const s = db.subjects[sid];
          if (s?.overview) syncOverviewSnapshots(s, db, indexCache);
        }
      });
      if (record && changed) pushHistory({ db: before, collapsed: collapsedBefore }, scope);
    });
    if (changed) saver.schedule("db");
    return changed;
  }

  /**
   * 全库总图清一遍死引用
   *
   * 删卡 / 删章 / 删子图 / 删学科都可能把别人总图里的引用打断 —— 不只本学科那份，
   * 别的学科的总图也可能引用了刚删掉的东西，所以按全库扫，不只看当前这一科。
   */
  function sweepAllOverviews(db: DB): void {
    const indexCache: RefIndexCache = new Map();
    for (const sid of db.subjectOrder) {
      const s = db.subjects[sid];
      if (s?.overview) sweepOverviewRefs(s, db, indexCache);
    }
  }

  function restoreDB(step: HistoryStep): void {
    batchRender(() => {
      dbStore.update((db) => {
        db.schemaVersion = step.db.schemaVersion;
        db.subjects = step.db.subjects;
        db.subjectOrder = step.db.subjectOrder;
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
      collapsed: viewStore.get().collapsed,
    });
    canvas.startNewNode(pos.x, pos.y, parentId);
  }

  function beginSiblingEditor(siblingId: string): void {
    const map = mapNow();
    if (!map || !map.nodes.some((n) => n.id === siblingId)) return;
    // 邻接表建一次就够：算父节点和算落位都用它，别建两遍（大图上每遍都要扫全图）
    const adj = buildAdjacency(map);
    const parentId = adj.parents.get(siblingId)?.[0] ?? null;
    const pos = suggestSiblingPosition(map, siblingId, {
      sizes: canvas.cardSizes(),
      mode: viewStore.get().layoutMode,
      collapsed: viewStore.get().collapsed,
      adj,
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
          ...(edit.axis ? { axis: 1 as const, bold: 1 as const } : {}),
        });
        if (edit.parentId && m.nodes.some((n) => n.id === edit.parentId)) {
          m.links.push({ from: edit.parentId, to: id });
        }
        // 新加的一段时期：按整段子树的宽度让位，别贴着上一段的卡
        if (edit.axis && viewStore.get().layoutMode === "timeline") reflowTimeline(m);
      });
      selectNode(id);
    } else {
      const current = mapNow()?.nodes.find((n) => n.id === nodeId);
      if (!current) return null;
      // 编辑器里装的是源卡的当前文字，快照可能已经旧了：比的是源卡，
      // 否则「双击打开又原样关掉」也会被当成一次改动，白占一步撤销。
      const subject = subjectNow();
      const live =
        (current.ref && subject ? refSource(subject, current.ref, dbStore.get(), refIndexCache(dbStore.get())) : null) ?? current;
      if (live.text !== edit.text) {
        mutateDB((db) => {
          // 引用节点改字改的是源卡：总图上显示的本来就是源卡的文字
          const n = contentNode(db, nodeId!);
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
        collapsed: viewStore.get().collapsed,
      });
      return { x: pos.x, y: pos.y, parentId: nodeId };
    }

    // 在轴上敲回车 = 接着写下一段时期，而不是往下长一张子卡
    if (map.nodes.find((n) => n.id === nodeId)?.axis === 1) {
      const pos = nextAxisPoint(map, nodeId);
      return { x: pos.x, y: pos.y, parentId: null, axis: 1 };
    }

    // 同上：邻接表建一次，算父节点和算落位共用
    const adj = buildAdjacency(map);
    const parentId = adj.parents.get(nodeId)?.[0] ?? null;
    const pos = suggestSiblingPosition(map, nodeId, {
      sizes: canvas.cardSizes(),
      mode: viewStore.get().layoutMode,
      collapsed: viewStore.get().collapsed,
      adj,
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
        collapsed: viewStore.get().collapsed,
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
    const subject = subjectNow();
    const live =
      (node.ref && subject ? refSource(subject, node.ref, dbStore.get(), refIndexCache(dbStore.get())) : null) ?? node;

    const sides = await askSideBlocks({
      title: "答案 / 补充文字",
      values: live.sides ?? [],
      placeholder: "折叠在卡片里的内容：答案、解释、出处、易错点…",
      hint: "回车换行 · Ctrl/⌘+回车保存；留空的块不保存",
      okText: "保存",
    });
    if (sides == null) return;

    mutateDB((db) => {
      const n = contentNode(db, id);
      if (!n) return;
      const kept = sides.filter((s) => s.trim() !== "");
      if (kept.length > 0) n.sides = kept;
      else delete n.sides;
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
    const over = overviewNow();
    const text = (liveNode(id) ?? node).text || "（空）";
    const ok = await confirmDialog({
      title: over ? "从总图移除" : "删除节点",
      message: over
        ? node.ref
          ? `把「${text}」从关联总图移除？源章里的那张卡不受影响。`
          : `移除「${text}」及其连线？`
        : `删除节点「${text}」及其连线？`,
      okText: over ? "移除" : "删除",
      danger: true,
    });
    if (!ok) return;

    const selected = viewStore.get().selectedNodeId;
    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      m.nodes = m.nodes.filter((n) => n.id !== id);
      m.links = m.links.filter((l) => l.from !== id && l.to !== id);
      // 章里删掉一张卡，总图上指着它的引用就地摘掉：文字快照留成一张普通卡
      if (!over) {
        sweepAllOverviews(db);
      }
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
      const target = contentNode(db, id);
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
      saver.schedule("view");
      if (map && expanding) {
        const hiddenAfter = hiddenByCollapse(withCollapsedView(map, viewStore.get().collapsed));
        const revealed = [...hiddenBefore].filter((hid) => !hiddenAfter.has(hid));
        // 只有展开才自动排序：收起就是把这一支藏起来，别的卡留在原地
        const mode = viewStore.get().layoutMode;
        if (mode === "down" || mode === "timeline") reflowAfterFold(map, revealed, mode);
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
   * 纵向 / 时间线这两档：展开时整张图重排一遍
   *
   * 这两档每张卡的位置全由结构推出来（第几层 × 缩进、第几段 × 段宽），
   * 没有手工摆的坐标要护着；局部补位那套（只把露出来的一支往右挪）是为横排设计的，
   * 换成大纲会留下大段虚位。整张重排在这里不会推平任何东西。
   */
  function reflowAfterFold(map: MapDoc, revealed: string[], mode: "down" | "timeline"): void {
    writePositions(
      tidyLayout(map, {
        mode,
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

    const over = overviewNow();
    // 引用卡显示的是源卡的内容：菜单上的加粗 / 答案 / 卡片数都按源卡说
    const live = liveNode(nodeId) ?? node;
    const collapsible = (buildAdjacency(map).children.get(nodeId)?.length ?? 0) > 0;
    const collapsed = isFoldedIn(node, viewStore.get().collapsed);

    const items: MenuItem[] = [
      { label: "编辑文字", onClick: () => canvas.startEditNode(nodeId) },
      { label: live.bold ? "取消加粗" : "加粗", onClick: () => toggleBold(nodeId) },
      { label: "新建子节点", onClick: () => beginChildEditor(nodeId) },
      { label: "新建同级", onClick: () => beginSiblingEditor(nodeId) },
      {
        label: live.sides?.length ? "编辑答案 / 补充…" : "添加答案 / 补充…",
        divider: true,
        onClick: () => void editSideNote(nodeId),
      },
    ];

    if (live.sides?.length) {
      const many = live.sides.length > 1;
      items.push({
        label: canvas.isDetailOpen(nodeId)
          ? many ? "收起全部答案" : "收起答案"
          : many ? "展开全部答案" : "展开答案",
        onClick: () => canvas.toggleDetail(nodeId),
      });
    }

    items.push({
      label: live.cards?.length ? `笔记卡（${live.cards.length} 张）…` : "关联笔记卡…",
      onClick: () => void editNodeCards(nodeId),
    });

    // 跳转：这张卡的细节记在别处（自己写的话 + 一枚路标，内容不搬过来）
    if (live.goto) {
      const subject = subjectNow();
      const site = subject ? refSite(subject, live.goto, dbStore.get(), refIndexCache(dbStore.get())) : null;
      if (site && subject) {
        // 目标在别的学科时把学科名写进菜单：否则两个学科里都有「第二章」时分不清要去哪
        const spot = site.subjectId !== subject.id ? `${site.subjectName} · ` : "";
        items.push({
          label: `跳到：${spot}${site.chapterName} · ${site.fileName}`,
          onClick: () => openJumpTarget(live.goto!),
        });
      }
      items.push({
        label: "换一个跳转目标…",
        onClick: () => void editNodeJump(nodeId),
      });
      items.push({
        label: "取消跳转",
        onClick: () => {
          mutateDB((db) => {
            const t = mapNow(db)?.nodes.find((n) => n.id === nodeId);
            if (t) delete t.goto;
          });
        },
      });
    } else {
      items.push({
        label: "跳到别处的卡（跳转）…",
        onClick: () => void editNodeJump(nodeId),
      });
    }

    if (collapsible) {
      items.push({
        label: collapsed ? "展开分支" : "折叠分支",
        onClick: () => toggleFold(nodeId),
      });
    }

    if (over) {
      items.push({
        label: node.axis ? "取消时间节点" : "设为时间节点",
        divider: true,
        onClick: () => toggleAxis(nodeId),
      });
      // 总纲是对整张图的抬头，引用卡的内容归源章管，不给它改
      if (!node.ref) {
        items.push({
          label: node.raw ? "取消总纲" : "设为总纲（排到轴上方）",
          onClick: () => toggleHelm(nodeId),
        });
      }
      items.push({
        label: node.tags?.length ? `栏目（${node.tags.join(" / ")}）…` : "栏目（横带）…",
        onClick: () => void editNodeTags(nodeId),
      });
      if (node.ref) {
        const subject = subjectNow();
        const site = subject ? refSite(subject, node.ref, dbStore.get(), refIndexCache(dbStore.get())) : null;
        // 来源已删的卡跳不过去，这里不给入口（画布上同样不显示来源签）
        if (site && subject) {
          const spot = site.subjectId !== subject.id ? `${site.subjectName} · ` : "";
          items.push({
            label: `跳到来源：${spot}${site.chapterName} · ${site.fileName}`,
            onClick: () => openRefSource(node.ref!),
          });
        }
      } else {
        items.push({
          label: "加入关联总图…",
          onClick: () => void pickRefsForOverview(nodeId),
        });
      }
      items.push({
        label: "从总图移除",
        divider: true,
        danger: true,
        onClick: () => void deleteNode(nodeId),
      });
      openMenu(clientX, clientY, items);
      return;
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
      label: "加入关联总图…",
      divider: true,
      onClick: () => void addNodeToOverview(nodeId),
    });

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
    const subject = subjectOfNode(nodeId);
    const node = liveNode(nodeId);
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
    const subject = subjectOfNode(nodeId);
    const node = liveNode(nodeId);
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
      const n = contentNode(db, nodeId);
      if (n) setNodeCards(n, picked);
    });
  }

  /** Ctrl 拖圆点：建立关系线，一次写入、一次撤销 */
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

  /**
   * Ctrl 批量点击：把多张卡一起收编成起点的子卡（一次写入、一次撤销）
   *
   * 已经是子卡的静默跳过；挂不上的（成环 / 中心卡 / 卡不在了）照常处理其余卡，
   * 最后把没挂上的连名字带理由列出来 —— 与单张 attachChild 的提示口径一致。
   */
  function attachChildren(parentId: string, childIds: string[]): void {
    const map = mapNow();
    if (!map) return;

    let rejected: { id: string; reason: string }[] = [];
    mutateDB((db) => {
      const m = mapNow(db);
      if (!m) return;
      rejected = attachAsChildren(m, parentId, childIds).rejected;
    });

    if (rejected.length === 0) return;
    const lines = rejected.map((r) => {
      const node = map.nodes.find((n) => n.id === r.id);
      const name = node?.text.trim() ? node.text.trim().slice(0, 18) : "（空）";
      return `${name}：${r.reason}`;
    });
    void alertDialog(lines.join("\n"), "有些卡没挂上");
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

  /**
   * 时间线：按轴卡当前的左右顺序把整条轴重排一遍（就地改坐标）
   *
   * 主轴始终是一条直线，段与段按整段子树的宽度让位，段内的卡跟着自己的时期走。
   * 铺轴、加一段、拖时期卡换先后都走这里，三处口径一致。
   */
  function reflowTimeline(m: MapDoc): void {
    const pos = tidyLayout(m, {
      mode: "timeline",
      sizes: canvas.cardSizes(),
      collapsed: viewStore.get().collapsed,
    });
    for (const n of m.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      n.x = p.x;
      n.y = p.y;
    }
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
      void alertDialog(
        overviewNow()
          ? "关联总图还是空的。先「加时间节点」，或「按章节铺时间线」。"
          : "当前章还没有节点。",
        "没东西可整理",
      );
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
    // 时间线是总图专属档，不能当成章主图的档位记下来
    if (!overviewNow() && mode !== "timeline") rememberChapterLayout(viewStore.get().current, mode);
    batchRender(() => {
      viewStore.update((v) => {
        v.layoutMode = mode;
      });
      saver.schedule("view");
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
        { label: "打开关联总图", onClick: () => openOverview() },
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

    // 更高版本的备份：当前版本读不全它的结构，落盘就等于用旧版重写新档，宁可拒收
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
    await alertDialog(
      `已并入：新增 ${result.subjects} 个学科、${result.chapters} 章、${result.cards} 张卡` +
        (result.same > 0 ? `；${result.same} 处两边重复，保持现状。` : "。") +
        // 同 id 但名字不同的章节：备份里改过的名字没并进来，得让用户知道
        (result.renamedChapters > 0
          ? `\n${result.renamedChapters} 个章节 id 相同但名字不同，已保留本地那份名字。`
          : "") +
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
  function storageBudgetChars(): number {
    const q = (globalThis as unknown as { __MM_STORAGE_QUOTA?: number }).__MM_STORAGE_QUOTA;
    return typeof q === "number" && q > 0 ? q : 5 * 1024 * 1024;
  }

  /** 库里已占的字符数（全部键，含键名） */
  function usedStorageChars(): number {
    let n = 0;
    try {
      const keys: string[] = [];
      if (storage.keys) for (const k of storage.keys()) keys.push(k);
      else {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) keys.push(k);
        }
      }
      for (const k of keys) n += k.length + (storage.getItem(k)?.length ?? 0);
    } catch {
      n = 0;
    }
    return n;
  }

  /** 一份留底序列化后大概多少字符（序列化失败按 0 算，宁可多留一份） */
  function snapshotChars(snap: PreImportSnapshot): number {
    try {
      return JSON.stringify(snap).length;
    } catch {
      return 0;
    }
  }

  function writePreImportSnapshot(): boolean {
    const snap = makePreImportSnapshot(dbStore.get(), viewStore.get().collapsed, Date.now());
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
        setScope(v, { subjectId: sid, chapterId: cid, subMapId: null }, chapterLayoutModes);
        // 从造卡台里建的科目直接落到造卡台；导图页建的留在导图
        if (v.pane === "note") v.notesView = "home";
        v.noteChapter = cid;
      });
      saver.schedule("view");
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
        // 别的学科的总图可能引用了这一科的卡：全库清一遍，文字快照留成普通卡
        sweepAllOverviews(db);
      });
      // 换作用域走 switchMap：离开的这张图的视口先存进快照表
      // （跟 openSubMap、删子图那条路同一个写法：删除路径也留下视口快照）
      switchMap(() => {
        viewStore.update((v) => {
          if (v.current.subjectId === sid) {
            setScope(v, { subjectId: null, chapterId: null, subMapId: null }, chapterLayoutModes);
          }
        });
      });
      // 这一科的视口快照跟着删，别留着占内存 / 以后撞键
      for (const key of [...mapViews.keys()]) {
        if (key.startsWith(`${sid}#`)) mapViews.delete(key);
      }
      pruneCollapsed();
      ensureSelection();
      saver.schedule("view");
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
    // 弹框期间那一科可能已被删掉：别再把视图切到不存在的学科 / 新章
    if (!dbStore.get().subjects[sid]) return;

    const cid = makeChapterId();
    // 建章与切作用域收成一步：建不出来（弹框期间那一科已经被删了）就整体不动 ——
    // 切过去就是指向一个不存在的学科：目录里点不到，画布上是空的。
    let scope: ScopeTarget | null = null;
    batchRender(() => {
      mutateDB((db) => {
        scope = addChapterToSubject(db, sid, cid, name.trim());
      });
      const target = scope;
      if (target) {
        viewStore.update((v) => {
          setScope(v, target, chapterLayoutModes);
        });
      }
      saver.schedule("view");
    });
    // 章没建出来（早退）就连视野都不动：整体不动，别切到一个不存在的学科去
    if (scope) requestAnimationFrame(() => canvas.fit());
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
    // 先落下笔记面板压着的改动：221ms 后再回写时这一章可能已经没了
    noteView.flush();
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
        // 总图上引这一章的卡：摘掉引用，文字快照留成普通卡
        // 别的学科的总图也可能引了这一章的卡，所以按全库扫
        sweepAllOverviews(db);
      });
      // 换作用域走 switchMap：离开的这张图的视口先存进快照表
      // （跟 openSubMap、删子图那条路同一个写法：删除路径也留下视口快照）
      switchMap(() => {
        viewStore.update((v) => {
          if (v.current.subjectId === sid && v.current.chapterId === cid) {
            setScope(v, { ...v.current, chapterId: null, subMapId: null }, chapterLayoutModes);
          }
        });
      });
      for (const key of [...mapViews.keys()]) {
        if (key.startsWith(`${sid}#${cid}#`)) mapViews.delete(key);
      }
      pruneCollapsed();
      ensureSelection();
      saver.schedule("view");
    });
    requestAnimationFrame(() => canvas.fit());
  }

  // ─────────────────────────── 子图 ───────────────────────────

  // 每张图各记一份视口：从子图退回、或去别的章转一圈再回来，画面停在离开时的位置
  const mapViews = new Map<string, CanvasViewSnapshot>();

  function mapKey(): string {
    const c = viewStore.get().current;
    // 键里必须带学科：两科的章 / 总图 / 子图 id 撞上时不能共用一份视口
    if (c.overview === 1) return `${c.subjectId ?? ""}#overview`;
    return `${c.subjectId ?? ""}#${c.chapterId ?? ""}#${c.subMapId ?? ""}`;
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
    const v = viewStore.get();
    if (v.current.subMapId === fid && v.current.overview !== 1) return;
    switchMap(() => {
      viewStore.update((draft) => {
        toChapterScope(draft, { ...draft.current, subMapId: fid });
      });
      saver.schedule("view");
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

  /** 导轨上的「新建子图」：不挂在节点上，独立一张图，照样挂在章下面（默认当前章） */
  async function createLooseSubMapFlow(target?: { sid: string; cid: string }): Promise<void> {
    const targetChapter = target
      ? dbStore.get().subjects[target.sid]?.chapters[target.cid] ?? null
      : chapterNow();
    if (!targetChapter) {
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
      const ch = target
        ? db.subjects[target.sid]?.chapters[target.cid] ?? null
        : chapterNow(db);
      if (!ch) return;
      ch.subMaps[fid] = { id: fid, name: name.trim(), owner: null, nodes: [], links: [] };
      if (!ch.subMapOrder.includes(fid)) ch.subMapOrder.push(fid);
    });
    if (target) {
      // 从别的章 / 别的科目的菜单建的：直接切到那一章再打开，不要落在当前图上
      switchMap(() => {
        viewStore.update((draft) => {
          toChapterScope(draft, { subjectId: target.sid, chapterId: target.cid, subMapId: fid });
        });
        saver.schedule("view");
      });
    } else {
      openSubMap(fid);
    }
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
        // 别的学科的总图也可能引了这个子图里的卡
        sweepAllOverviews(db);
      });
      if (viewStore.get().current.subMapId === fid) openSubMap(null);
      // openSubMap 会把被删子图的旧视口存进来，清掉
      const cur = viewStore.get().current;
      mapViews.delete(`${cur.subjectId ?? ""}#${cur.chapterId ?? ""}#${fid}`);
      pruneCollapsed();
      saver.schedule("view");
    });
  }

  // ─────────────────────────── 关联总图 ───────────────────────────

  /**
   * 章主图用的那档形状记在这儿
   *
   * 总图默认走时间线，但章主图没有轴、给不出这一档：进总图时把原档位存下来，
   * 退出时还回去，否则回到章里会停在一个菜单里根本没有的形状上。
   */
  /** 当前作用域能选的形状：时间线只在总图上给 */
  function layoutModesNow(): typeof LAYOUT_MODES {
    return overviewNow() ? [...LAYOUT_MODES, TIMELINE_MODE] : LAYOUT_MODES;
  }

  /**
   * 视图态从总图切回章作用域：清标记、还形状、清选中
   *
   * 标记在这里清，不指望调用方：目录里点章走的是 { ...current, chapterId }，
   *  spread 会把 overview:1 一路带过来，人留在总图上、目录却高亮到章上。
   */
  function toChapterScope(v: ViewState, current: ViewState["current"]): void {
    // 离开这一章（去总图 / 换章）先把它的形状记住，再取目标章自己记的那份
    enterChapterScope(v, current, chapterLayoutModes);
  }

  /**
   * 进学科级关联总图
   *
   * 惰性建：第一次进来才在学科上挂一份空图（不占撤销步 —— 建一份空图不是内容改动）。
   * 不自动重排：位置是用户摆的，进来就推平一次等于抢镜头，要整理有「整理排版」。
   */
  /**
   * 进关联总图
   *
   * @param focusNodeId 进去后要选中并居中的那张卡（从章里的反向签点过来时给）
   * @param subjectId 要进哪一科的总图；不给 = 当前这一科（从别的学科的总图反向签过来时给）
   */
  function openOverview(focusNodeId?: string, subjectId?: string): void {
    const currentId = viewStore.get().current.subjectId;
    const targetId = subjectId ?? currentId;
    if (!targetId) return;
    if (!dbStore.get().subjects[targetId]) return;
    const sameSubject = targetId === currentId;
    if (overviewNow() && sameSubject) {
      // 已经在总图上：不重切作用域，但给了目标卡就把它选中并居中
      if (focusNodeId) {
        pendingCenterNodeId = focusNodeId;
        // 选中：跳过去的那张卡要高亮着，落在总图上却什么都没选中 = 看不出跳到哪了
        viewStore.update((v) => {
          v.selectedNodeId = focusNodeId;
        });
        requestAnimationFrame(() => canvas.centerOnNode(focusNodeId));
      }
      return;
    }
    noteView.flush();
    // ★ 先记下镜头目标，再切作用域：记在切换之后的话，这次渲染已经过去了，
    //   这个值会一直挂到下一次切页签才被消费（回导图页时莫名居中到旧卡）。
    if (focusNodeId) pendingCenterNodeId = focusNodeId;
    switchMap(() => {
      batchRender(() => {
        mutateDB((db) => {
          const s = db.subjects[targetId];
          if (s) ensureOverview(s);
        }, false);
        viewStore.update((v) => {
          // 同一科：留在来路那一章，退出总图能回去；跨科：落到目标科的第一章
          const chapterId = sameSubject
            ? v.current.chapterId
            : (dbStore.get().subjects[targetId]?.order[0] ?? null);
          setScope(
            v,
            { subjectId: targetId, chapterId, subMapId: null },
            chapterLayoutModes,
            { overview: true, focusNodeId },
          );
        });
        saver.schedule("view");
      });
    });
    if (focusNodeId) {
      requestAnimationFrame(() => canvas.centerOnNode(focusNodeId));
    }
  }

  /** 回到来路那一章（章可能已经在总图里被删掉，交给 ensureSelection 兜底） */
  function exitOverview(): void {
    if (!overviewNow()) return;
    switchMap(() => {
      batchRender(() => {
        viewStore.update((v) => {
          toChapterScope(v, {
            subjectId: v.current.subjectId,
            chapterId: v.current.chapterId,
            subMapId: null,
          });
        });
        ensureSelection();
        saver.schedule("view");
      });
    });
  }

  /**
   * 显示用的总图：引用文字现读源卡。
   *
   * 先比输入（学科 + 图对象 + 库对象），同一份输入直接复用上次结果，
   * 选中 / 切模式这类只改视图态的刷新不再跑整趟解析。
   */
  let overviewShown: { subjectId: string; raw: MapDoc; db: DB; view: ResolvedOverview } | null = null;

  /**
   * 库里现存的科目，按科目顺序排好
   *
   * 科目顺序里可能留着已经删掉的 id（正常路径会清干净，但导入的库不一定），
   * 这儿遇到没了的 id 直接跳过 —— 少一个科目，总比崩掉强。
   */
  function subjectsOf(db: DB): Subject[] {
    const out: Subject[] = [];
    for (const id of db.subjectOrder) {
      const s = db.subjects[id];
      if (s) out.push(s);
    }
    return out;
  }

  function overviewFor(subject: Subject, raw: MapDoc, indexCache?: RefIndexCache): ResolvedOverview {
    const db = dbStore.get();
    if (
      overviewShown &&
      overviewShown.subjectId === subject.id &&
      overviewShown.raw === raw &&
      overviewShown.db === db
    ) {
      return overviewShown.view;
    }
    const next = resolveOverview(subject, raw, db, indexCache);
    overviewShown = { subjectId: subject.id, raw, db, view: next };
    return next;
  }

  /** 跳到引用节点的来源：换到那一章（或子图）并把镜头对准源卡 */
  function openRefSource(ref: NodeRef): void {
    const subject = subjectNow();
    if (!subject) return;
    const site = refSite(subject, ref, dbStore.get(), refIndexCache(dbStore.get()));
    if (!site) {
      void alertDialog("来源已经不在了，这张卡现在是总图上的普通卡。", "找不到来源");
      return;
    }
    // 源卡在别的学科：切过去之前先把本科卡库里压着的改动落下
    if (site.subjectId !== subject.id) noteView.flush();
    pendingCenterNodeId = ref.nodeId;
    switchMap(() => {
      batchRender(() => {
        viewStore.update((v) => {
          toChapterScope(v, {
            subjectId: site.subjectId,
            chapterId: site.chapterId,
            subMapId: site.subMapId,
          });
          v.selectedNodeId = ref.nodeId;
        });
        saver.schedule("view");
      });
    });
    requestAnimationFrame(() => canvas.centerOnNode(ref.nodeId));
  }

  /** 这一段时间轴下面挑知识点时的落点：段内已有的卡往下顺延 */
  function refDropPoint(map: MapDoc, parentId: string | null): { x: number; y: number } {
    const sizes = canvas.cardSizes();
    if (parentId && map.nodes.some((n) => n.id === parentId)) {
      return suggestChildPosition(map, parentId, {
        sizes,
        mode: viewStore.get().layoutMode,
        collapsed: viewStore.get().collapsed,
      });
    }
    // 没挂到某一段：排在整张图下面，一批加进来也不会叠在一起
    if (map.nodes.length === 0) return { x: 60, y: 200 };
    let bottom = 0;
    for (const n of map.nodes) bottom = Math.max(bottom, n.y + (sizes.get(n.id)?.h ?? 40));
    return { x: 60, y: bottom + 40 };
  }

  /**
   * 把一批源卡加进总图，挂在某一段下面
   *
   * 一次写入 = 一步撤销；落点按段内已有的卡往下顺延，多张不会叠在一起。
   * 返回真正新增的张数（已经在图里的不重复加）。
   */
  function addRefsToOverview(
    refs: NodeRef[],
    parentId: string | null,
    seedAxis = false,
  ): { added: number; firstId: string | null } {
    let added = 0;
    let firstId: string | null = null;
    if (refs.length === 0) return { added, firstId };
    mutateDB((db) => {
      const subject = subjectNow(db);
      if (!subject) return;
      // ★ 铺轴和挂卡写进同一次落库：分两次落库就是两次撤销，
      //   用户按一次 Ctrl+Z 只回到「铺了轴、没挂卡」，还得再按一次才干净。
      if (seedAxis) seedChapterAxis(subject);
      const map = ensureOverview(subject);
      // 轴刚铺出来时，「挂在哪一段」这时才算得出（按章找那一段）
      let parent = parentId;
      if (!parent && seedAxis) {
        const cid = refs[0]?.chapterId;
        parent = cid ? segmentOfChapter(map, cid) : null;
      }
      for (const ref of refs) {
        const at = refDropPoint(map, parent);
        const hit = addRefNode(subject, ref, parent, at, db);
        if (!hit) continue;
        if (hit.created) added++;
        if (!firstId) firstId = hit.node.id;
      }
    });
    return { added, firstId };
  }

  /**
   * 能入图 / 能当跳转目标的源卡：本学科在前，别学科在后（学科学科序）
   *
   * 别的学科的卡引用 / 跳转时 ref 上带 subjectId，source 上带 subjectName，
   * 挑选器按「学科 · 章」分组，用户一眼知道这张卡从哪儿来。
   */
  function overviewSources(db: DB, subject: Subject): RefPickSource[] {
    const map = subject.overview;
    const out: RefPickSource[] = [];
    // 总图里已经挂着哪些源卡：先摊成一张表
    // ★ 以前是对每张源卡都 findRefNode 线性扫一遍总图节点（源卡 N 张 × 总图节点 M 个），
    //   挑一次卡就是 N×M 次比较，几千张卡时肉眼可见地卡。
    const inMapKeys = new Set<string>();
    for (const n of map?.nodes ?? []) {
      if (n.ref) inMapKeys.add(refKey(n.ref, subject.id));
    }
    const owners: Subject[] = [subject];
    for (const sid of db.subjectOrder) {
      const s = db.subjects[sid];
      if (s && s.id !== subject.id) owners.push(s);
    }
    for (const owner of owners) {
      const foreign = owner.id !== subject.id;
      owner.order.forEach((cid, tone) => {
        const ch = owner.chapters[cid];
        if (!ch) return;
        const docs: Array<{ fid: string | null; name: string; doc: MapDoc }> = [
          { fid: null, name: "章主图", doc: ch.map },
        ];
        for (const fid of ch.subMapOrder) {
          const sub = ch.subMaps[fid];
          if (sub) docs.push({ fid, name: sub.name, doc: sub });
        }
        for (const d of docs) {
          for (const n of d.doc.nodes) {
            // 本学科的卡也不写 subjectId：挑选器的 sameRef/refKey 不带 selfId，
            // 写了就会和库里存的 ref（不带）对不上 —— 见 C13
            const ref: NodeRef = d.fid
              ? { chapterId: cid, nodeId: n.id, subMapId: d.fid, ...(foreign ? { subjectId: owner.id } : null) }
              : { chapterId: cid, nodeId: n.id, ...(foreign ? { subjectId: owner.id } : null) };
            const pick: RefPickSource = {
              ref,
              text: n.text,
              chapterName: ch.name,
              fileName: d.name,
              tone,
              // selfId 传本学科 id：库里存的引用可能带本学科的 subjectId（规范化会留着），
              // 挑卡器的 ref 不带 —— 不归一就认不出「已经在图上」
              inMap: inMapKeys.has(refKey(ref, subject.id)),
              hasSide: Boolean(n.sides?.length),
            };
            if (foreign) pick.subjectName = owner.name;
            out.push(pick);
          }
        }
      });
    }
    return out;
  }

  /**
   * 从章里右键进挑选器时，默认挂到哪一段
   *
   * 认的是「这一章已经有卡挂在上面」的那一段，不是时期名 —— 时期名用户可以随便改，
   * 改了之后按名字匹配就会把第二章的卡挂回第一章。找不到就交给框里的默认第一段。
   */
  function segmentOfChapter(map: MapDoc, chapterId?: string): string | null {
    if (!chapterId) return null;
    const parentOf = new Map(map.links.map((l) => [l.to, l.from]));
    for (const n of map.nodes) {
      if (n.ref?.chapterId !== chapterId) continue;
      const pid = parentOf.get(n.id);
      if (pid && map.nodes.some((p) => p.id === pid && p.axis === 1)) return pid;
    }
    return null;
  }

  /**
   * 从各章挑知识点进总图
   *
   * parentId 是右键那张卡（通常是一段时间节点）；没给就让用户在框里挑一段。
   * 从章里点进来时先把作用域切到总图 —— 挑完就该看见它们挂上去的样子。
   */
  async function pickRefsForOverview(
    parentId: string | null,
    preselect?: NodeRef[],
    seedAxis = false,
  ): Promise<void> {
    if (!overviewNow()) openOverview();
    const subject = subjectNow();
    const map = mapNow();
    if (!subject || !map) return;

    const sources = overviewSources(dbStore.get(), subject);
    if (sources.length === 0) {
      void alertDialog("这一科还没有知识点。先去章里画几张卡，再回来串时间线。", "还没有可挑的卡");
      return;
    }

    const picked = await openRefPicker({
      title: "从章节挑知识点",
      sources,
      segments: axisNodes(map).map((n) => ({ id: n.id, text: n.text })),
      parentId: parentId ?? segmentOfChapter(map, preselect?.[0]?.chapterId),
      segmentForChapter: (cid) => segmentOfChapter(map, cid),
      preselect,
      selfId: subject.id,
    });
    if (!picked || picked.refs.length === 0) return;

    const { added, firstId } = addRefsToOverview(picked.refs, picked.parentId, seedAxis);
    if (firstId) selectNode(firstId);
    if (added === 0) {
      void alertDialog("这些知识点已经在总图上了，没有重复加入。", "已经在图上");
      return;
    }
    requestAnimationFrame(() => {
      if (firstId) canvas.centerOnNode(firstId);
    });
  }

  /** 章里右键一张卡：挑一段时期，把它（和顺手勾上的别的卡）送进总图 */
  async function addNodeToOverview(nodeId: string): Promise<void> {
    const subject = subjectNow();
    const chapter = chapterNow();
    const node = mapNow()?.nodes.find((n) => n.id === nodeId);
    if (!subject || !chapter || !node) return;

    const fid = viewStore.get().current.subMapId;
    const ref: NodeRef = fid
      ? { chapterId: chapter.id, nodeId, subMapId: fid }
      : { chapterId: chapter.id, nodeId };

    const map = subject.overview ?? emptyMapDoc();
    const existing = findRefNode(map, ref, subject.id);
    if (existing) {
      const go = await confirmDialog({
        title: "已经在总图上",
        message: `「${node.text || "（空）"}」已经加入关联总图了。去看那一张？`,
        okText: "去看",
        cancelText: "知道了",
      });
      if (go) {
        openOverview();
        selectNode(existing.id);
        requestAnimationFrame(() => canvas.centerOnNode(existing.id));
      }
      return;
    }

    const needAxis = axisNodes(map).length === 0;
    if (needAxis) {
      const seed = await confirmDialog({
        title: "还没有时间轴",
        message: "关联总图还没有时期节点。先按章节铺一条时间轴，再把这张卡挂上去？",
        okText: "铺时间轴",
        cancelText: "先不挂",
      });
      if (!seed) return;
    }

    // 挑完就停在总图上：刚挂上去的卡在那儿，回章里反而看不见结果
    // ★ 铺轴不单独落库，跟挂卡合成一次 → 按一次撤销全回去（以前要按两次）
    await pickRefsForOverview(null, [ref], needAxis);
  }

  /** 下一段时间节点的落点：贴着 afterId（缺省 = 最右边那段）往右让开一张卡 */
  function nextAxisPoint(map: MapDoc, afterId?: string): { x: number; y: number } {
    const axis = axisNodes(map);
    const last = (afterId ? map.nodes.find((n) => n.id === afterId) : null) ?? axis[axis.length - 1];
    if (!last) return { x: 60, y: 60 };
    const w = canvas.cardSizes().get(last.id)?.w ?? 200;
    return { x: last.x + Math.max(w, 160) + 96, y: last.y };
  }

  /** 加一个时间节点（轴上的一段）：落在现有轴的最右边 */
  function beginAxisEditor(): void {
    const map = mapNow();
    if (!map) return;
    const at = nextAxisPoint(map);
    canvas.startNewNode(at.x, at.y, null, true);
  }

  /** 时间节点开关：标了的卡横排上主轴，取消后退回普通卡 */
  function toggleAxis(id: string): void {
    mutateDB((db) => {
      const m = mapNow(db);
      const target = m?.nodes.find((n) => n.id === id);
      if (!m || !target) return;
      if (target.axis) delete target.axis;
      else target.axis = 1;
      if (viewStore.get().layoutMode === "timeline") reflowTimeline(m);
    });
  }

  /**
   * 总纲卡：整条轴上方那一个抬头（「这几段在回答同一个问题」）
   *
   * 复用章主图「中心卡」的 raw 标记，不新增字段；一张图只留一张总纲，
   * 设新的先把旧的摘掉。时间线是自动档，改完当场重排，不然要等下一次手点整理。
   */
  function toggleHelm(id: string): void {
    mutateDB((db) => {
      const m = mapNow(db);
      const target = m?.nodes.find((n) => n.id === id);
      if (!m || !target || target.axis) return;
      const on = !target.raw;
      if (on) {
        for (const n of m.nodes) if (n.id !== id) delete n.raw;
        target.raw = 1;
        // 总纲是整张图的抬头，不挂在任何时期下面：把它从父链上摘下来（自己的子树留着）。
        // 不摘的话排版会把它当某个时期的子卡，抬到轴上这件事就静悄悄地不生效。
        m.links = m.links.filter((l) => !(l.to === id && (l.kind ?? "child") !== "relation"));
      } else {
        delete target.raw;
      }
      if (viewStore.get().layoutMode === "timeline") reflowTimeline(m);
    });
  }

  /**
   * 栏目标签：这张卡挂在哪几条横带子上
   *
   * 空白/逗号/顿号/分号都算分隔；留空 = 摘掉所有栏目。只改标签不排版 ——
   * 横带是按卡的 x 连的，卡的先后由用户自己拖，不由标签决定。
   */
  async function editNodeTags(id: string): Promise<void> {
    const node = mapNow()?.nodes.find((n) => n.id === id);
    if (!node) return;
    const value = await askText({
      title: "栏目（横带）",
      hint: "空格或逗号分开，例如：矛盾 国情 任务 考点。留空 = 不挂栏目。",
      placeholder: "矛盾 国情 任务",
      value: (node.tags ?? []).join(" "),
      okText: "保存",
    });
    if (value === null) return;
    const tags = splitTags(value);
    mutateDB((db) => {
      const target = mapNow(db)?.nodes.find((n) => n.id === id);
      if (!target) return;
      if (tags.length > 0) target.tags = tags;
      else delete target.tags;
    });
  }

  /**
   * 跳转签上写什么
   *
   * 目标卡的**当前**文字（不存快照：跳转签只是个路标，路标写错比不写更糟）。
   * 目标没了就写 JUMP_DEAD，签上变灰，点它会提示重指。
   */
  function jumpLabelFor(goto: NodeRef): string {
    const subject = subjectNow();
    if (!subject) return JUMP_DEAD;
    const db = dbStore.get();
    const cache = refIndexCache(db);
    const node = refSource(subject, goto, db, cache);
    const site = refSite(subject, goto, db, cache);
    if (!node || !site) return JUMP_DEAD;
    const text = (node.text || "（空白卡）").trim();
    // 目标在别的学科时带上学科名：两个学科都有「第二章」时分得清要去哪
    const spot = site.subjectId !== subject.id ? `${site.subjectName} · ` : "";
    return `${spot}${site.chapterName} · ${text}`;
  }

  /** 点跳转签：落到目标卡上（换章 / 换子图 / 选中 / 居中，和跳引用源同一套） */
  function openJumpTarget(goto: NodeRef): void {
    const subject = subjectNow();
    if (!subject) return;
    if (!refSite(subject, goto, dbStore.get(), refIndexCache(dbStore.get()))) {
      void alertDialog("跳转目标已经不在了。右键这张卡可以重指一个，或者把跳转摘掉。", "找不到目标");
      return;
    }
    openRefSource(goto);
  }

  /**
   * 设 / 改 / 摘跳转
   *
   * 目标清单就是「这一科所有的卡」（章主图 + 子图），本卡自己排除掉 ——
   * 指自己等于什么都没指。摘掉是单独一个「取消跳转」，不靠挑选器里的空选择
   * （挑选器里点空白处看不出到底是要清还是手滑了）。
   */
  async function editNodeJump(id: string): Promise<void> {
    const subject = subjectNow();
    const node = mapNow()?.nodes.find((n) => n.id === id);
    if (!subject || !node) return;
    // 本卡自己排除掉：指自己等于什么都没指。总图上的卡是总图自己的，不在清单里，不用排。
    const st = viewStore.get();
    const hereChapter = st.current.overview ? null : st.current.chapterId;
    const hereSub = st.current.overview ? null : st.current.subMapId;
    const sources = overviewSources(dbStore.get(), subject).filter(
      (s) =>
        !(
          s.ref.chapterId === hereChapter &&
          s.ref.nodeId === id &&
          (s.ref.subMapId ?? null) === (hereSub ?? null)
        ),
    );
    const target = await pickJumpTarget({
      title: "跳到哪张卡",
      sources,
      current: node.goto ?? null,
      selfId: subject.id,
    });
    if (!target) return;
    mutateDB((db) => {
      const t = mapNow(db)?.nodes.find((n) => n.id === id);
      if (t) t.goto = target;
    });
  }

  /** 空态动作：一章一段先铺出一条能看的轴 */  function seedTimeline(): void {
    const subject = subjectNow();
    if (!subject) return;
    if (subject.order.length === 0) {
      void alertDialog("这一科还没有章，先建章再铺时间线。", "还没有章");
      return;
    }
    let made = 0;
    mutateDB((db) => {
      const s = subjectNow(db);
      if (s) made = seedChapterAxis(s);
    });
    if (made === 0) {
      void alertDialog("时间轴已经有节点了，不再重复铺。要加一段用「加时间节点」。", "已经铺过");
      return;
    }
    // 种子里的坐标是按字宽估的，相邻两段会挤在一起：铺完立刻按实测卡宽排一遍。
    // 要等这一趟渲染量出新卡才能排，所以放在写库之后；不另记撤销 ——
    // 用户眼里「铺时间线」是一个动作，退一步就该全没。
    const seeded = mapNow();
    if (seeded) {
      writePositions(
        tidyLayout(seeded, {
          mode: "timeline",
          sizes: canvas.cardSizes(),
          collapsed: viewStore.get().collapsed,
        }),
        true,
        false,
      );
    }
    requestAnimationFrame(() => canvas.fit());
  }

  // ─────────────────────────── 随身记操作 ───────────────────────────

  function blocksToCards(blocks: ParsedBlock[], mode: PasteMode = "blocks"): Card[] {
    if (mode === "lines") return blocks.map((block) => lineBlockToCard(block));
    return blocks.map((block) => cardFromText(block.text, block.isHeading));
  }

  function importIntoNote(chapterId?: string | null): void {
    const subject = subjectNow();
    if (!subject) return;

    pasteImport.open({
      defaultTitle: subject.name,
      hideTitle: true,
      onConfirm: async ({ blocks, mode }) => {
        const cards = blocksToCards(blocks, mode);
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
          // 从章节视图 / 「全部」+ 当前造卡章导入的，整批直接归进这一章；
          // 没章（章在导入弹窗开着时被删了）→ 不落未分章：撤回刚推的卡
          if (chapterId && chaptersOf(book).some((ch) => ch.id === chapterId)) {
            assignToChapter(book, cards.map((card) => card.id), chapterId);
          } else {
            for (const card of cards) removeCard(book, card.id);
          }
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
      { label: "新建子图…", onClick: () => void createLooseSubMapFlow({ sid, cid: c.id }) },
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
        toChapterScope(v, { subjectId: sid, chapterId: subject.order[0] ?? null, subMapId: null });
      });
      saver.schedule("view");
    });
  }

  function openChapter(cid: string): void {
    const v = viewStore.get();
    if (v.current.chapterId === cid && !v.current.subMapId && v.current.overview !== 1) return;
    noteView.flush();
    switchMap(() => {
      viewStore.update((draft) => {
        toChapterScope(draft, { ...draft.current, chapterId: cid, subMapId: null });
      });
      saver.schedule("view");
    });
  }

  /** 总图那一行的 ⋯：建轴、挑卡、清空重来 */
  function overviewMenu(): MenuItem[] {
    return [
      { label: "加时间节点", onClick: () => inOverview(beginAxisEditor) },
      { label: "从章节挑知识点…", onClick: () => void pickRefsForOverview(null) },
      { label: "按章节铺时间线", divider: true, onClick: () => inOverview(seedTimeline) },
      { label: "整理排版", onClick: () => inOverview(tidyMap) },
    ];
  }

  /** 总图上的动作：不管从哪儿点，先把作用域切过去再做 */
  function inOverview(run: () => void): void {
    if (!overviewNow()) openOverview();
    if (overviewNow()) run();
  }

  let railSig = "";

  function railParts() {
    const db = dbStore.get();
    const v = viewStore.get();
    const subjects = subjectsOf(db);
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
    return { db, v, subjects, subject, chapters, chapter, subs };
  }

  function renderRail(): void {
    const { db, v, subjects, subject, chapters, chapter, subs } = railParts();
    const st = viewStore.get();
    const over = st.current.overview === 1;
    const rawMap = mapNow(db);
    const book = subject ? notebookOf(subject) : null;
    setText(
      railFoot,
      st.pane === "map"
        ? over
          ? `${rawMap?.nodes.length ?? 0} 节点 · ${rawMap ? axisNodes(rawMap).length : 0} 段时期`
          : chapter
            ? `${rawMap?.nodes.length ?? 0} 节点 · ${chapter.subMapOrder.length} 子图`
            : "还没有章"
        : book
          ? `卡库 · ${book.cards.length} 张卡`
          : `${db.subjectOrder.length} 个科目`,
    );

    const sig = [
      v.current.subjectId,
      v.current.chapterId,
      v.current.subMapId,
      v.current.overview ?? 0,
      st.pane,
      st.mode,
      v.selectedNodeId,
      `n${rawMap?.nodes.length ?? 0}`,
      `c${book?.cards.length ?? 0}`,
      `s${chapter?.subMapOrder.length ?? 0}`,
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

      // 学科级的那张总图排在各章前面：它是「这一科怎么串起来」，章是「这一章怎么长」
      const overRow = railRow(
        "关联总图",
        v.current.overview === 1,
        () => openOverview(),
        () => overviewMenu(),
      );
      overRow.classList.add("mm-rail-overview");
      groupBox.append(overRow);

      for (const c of chapters) {
        const active = c.id === v.current.chapterId && v.current.overview !== 1;
        groupBox.append(
          railRow(c.name, active, () => openChapter(c.id), () => chapterMenu(subject.id, c)),
        );
        if (v.current.overview === 1 || !active || !chapter || c.id !== chapter.id) continue;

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

  /**
   * 顶栏那条路径，每一节都能点
   *
   * 学科 › 总图 › 第X章 › 当前卡。回总图 / 回章不再只有「上一级」一条路：
   * 站在子图里、站在总图上，都能一节一节直接点回去。导轨开着时这条不显示。
   */
  let lastCrumbSig = "";
  function renderCrumb(): void {
    const { v, subject, chapter } = railParts();
    const over = v.current.overview === 1;
    const sub = v.current.subMapId && chapter ? chapter.subMaps[v.current.subMapId] ?? null : null;
    const busReady = Boolean(subject?.overview && subject.overview.nodes.length > 0);
    const curMap = over ? (subject?.overview ?? null) : (sub ?? chapter?.map ?? null);
    const sel = v.selectedNodeId
      ? (curMap?.nodes.find((n) => n.id === v.selectedNodeId) ?? null)
      : null;

    type Seg = { label: string; onClick?: () => void; current?: boolean; leaf?: boolean };
    const segs: Seg[] = [];
    if (!subject) {
      segs.push({ label: "还没有学科", current: true });
    } else {
      segs.push({ label: subject.name });
      if (over || busReady) {
        segs.push({
          label: "总图",
          current: over,
          onClick: over ? undefined : () => openOverview(),
        });
      }
      if (chapter) {
        const here = !over && !sub;
        segs.push({
          label: chapter.name,
          current: here,
          onClick: here ? undefined : () => openChapter(chapter.id),
        });
      }
      if (sub) segs.push({ label: sub.name, current: true });
      if (sel) segs.push({ label: sel.text || "（空）", leaf: true });
    }

    const sig = segs
      .map((s) => `${s.label}\u0001${s.current ? 1 : 0}${s.leaf ? 1 : 0}${s.onClick ? 1 : 0}`)
      .join("\u0002");
    if (sig === lastCrumbSig) return;
    lastCrumbSig = sig;
    replaceChildren(crumb);
    segs.forEach((seg, i) => {
      if (i > 0) {
        const sep = document.createElement("span");
        sep.className = "mm-crumb-sep";
        sep.textContent = "›";
        crumb.append(sep);
      }
      if (seg.onClick) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mm-crumb-seg";
        btn.textContent = seg.label;
        btn.title = `去${seg.label}`;
        btn.addEventListener("click", seg.onClick);
        crumb.append(btn);
      } else {
        const el = document.createElement(seg.leaf ? "strong" : "span");
        el.className = seg.leaf ? "mm-crumb-leaf" : "mm-crumb-seg";
        el.textContent = seg.label;
        if (seg.current) el.setAttribute("aria-current", "page");
        crumb.append(el);
      }
    });
    crumb.title = segs.map((s) => s.label).join(" / ");
  }

  let lastPane: "map" | "note" | null = null;
  // 若启动时停在笔记页，画布处于隐藏状态，首次切回导图需要主动适配一次
  let mapShownOnce = initialView.pane === "map";

  // ── 手机端布局状态 ──
  const phoneQuery = window.matchMedia("(max-width: 760px)");
  // 抽屉是临时态：桌面上「导轨常开」的偏好不该让手机一进来就挡住画布
  let mobileRailOpen = false;
  /** 统一浮层栈里的层号：Esc / 返回键靠它知道该关哪一层 */
  let mobileRailLayerId: number | null = null;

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
    // 抽屉盖在画布上面：登记进统一浮层栈，Esc 和返回键都先关它
    if (open) {
      mobileRailLayerId = pushLayer(() => setMobileRail(false));
    } else if (mobileRailLayerId !== null) {
      removeLayer(mobileRailLayerId);
      mobileRailLayerId = null;
    }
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
    saver.schedule("view");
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
        try {
          syncFromView();
        } catch (e) {
          // 补渲这一趟画砸了：徽标立刻立起来（不能等全局兜底，兜底只管得到冒到最外层的异常），
          // 也不能让它把调用方后面的事（存盘等）一起带崩
          reportFailure("界面刷新", e);
        }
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

    renderTopbar(st, db, showMap);
    renderRail();
    renderCrumb();
    renderCanvas(st, db, showMap);
    // ★ 这一趟真画完了（画布那步没抛）→ 上一趟的「出错了」可以收起来。
    //   只在真成功时清：renderCanvas 抛了到不了这一行，徽标继续立着；
    //   「渲染发生了但没成功」不算数。
    clearLastError();
  }

  /** 顶栏 / 页签 / 工具条这些外壳（不碰画布数据与左侧导轨列表） */
  function renderTopbar(st: ViewState, db: DB, showMap: boolean): void {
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
    const shape = layoutModesNow().find((m) => m.value === st.layoutMode) ?? LAYOUT_MODES[0]!;
    setText(shapeLabel, shape.name);
    shapeBtn.title = `整理排版的方式：${shape.name} —— ${shape.hint}`;
    const undoScope = activeUndoScope();
    const canUndo = undoStacks[undoScope].length > 0;
    const canRedo = redoStacks[undoScope].length > 0;
    setDisabled(undoBtn, !canUndo);
    setDisabled(redoBtn, !canRedo);
    setDisabled(mobileUndoBtn, !canUndo);
    setDisabled(mobileRedoBtn, !canRedo);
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

    const subject = st.current.subjectId ? db.subjects[st.current.subjectId] ?? null : null;
    const over = st.current.overview === 1;

    setDisplay(mapPane, showMap ? "" : "none");
    setDisplay(noteView.pane, showMap ? "none" : "");
    setDisplay(mapUpBtn, showMap && (st.current.subMapId || over) ? "" : "none");
    // 总图那头真有东西才给入口，省得点进去是一张空画布
    const busReady = Boolean(subject?.overview && subject.overview.nodes.length > 0);
    setDisplay(mapBusBtn, showMap && !over && busReady ? "" : "none");
    const upLabel = over ? "返回章节" : "章主图";
    setText(mapUpLabel, upLabel);
    mapUpBtn.title = `${upLabel}（Esc）`;
    mapUpBtn.setAttribute("aria-label", upLabel);
  }

  /** 画布数据、遮字复习与笔记页数据，以及切回导图页时的首次适配 / 居中 */
  function renderCanvas(st: ViewState, db: DB, showMap: boolean): void {
    const subject = st.current.subjectId ? db.subjects[st.current.subjectId] ?? null : null;
    const chapter = chapterNow(db);
    const over = st.current.overview === 1;
    const rawMap = mapNow(db);

    if (showMap) {
      const raw = rawMap ?? emptyMapDoc();
      // 总图上的引用卡显示的是源卡的当前内容；同一份对象要复用，选中一张卡不该整层重建
      const refCache = refIndexCache(db);
      const shown = over && subject ? overviewFor(subject, raw, refCache) : null;
      const map = shown ? shown.map : raw;
      canvas.setData(map, st.collapsed, st.selectedNodeId);
      zoomLabel.textContent = `${Math.round(canvas.zoom * 100)}%`;
      setDisplay(emptyHint, map.nodes.length === 0 ? "" : "none");
      setText(emptyTitle, over ? "从一条时间线开始" : "双击空白处");
      setText(emptySub, over ? "点下方「按章节铺时间线」" : "写下第一个知识点");
      setDisplay(overviewBar, over && st.mode !== "review" ? "" : "none");
      setDisplay(seedAxisBtn, over && axisNodes(raw).length === 0 ? "" : "none");

      if (st.mode === "review" && mask.active) {
        const centerId = findCenterId(map);
        canvas.setMask(
          computeMaskMap(mask, map, centerId),
          mask.mode === "outline1" ? outlinePromptIdSet(map) : null,
        );
        const p = maskProgress(mask, map, centerId);
        maskModeSel.value = mask.mode;
        setText(maskAllBtn, mask.mode === "outline1" ? "只留骨架" : "全部遮住");
        setText(maskInfo, `已翻开 ${p.revealed} / ${p.total}`);
        setText(
          maskHint,
          mask.mode === "outline1"
            ? "点目录展开/收起要点 · 点遮卡单揭 · 长按整支"
            : "单击揭示 · 长按揭示整支",
        );
        setDisplay(maskToolbar, "");
      } else {
        canvas.setMask(null);
        setText(maskInfo, "");
        setDisplay(maskToolbar, "none");
      }
    } else {
      setDisplay(maskToolbar, "none");
      setDisplay(overviewBar, "none");
    }

    // 笔记页没显示时不用喂数据：切回笔记页的 renderNow 会带上最新库再来一次
    if (!showMap) {
      noteView.setSubjects(
        subjectsOf(db),
        st.current.subjectId,
        { home: st.notesView === "home", noteChapter: st.noteChapter ?? null },
      );
    }

    const paneChanged = lastPane !== st.pane;
    lastPane = st.pane;
    // ★ 待消费的镜头目标：以前只在「页签变了」时消费 → 切作用域时设的值没人取，
    //   一直留到下一次切页签才生效（下次回导图页会莫名其妙居中到一张旧卡）。
    //   现在只要画布页在显示就取走它。
    if (showMap && (paneChanged || pendingCenterNodeId)) {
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

  // ─────────────────────────── 全局搜索 ───────────────────────────

  /** 全局搜索每组只展示前 20 条：够用不拖，完整结果靠细化关键词 */
  const SEARCH_LIMIT = 20;

  function openGlobalSearch(): void {
    globalSearch.open();
  }

  /**
   * 选中一条搜索结果：关掉搜索弹层，切到该结果所在的模块 / 学科 / 图 / 章，
   * 并把镜头（或卡库列表）对准那一个节点 / 卡片。
   */
  function openSearchResult(hit: SearchResult): void {
    const db = dbStore.get();
    const subject = db.subjects[hit.subjectId];
    if (!subject) {
      void alertDialog("这个学科已经不在了。", "找不到对象");
      return;
    }
    if (hit.kind === "node") {
      const chapter = hit.overview ? null : subject.chapters[hit.chapterId ?? ""];
      if (!hit.overview && !chapter) {
        void alertDialog("这个节点所在的章已经删了。", "找不到对象");
        return;
      }
      if (hit.overview && !subject.overview) {
        void alertDialog("这个学科还没有关联总图。", "找不到对象");
        return;
      }
      const exists = (hit.overview ? subject.overview : hit.subMapId ? chapter!.subMaps[hit.subMapId] : chapter!.map)?.nodes.some(
        (n) => n.id === hit.nodeId,
      );
      if (!exists) {
        void alertDialog("这张卡已经不在图上了。", "找不到对象");
        return;
      }
      // 换科前先把当前笔记里压着的改动落下
      noteView.flush();
      cardPeek.close();
      pendingCenterNodeId = hit.nodeId;
      switchMap(() => {
        batchRender(() => {
          viewStore.update((v) => {
            if (hit.overview) {
              setScope(
                v,
                { subjectId: hit.subjectId, chapterId: subject.order[0] ?? null, subMapId: null },
                chapterLayoutModes,
                { overview: true, focusNodeId: hit.nodeId },
              );
            } else {
              toChapterScope(v, {
                subjectId: hit.subjectId,
                chapterId: hit.chapterId,
                subMapId: hit.subMapId,
              });
              v.selectedNodeId = hit.nodeId;
            }
            v.pane = "map";
          });
          saver.schedule("view");
        });
      });
      requestAnimationFrame(() => canvas.centerOnNode(hit.nodeId));
      return;
    }

    // 卡片：切到笔记模块 → 切到该科 → 卡库页 → 清筛选 → 定位这一行
    const book = notebookOf(subject);
    if (!book || !book.cards.some((card) => card.id === hit.cardId)) {
      void alertDialog("这张卡已经不在卡库里了。", "找不到对象");
      return;
    }
    noteView.flush();
    const sameSubject = viewStore.get().current.subjectId === hit.subjectId;
    if (sameSubject) {
      // 当前在导图页或总览页：先把面板切到笔记的卡库，列表才在页面上
      const v0 = viewStore.get();
      if (v0.pane !== "note" || v0.notesView !== "book") {
        batchRender(() => {
          viewStore.update((v) => {
            v.pane = "note";
            v.notesView = "book";
          });
          saver.schedule("view");
        });
      }
      requestAnimationFrame(() => noteView.locateCard(hit.cardId));
      return;
    }
    // 换科要在笔记面板里做：先把 pane 切到笔记（showMap 变假才会喂 setSubjects）
    batchRender(() => {
      viewStore.update((v) => {
        enterChapterScope(
          v,
          { subjectId: hit.subjectId, chapterId: subject.order[0] ?? null, subMapId: null },
          chapterLayoutModes,
        );
        v.pane = "note";
        v.notesView = "book";
      });
      saver.schedule("view");
    });
    // setSubjects 是 viewStore.update 触发的同步渲染：上面 batchRender 退出时已渲染过，
    // 列表是空的，这里直接再定位一次（locateCard 会重建列表）
    requestAnimationFrame(() => noteView.locateCard(hit.cardId));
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
    saver.schedule("view");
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
    if (addSheetLayerId !== null) {
      removeLayer(addSheetLayerId);
      addSheetLayerId = null;
    }
    addSheetCleanup?.();
    addSheetCleanup = null;
    mobileAddBtn.setAttribute("aria-expanded", "false");
    mobileAddBtn.focus();
  }

  /** 「＋」弹层的键盘收尾（Esc / Tab 循环）；挂上与摘下和弹层同生共死 */
  let addSheetCleanup: (() => void) | null = null;
  /** 统一浮层栈里的层号：Esc / 返回键靠它知道该关哪一层 */
  let addSheetLayerId: number | null = null;

  function openAddSheet(): void {
    if (addSheetOpen) return;
    const st = viewStore.get();
    // 复习模式里没有「创建」可言，＋维持原来的静默
    if (st.pane === "map" && st.mode === "review") return;
    noteView.flush();

    addSheetOpen = true;
    // 登记进统一浮层栈：Esc 和返回键都先关它，顺序跟别的浮层一致
    addSheetLayerId = pushLayer(() => closeAddSheet());
    mobileAddBtn.setAttribute("aria-expanded", "true");
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const sheetMask = document.createElement("div");
    sheetMask.className = "mm-sheet-mask";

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
      // 「全部」时归造卡台当前选中的章；都没有 → 先提示去建章，不落未分章
      // 打开弹层的这一刻定下来，点砖时用同一章
      const curSubject = subjectNow(dbStore.get());
      const curBook = curSubject ? notebookOf(curSubject) : null;
      const pickChapter = (): string | null => {
        const chapter = noteView.activeChapterId() ?? st.noteChapter ?? null;
        if (!chapter || !curBook) return null;
        return chaptersOf(curBook).some((c) => c.id === chapter) ? chapter : null;
      };
      // 卡库还没有建（一科一卡都没记过）时，瓷砖先惰性建本再落卡
      const addCardTile = (type: CardType, label: string): void =>
        tile("＋", label, () => {
          const chapter = pickChapter();
          if (!chapter) {
            void alertDialog("先选一个章节（页头「＋ 新建章节」或点造卡台的章节 chip），再建卡。", "还没有选章节");
            return;
          }
          mutateDB((db) => {
            const subject = subjectNow(db);
            if (!subject) return;
            const book = ensureNotebook(subject);
            const card = addCard(book, "", "", type);
            assignToChapter(book, [card.id], chapter);
          }, false);
          focusLastCard();
        });
      addCardTile("basic", "问答卡");
      addCardTile("cloze", "挖空卡");
      tile("⇪", "粘贴导入", () => {
        const chapter = pickChapter();
        if (!chapter) {
          void alertDialog("先选一个章节（页头「＋ 新建章节」或点造卡台的章节 chip），再导入。", "还没有选章节");
          return;
        }
        importIntoNote(chapter);
      });
    } else {
      if (st.current.overview === 1) {
        tile("＋", "加时间节点", () => beginAxisEditor());
        tile("⇄", "挑知识点", () => void pickRefsForOverview(null));
        if (axisNodes(mapNow() ?? emptyMapDoc()).length === 0) {
          tile("↦", "铺时间线", () => seedTimeline());
        }
      } else {
        tile("⇄", "关联总图", () => openOverview());
      }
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
    sheetMask.append(sheet);
    sheetMask.addEventListener("click", (e) => {
      if (e.target === sheetMask) closeAddSheet();
    });
    document.body.append(sheetMask);
    const firstBtn = sheet.querySelector<HTMLButtonElement>("button");
    firstBtn?.focus();

    // Esc 关弹层、Tab 在弹层里循环：不拦的话 Tab 会跑进背后画布，Esc 会一路退到别的层
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.key === "Process") return;
      // Esc 不在这里处理：统一浮层栈（layerStack.ts）收栈顶，顺序跟返回键一致
      if (e.key === "Tab") {
        const list = focusableIn(sheet);
        if (list.length === 0) {
          e.preventDefault();
          return;
        }
        const first = list[0]!;
        const last = list[list.length - 1]!;
        const active = document.activeElement;
        const inside = active instanceof Node && sheet.contains(active);
        if (e.shiftKey && (!inside || active === first)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || active === last)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    const cleanup = (): void => {
      document.removeEventListener("keydown", onKey, true);
      sheetMask.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
    addSheetCleanup = cleanup;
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
        { label: "搜索（Ctrl+K）", onClick: () => openGlobalSearch() },
        { label: "全览整张图", onClick: () => canvas.overview() },
        { label: "放大", onClick: () => canvas.setZoom(canvas.zoom * 1.15) },
        { label: "缩小", onClick: () => canvas.setZoom(canvas.zoom / 1.15) },
        { label: "还原到 100%", onClick: () => canvas.setZoom(1) },
        { label: "整理排版", divider: true, onClick: tidyMap },
        // 形状在手机上更要紧：长句卡串成链时，放射会画成一条没法读的横带
        ...layoutModesNow().map((m) => ({
          label: `${st.layoutMode === m.value ? "✓ " : ""}排版：${m.name}`,
          onClick: () => setLayoutMode(m.value),
        })),
        {
          label: st.mode === "review" ? "退出复习模式" : "进入复习模式",
          onClick: toggleReview,
        },
      );
    } else {
      // 笔记页（手机）：顶栏搜索按钮被 CSS 收进「⋯」里，这里给一个入口
      items.push({ label: "搜索（Ctrl+K）", onClick: () => openGlobalSearch() });
    }
    items.push({
      label: themeActionLabel(settings),
      divider: true,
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
    setMobileRail(false);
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
      layoutModesNow().map((m) => ({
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
    saver.schedule("settings");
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
      saver.schedule("view");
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
    // 浮层（对话框 / 卡背 / ＋弹层 / 右键菜单 / 科目弹层 / 手机抽屉）统一走浮层栈：
    // 谁最后开谁先关。Esc 走的是同一个栈，所以两个入口永远关同一层、同一顺序。
    if (closeTopLayer()) return true;
    // 下面几层没登记进浮层栈（老代码路径的兜底）
    if (cardPeek.isOpen) {
      cardPeek.close();
      return true;
    }
    if (addSheetOpen) {
      closeAddSheet();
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
      saver.schedule("view");
      return true;
    }
    if (st.pane === "map" && st.mode === "review") {
      toggleReview();
      return true;
    }
    // 子图 / 关联总图都是「下一层页面」：返回键先回上一层，别一步退到桌面
    if (st.pane === "map" && st.current.overview === 1) {
      exitOverview();
      return true;
    }
    if (st.pane === "map" && st.current.subMapId) {
      openSubMap(null);
      return true;
    }
    return false;
  }

  // MainActivity 只认这一个全局入口；桌面上用不到（Esc 走的是同一套关闭逻辑）
  const winBack = window as unknown as { __mmBack?: () => boolean };
  winBack.__mmBack = backOneStep;
  window.addEventListener("pagehide", () => {
    if (winBack.__mmBack === backOneStep) delete winBack.__mmBack;
  });
  // 安卓从最近任务里把页面还原回来（bfcache）：页面没被重载，上面的 pagehide
  // 已经把入口删了，不补回来的话返回键从此失灵（用户按了没反应）。
  window.addEventListener("pageshow", () => {
    if (!winBack.__mmBack) winBack.__mmBack = backOneStep;
  });

  // ── 键盘 ──
  window.addEventListener("keydown", (e) => {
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

    // Ctrl/⌘+K：全局搜索。在输入框里也要能唤起（页面里正在打字的用户更想搜）
    if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openGlobalSearch();
      return;
    }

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
    // 焦点在按钮/链接/菜单项上时，Tab、Enter、空格等交给控件自己（键盘导航不能被画布快捷键劫走）
    if (
      target?.closest(
        "button, a, summary, [role='button'], [role='tab'], [role='menuitem'], [role='option'], [role='radio'], [role='switch']",
      )
    ) {
      return;
    }

    const selected = viewStore.get().selectedNodeId;

    // Ctrl/⌘+B：和编辑器里一样的手感，对选中卡切换加粗
    if (mod && e.key.toLowerCase() === "b") {
      if (!selected) return;
      e.preventDefault();
      toggleBold(selected);
      return;
    }

    if (e.key === "Tab") {
      // Shift+Tab（反向）放行：焦点在 body 上时画布只吃正向，反向留给浏览器把焦点移出去
      if (e.shiftKey) return;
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
      // 与返回键保持同一套逐层退出顺序（current 层 → 父层 → 最后取消选中）
      if (e.defaultPrevented) return;
      if (backOneStep()) return;
      if (selected) selectNode(null);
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
  };
  dbStore.subscribe(onStoreChange);
  // 选中节点是视图态里改得最勤的字段：只同步画布选中态，不跑整套顶栏/导轨/卡库渲染
  // （C7）原来这里每次视图变化都把整份视图态 JSON.stringify 一遍当键（选中节点也走这里，
  // 是全应用最高频的路径）。改成逐字段浅比较：collapsed 是两层字典，但全项目每次都整个换新，
  // 按对象身份比较就行；小字段逐个比。值相等时返回上一趟的键（同一个哨兵对象），
  // 订阅器用 Object.is 比较，相等就不回调。
  let lastViewKey: Pick<ViewState, "current" | "collapsed" | "notesView" | "noteChapter" | "mode" | "pane" | "railOpen" | "layoutMode"> | null = null;
  const viewRenderKey = (
    st: ViewState,
  ): Pick<ViewState, "current" | "collapsed" | "notesView" | "noteChapter" | "mode" | "pane" | "railOpen" | "layoutMode"> => {
    const c = st.current;
    if (
      lastViewKey &&
      lastViewKey.collapsed === st.collapsed &&
      lastViewKey.notesView === st.notesView &&
      lastViewKey.noteChapter === st.noteChapter &&
      lastViewKey.mode === st.mode &&
      lastViewKey.pane === st.pane &&
      lastViewKey.railOpen === st.railOpen &&
      lastViewKey.layoutMode === st.layoutMode &&
      lastViewKey.current.subjectId === c.subjectId &&
      lastViewKey.current.chapterId === c.chapterId &&
      lastViewKey.current.subMapId === c.subMapId &&
      (lastViewKey.current.overview ?? null) === (c.overview ?? null)
    ) {
      return lastViewKey;
    }
    lastViewKey = {
      current: { subjectId: c.subjectId, chapterId: c.chapterId, subMapId: c.subMapId, ...(c.overview ? { overview: 1 as const } : {}) },
      collapsed: st.collapsed,
      notesView: st.notesView,
      noteChapter: st.noteChapter,
      mode: st.mode,
      pane: st.pane,
      railOpen: st.railOpen,
      layoutMode: st.layoutMode,
    };
    return lastViewKey;
  };
  viewStore.subscribe(onStoreChange, viewRenderKey);
  viewStore.subscribe(
    (id: string | null) => {
      if (viewStore.get().pane === "map") canvas.setSelected(id);
    },
    (st) => st.selectedNodeId,
  );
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
  // 桌面滚轮 / 触控板滚轮同样算「自己动过视野」：跳过开场补 fit，免得把镜头抢回去
  mapPane.addEventListener(
    "scroll",
    () => {
      viewTouched = true;
    },
    { capture: true, passive: true },
  );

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
  // 页面真的要走时才拆视图：常驻监听与观察器一次性摘干净，别留着继续跑。
  // ★ 不能挂在 pagehide 上 —— 安卓从最近任务还原（bfcache）时**只给 pagehide**，
  //   那时候页面还会回来，拆了监听再还原回来的话界面就是死的（点不动）。
  window.addEventListener("beforeunload", () => {
    canvas.dispose();
    noteView.dispose();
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
