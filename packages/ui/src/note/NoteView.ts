/**
 * 卡库模块 —— 造卡台 + 卡库
 *
 * 结构：
 *   手机：造卡台（home，一次造一张，划走 / 点保存，下一张空白卡滑上来）
 *         → 卡库（存好的卡：改卡、排序、背诵；顶部芯片唤起科目弹层换科/建科）
 *   桌面：左侧学科导轨选科（main 管），这里只放当前科目的卡库；造卡台只在手机出现
 *
 * 两种卡：
 *   问答卡  正面问题 → 翻面看答案；答案里的【关键词】高亮，背诵时可一键遮成 ▢
 *   挖空卡  只有一面：原文遮洞，点洞逐个揭示，点空白 / 空格 一次全揭示
 *           ——答案本来就是同一句原文，再翻一面只是把它显示第二遍
 *
 * 两种标记互不干扰：（）是挖空（要背出的答案），【】是关键词（背时盯住哪个词）。
 *
 * 背诵不记进度、不排复习计划——用户明确不要「掌握度」那套。
 * 只保留最基本的：上一张 / 下一张 / 翻面（问答卡）/ 全部揭示（挖空卡）/ 遮住关键词 / 打乱 / 只看星标。
 */

import type { Card, CardType, Note, NoteChapter, Subject } from "../../../core/src/model/db.ts";
import {
  cardHaystack,
  cardType,
  cardsInChapter,
  chaptersOf,
  notebookOf,
  normalizeQuery,
  noteStats,
  studyCards,
} from "../../../core/src/notes/notes.ts";
import { countHoles, findHoles, maskBlocks, maskHole, toPlainText } from "../../../core/src/cloze/parse.ts";
import { countMarks, findMarks } from "../../../core/src/cloze/keywords.ts";
import {
  alertDialog,
  askText,
  choiceDialog,
  confirmDialog,
  panelDialog,
} from "../ui/dialogs.ts";
import { dropIndexForFilteredRow } from "./dragOrder.ts";

const PHONE_MEDIA = "(max-width: 760px)";

/**
 * 全局共用一个 MediaQueryList：matchMedia 每次调用都要解析一遍查询串，
 * 而 isPhone() 现在在打字路径上（sync 早退）每键都会问一次，别再重复解析。
 * 顺带让它一直有引用，断点 change 监听也就不会被回收。
 */
let phoneQuery: MediaQueryList | null = null;
function phoneMedia(): MediaQueryList {
  phoneQuery ??= window.matchMedia(PHONE_MEDIA);
  return phoneQuery;
}

function isPhone(): boolean {
  return phoneMedia().matches;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** 多选行上的一行预览：扒掉（）【】标记、压成一行，太长留给 CSS 截断 */
function plainPreview(text: string): string {
  return toPlainText(text)
    .replace(/[【】]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 编辑器里要显示的正文：合法【关键词】的括号藏起来，只留高亮文字。
 * 存储格式不动，仍是【】；这里只改显示。
 */
function keywordMarkup(value: string): string {
  const marks = findMarks(value);
  if (marks.length === 0) return escapeHtml(value);
  let html = "";
  let at = 0;
  for (const mark of marks) {
    html += escapeHtml(value.slice(at, mark.start));
    // 括号只做隐形占位（visibility:hidden 仍占字宽），否则折行位置会和
    // 真正带【】排版的 textarea 对不上，光标就会错位
    html +=
      `<span class="mm-kw-edit"><span class="mm-kw-bracket">【</span>` +
      `${escapeHtml(mark.text)}<span class="mm-kw-bracket">】</span></span>`;
    at = mark.end;
  }
  html += escapeHtml(value.slice(at));
  // 末尾换行会被 pre-wrap 吃掉，补一个零宽字符保住最后一行的高度
  if (value.endsWith("\n")) html += "\u200b";
  return html;
}

/** textarea 里第 index 个字符在屏幕上的位置（用同款样式量的隐藏镜像） */
function caretPoint(
  ta: HTMLTextAreaElement,
  index: number,
): { left: number; top: number; height: number } {
  const cs = getComputedStyle(ta);
  const mirror = document.createElement("div");
  const s = mirror.style;
  s.position = "fixed";
  s.left = "0";
  s.top = "0";
  s.visibility = "hidden";
  s.pointerEvents = "none";
  s.boxSizing = "border-box";
  // clientWidth 已经扣掉边框和滚动条：镜像按它排版，折行位置才和 textarea 一模一样
  s.width = `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`;
  for (const prop of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-variant",
    "letter-spacing",
    "word-spacing",
    "text-align",
    "text-transform",
    "text-indent",
    "line-height",
    "white-space",
    "overflow-wrap",
    "word-break",
    "tab-size",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
  ]) {
    s.setProperty(prop, cs.getPropertyValue(prop));
  }
  mirror.textContent = ta.value.slice(0, index);
  const marker = document.createElement("span");
  marker.textContent = ta.value.slice(index, index + 1) || "\u200b";
  mirror.append(marker);
  document.body.append(mirror);
  const box = marker.getBoundingClientRect();
  const taBox = ta.getBoundingClientRect();
  const height = parseFloat(cs.lineHeight) || box.height;
  mirror.remove();
  return {
    left: taBox.left + box.left - ta.scrollLeft,
    top: taBox.top + box.top - ta.scrollTop,
    height,
  };
}

export interface NoteViewCallbacks {
  /** 科目弹层里点行：切到该科（不换页，留在造卡台） */
  onSelectSubject?: (subjectId: string) => void;
  onCreateSubject?: () => void;
  /** 页头 ✎ 重命名科目（main 走 askText 流程） */
  onRenameSubject?: (subjectId: string) => void;
  /** 行上 ⋯ 菜单（重命名 / 删除），锚在按钮旁；main 决定弹层形态 */
  onSubjectMenu?: (subjectId: string, anchor: HTMLElement) => void;
  /** 卡库页的 ← 返回（手机回造卡台） */
  onBackToHome?: () => void;
  /** 造卡台上点「卡库」：去看这个科目存好的卡 */
  onOpenCards?: () => void;
  /** 造卡台存一张：subjectId 是「按下保存那一刻」的科目，动画这 200ms 里换了科也不会串到别科 */
  onSaveCard?: (question: string, answer: string, type: CardType, subjectId: string) => void;
  /** 快捷输入条回车：main 用 cardFromText 成卡；正看着某一章时 chapterId 非空，新卡直接归进去 */
  onQuickAdd?: (text: string, chapterId?: string | null) => void;
  /** ＋问答卡 / ＋挖空卡；同上，章节视图里建的卡直接归进这一章 */
  onAddCard?: (type: CardType, chapterId?: string | null) => void;
  /**
   * 下面这一组都要带 subjectId：卡片改动有 220ms 防抖，落笔时用户可能已经切了科、
   * 甚至那一科已经没了。让 main 在写库那一刻才去问「当下是哪科」就会把字塞进别的本子里，
   * 或者干脆塞不进任何本子。
   */
  onRemoveCard?: (cardId: string, subjectId: string) => void;
  onUpdateCard?: (
    cardId: string,
    patch: { question?: string; answer?: string },
    subjectId: string,
  ) => void;
  onSetCardType?: (cardId: string, type: CardType, subjectId: string) => void;
  onToggleStar?: (cardId: string, subjectId: string) => void;
  onMoveCard?: (cardId: string, direction: -1 | 1, subjectId: string) => void;
  /** 拖拽排序落点：toIndex 是「抽出来之后」的目标下标 */
  onReorderCard?: (cardId: string, toIndex: number, subjectId: string) => void;
  /**
   * 章节：从总卡库挑几张卡 → 新建章节 / 归入已有章。
   * 建章要回传新章 id，视图好把筛选落在这章上（main 同步建完就能拿到）。
   */
  onCreateChapter?: (
    name: string,
    cardIds: string[],
    subjectId: string,
  ) => string | undefined;
  onRenameChapter?: (chapterId: string, name: string, subjectId: string) => void;
  /** 删章只摘卡的归属，卡一张不删（core deleteChapter 保证） */
  onDeleteChapter?: (chapterId: string, subjectId: string) => void;
  /** chapterId = null 表示移出章节 */
  onAssignChapter?: (cardIds: string[], chapterId: string | null, subjectId: string) => void;
  /** 粘贴导入；正看着某一章时 chapterId 非空，导进来的卡直接归进这一章 */
  onImport?: (chapterId?: string | null) => void;
}

export interface NoteViewOptions {
  root: HTMLElement;
  callbacks?: NoteViewCallbacks;
}

export interface NotesViewFlags {
  /** 手机上是否停在造卡台（桌面无意义，侧栏常开） */
  home: boolean;
}

interface PendingEdit {
  patch: { question?: string; answer?: string };
  timer: ReturnType<typeof setTimeout> | null;
  /** 敲下这一下时屏上显示的是哪一科的卡：防抖到点时可能已经换科了 */
  subjectId: string;
}

/** 一个支持「划线标记关键词」的编辑框上下文 */
interface KeywordArea {
  ta: HTMLTextAreaElement;
  cardId: string;
  field: "question" | "answer";
  refresh: () => void;
  sync: () => void;
  /** 只重算滚动条让位（resize / 刚插进文档时用，不重建高亮内容） */
  syncGeometry: () => void;
}

interface StudySession {
  ids: string[];
  index: number;
  flipped: boolean;
  revealed: Set<string>;
  allRevealed: boolean;
  /** 问答卡背面的【关键词】是否收成 ▢ */
  kwHidden: boolean;
  /** 遮住状态下被单独点开的关键词 */
  kwRevealed: Set<string>;
  starOnly: boolean;
  shuffle: boolean;
  /** 背哪一章；null = 整库（开始背诵那一刻定下，中途不变） */
  chapterId: string | null;
}

/** 一次进行中的卡片拖拽 */
interface CardDrag {
  cardId: string;
  row: HTMLElement;
  list: HTMLElement;
  /** 拖动开始时 row 的后一个兄弟：Esc 取消时插回原位用 */
  originalNext: Element | null;
  startIndex: number;
  /** 拖动开始时这张卡在可见行里的位置：没挪动过就按原位落 */
  startPos: number;
  /** 发起这次拖动的指针：window 上的兜底监听只认它，第二根手指不算 */
  pointerId: number;
  /** 最近一次指针 Y（视口坐标）：自动滚动时落点要跟着重算 */
  lastY: number;
  /** 每帧滚动的像素数，0 = 不在边缘 */
  edge: number;
  frame: number;
  /** 摘掉挂在 window 与 document 上的监听、取消逐帧滚动：正常松手和被列表打断都走这一段 */
  cleanup: () => void;
}

export class NoteView {
  readonly pane: HTMLElement;

  #cb: NoteViewCallbacks;
  #subjects: Subject[] = [];
  #currentSid: string | null = null;
  #home = false;
  #content: HTMLElement;
  // 造卡台
  #deckChip: HTMLButtonElement;
  #deckLib: HTMLButtonElement;
  #deckStage: HTMLElement;
  #deckCardHost: HTMLElement;
  #deckSaveBtn: HTMLButtonElement;
  #deckFoot: HTMLElement;
  #deckMode: CardType = "basic";
  #deckBusy = false;
  /** 刚存完一张：下次重渲染给新卡 .enter 入场动画，且不带旧草稿 */
  #deckSaved = false;
  #deckKey: string | null = null;
  // 科目弹层
  #sheetWrap: HTMLElement;
  #sheetList: HTMLElement;
  #sheetCount: HTMLElement;
  /** 弹层没开着时列表不建，数据变了就把这里置真，开弹层那一下再补（见 #renderSubjects） */
  #sheetStale = true;
  #titleEl: HTMLElement | null = null;
  #metaEl: HTMLElement | null = null;
  #structureKey: string | null = null;
  #study: StudySession | null = null;
  #pending = new Map<string, PendingEdit>();
  #kwAreas = new WeakMap<HTMLTextAreaElement, KeywordArea>();
  #kwSyncFrame = 0;
  #markFloat: HTMLButtonElement;
  #markCtx: KeywordArea | null = null;
  #cardDrag: CardDrag | null = null;
  #quickInput: HTMLInputElement | null = null;
  // 卡库页内筛选：只在视图层存在，不进库、不进结构签名
  #libQuery = "";
  #libList: HTMLElement | null = null;
  #libInput: HTMLInputElement | null = null;
  #libCount: HTMLElement | null = null;
  #libTimer: number | null = null;
  // 章节筛选：null = 全部；章节是总库之上的分组，筛选同样只看视图
  #libChapter: string | null = null;
  // 多选：挑总库里的卡建章 / 归章
  #selecting = false;
  #selected = new Set<string>();
  #pickCountEl: HTMLElement | null = null;
  #pickCreateBtn: HTMLButtonElement | null = null;
  #pickAssignBtn: HTMLButtonElement | null = null;

  constructor(opts: NoteViewOptions) {
    this.#cb = opts.callbacks ?? {};

    this.pane = document.createElement("section");
    this.pane.className = "mm-notes-pane";
    this.pane.tabIndex = -1;

    // ── 造卡台（手机 home；桌面由 CSS 整页隐藏）──
    const deck = document.createElement("div");
    deck.className = "mm-deck-page";

    const deckTop = document.createElement("div");
    deckTop.className = "mm-deck-top";

    this.#deckChip = document.createElement("button");
    this.#deckChip.type = "button";
    this.#deckChip.className = "mm-deck-chip";
    this.#deckChip.title = "换科目 / 新建科目";
    this.#deckChip.addEventListener("click", () => this.#openSubjectSheet());

    this.#deckLib = document.createElement("button");
    this.#deckLib.type = "button";
    this.#deckLib.className = "mm-deck-lib";
    this.#deckLib.title = "看这个科目的卡库";
    this.#deckLib.addEventListener("click", () => this.#cb.onOpenCards?.());

    deckTop.append(this.#deckChip, this.#deckLib);

    // 卡堆舞台：底片永远垫在当前卡后面，存一张顶上来一张
    this.#deckStage = document.createElement("div");
    this.#deckStage.className = "mm-deck-stage";

    const under2 = document.createElement("div");
    under2.className = "mm-deck-under u2";
    const under1 = document.createElement("div");
    under1.className = "mm-deck-under u1";

    const deckScroll = document.createElement("div");
    deckScroll.className = "mm-deck-scroll";
    this.#deckCardHost = document.createElement("div");
    this.#deckCardHost.className = "mm-deck-host";
    deckScroll.append(this.#deckCardHost);

    this.#deckStage.append(under2, under1, deckScroll);

    this.#deckFoot = document.createElement("div");
    this.#deckFoot.className = "mm-deck-foot";

    const deckImport = document.createElement("button");
    deckImport.type = "button";
    deckImport.className = "mm-btn mm-deck-import";
    deckImport.textContent = "⇪ 导入";
    deckImport.title = "把讲义原文粘贴切成卡片";
    deckImport.addEventListener("click", () => {
      this.flush();
      this.#cb.onImport?.();
    });

    this.#deckSaveBtn = document.createElement("button");
    this.#deckSaveBtn.type = "button";
    this.#deckSaveBtn.className = "mm-btn primary mm-deck-save";
    this.#deckSaveBtn.textContent = "保存并下一张";
    this.#deckSaveBtn.disabled = true;
    this.#deckSaveBtn.addEventListener("click", () => this.#commitDeck(0));

    this.#deckFoot.append(deckImport, this.#deckSaveBtn);

    deck.append(deckTop, this.#deckStage, this.#deckFoot);

    // ── 科目弹层（造卡台顶部芯片唤起）──
    this.#sheetWrap = document.createElement("div");
    this.#sheetWrap.className = "mm-subj-sheet";
    this.#sheetWrap.hidden = true;

    const sheetMask = document.createElement("div");
    sheetMask.className = "mm-subj-sheet-mask";
    sheetMask.addEventListener("click", () => this.#closeSubjectSheet());

    const sheetPanel = document.createElement("div");
    sheetPanel.className = "mm-subj-sheet-panel";
    sheetPanel.setAttribute("role", "dialog");
    sheetPanel.setAttribute("aria-modal", "true");
    sheetPanel.setAttribute("aria-label", "选择科目");

    const sheetHead = document.createElement("div");
    sheetHead.className = "mm-subjects-head";

    const sheetLabel = document.createElement("span");
    sheetLabel.className = "mm-subjects-label";
    sheetLabel.textContent = "科目";

    this.#sheetCount = document.createElement("span");
    this.#sheetCount.className = "mm-subjects-count";
    this.#sheetCount.textContent = "0";

    const sheetClose = document.createElement("button");
    sheetClose.type = "button";
    sheetClose.className = "mm-subj-sheet-close";
    sheetClose.textContent = "✕";
    sheetClose.setAttribute("aria-label", "关闭科目列表");
    sheetClose.addEventListener("click", () => this.#closeSubjectSheet());

    const sheetCreate = document.createElement("button");
    sheetCreate.type = "button";
    sheetCreate.className = "mm-btn mm-btn-sm";
    sheetCreate.textContent = "＋ 新建科目";
    sheetCreate.addEventListener("click", () => {
      this.#closeSubjectSheet();
      this.#cb.onCreateSubject?.();
    });

    sheetHead.append(sheetLabel, this.#sheetCount, sheetClose, sheetCreate);

    this.#sheetList = document.createElement("div");
    this.#sheetList.className = "mm-subjects-list mm-subj-sheet-list";

    sheetPanel.append(sheetHead, this.#sheetList);
    this.#sheetWrap.append(sheetMask, sheetPanel);

    // ── 卡库内容（桌面由左侧学科导轨选科，这里只放内容） ──
    const layout = document.createElement("div");
    layout.className = "mm-notes-layout";

    const main = document.createElement("section");
    main.className = "mm-note-main";
    this.#content = document.createElement("div");
    this.#content.className = "mm-note-content";
    main.append(this.#content);

    layout.append(main);
    this.pane.append(deck, layout, this.#sheetWrap);
    opts.root.append(this.pane);

    // 背诵快捷键：只在背诵模式生效；输入框/下拉里不抢键
    window.addEventListener("keydown", (e) => this.#onKeyDown(e));
    window.addEventListener("beforeunload", () => this.flush());

    // ── 选区旁浮出的「标记」按钮 ──
    this.#markFloat = document.createElement("button");
    this.#markFloat.type = "button";
    this.#markFloat.className = "mm-btn primary mm-btn-sm mm-kw-float";
    this.#markFloat.textContent = "标记";
    this.#markFloat.title = "把选中的文字标成关键词（存成【】）";
    // 别让按钮抢走 textarea 的选区
    this.#markFloat.addEventListener("mousedown", (e) => e.preventDefault());
    this.#markFloat.addEventListener("click", () => this.#markSelection());
    document.body.append(this.#markFloat);

    // 鼠标拖选常常在 textarea 外松手，所以监听放在 document 上
    document.addEventListener("mouseup", () => this.#syncMarkFloat());
    window.addEventListener("keyup", () => this.#syncMarkFloat());
    document.addEventListener(
      "scroll",
      () => {
        if (!this.#markCtx) return;
        this.#hideMarkFloat();
      },
      true,
    );
    window.addEventListener("blur", () => this.#hideMarkFloat());
    window.addEventListener("resize", () => {
      this.#hideMarkFloat();
      // 宽度一变，滚动条出现与否会变，显示层要让出同样的宽度
      if (this.#kwSyncFrame) cancelAnimationFrame(this.#kwSyncFrame);
      this.#kwSyncFrame = requestAnimationFrame(() => {
        this.#kwSyncFrame = 0;
        this.#syncKeywordGeometry();
      });
    });
    // 跨断点回桌面要补算：手机端 sync() 早退（镜像层被 CSS 藏了），层里可能还是
    // 切到手机之前那份旧正文；一旦回到桌面，那层就是用户唯一能看见的字，
    // 不重算就会「高亮层是旧字、textarea 是新字」错位。切到手机则什么都不用做。
    phoneMedia().addEventListener("change", (e) => {
      if (e.matches) return;
      for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
        this.#kwAreas.get(ta)?.sync();
      }
    });
    this.#bindKeyboardReveal();
  }

  /**
   * 手机键盘一弹，可视区矮掉一大截，正在编辑的输入框会被留在键盘和底栏后面，
   * 而 WebView 不会自己把内层滚动容器滚回来。聚焦和视口变化时补滚一次：
   * 只滚到「刚好看见」，已经在视野里就不动，免得打字时页面乱跳。
   */
  #bindKeyboardReveal(): void {
    const reveal = (): void => {
      if (!isPhone()) return;
      const el = document.activeElement;
      if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return;
      if (!this.pane.contains(el)) return;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    this.pane.addEventListener("focusin", (e) => {
      if (!isPhone()) return;
      if (!(e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)) return;
      // 键盘要过一两帧才把布局压下去，等压完再滚；之后 visualViewport 的 resize 再兜一次
      requestAnimationFrame(() => requestAnimationFrame(reveal));
    });
    window.visualViewport?.addEventListener("resize", reveal);
  }

  // ─────────────────────────── 公开 API ───────────────────────────

  /** 主应用每次数据变化都会调这个 */
  setSubjects(subjects: Subject[], currentSubjectId: string | null, flags: NotesViewFlags): void {
    const changed = currentSubjectId !== this.#currentSid;
    // 换科和造卡台 / 卡库互换都是整屏换内容，滚动该回顶部；
    // 其余结构重绘（改类型、删卡、撤销）不归零，别把正在看的那一行甩走
    let resetScroll = changed;

    if (changed) {
      this.#flushAll();
      this.#study = null;
      // 哨兵必须是 null 而不是空库指纹 "#"：两边相等会跳过重绘，
      // 屏上留下上一科的卡，打字全丢进不存在的卡 id 里
      this.#structureKey = null;
      // 筛选是「这一科里」的事：换科还留着旧关键词，手机上又只有一个被 CSS 藏掉的
      // 清筛按钮，看起来就像卡库被清空了
      if (this.#libTimer !== null) clearTimeout(this.#libTimer);
      this.#libTimer = null;
      this.#libQuery = "";
      this.#libChapter = null;
      this.#selecting = false;
      this.#selected.clear();
    }

    if (flags.home !== this.#home) {
      this.#home = flags.home;
      this.#structureKey = null;
      resetScroll = true;
      // 回造卡台就收掉多选：再回来时不该还挂着一排勾
      if (this.#home) {
        this.#selecting = false;
        this.#selected.clear();
      }
    }
    this.pane.classList.toggle("home", this.#home);

    this.#subjects = subjects;
    this.#currentSid = currentSubjectId;
    this.#renderSubjects();
    this.#syncDeckHead();

    // 造卡台只在「科目或卡数」变了时重建；平时重绘不动它，草稿才留得住
    const deckKey = `${currentSubjectId ?? ""}:${this.#notebook()?.cards.length ?? 0}`;
    if (deckKey !== this.#deckKey) {
      this.#deckKey = deckKey;
      this.#renderDeck();
    }

    const book = this.#notebook();
    // 章被删了（本页删的、撤销的、别处改的）：筛选落空就当「全部」，别让列表看着像整库空了
    if (book && this.#libChapter && !chaptersOf(book).some((ch) => ch.id === this.#libChapter)) {
      this.#libChapter = null;
      this.#structureKey = null;
    }

    const key = book ? this.#signature(book) : "empty";
    // 背诵中不要被文本 / 星标保存打断；但结构真的变了（撤销删卡、建章、导入）要跟上
    if (!changed && this.#study && book && key === this.#structureKey) return;

    if (key !== this.#structureKey) {
      this.#renderContent(resetScroll);
    } else {
      this.#updateHead();
      // 列表不重建的那条路：文本还是要跟着库走，否则撤销之后屏上留着旧字
      if (book) this.#syncFields(book);
    }
  }

  /** 把还没写回输入框的改动立刻提交（切科目 / 保存前调用） */
  flush(): void {
    this.#flushAll();
  }

  /** 卡库当前筛在哪一章（只读）；「全部」或这一章已经不在了 → null */
  activeChapterId(): string | null {
    const book = this.#notebook();
    return book ? this.#activeChapter(book)?.id ?? null : null;
  }

  // ─────────────────────────── 数据定位 ───────────────────────────

  #currentSubject(): Subject | null {
    if (!this.#currentSid) return null;
    return this.#subjects.find((s) => s.id === this.#currentSid) ?? null;
  }

  #notebook(): Note | null {
    const subject = this.#currentSubject();
    return subject ? notebookOf(subject) : null;
  }

  /** 当前筛选落到的那一章；「全部」或章节已被删 → null */
  #activeChapter(book: Note): NoteChapter | null {
    if (!this.#libChapter) return null;
    return chaptersOf(book).find((ch) => ch.id === this.#libChapter) ?? null;
  }

  /**
   * 卡库列表的「结构指纹」：只有真需要重排列表的变化才算变了——
   * 卡的顺序（id 序列）和类型（决定行里有哪些输入框）。
   * 星标不进这里：它为一张钮拆掉整个列表不值得（滚动位置、光标全丢），
   * 点星时自己改按钮，页头统计走 #updateHead()。
   * 章节名和卡上的归属要进：芯片、分组和按章背诵都靠它们。
   */
  #signature(note: Note): string {
    const chapters = chaptersOf(note)
      .map((ch) => `${ch.id}:${ch.name}`)
      .join(",");
    const cards = note.cards
      .map((card) => `${card.id}:${cardType(card)}:${card.chapterId ?? ""}`)
      .join("|");
    return `${chapters}#${cards}`;
  }

  #metaText(note: Note): string {
    const s = noteStats(note);
    if (s.cards === 0) return "还没有卡片";
    const bits = [`${s.cards} 张卡`];
    if (s.basic > 0) bits.push(`${s.basic} 问答`);
    if (s.cloze > 0) bits.push(`${s.cloze} 挖空`);
    if (s.holes > 0) bits.push(`${s.holes} 处挖空`);
    if (s.starred > 0) bits.push(`${s.starred} 星标`);
    const chapters = chaptersOf(note).length;
    if (chapters > 0) bits.push(`${chapters} 章`);
    return bits.join(" · ");
  }

  #subjectMeta(subject: Subject): string {
    const book = notebookOf(subject);
    if (!book) return "还没记过";
    const s = noteStats(book);
    if (s.cards === 0) return "还没记过";
    const bits = [`${s.cards} 张`];
    if (s.cloze > 0) bits.push(`${s.cloze} 挖空`);
    if (s.starred > 0) bits.push(`★${s.starred}`);
    return bits.join(" · ");
  }

  // ─────────────────────────── 造卡台 ───────────────────────────

  #syncDeckHead(): void {
    const subject = this.#currentSubject();
    this.#deckChip.textContent = subject ? `${subject.name} ▾` : "选择科目 ▾";
    const book = this.#notebook();
    this.#deckLib.textContent = `卡库 · ${book ? book.cards.length : 0}`;
    this.#deckLib.style.display = subject ? "" : "none";
    this.#sheetCount.textContent = String(this.#subjects.length);
  }

  /** 重建造卡台上的当前卡。草稿（没存过的字）会原样带回新卡里 */
  #renderDeck(): void {
    const host = this.#deckCardHost;
    this.#deckStage.classList.remove("saving");
    this.#deckBusy = false;

    const subject = this.#currentSubject();
    if (!subject) {
      this.#deckFoot.style.display = "none";
      host.innerHTML = "";
      const empty = document.createElement("div");
      empty.className = "mm-deck-empty";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      const btn = document.createElement("button");
      btn.className = "mm-btn primary";
      if (this.#subjects.length > 0) {
        text.textContent = "先选一个科目，再开始造卡。";
        btn.textContent = "打开第一个科目";
        btn.addEventListener("click", () => this.#cb.onSelectSubject?.(this.#subjects[0]!.id));
      } else {
        text.textContent = "卡按科目各存一个卡库。\n先建一个科目，再开始造卡。";
        btn.textContent = "＋ 新建第一个科目";
        btn.addEventListener("click", () => this.#cb.onCreateSubject?.());
      }
      empty.append(text, btn);
      host.append(empty);
      return;
    }

    this.#deckFoot.style.display = "";

    // 没在存卡动画里就带走草稿：无关的数据变化不该让用户白打字
    const draft: Record<string, string> = {};
    if (!this.#deckSaved) {
      for (const ta of host.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
        draft[ta.dataset.slot!] = ta.value;
      }
    }

    const card = document.createElement("div");
    card.className = "mm-deck-card" + (this.#deckSaved ? " enter" : "");
    this.#deckSaved = false;

    const seg = document.createElement("div");
    seg.className = "mm-deck-seg";
    for (const [value, label] of [
      ["basic", "问答卡"],
      ["cloze", "挖空卡"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-deck-seg-btn";
      b.textContent = label;
      b.classList.toggle("on", this.#deckMode === value);
      b.addEventListener("click", () => {
        if (this.#deckMode === value || this.#deckBusy) return;
        const carry = this.#readDeckFields();
        this.#deckMode = value;
        this.#renderDeck();
        this.#seedDeckFields(carry);
      });
      seg.append(b);
    }

    const fields = document.createElement("div");
    fields.className = "mm-deck-fields";

    if (this.#deckMode === "basic") {
      const q = this.#deckArea("q", 1, "问什么？");
      q.classList.add("mm-deck-question");
      fields.append(
        q,
        this.#deckDivider("背面 · 答案"),
        this.#deckArea("a", 3, "写要点。答案里可用【关键词】标出背时想盯住的词。"),
      );
    } else {
      const ta = this.#deckArea(
        "t",
        3,
        "贴要背的原文，用（）圈住要背出的答案。",
      );
      const preview = document.createElement("div");
      preview.className = "mm-deck-preview";
      const refresh = (): void => {
        this.#fillClozePreview(preview, ta.value);
        this.#refreshDeckReady();
      };
      ta.addEventListener("input", refresh);
      fields.append(this.#deckDivider("挖空原文"), ta, preview);
      refresh();
    }

    const hint = document.createElement("div");
    hint.className = "mm-deck-hint";
    hint.textContent = "划一下存进卡库，或点下面的按钮";

    card.append(seg, fields, hint);
    host.innerHTML = "";
    host.append(card);

    // 恢复草稿：走 input 事件，预览 / 自适应高度 / 按钮状态一起跟上
    for (const [slot, value] of Object.entries(draft)) {
      const ta = card.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`);
      if (ta && value) {
        ta.value = value;
        ta.dispatchEvent(new Event("input"));
      }
    }

    // 首帧把自适应高度跑一遍：占位符两行的问题框不留半截（隐藏态 scrollHeight 为 0，跳过留给 rows）
    for (const ta of card.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
      ta.style.height = "auto";
      if (ta.scrollHeight > 0) ta.style.height = `${ta.scrollHeight}px`;
    }

    this.#bindDeckSwipe(card);
    this.#refreshDeckReady();
  }

  /** 分区头：小标签 + 拉通右缘的发丝线，把标题区和内容区分开 */
  #deckDivider(text: string): HTMLElement {
    const div = document.createElement("div");
    div.className = "mm-deck-divider";
    const label = document.createElement("span");
    label.textContent = text;
    div.append(label);
    return div;
  }

  #deckArea(slot: "q" | "a" | "t", rows: number, placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = "mm-deck-field";
    ta.dataset.slot = slot;
    ta.rows = rows;
    ta.placeholder = placeholder;
    ta.addEventListener("input", () => {
      // 自适应高度：内容长了卡就长，划动舞台自己会滚
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
      this.#refreshDeckReady();
    });
    return ta;
  }

  #readDeckFields(): { question: string; answer: string } {
    const val = (slot: string): string =>
      this.#deckCardHost.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`)?.value ?? "";
    if (this.#deckMode === "cloze") return { question: "", answer: val("t").trim() };
    return { question: val("q").trim(), answer: val("a").trim() };
  }

  /** 换卡片类型时把已写的字带过去，别让用户白打 */
  #seedDeckFields(carry: { question: string; answer: string }): void {
    const fill = (slot: string, value: string): void => {
      if (!value) return;
      const ta = this.#deckCardHost.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`);
      if (!ta) return;
      ta.value = value;
      ta.dispatchEvent(new Event("input"));
    };
    if (this.#deckMode === "cloze") {
      fill("t", [carry.question, carry.answer].filter(Boolean).join("\n"));
    } else {
      fill("a", carry.answer || carry.question);
    }
  }

  #fillClozePreview(preview: HTMLElement, text: string): void {
    preview.innerHTML = "";
    const holes = findHoles(text);
    const tip = (msg: string): void => {
      const span = document.createElement("span");
      span.className = "mm-deck-preview-tip";
      span.textContent = msg;
      preview.append(span);
    };

    if (!text.trim()) {
      tip("预览：写上原文，这里会显示挖空效果。");
      return;
    }
    if (holes.length === 0) {
      tip("还没挖空：用（）把要背的词圈起来。");
    }

    let cursor = 0;
    for (const hole of holes) {
      if (hole.start > cursor) {
        preview.append(document.createTextNode(text.slice(cursor, hole.start)));
      }
      const span = document.createElement("span");
      span.className = "mm-cloze revealed";
      span.textContent = hole.raw;
      preview.append(span);
      cursor = hole.end;
    }
    if (cursor < text.length) {
      preview.append(document.createTextNode(text.slice(cursor)));
    }
  }

  #refreshDeckReady(): void {
    let has = false;
    for (const ta of this.#deckCardHost.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
      if (ta.value.trim()) {
        has = true;
        break;
      }
    }
    this.#deckSaveBtn.disabled = !has || this.#deckBusy;
  }

  /**
   * 存一张：dir = -1 左划 / 1 右划 / 0 点保存（往上收）。
   * 先让这张卡飞出去，动画完再落库——落库会整卡重渲染，先飞才能看见。
   */
  #commitDeck(dir: -1 | 0 | 1): boolean {
    if (this.#deckBusy) return false;
    const sid = this.#currentSid;
    if (!sid) return false;
    const { question, answer } = this.#readDeckFields();
    if (!question && !answer) return false;
    this.#deckBusy = true;
    this.#deckSaveBtn.disabled = true;

    const card = this.#deckCardHost.querySelector<HTMLElement>(".mm-deck-card");
    this.#deckStage.classList.add("saving");
    if (card) {
      card.style.transition = "none";
      card.classList.add(dir === 0 ? "out-up" : dir < 0 ? "out-left" : "out-right");
    }

    // 科目认这一刻的：动画期间用户可能已经点了别的科，落卡不能跟着跑
    window.setTimeout(() => {
      this.#deckSaved = true;
      this.#cb.onSaveCard?.(question, answer, this.#deckMode, sid);
      // onSaveCard 会触发主应用同步 → setSubjects → 重建造卡台。
      // 万一调用方没刷，这里兜底清场；保持 deckSaved，让 renderDeck 走存卡后路径（不捡旧草稿）
      if (this.#deckSaved) this.#renderDeck();
    }, 200);
    return true;
  }

  /** 划卡手势：从卡的空白处（非输入框 / 按钮）横向拖，过线或快甩就存 */
  #bindDeckSwipe(card: HTMLElement): void {
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let tracking = false;
    // 手势意图：竖向交给原生滚动，横向才转卡片。斜着划时先定轴，别让滚动带出歪斜
    let axis: "x" | "y" | null = null;

    const springBack = (): void => {
      card.style.transform = "";
      card.style.transition = "";
    };

    const detach = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };

    const stop = (): void => {
      tracking = false;
      detach();
    };

    const onMove = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      // 列表重画把这张卡换掉了：收摊，别攥着旧卡继续算
      if (!card.isConnected) {
        stop();
        return;
      }
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!axis) {
        if (Math.hypot(dx, dy) < 8) return;
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (axis !== "x") return;
      card.style.transform = `translateX(${dx}px) rotate(${dx * 0.04}deg)`;
    };

    const onUp = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      stop();
      const dx = e.clientX - startX;
      const dt = performance.now() - startT;
      const width = card.offsetWidth || 320;
      const far = Math.abs(dx) > Math.min(110, width * 0.28);
      const flick = Math.abs(dx) > 44 && dt < 220;
      if (axis !== "x" || !card.isConnected || (!far && !flick)) {
        springBack();
        return;
      }
      // 空白卡存不进去：commit 会原地返回，卡还歪在半路，这里必须扶正
      if (!this.#commitDeck(dx < 0 ? -1 : 1)) springBack();
    };

    // 系统把手势抢走（来电、通知）等价于松手前被打断：扶正
    const onCancel = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      stop();
      springBack();
    };

    card.addEventListener("pointerdown", (e) => {
      if (this.#deckBusy || !e.isPrimary) return;
      // 输入框 / 按钮上的按下是打字和点击，不是划卡
      if ((e.target as HTMLElement).closest("textarea, input, button, select")) return;
      // 上一次手势没收到 up（合成事件 / 系统打断）时卡可能还歪着：新的一按先复位
      springBack();
      tracking = true;
      axis = null;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startT = performance.now();
      try {
        card.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件没有活跃 pointer：move / up 由下面挂在 window 上的监听兜住
      }
      card.style.transition = "none";
      // 挂在 window 上而不是卡上：指针挪出卡（甚至划到操作条上）也不会丢 up
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  }

  // ─────────────────────────── 科目弹层 ───────────────────────────

  #openSubjectSheet(): void {
    if (!this.#sheetWrap.hidden) return;
    this.#sheetWrap.hidden = false;
    // 列表平时不建（见 #renderSubjects）：打开这一下才补上当前科目和卡数
    if (this.#sheetStale) this.#renderSubjects();
    requestAnimationFrame(() => this.#sheetWrap.classList.add("open"));
  }

  /** 返回键用：弹层开着就收掉。收了返回 true */
  closeSubjectSheet(): boolean {
    if (this.#sheetWrap.hidden) return false;
    this.#closeSubjectSheet();
    return true;
  }

  #closeSubjectSheet(): void {
    if (this.#sheetWrap.hidden) return;
    this.#sheetWrap.classList.remove("open");
    this.#sheetWrap.hidden = true;
  }

  #renderSubjects(): void {
    this.#sheetCount.textContent = String(this.#subjects.length);
    // 弹层没开着就不建：这函数是每趟渲染（改一张卡、切一次页签）都会跑到的，
    // 而科目列表只有在用户点「换科目」时才看得见。开弹层时补一次（见 #openSubjectSheet）。
    if (this.#sheetWrap.hidden) {
      this.#sheetStale = true;
      return;
    }
    this.#sheetStale = false;
    const list = this.#sheetList;
    list.innerHTML = "";

    if (this.#subjects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-notes-empty";
      empty.textContent = "还没有科目。\n点「＋ 新建科目」开始。";
      list.append(empty);
      return;
    }

    for (const subject of this.#subjects) {
      list.append(this.#subjectRow(subject));
    }
  }

  #subjectRow(subject: Subject): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-subject-item" + (subject.id === this.#currentSid ? " active" : "");
    row.dataset.subjectId = subject.id;

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-subject-pick";
    if (subject.id === this.#currentSid) pick.setAttribute("aria-current", "true");

    const title = document.createElement("span");
    title.className = "mm-subject-title";
    title.textContent = subject.name;

    const meta = document.createElement("span");
    meta.className = "mm-subject-meta";
    meta.textContent = this.#subjectMeta(subject);

    pick.append(title, meta);
    pick.addEventListener("click", () => {
      this.flush();
      this.#closeSubjectSheet();
      this.#cb.onSelectSubject?.(subject.id);
    });
    row.append(pick);

    const more = document.createElement("button");
    more.type = "button";
    more.className = "mm-subject-more";
    more.textContent = "⋯";
    more.setAttribute("aria-label", `${subject.name} 的更多操作`);
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#cb.onSubjectMenu?.(subject.id, more);
    });
    row.append(more);

    return row;
  }

  // ─────────────────────────── 内容路由 ───────────────────────────

  #renderContent(resetScroll = false): void {
    this.#hideMarkFloat();
    // 换科 / 换章是整屏换内容，滚动从头开始；改卡、删卡这类列表重建留在原位
    if (resetScroll) this.#content.scrollTop = 0;
    // 整块内容要换成新的：手上那场拖拽的监听和自动滚动先收掉，别留下挂死的 #cardDrag
    this.#abortDrag();
    this.#content.innerHTML = "";
    this.#titleEl = null;
    this.#metaEl = null;
    this.#quickInput = null;
    // 列表容器要被换成新的了：旧引用一律作废，防抖里那条待渲染的定时器也不能再动它
    if (this.#libTimer !== null) clearTimeout(this.#libTimer);
    this.#libTimer = null;
    this.#libList = null;
    this.#libInput = null;
    this.#libCount = null;
    // 章节条每次整条重画，旧的勾选计数 / 按钮引用一律作废
    this.#pickCountEl = null;
    this.#pickCreateBtn = null;
    this.#pickAssignBtn = null;

    const subject = this.#currentSubject();
    const book = this.#notebook();
    // 手机上背诵时收起造卡台，把整屏留给卡片
    this.pane.classList.toggle("studying", Boolean(this.#study && book));

    if (this.#study && book) {
      this.#structureKey = this.#signature(book);
      this.#renderStudy(book);
      return;
    }

    if (!subject) {
      this.#study = null;
      this.#structureKey = "empty";
      this.#renderNoSubject();
      return;
    }

    if (!book) {
      this.#study = null;
      this.#structureKey = "empty";
      this.#renderEmptyBook(subject);
      return;
    }

    this.#structureKey = this.#signature(book);
    this.#renderEditor(subject, book);
  }

  #renderNoSubject(): void {
    const wrap = document.createElement("div");
    wrap.className = "mm-note-empty-state";

    const icon = document.createElement("div");
    icon.className = "mm-note-empty-icon";
    icon.textContent = "🗂";

    const text = document.createElement("div");
    text.className = "mm-note-empty-text";

    if (this.#subjects.length > 0) {
      text.textContent = "选一个科目，看它的卡库。";
      const open = document.createElement("button");
      open.className = "mm-btn primary";
      open.textContent = "打开第一个科目";
      open.addEventListener("click", () => this.#cb.onSelectSubject?.(this.#subjects[0]!.id));
      wrap.append(icon, text, open);
    } else {
      text.textContent = "卡按科目各存一个卡库。\n问答卡和挖空卡可以混着放。";
      const create = document.createElement("button");
      create.className = "mm-btn primary";
      create.textContent = "＋ 新建第一个科目";
      create.addEventListener("click", () => this.#cb.onCreateSubject?.());
      wrap.append(icon, text, create);
    }

    this.#content.append(wrap);
  }

  /** 科目在、卡库还没建（一张卡都没记过） */
  #renderEmptyBook(subject: Subject): void {
    const head = this.#bookHead(subject, null);
    const empty = document.createElement("div");
    empty.className = "mm-note-empty-state";
    const text = document.createElement("div");
    text.className = "mm-note-empty-text";
    text.textContent = "这个科目的卡库还是空的。\n回造卡台做几张卡，回来就能背。";
    const row = document.createElement("div");
    row.className = "mm-note-empty-actions";

    const b1 = document.createElement("button");
    b1.className = "mm-btn primary";
    b1.textContent = "＋ 问答卡";
    b1.addEventListener("click", () => this.#addCard("basic"));

    const b2 = document.createElement("button");
    b2.className = "mm-btn";
    b2.textContent = "＋ 挖空卡";
    b2.addEventListener("click", () => this.#addCard("cloze"));

    const b3 = document.createElement("button");
    b3.className = "mm-btn";
    b3.textContent = "⇪ 粘贴导入";
    b3.addEventListener("click", () => {
      this.flush();
      this.#cb.onImport?.();
    });

    row.append(b1, b2, b3);
    empty.append(text, row);
    this.#content.append(head, empty, this.#quickAddBar());
  }

  /**
   * 结构没变、文本却可能被外面换过（撤销/重做把整块库盖回来、粘贴导入）时，
   * 列表不会重建 —— 屏上就留着上一次打的字，库里已经是旧值，两边各说各话。
   * 这里按库里的值把输入框补回去。压着还没回写的那张卡跳过：
   * 它正等着 220ms 定时器把用户手里的字交给主应用，盖回去等于吞字。
   */
  #syncFields(note: Note): void {
    // 一次遍历把行按卡号归堆：几百张卡的库每敲一次字都全子树查两遍的话，手就顿住了
    const rowEls = this.#content.querySelectorAll<HTMLElement>(".mm-note-card");
    if (rowEls.length === 0) return;
    const rows = new Map<string, HTMLElement>();
    for (const row of rowEls) {
      if (row.dataset.cardId) rows.set(row.dataset.cardId, row);
    }
    for (const card of note.cards) {
      if (this.#pending.has(card.id)) continue;
      const row = rows.get(card.id);
      if (!row) continue;
      for (const field of ["question", "answer"] as const) {
        const el = row.querySelector(`[data-field="${field}"]`);
        if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement)) continue;
        if (el.value === card[field]) continue;
        el.value = card[field];
        const area = el instanceof HTMLTextAreaElement ? this.#kwAreas.get(el) : undefined;
        if (area) {
          area.sync();
          area.refresh();
        } else if (field === "answer") {
          const countEl = row.querySelector(".mm-cloze-count");
          if (countEl) countEl.textContent = `${countHoles(el.value)} 处挖空`;
        }
      }
    }
  }

  #updateHead(): void {
    const subject = this.#currentSubject();
    if (!subject) return;
    // 文本没变就别写：setSubjects 每次状态变化都走这里（打字防抖、点星、选中），
    // 而 textContent 一写就是一次 DOM 变更，页头那行统计还会连带量一次不换行的宽度。
    if (this.#titleEl && this.#titleEl.textContent !== subject.name) {
      this.#titleEl.textContent = subject.name;
    }
    const book = this.#notebook();
    if (this.#metaEl) {
      const meta = book ? this.#metaText(book) : "还没记过";
      if (this.#metaEl.textContent !== meta) this.#metaEl.textContent = meta;
    }
  }

  // ─────────────────────────── 编辑视图 ───────────────────────────

  /** 卡库页头：← 返回造卡台 + 科目名 + 统计 + 导入 / 背诵 */
  #bookHead(subject: Subject, book: Note | null): HTMLElement {
    const head = document.createElement("header");
    head.className = "mm-note-head";

    const heading = document.createElement("div");
    heading.className = "mm-note-heading";

    const kickerRow = document.createElement("div");
    kickerRow.className = "mm-note-kicker-row";

    const back = document.createElement("button");
    back.type = "button";
    back.className = "mm-note-back";
    back.textContent = "‹ 造卡";
    back.title = "回造卡台";
    back.addEventListener("click", () => this.#cb.onBackToHome?.());

    const kicker = document.createElement("div");
    kicker.className = "mm-note-kicker";
    kicker.textContent = "卡库";

    kickerRow.append(back, kicker);

    const titleRow = document.createElement("div");
    titleRow.className = "mm-note-title-row";

    this.#titleEl = document.createElement("h2");
    this.#titleEl.className = "mm-note-title";
    this.#titleEl.textContent = subject.name;

    const renameBtn = document.createElement("button");
    renameBtn.className = "mm-card-icon-btn";
    renameBtn.textContent = "✎";
    renameBtn.title = "重命名科目";
    renameBtn.addEventListener("click", () => this.#cb.onRenameSubject?.(subject.id));

    titleRow.append(this.#titleEl, renameBtn);

    this.#metaEl = document.createElement("div");
    this.#metaEl.className = "mm-note-meta";
    this.#metaEl.textContent = book ? this.#metaText(book) : "还没记过";

    heading.append(kickerRow, titleRow, this.#metaEl);

    const actions = document.createElement("div");
    actions.className = "mm-note-head-actions";

    const chapter = book ? this.#activeChapter(book) : null;

    const importBtn = document.createElement("button");
    importBtn.className = "mm-btn";
    importBtn.textContent = "⇪ 粘贴导入";
    importBtn.title = "把讲义原文切成卡片";
    importBtn.addEventListener("click", () => {
      this.flush();
      // 章节视图里导入的卡直接归这一章，免得导完还得回总库再勾
      this.#cb.onImport?.(chapter?.id ?? null);
    });

    const scopeCount = !book
      ? 0
      : chapter
        ? cardsInChapter(book, chapter.id).length
        : book.cards.length;

    const studyBtn = document.createElement("button");
    studyBtn.className = "mm-btn primary";
    studyBtn.textContent = chapter ? "▶ 背这一章" : "▶ 开始背诵";
    studyBtn.disabled = scopeCount === 0;
    studyBtn.title = chapter ? `只背「${chapter.name}」里的 ${scopeCount} 张卡` : "";
    studyBtn.addEventListener("click", () => {
      const target = this.#notebook();
      if (target) void this.#startStudy(target, chapter?.id ?? null);
    });

    actions.append(importBtn, studyBtn);
    head.append(heading, actions);
    return head;
  }

  #renderEditor(subject: Subject, book: Note): void {
    const head = this.#bookHead(subject, book);

    // 勾选表里只留还存在的卡：删卡 / 并本之后不能让幽灵 id 混进章节
    if (this.#selecting) {
      const ids = new Set(book.cards.map((c) => c.id));
      for (const id of [...this.#selected]) {
        if (!ids.has(id)) this.#selected.delete(id);
      }
    } else {
      this.#selected.clear();
    }

    const toolbar = document.createElement("div");
    toolbar.className = "mm-note-toolbar";

    const addBasic = document.createElement("button");
    addBasic.className = "mm-btn";
    addBasic.textContent = "＋ 问答卡";
    addBasic.addEventListener("click", () => this.#addCard("basic"));

    const addCloze = document.createElement("button");
    addCloze.className = "mm-btn";
    addCloze.textContent = "＋ 挖空卡";
    addCloze.addEventListener("click", () => this.#addCard("cloze"));

    const hint = document.createElement("span");
    hint.className = "mm-note-toolbar-hint";
    hint.textContent = "挖空：（关键词）选中 → 点「挖空选中」　关键词：选中 → 点「标记」";

    toolbar.append(addBasic, addCloze, hint);

    const list = document.createElement("div");
    list.className = "mm-note-card-list";
    this.#libList = list;

    // 快捷输入条：手机端常驻（桌面 CSS 藏掉），回车成卡
    this.#content.append(
      head,
      toolbar,
      this.#libSearchRow(),
      this.#chapterBar(book),
      list,
      this.#quickAddBar(),
    );
    this.#renderList(book);
    // 卡片刚插进文档才有布局；补一次让位同步，显示层才能让出滚动条的宽度
    this.#syncKeywordGeometry();
  }

  /**
   * 卡库页内的筛选行：只管这一科的列表，搜的是「屏上看得见的字」。
   * 状态停在视图里（#libQuery），重绘卡库时带着它一起复原。
   */
  #libSearchRow(): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-lib-search";

    const input = document.createElement("input");
    input.type = "search";
    input.className = "mm-input mm-lib-search-input";
    input.placeholder = "搜问题或答案…";
    input.spellcheck = false;
    input.value = this.#libQuery;
    input.setAttribute("aria-label", "在这一科的卡库里搜问题或答案");

    const count = document.createElement("span");
    count.className = "mm-lib-search-count";

    // 输入框自己带 ×（type=search），清空走同一条路：值一变就重排列表
    input.addEventListener("input", () => {
      const raw = input.value;
      if (this.#libTimer !== null) clearTimeout(this.#libTimer);
      // 一行卡要重建两张带划线层的 textarea，几百张时逐字重排会把手绊住
      this.#libTimer = window.setTimeout(() => {
        this.#libTimer = null;
        this.#setQuery(raw);
      }, 160);
    });

    this.#libInput = input;
    this.#libCount = count;
    row.append(input, count);
    return row;
  }

  #setQuery(raw: string): void {
    const q = normalizeQuery(raw);
    if (q === this.#libQuery) return;
    this.#libQuery = q;
    const book = this.#notebook();
    if (book) this.#renderList(book);
  }

  // ─────────────────────────── 章节条 + 多选 ───────────────────────────

  /**
   * 卡库上方的章节条：`选择` + 芯片（全部 / 各章 N 张）。
   *
   * 用户定的模型：总卡库不变，需要细分时从总库挑几张卡、再命名章节。
   * 多选时整条换成操作行 —— 挑卡 →「新建章节…」或「归入…」。
   */
  #chapterBar(book: Note): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "mm-chapter-bar" + (this.#selecting ? " picking" : "");
    if (this.#selecting) {
      this.#fillPickBar(bar, book);
      return bar;
    }

    const selectBtn = document.createElement("button");
    selectBtn.type = "button";
    selectBtn.className = "mm-chapter-select";
    selectBtn.textContent = "☑ 选择";
    selectBtn.title = "勾几张卡，给它们起个章节名";
    selectBtn.addEventListener("click", () => this.#enterSelection());

    const scroll = document.createElement("div");
    scroll.className = "mm-chapter-scroll";
    scroll.append(this.#chapterChip(null, "全部", book.cards.length));

    const chapters = chaptersOf(book);
    for (const chapter of chapters) {
      scroll.append(
        this.#chapterChip(chapter, chapter.name, cardsInChapter(book, chapter.id).length),
      );
    }

    if (chapters.length === 0) {
      const hint = document.createElement("span");
      hint.className = "mm-chapter-hint";
      hint.textContent = "选几张卡，给它们起个章节名";
      scroll.append(hint);
    }

    bar.append(selectBtn, scroll);
    return bar;
  }

  /** 一颗章节芯片；章节那颗带 ⋯（重命名 / 删章），「全部」那颗没有 */
  #chapterChip(chapter: NoteChapter | null, name: string, count: number): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "mm-chapter-chip";

    const active = this.#libChapter === (chapter ? chapter.id : null);
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-chapter-pick" + (active ? " on" : "");
    pick.textContent = `${name} ${count}`;
    pick.title = chapter ? `只看「${name}」里的卡` : "看整库";
    if (active) pick.setAttribute("aria-current", "true");
    pick.addEventListener("click", () => this.#setChapterFilter(chapter ? chapter.id : null));
    wrap.append(pick);

    if (chapter) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mm-chapter-more";
      more.textContent = "⋯";
      more.title = `重命名 / 删除「${name}」`;
      more.setAttribute("aria-label", `管理章节「${name}」`);
      more.addEventListener("click", () => void this.#chapterMenu(chapter));
      wrap.append(more);
    }
    return wrap;
  }

  #setChapterFilter(id: string | null): void {
    if (id === this.#libChapter) return;
    this.flush();
    this.#libChapter = id;
    this.#renderContent(true);
  }

  /** 多选时那条操作行：已选几张 / 全选 / 新建章节 / 归入 / 取消 */
  #fillPickBar(bar: HTMLElement, book: Note): void {
    const count = document.createElement("span");
    count.className = "mm-pick-count";
    this.#pickCountEl = count;

    const makeBtn = (label: string, primary = false): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-btn mm-btn-sm" + (primary ? " primary" : "");
      btn.textContent = label;
      return btn;
    };

    const all = makeBtn("全选");
    all.title = "勾上当前筛出来的全部卡";
    all.addEventListener("click", () => this.#pickAll(book));

    const create = makeBtn("新建章节…", true);
    create.addEventListener("click", () => void this.#createChapterFromSelection());
    this.#pickCreateBtn = create;

    let assign: HTMLButtonElement | null = null;
    if (chaptersOf(book).length > 0) {
      assign = makeBtn("归入…");
      assign.title = "把勾中的卡归进已有章节，或移出章节";
      assign.addEventListener("click", () => void this.#assignSelection());
      this.#pickAssignBtn = assign;
    } else {
      this.#pickAssignBtn = null;
    }

    const cancel = makeBtn("取消");
    cancel.addEventListener("click", () => this.#exitSelection());

    bar.append(count, all, create, ...(assign ? [assign] : []), cancel);
    this.#syncPickBar();
  }

  #syncPickBar(): void {
    const n = this.#selected.size;
    if (this.#pickCountEl) this.#pickCountEl.textContent = `已选 ${n} 张`;
    if (this.#pickCreateBtn) this.#pickCreateBtn.disabled = n === 0;
    if (this.#pickAssignBtn) this.#pickAssignBtn.disabled = n === 0;
  }

  #enterSelection(): void {
    this.flush();
    this.#selecting = true;
    this.#selected.clear();
    this.#renderContent();
  }

  #exitSelection(): void {
    this.#selecting = false;
    this.#selected.clear();
    this.#renderContent();
  }

  /** 全选 / 取消全选：只作用于当前屏上筛出来的卡 */
  #pickAll(book: Note): void {
    const shown = this.#shownEntries(book);
    const allPicked = shown.length > 0 && shown.every((entry) => this.#selected.has(entry.card.id));
    for (const entry of shown) {
      if (allPicked) this.#selected.delete(entry.card.id);
      else this.#selected.add(entry.card.id);
    }
    this.#renderList(book);
    this.#syncPickBar();
  }

  #togglePicked(cardId: string, row: HTMLElement): void {
    const on = !this.#selected.has(cardId);
    if (on) this.#selected.add(cardId);
    else this.#selected.delete(cardId);
    row.classList.toggle("selected", on);
    row.setAttribute("aria-checked", on ? "true" : "false");
    const box = row.querySelector(".mm-select-box");
    if (box) box.textContent = on ? "✓" : "";
    this.#syncPickBar();
  }

  async #createChapterFromSelection(): Promise<void> {
    const book = this.#notebook();
    if (!book || this.#selected.size === 0) return;
    const name = await askText({
      title: "新建章节",
      value: `第 ${chaptersOf(book).length + 1} 章`,
      placeholder: "例如：第一章 马克思主义",
      hint: `已选 ${this.#selected.size} 张卡`,
    });
    if (name === null) return;
    if (!name.trim()) {
      await alertDialog("先给章节起个名字。", "没建成");
      return;
    }
    // 弹框期间数据可能被撤销 / 别处改过：只拿此刻还存在的卡去建章
    const latest = this.#notebook();
    if (!latest) return;
    for (const id of [...this.#selected]) {
      if (!latest.cards.some((card) => card.id === id)) this.#selected.delete(id);
    }
    if (this.#selected.size === 0) return;

    this.flush();
    const id = this.#cb.onCreateChapter?.(name.trim(), [...this.#selected], this.#owningSid());
    this.#selecting = false;
    this.#selected.clear();
    // 建完直接停在这章上看结果；main 没接回调就退回全部
    this.#libChapter = id ?? null;
    this.#renderContent();
  }

  async #assignSelection(): Promise<void> {
    const book = this.#notebook();
    if (!book || this.#selected.size === 0) return;
    const chapters = chaptersOf(book);
    if (chapters.length === 0) return;

    const target = await this.#askChapterTarget(chapters, this.#selected.size);
    if (target === undefined) return;

    const latest = this.#notebook();
    if (!latest) return;
    const ids = [...this.#selected].filter((id) => latest.cards.some((card) => card.id === id));
    if (ids.length === 0) return;

    this.flush();
    this.#cb.onAssignChapter?.(ids, target, this.#owningSid());
    this.#selecting = false;
    this.#selected.clear();
    // 归进哪章就停在哪章看结果；移出则留在原视图，卡从当前筛选里消失是预期
    if (target) this.#libChapter = target;
    this.#renderContent();
  }

  /** 归入哪一章：单选列表（章节 + 「移出章节」）；取消返回 undefined */
  async #askChapterTarget(
    chapters: NoteChapter[],
    count: number,
  ): Promise<string | null | undefined> {
    const body = document.createElement("div");
    body.className = "mm-chapter-target";
    const group = `mm-chapter-target-${Math.random().toString(36).slice(2, 8)}`;
    const options: Array<{ id: string | null; label: string }> = [
      ...chapters.map((ch) => ({ id: ch.id, label: ch.name })),
      { id: null, label: "不归入任何章节（移出）" },
    ];
    options.forEach((opt, i) => {
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = group;
      radio.value = opt.id ?? "";
      radio.checked = i === 0;
      const text = document.createElement("span");
      text.textContent = opt.label;
      row.append(radio, text);
      body.append(row);
    });

    const ok = await panelDialog({
      title: `归入章节 · 已选 ${count} 张`,
      body,
      okText: "确定",
      focus: "cancel",
    });
    if (!ok) return undefined;
    const checked = body.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`);
    if (!checked) return undefined;
    return checked.value === "" ? null : checked.value;
  }

  async #chapterMenu(chapter: NoteChapter): Promise<void> {
    const action = await choiceDialog({
      title: `章节「${chapter.name}」`,
      message: "要重命名，还是删掉这个章节？\n删掉章节不会删卡，卡都留在总卡库里。",
      okText: "重命名…",
      altText: "删除章节",
    });
    if (action === "ok") await this.#renameChapterFlow(chapter);
    else if (action === "alt") await this.#deleteChapterFlow(chapter);
  }

  async #renameChapterFlow(chapter: NoteChapter): Promise<void> {
    const name = await askText({ title: "重命名章节", value: chapter.name });
    if (name === null) return;
    if (!name.trim()) {
      await alertDialog("章节名不能为空。", "没改成");
      return;
    }
    this.flush();
    this.#cb.onRenameChapter?.(chapter.id, name.trim(), this.#owningSid());
    this.#renderContent();
  }

  async #deleteChapterFlow(chapter: NoteChapter): Promise<void> {
    const book = this.#notebook();
    const count = book ? cardsInChapter(book, chapter.id).length : 0;
    const ok = await confirmDialog({
      title: "删除章节",
      message: `删除「${chapter.name}」？\n章节里的 ${count} 张卡会回到总卡库（未分章），一张不删。`,
      okText: "删除章节",
      danger: true,
    });
    if (!ok) return;
    this.flush();
    this.#cb.onDeleteChapter?.(chapter.id, this.#owningSid());
    if (this.#libChapter === chapter.id) this.#libChapter = null;
    this.#renderContent();
  }

  #matchesQuery(card: Card): boolean {
    if (!this.#libQuery) return true;
    return cardHaystack(card).includes(this.#libQuery);
  }

  /** 当前屏上应该出现的卡（章节筛选 + 页内搜索），带库里的真下标 */
  #shownEntries(book: Note): Array<{ card: Card; index: number }> {
    const chapter = this.#activeChapter(book);
    return book.cards
      .map((card, index) => ({ card, index }))
      .filter(
        (entry) =>
          (!chapter || entry.card.chapterId === chapter.id) && this.#matchesQuery(entry.card),
      );
  }

  /** 只换列表容器里的行：搜索行不动，敲到一半的字和光标才不会被吞掉 */
  #renderList(book: Note): void {
    const list = this.#libList;
    if (!list) return;
    // 正要重建这一批行，手上那场拖拽就已经是孤儿了：先把监听和自动滚动收掉
    this.#abortDrag();
    this.#hideMarkFloat();
    const total = book.cards.length;
    const chapter = this.#activeChapter(book);
    const shown = this.#shownEntries(book);
    const filtered = Boolean(this.#libQuery || chapter);

    if (this.#libCount) {
      this.#libCount.textContent = filtered
        ? `${shown.length} / ${total} 张`
        : total > 0
          ? `${total} 张`
          : "";
    }

    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-note-empty-state";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      const actions = document.createElement("div");
      // 制卡那几个按钮手机上要藏（卡库不承担制卡），清筛那颗不能跟着一起藏：
      // 筛到 0 张时它是唯一的出口，所以两种空态分两个容器类
      actions.className = total === 0 ? "mm-note-empty-actions" : "mm-lib-empty-actions";
      if (total === 0) {
        text.textContent = "卡库空了。\n回造卡台补几张，回来接着背。";
        const b1 = this.#emptyAddButton("＋ 问答卡", "basic");
        const b2 = this.#emptyAddButton("＋ 挖空卡", "cloze");
        const b3 = document.createElement("button");
        b3.className = "mm-btn";
        b3.textContent = "⇪ 粘贴导入";
        b3.addEventListener("click", () => {
          this.flush();
          // 正看着某一章时导进来的卡直接归这一章，和页头导入同一口径
          this.#cb.onImport?.(chapter?.id ?? null);
        });
        actions.append(b1, b2, b3);
      } else if (chapter && !this.#libQuery) {
        text.textContent = `「${chapter.name}」里还没有卡。\n回到「全部」勾几张进来。`;
        const all = document.createElement("button");
        all.className = "mm-btn primary";
        all.textContent = "看全部";
        all.addEventListener("click", () => this.#setChapterFilter(null));
        actions.append(all);
      } else {
        text.textContent = chapter
          ? `「${chapter.name}」里没有含「${this.#libQuery}」的卡。`
          : `这一科里没有含「${this.#libQuery}」的卡。`;
        const clear = document.createElement("button");
        clear.className = "mm-btn primary";
        clear.textContent = "清掉筛选";
        clear.addEventListener("click", () => {
          if (this.#libInput) this.#libInput.value = "";
          this.#setQuery("");
          this.#libInput?.focus();
        });
        actions.append(clear);
        if (chapter) {
          const all = document.createElement("button");
          all.className = "mm-btn";
          all.textContent = "看全部";
          all.addEventListener("click", () => {
            if (this.#libInput) this.#libInput.value = "";
            this.#libQuery = "";
            this.#setChapterFilter(null);
          });
          actions.append(all);
        }
      }
      empty.append(text, actions);
      list.replaceChildren(empty);
      return;
    }

    // 序号和上移下移都用「库里第几张」的真下标：筛着的行号不是行号
    list.replaceChildren(...shown.map((entry) => this.#renderCardRow(entry.card, entry.index, total)));
  }

  #emptyAddButton(label: string, type: CardType): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "mm-btn primary";
    btn.textContent = label;
    btn.addEventListener("click", () => this.#addCard(type));
    return btn;
  }

  #quickAddBar(): HTMLElement {
    const quick = document.createElement("div");
    quick.className = "mm-quick-add";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "mm-quick-input";
    input.placeholder = "随手记一句，回车成卡";
    input.title = "含（）自动成挖空卡；问句自动成问答卡（首行当问题）";
    const submit = (): void => {
      const value = input.value.trim();
      if (!value) return;
      // 重绘会换掉正在编辑的行，先把手头没落盘的字冲掉，别丢 220ms 窗口里的输入
      this.flush();
      input.value = "";
      // 正筛着某一章时，随手记的卡也直接归进这一章；
      // 搜索词一并清掉，否则新卡不命中就看不见，滚动到底也是白滚
      const chapterId = this.#libChapter;
      if (this.#libQuery) {
        this.#libQuery = "";
        if (this.#libInput) this.#libInput.value = "";
      }
      this.#selecting = false;
      this.#selected.clear();
      this.#cb.onQuickAdd?.(value, chapterId);
      // 重绘会换掉这一条、滚动也会归零：滚到底露出刚记的卡，焦点送回新输入框方便连续记
      setTimeout(() => {
        this.#content.scrollTop = this.#content.scrollHeight;
        this.#quickInput?.focus();
      }, 0);
    };
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      submit();
    });
    const send = document.createElement("button");
    send.type = "button";
    send.className = "mm-btn primary mm-btn-sm";
    send.textContent = "记下";
    // 别让按钮抢走焦点：手机上一失焦软键盘就收起，连续记会很难受
    send.addEventListener("mousedown", (e) => e.preventDefault());
    send.addEventListener("click", submit);
    quick.append(input, send);
    this.#quickInput = input;
    return quick;
  }

  #addCard(type: CardType): void {
    this.flush();
    // 新卡是空的，多半不在这几条命中里：与其把光标塞进别人的卡里，不如先把筛掉的那层掀开
    if (this.#libQuery) {
      this.#libQuery = "";
      if (this.#libInput) this.#libInput.value = "";
    }
    // 正看着某一章：补的卡直接落进这一章，不用再回「全部」勾一次；
    // 在「全部」里建的卡仍然是未分章
    const chapterId = this.#libChapter;
    this.#selecting = false;
    this.#selected.clear();
    this.#cb.onAddCard?.(type, chapterId);
    // 等主应用同步、重渲染后，把光标放到新卡第一个输入框
    setTimeout(() => {
      const rows = this.#content.querySelectorAll<HTMLElement>(".mm-note-card");
      const last = rows[rows.length - 1];
      last?.querySelector<HTMLElement>("textarea, input")?.focus();
    }, 0);
  }

  #renderCardRow(card: Card, index: number, total: number): HTMLElement {
    if (this.#selecting) return this.#renderPickRow(card, index);

    const row = document.createElement("article");
    row.className = "mm-note-card";
    row.dataset.cardId = card.id;

    const type = cardType(card);

    const head = document.createElement("div");
    head.className = "mm-note-card-head";

    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "mm-card-icon-btn mm-card-grip";
    grip.textContent = "⠿";
    grip.title = "按住拖动，调整这张卡的顺序";
    grip.setAttribute("aria-label", "拖动排序");
    grip.addEventListener("pointerdown", (e) => this.#startCardDrag(e, card.id, row));

    const num = document.createElement("span");
    num.className = "mm-note-card-num";
    num.textContent = String(index + 1);

    const typeSel = document.createElement("select");
    typeSel.className = "mm-type-select";
    typeSel.title = "切换卡片类型";
    for (const [value, label] of [
      ["basic", "问答卡"],
      ["cloze", "挖空卡"],
    ] as const) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      typeSel.append(opt);
    }
    typeSel.value = type;
    typeSel.addEventListener("change", () => {
      this.#flushCard(card.id);
      this.#cb.onSetCardType?.(card.id, typeSel.value as CardType, this.#owningSid());
    });

    const spacer = document.createElement("span");
    spacer.className = "mm-spacer";

    const starBtn = document.createElement("button");
    starBtn.className = "mm-card-icon-btn" + (card.star ? " star" : "");
    starBtn.textContent = card.star ? "★" : "☆";
    starBtn.title = card.star ? "取消星标" : "加星（可只看星标背诵）";
    starBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      // 星标不进 signature，列表不会重渲染：这颗钮自己翻面，页头「N 星标」由 #updateHead() 补
      const on = !starBtn.classList.contains("star");
      starBtn.classList.toggle("star", on);
      starBtn.textContent = on ? "★" : "☆";
      starBtn.title = on ? "取消星标" : "加星（可只看星标背诵）";
      this.#cb.onToggleStar?.(card.id, this.#owningSid());
    });

    const upBtn = document.createElement("button");
    upBtn.className = "mm-card-icon-btn updown";
    upBtn.textContent = "↑";
    upBtn.title = "上移";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#cb.onMoveCard?.(card.id, -1, this.#owningSid());
    });

    const downBtn = document.createElement("button");
    downBtn.className = "mm-card-icon-btn updown";
    downBtn.textContent = "↓";
    downBtn.title = "下移";
    downBtn.disabled = index === total - 1;
    downBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#cb.onMoveCard?.(card.id, 1, this.#owningSid());
    });

    const delBtn = document.createElement("button");
    delBtn.className = "mm-card-icon-btn danger";
    delBtn.textContent = "✕";
    delBtn.title = "删除这张卡";
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "删除卡片",
        message: `删除第 ${index + 1} 张卡？`,
        okText: "删除",
        danger: true,
      });
      if (!ok) return;
      this.#dropPending(card.id);
      this.#cb.onRemoveCard?.(card.id, this.#owningSid());
    });

    head.append(grip, num, typeSel, spacer, starBtn, upBtn, downBtn, delBtn);

    const fields = document.createElement("div");
    fields.className = "mm-note-card-fields";

    if (type === "basic") {
      // 输入框先建，计数文案要引用它们；refreshCount 用一层闭包绕开先后顺序
      let refreshCount = (): void => {};
      const qArea = this.#keywordArea(
        card,
        "question",
        2,
        "输入问题，例如：为什么要马克思主义中国化时代化？",
        () => refreshCount(),
      );
      const aArea = this.#keywordArea(
        card,
        "answer",
        5,
        "输入要点。选中想盯住的词 → 点「标记」，背的时候可以把它遮住。",
        () => refreshCount(),
      );
      const qTa = qArea.ta;
      const aTa = aArea.ta;

      fields.append(
        this.#fieldLabel("正面 · 问题"),
        qArea.wrap,
        this.#fieldLabel("背面 · 答案"),
        aArea.wrap,
      );

      // 标的是最后一次聚焦的那个框：题干里的限定词同样值得盯
      let target: HTMLTextAreaElement = aTa;
      qTa.addEventListener("focus", () => {
        target = qTa;
      });
      aTa.addEventListener("focus", () => {
        target = aTa;
      });

      const tools = document.createElement("div");
      tools.className = "mm-cloze-tools";

      // 桌面端用选区旁浮出的「标记」，这里只留给手机；计数两边都留
      const markBtn = document.createElement("button");
      markBtn.className = "mm-btn mm-btn-sm mm-kw-bottom-mark";
      markBtn.textContent = "标记关键词";
      markBtn.title = "选中文字后点这里包上【】；没选就插入空标记，光标已经在括号里，直接填词";

      const kwCount = document.createElement("span");
      kwCount.className = "mm-cloze-count";
      refreshCount = (): void => {
        const n = countMarks(qTa.value) + countMarks(aTa.value);
        kwCount.textContent = n > 0 ? `${n} 处关键词` : "还没标关键词";
      };

      // 用 mousedown 阻止默认，别让按钮抢走 textarea 的选区
      markBtn.addEventListener("mousedown", (e) => e.preventDefault());
      markBtn.addEventListener("click", () => {
        const ta = target;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        const selected = ta.value.slice(start, end);
        const inserted = selected ? `【${selected}】` : "【】";
        ta.setRangeText(inserted, start, end, "end");
        const caret = selected ? start + inserted.length - 1 : start + 1;
        ta.focus();
        ta.setSelectionRange(caret, caret);
        const field = ta === qTa ? "question" : "answer";
        this.#queueUpdate(card.id, { [field]: ta.value });
        refreshCount();
        if (field === "question") qArea.sync();
        else aArea.sync();
      });

      tools.append(markBtn, kwCount);
      fields.append(tools);
      refreshCount();
    } else {
      fields.append(
        this.#fieldLabel("提示（可空）"),
        this.#textInput(card, "question", "这张卡在问什么？不填也行"),
        this.#fieldLabel("挖空原文"),
        this.#textArea(
          card,
          "answer",
          7,
          "贴要背的原文，例如：\n第一，用（和平赎买）的方法改造资本主义工商业。\n第二，采取（国家资本主义）的过渡形式。",
        ),
      );

      const tools = document.createElement("div");
      tools.className = "mm-cloze-tools";

      const wrapBtn = document.createElement("button");
      wrapBtn.className = "mm-btn mm-btn-sm";
      wrapBtn.textContent = "挖空选中";
      wrapBtn.title = "选中文字后点这里包上（）；不选则插入空白挖空";

      const countEl = document.createElement("span");
      countEl.className = "mm-cloze-count";

      const answerTa = fields.querySelector<HTMLTextAreaElement>("textarea")!;
      const refreshCount = (): void => {
        countEl.textContent = `${countHoles(answerTa.value)} 处挖空`;
      };

      // 用 mousedown 阻止默认，别让按钮抢走 textarea 的选区
      wrapBtn.addEventListener("mousedown", (e) => e.preventDefault());
      wrapBtn.addEventListener("click", () => {
        const start = answerTa.selectionStart ?? answerTa.value.length;
        const end = answerTa.selectionEnd ?? start;
        const selected = answerTa.value.slice(start, end);
        const inserted = selected ? `（${selected}）` : "（　　）";
        answerTa.setRangeText(inserted, start, end, "end");
        const caret = selected ? start + inserted.length - 1 : start + 2;
        answerTa.focus();
        answerTa.setSelectionRange(caret, caret);
        refreshCount();
        this.#queueUpdate(card.id, { answer: answerTa.value });
      });

      tools.append(wrapBtn, countEl);
      fields.append(tools);
      refreshCount();
    }

    row.append(head, fields);

    row.addEventListener("focusout", () => this.#flushCard(card.id));

    return row;
  }

  /** 多选模式下的一行：不摆输入框，只留勾选、类型、现属章节和一行预览 */
  #renderPickRow(card: Card, index: number): HTMLElement {
    const row = document.createElement("article");
    const on = this.#selected.has(card.id);
    row.className = "mm-note-card mm-pick-card" + (on ? " selected" : "");
    row.dataset.cardId = card.id;
    row.setAttribute("role", "checkbox");
    row.setAttribute("aria-checked", on ? "true" : "false");
    row.tabIndex = 0;

    const head = document.createElement("div");
    head.className = "mm-pick-head";

    const box = document.createElement("span");
    box.className = "mm-select-box";
    box.textContent = on ? "✓" : "";

    const num = document.createElement("span");
    num.className = "mm-pick-num";
    num.textContent = `第 ${index + 1} 张`;

    const type = cardType(card);
    const badge = document.createElement("span");
    badge.className = "mm-type-badge" + (type === "cloze" ? " cloze" : "");
    badge.textContent = type === "cloze" ? "挖空" : "问答";

    head.append(box, num, badge);

    // 已经在别的章里：挑卡时先看见，免得建章后才发现卡被挪走了
    const book = this.#notebook();
    const chapter = book && card.chapterId
      ? chaptersOf(book).find((ch) => ch.id === card.chapterId)
      : undefined;
    if (chapter) {
      const tag = document.createElement("span");
      tag.className = "mm-pick-chapter";
      tag.textContent = chapter.name;
      head.append(tag);
    }

    const text = document.createElement("div");
    text.className = "mm-pick-text";
    text.textContent = plainPreview(card.question || card.answer) || "（空卡）";

    row.append(head, text);
    const toggle = (): void => this.#togglePicked(card.id, row);
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      toggle();
    });
    return row;
  }

  // ─────────────────────────── 卡片拖拽排序 ───────────────────────────

  #cardRows(list: HTMLElement): HTMLElement[] {
    return [...list.children].filter(
      (el): el is HTMLElement => el.classList.contains("mm-note-card"),
    );
  }

  /** 这张卡在库里的第几张（屏上只有筛出来那几行时，DOM 行号不等于库下标） */
  /** 这张卡属于哪一科：回调要带上，别让 main 在写库那一刻回头去猜「当下是哪科」 */
  #owningSid(): string {
    return this.#currentSid ?? "";
  }

  #realIndexOf(cardId: string): number {
    return this.#notebook()?.cards.findIndex((c) => c.id === cardId) ?? -1;
  }

  /**
   * 拖完之后的落位下标：屏上的行号不是库里的行号
   *
   * 换算细节见 dropIndexForFilteredRow —— 可见位置没动就直接回原位。
   */
  #dropIndexOf(list: HTMLElement, row: HTMLElement, startPos: number): number {
    const cards = this.#notebook()?.cards ?? [];
    const rows = this.#cardRows(list);
    return dropIndexForFilteredRow(
      cards.map((card) => card.id),
      rows.map((el) => el.dataset.cardId ?? ""),
      row.dataset.cardId ?? "",
      rows.indexOf(row),
      startPos,
    );
  }

  #startCardDrag(e: PointerEvent, cardId: string, row: HTMLElement): void {
    if (this.#cardDrag || !e.isPrimary) return;
    const list = row.parentElement;
    const handle = e.currentTarget;
    if (!list || !(handle instanceof HTMLElement)) return;
    // 手柄上拦掉默认行为：不抢焦点、不开拖选；触摸滚动由 touch-action: none 压住
    e.preventDefault();
    // 拖动会换位置，先把压着的改动落库；文本改动不进结构签名，这里不会触发重绘
    this.flush();

    // 真指针必有活跃 pointer，capture 不会失败；合成事件（自动化走查）没有。
    // 下面的 move / up 都挂在 window 上，capture 成不成功都不影响收尾
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // 没有 capture 也能收到：window 上的监听不依赖事件落在手柄上
    }

    const drag: CardDrag = {
      cardId,
      row,
      list,
      originalNext: row.nextElementSibling,
      startIndex: this.#realIndexOf(cardId),
      startPos: this.#cardRows(list).indexOf(row),
      pointerId: e.pointerId,
      lastY: e.clientY,
      edge: 0,
      frame: 0,
      cleanup: () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onBlur);
        document.removeEventListener("keydown", onKey, true);
        if (drag.frame) cancelAnimationFrame(drag.frame);
        drag.frame = 0;
        row.classList.remove("dragging");
        list.classList.remove("drag-active");
      },
    };
    this.#cardDrag = drag;
    row.classList.add("dragging");
    list.classList.add("drag-active");

    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      drag.lastY = ev.clientY;
      this.#updateDragEdge();
      this.#placeDraggedCard();
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      finish(true);
    };
    // 系统把手势抢走（来电、通知）等价于松手前被打断：当作取消
    const onCancel = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      finish(false);
    };
    // 切走应用 / 弹系统框时 up 不会再来：不复位的话这张列表就一直卡在拖动态
    const onBlur = (): void => finish(false);

    const finish = (commit: boolean): void => {
      drag.cleanup();
      this.#cardDrag = null;

      if (!commit) {
        // 列表已经被换成一批新行时，originalNext 早不在 list 里了，硬插会抛 NotFoundError
        if (row.parentElement !== list || drag.originalNext?.parentElement !== list) return;
        list.insertBefore(row, drag.originalNext);
        return;
      }
      const index = this.#dropIndexOf(list, row, drag.startPos);
      if (index !== drag.startIndex) this.#cb.onReorderCard?.(drag.cardId, index, this.#owningSid());
    };

    // 只留手柄上的 pointerdown；move / up / cancel 全挂 window：
    // 指针划出列表、划出屏幕、合成事件没有 pointer capture 时都不会把拖动永远挂住
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    document.addEventListener("keydown", onKey, true);
  }

  /**
   * 列表被重建（搜索防抖到点、加卡清筛）时，正在拖的那一行连同手柄一起离开 DOM：
   * 指针捕获失效，pointerup 永远不会再来，finish 也就永远不跑。不主动收场的代价是
   * #cardDrag 一直挂着挡死之后每一次拖拽，而贴在边缘起动的逐帧自动滚动会拿着冻住的
   * edge 一路自己滚下去。原位不动，交给下一次重绘出来的行。
   */
  #abortDrag(): void {
    const drag = this.#cardDrag;
    if (!drag) return;
    drag.cleanup();
    this.#cardDrag = null;
  }

  /** 指针贴近内容区上下边缘时每帧滚动列表：长列表要能把卡拖到屏幕外去的位置 */
  #updateDragEdge(): void {
    const drag = this.#cardDrag;
    if (!drag) return;
    const box = this.#content.getBoundingClientRect();
    const zone = 48;
    drag.edge =
      drag.lastY < box.top + zone
        ? -Math.ceil((box.top + zone - drag.lastY) / 6)
        : drag.lastY > box.bottom - zone
          ? Math.ceil((drag.lastY - (box.bottom - zone)) / 6)
          : 0;
    if (drag.edge === 0 || drag.frame) return;
    const step = (): void => {
      const d = this.#cardDrag;
      if (!d || d.edge === 0) {
        if (d) d.frame = 0;
        return;
      }
      // 行被重绘换掉了：onMove 再也收不到，edge 会冻在这儿这个非零值，不收场就一路自己滚
      if (!d.row.isConnected) {
        this.#abortDrag();
        return;
      }
      const before = this.#content.scrollTop;
      this.#content.scrollTop += d.edge;
      // 已经滚到顶 / 底：停掉这一轮。指针再挪一下会重新起帧；
      // 万一 up 彻底丢了，也不会留下一个永远空转的逐帧循环
      if (this.#content.scrollTop === before) {
        d.frame = 0;
        return;
      }
      // 滚完各卡的屏幕位置都变了，落点要重算
      this.#placeDraggedCard();
      d.frame = requestAnimationFrame(step);
    };
    drag.frame = requestAnimationFrame(step);
  }

  /** 按指针 Y 找落点：跨过半张卡就换位，DOM 顺序就是最终顺序 */
  #placeDraggedCard(): void {
    const drag = this.#cardDrag;
    if (!drag) return;
    const rows = this.#cardRows(drag.list).filter((r) => r !== drag.row);
    let target = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const box = rows[i]!.getBoundingClientRect();
      if (drag.lastY < box.top + box.height / 2) {
        target = i;
        break;
      }
    }
    // 「抽出来之后」的第 target 位 == 自己现在占的位，就不用动 DOM
    if (target === this.#cardRows(drag.list).indexOf(drag.row)) return;
    drag.list.insertBefore(drag.row, target < rows.length ? rows[target]! : null);
  }

  #fieldLabel(text: string): HTMLElement {
    const label = document.createElement("label");
    label.className = "mm-field-label";
    label.textContent = text;
    return label;
  }

  #textArea(card: Card, field: "question" | "answer", rows: number, placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = `mm-field-input ${field}`;
    ta.dataset.field = field;
    ta.rows = rows;
    ta.value = card[field];
    ta.placeholder = placeholder;
    ta.addEventListener("input", () => {
      this.#queueUpdate(card.id, { [field]: ta.value });
      if (field === "answer") {
        const countEl = ta.closest(".mm-note-card")?.querySelector(".mm-cloze-count");
        if (countEl) countEl.textContent = `${countHoles(ta.value)} 处挖空`;
      }
    });
    return ta;
  }

  #textInput(card: Card, field: "question", placeholder: string): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "mm-field-input";
    input.dataset.field = field;
    input.value = card[field];
    input.placeholder = placeholder;
    input.addEventListener("input", () => this.#queueUpdate(card.id, { [field]: input.value }));
    return input;
  }

  /**
   * 问答卡的输入框（桌面端关键词划线标记）
   *
   * textarea 的文字是透明的，下面垫一层排版完全同步的显示层：
   * 那里把合法【关键词】的括号藏起来、只留高亮。存储格式不变。
   * 手机端由 CSS 关掉显示层、恢复 textarea 自己的正文，交互和原来一样。
   */
  #keywordArea(
    card: Card,
    field: "question" | "answer",
    rows: number,
    placeholder: string,
    refresh: () => void,
  ): { wrap: HTMLElement; ta: HTMLTextAreaElement; sync: () => void } {
    const wrap = document.createElement("div");
    wrap.className = "mm-kw-wrap";

    const display = document.createElement("div");
    display.className = `mm-kw-highlight${field === "question" ? " question" : ""}`;
    display.setAttribute("aria-hidden", "true");

    const ta = document.createElement("textarea");
    ta.className = `mm-field-input ${field} mm-kw-input`;
    ta.dataset.field = field;
    ta.rows = rows;
    ta.value = card[field];
    ta.placeholder = placeholder;

    // 显示层的正文要跟字立刻变（它就是用户看见的那行字），但「让出滚动条宽度」
    // 要读布局：放到下一帧合一次，别让每一下敲字都同步拉一次重排（老机型打字发黏）
    let insetRight = "";
    let geoQueued = false;
    const syncGeometry = (): void => {
      geoQueued = false;
      // 手机端 .mm-kw-highlight 被 CSS 整个 display:none 掉，算出来的几何没人看得见；
      // 而这里要 getComputedStyle + 读 offsetWidth/clientWidth，是强制同步布局，白烧
      if (isPhone()) return;
      const cs = getComputedStyle(ta);
      const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
      const borderRight = parseFloat(cs.borderRightWidth) || 0;
      // 出现纵向滚动条后正文变窄，显示层也要让出同样的宽度，否则折行错位
      const gutter = Math.max(0, ta.offsetWidth - ta.clientWidth - borderLeft - borderRight);
      const right = `${borderRight + gutter}px`;
      if (right !== insetRight) {
        insetRight = right;
        display.style.right = right;
      }
    };

    const sync = (): void => {
      // 手机端镜像层不可见（CSS display:none），重建它等于每敲一个字白做一次
      // innerHTML 解析 + 强制布局。早退放在方法内部，这样 #syncFields 等所有调用点
      // 都一起受益。跨回桌面时由构造函数里 PHONE_MEDIA 的 change 监听补一次。
      if (isPhone()) return;
      display.innerHTML = keywordMarkup(ta.value);
      display.scrollTop = ta.scrollTop;
      display.scrollLeft = ta.scrollLeft;
      if (!geoQueued) {
        geoQueued = true;
        requestAnimationFrame(syncGeometry);
      }
    };

    this.#kwAreas.set(ta, { ta, cardId: card.id, field, refresh, sync, syncGeometry });

    ta.addEventListener("input", () => {
      this.#queueUpdate(card.id, { [field]: ta.value });
      sync();
      refresh();
      this.#hideMarkFloat();
    });
    ta.addEventListener("scroll", () => {
      display.scrollTop = ta.scrollTop;
      display.scrollLeft = ta.scrollLeft;
    });
    ta.addEventListener("select", () => {
      if (ta.selectionStart === ta.selectionEnd) this.#hideMarkFloat();
    });
    ta.addEventListener("focus", sync);
    ta.addEventListener("blur", () => this.#hideMarkFloat());

    sync();
    wrap.append(display, ta);
    return { wrap, ta, sync };
  }

  #syncKeywordGeometry(): void {
    // 手机端整层镜像被 CSS 藏掉，几何算出来没有任何人用；而这里每个 textarea 都要
    // 强制同步布局，100 张问答卡 = 200 次查询挤在同一帧。跨回桌面由构造函数里
    // PHONE_MEDIA 的 change 监听逐个补 sync()（sync 内部会重排 syncGeometry）。
    if (isPhone()) return;
    for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
      this.#kwAreas.get(ta)?.syncGeometry();
    }
  }

  // ─────────────────────────── 划线标记关键词 ───────────────────────────

  #syncMarkFloat(): void {
    const ta = document.activeElement;
    if (!(ta instanceof HTMLTextAreaElement)) {
      this.#hideMarkFloat();
      return;
    }
    const ctx = this.#kwAreas.get(ta);
    if (!ctx || isPhone() || !ta.isConnected) {
      this.#hideMarkFloat();
      return;
    }
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start) {
      this.#hideMarkFloat();
      return;
    }
    this.#showMarkFloat(ctx);
  }

  #showMarkFloat(ctx: KeywordArea): void {
    const ta = ctx.ta;
    const point = caretPoint(ta, ta.selectionEnd ?? 0);
    this.#markCtx = ctx;
    this.#markFloat.classList.add("on");

    const gap = 8;
    const w = this.#markFloat.offsetWidth;
    const h = this.#markFloat.offsetHeight;
    let left = point.left + 12;
    // 选区上方放不下就落到这一行下面
    let top = point.top - h - gap;
    if (top < gap) top = point.top + point.height + gap;
    left = Math.min(Math.max(gap, left), window.innerWidth - w - gap);
    top = Math.min(Math.max(gap, top), window.innerHeight - h - gap);

    this.#markFloat.style.left = `${Math.round(left)}px`;
    this.#markFloat.style.top = `${Math.round(top)}px`;
  }

  #hideMarkFloat(): void {
    if (!this.#markCtx && !this.#markFloat.classList.contains("on")) return;
    this.#markCtx = null;
    this.#markFloat.classList.remove("on");
  }

  #markSelection(): void {
    const ctx = this.#markCtx;
    if (!ctx) return;
    const ta = ctx.ta;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start) {
      this.#hideMarkFloat();
      return;
    }
    const selected = ta.value.slice(start, end);
    const inserted = `【${selected}】`;
    ta.setRangeText(inserted, start, end, "end");
    const caret = start + inserted.length - 1;
    ta.focus();
    ta.setSelectionRange(caret, caret);
    this.#queueUpdate(ctx.cardId, { [ctx.field]: ta.value });
    ctx.sync();
    ctx.refresh();
    this.#hideMarkFloat();
  }

  // ─────────────────────────── 延迟保存 ───────────────────────────

  #queueUpdate(cardId: string, patch: { question?: string; answer?: string }): void {
    let item = this.#pending.get(cardId);
    if (!item) {
      item = { patch: {}, timer: null, subjectId: this.#owningSid() };
      this.#pending.set(cardId, item);
    }
    Object.assign(item.patch, patch);
    if (item.timer) clearTimeout(item.timer);
    item.timer = setTimeout(() => this.#flushCard(cardId), 220);
  }

  #flushCard(cardId: string): void {
    const item = this.#pending.get(cardId);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    this.#pending.delete(cardId);
    if (Object.keys(item.patch).length === 0) return;
    this.#cb.onUpdateCard?.(cardId, item.patch, item.subjectId);
  }

  #flushAll(): void {
    for (const id of [...this.#pending.keys()]) this.#flushCard(id);
  }

  #dropPending(cardId: string): void {
    const item = this.#pending.get(cardId);
    if (item?.timer) clearTimeout(item.timer);
    this.#pending.delete(cardId);
  }

  // ─────────────────────────── 背诵视图 ───────────────────────────

  async #startStudy(note: Note, chapterId: string | null = null): Promise<void> {
    this.flush();
    const cards = studyCards(note, { chapterId });
    if (cards.length === 0) {
      await alertDialog(
        chapterId
          ? "这一章还没有卡片。回卡库勾几张进来，再来背。"
          : "这个卡库还没有卡片。回造卡台做几张再来背。",
        "没法开始背诵",
      );
      return;
    }
    this.#study = {
      ids: cards.map((c) => c.id),
      index: 0,
      flipped: false,
      revealed: new Set(),
      allRevealed: false,
      kwHidden: false,
      kwRevealed: new Set(),
      starOnly: false,
      shuffle: false,
      chapterId,
    };
    this.#renderContent();
  }

  #renderStudy(note: Note): void {
    const s = this.#study;
    if (!s) {
      this.#renderContent();
      return;
    }

    // 背诵中数据变化不重绘（setSubjects 早退），闭包里的 note 可能过期；一律以最新库为准
    note = this.#notebook() ?? note;

    // 每翻一页都会整屏重画，按 id 线性找会把大卡库翻成 O(m·n)
    const byId = new Map(note.cards.map((c) => [c.id, c]));
    const cards = s.ids
      .map((id) => byId.get(id))
      .filter((c): c is Card => Boolean(c));

    if (cards.length === 0) {
      this.#study = null;
      this.#renderContent();
      return;
    }
    if (s.index >= cards.length) s.index = cards.length - 1;

    const card = cards[s.index]!;
    const subject = this.#currentSubject();

    const wrap = document.createElement("div");
    wrap.className = "mm-study";

    // 顶栏
    const bar = document.createElement("div");
    bar.className = "mm-study-bar";

    const exitBtn = document.createElement("button");
    exitBtn.className = "mm-btn";
    exitBtn.textContent = "‹ 返回";
    exitBtn.addEventListener("click", () => this.#exitStudy());

    const title = document.createElement("div");
    title.className = "mm-study-title";
    title.textContent = subject ? subject.name : "卡库";
    if (s.chapterId) {
      const chapterName = chaptersOf(note).find((ch) => ch.id === s.chapterId)?.name;
      if (chapterName) title.textContent += ` · ${chapterName}`;
    }

    const filters = document.createElement("div");
    filters.className = "mm-study-filters";

    const shuffleBtn = document.createElement("button");
    shuffleBtn.className = "mm-btn mm-btn-sm" + (s.shuffle ? " on" : "");
    shuffleBtn.textContent = "打乱";
    shuffleBtn.title = "重新洗牌";
    shuffleBtn.addEventListener("click", () =>
      void this.#rebuildStudy(note, s.starOnly, !s.shuffle),
    );

    const starOnlyBtn = document.createElement("button");
    starOnlyBtn.className = "mm-btn mm-btn-sm" + (s.starOnly ? " on" : "");
    starOnlyBtn.textContent = "只看星标";
    starOnlyBtn.addEventListener("click", () =>
      void this.#rebuildStudy(note, !s.starOnly, s.shuffle),
    );

    const restartBtn = document.createElement("button");
    restartBtn.className = "mm-btn mm-btn-sm";
    restartBtn.textContent = "重新开始";
    restartBtn.addEventListener("click", () => {
      s.index = 0;
      s.flipped = false;
      this.#resetReveal();
      this.#renderStudy(note);
    });

    const progress = document.createElement("div");
    progress.className = "mm-study-progress";
    progress.textContent = `${s.index + 1} / ${cards.length}`;

    filters.append(shuffleBtn, starOnlyBtn, restartBtn);
    bar.append(exitBtn, title, filters, progress);

    // 舞台
    const stage = document.createElement("div");
    stage.className = "mm-study-stage";

    const prev = document.createElement("button");
    prev.className = "mm-card-nav prev";
    prev.textContent = "‹";
    prev.title = "上一张（←）";
    prev.disabled = s.index === 0;
    prev.addEventListener("click", () => this.#navStudy(-1));

    const flipCard = this.#renderStudyCard(card);

    const next = document.createElement("button");
    next.className = "mm-card-nav next";
    next.textContent = "›";
    next.title = "下一张（→）";
    next.disabled = s.index >= cards.length - 1;
    next.addEventListener("click", () => this.#navStudy(1));

    stage.append(prev, flipCard, next);

    // 底栏
    const foot = document.createElement("div");
    foot.className = "mm-study-foot";

    const starBtn = document.createElement("button");
    starBtn.className = "mm-btn mm-btn-sm" + (card.star ? " on" : "");
    starBtn.textContent = card.star ? "★ 已加星" : "☆ 加星";
    starBtn.addEventListener("click", () => {
      this.#cb.onToggleStar?.(card.id, this.#owningSid());
      starBtn.classList.toggle("on");
      const on = starBtn.classList.contains("on");
      starBtn.textContent = on ? "★ 已加星" : "☆ 加星";
      // 主应用同步后数据会更新，按钮文字以数据为准
      setTimeout(() => {
        const latest = this.#notebook()?.cards.find((c) => c.id === card.id);
        if (!latest) return;
        starBtn.classList.toggle("on", Boolean(latest.star));
        starBtn.textContent = latest.star ? "★ 已加星" : "☆ 加星";
      }, 0);
    });

    const type = cardType(card);
    const holes = countHoles(card.answer);
    const eyeBtn = document.createElement("button");
    eyeBtn.className = "mm-btn mm-btn-sm";
    eyeBtn.dataset.role = "eye";
    eyeBtn.textContent = s.allRevealed ? "👁 收起" : "👁 全部揭示";
    eyeBtn.style.display = type === "cloze" && holes > 0 ? "" : "none";
    eyeBtn.addEventListener("click", () => this.#toggleRevealAll());

    const flipBtn = document.createElement("button");
    flipBtn.className = "mm-btn mm-btn-sm primary";
    flipBtn.dataset.role = "flip";
    flipBtn.textContent = s.flipped ? "翻回正面" : "翻面";
    flipBtn.style.display = type === "cloze" ? "none" : "";
    flipBtn.addEventListener("click", () => this.#toggleFlip());

    const kwCount = type === "basic" ? countMarks(card.answer) : 0;
    const kwBtn = document.createElement("button");
    kwBtn.className = "mm-btn mm-btn-sm";
    kwBtn.dataset.role = "kw";
    kwBtn.textContent = s.kwHidden ? "📌 放出关键词" : "📌 遮住关键词";
    kwBtn.title = "背的时候把关键词收成 ▢，想不起来再点开";
    kwBtn.style.display = kwCount > 0 && s.flipped ? "" : "none";
    kwBtn.addEventListener("click", () => this.#toggleKwHidden());

    const hint = document.createElement("span");
    hint.className = "mm-study-hint";
    hint.textContent =
      type === "cloze"
        ? "点 ▢ 逐个揭示 · 空格 全部揭示 · ← → 切换 · Esc 退出"
        : "空格 / 点击卡片 翻面 · ← → 切换 · Esc 退出";

    foot.append(starBtn, eyeBtn, kwBtn, flipBtn, hint);

    wrap.append(bar, stage, foot);
    this.#content.replaceChildren(wrap);
    this.#content.scrollTop = 0;
  }

  #renderStudyCard(card: Card): HTMLElement {
    const s = this.#study!;
    const type = cardType(card);

    const holder = document.createElement("div");
    holder.className = "mm-study-card";

    if (type === "cloze") {
      // 单面卡：没有 inner / 背面，点空白处一次性揭示
      holder.classList.add("single");

      const face = document.createElement("div");
      face.className = "mm-flip-face mm-flip-front";

      const body = document.createElement("div");
      body.className = "mm-flip-body";
      this.#fillFrontBody(body, card, type);

      const faceHint = document.createElement("div");
      faceHint.className = "mm-study-face-hint";
      faceHint.textContent = countHoles(card.answer) > 0
        ? "点 ▢ 只揭示那一处 · 点空白处全部揭示"
        : "这张卡还没有挖空";

      face.append(body, faceHint);
      face.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".mm-cloze")) return;
        this.#toggleRevealAll();
      });

      holder.append(face);
      return holder;
    }

    const inner = document.createElement("div");
    inner.className = "mm-flip-inner" + (s.flipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "mm-flip-face mm-flip-front";

    const back = document.createElement("div");
    back.className = "mm-flip-face mm-flip-back";

    const frontBody = document.createElement("div");
    frontBody.className = "mm-flip-body";
    this.#fillFrontBody(frontBody, card, type);

    const frontHint = document.createElement("div");
    frontHint.className = "mm-study-face-hint";
    // 键盘那半截单独成 span：手机上没有空格键，藏掉比留着好读
    frontHint.append(document.createTextNode("点击卡片"));
    const kbdHint = document.createElement("span");
    kbdHint.className = "mm-hint-kbd";
    kbdHint.textContent = " / 空格";
    frontHint.append(kbdHint, document.createTextNode(" 查看答案"));

    front.append(frontBody, frontHint);
    front.addEventListener("click", () => this.#toggleFlip());

    const backBody = document.createElement("div");
    backBody.className = "mm-flip-body";
    this.#fillBackBody(backBody, card);

    const backHint = document.createElement("button");
    backHint.className = "mm-btn mm-btn-sm mm-flip-back-btn";
    backHint.textContent = "翻回正面";
    backHint.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#toggleFlip();
    });

    back.append(backBody, backHint);
    back.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button")) return;
      this.#toggleFlip();
    });

    inner.append(front, back);
    holder.append(inner);
    return holder;
  }

  #fillFrontBody(body: HTMLElement, card: Card, type: CardType): void {
    const s = this.#study;
    body.replaceChildren();

    const badge = document.createElement("span");
    badge.className = "mm-type-badge " + type;
    badge.textContent = type === "cloze" ? "挖空卡" : "问答卡";
    body.append(badge);

    if (type === "basic") {
      const q = document.createElement("div");
      q.className = "mm-study-question";
      if (card.question.trim()) {
        this.#appendMarks(q, card, "question", { mask: false, holes: false });
      } else {
        q.textContent = "（未填写问题）";
      }
      body.append(q);
      return;
    }

    if (card.question.trim()) {
      const context = document.createElement("div");
      context.className = "mm-study-context";
      context.textContent = card.question;
      body.append(context);
    }

    const text = document.createElement("div");
    text.className = "mm-study-text";
    this.#appendCloze(text, card, {
      revealAll: Boolean(s?.allRevealed),
      interactive: true,
    });
    body.append(text);

    if (countHoles(card.answer) === 0) {
      const warn = document.createElement("div");
      warn.className = "mm-study-warning";
      warn.textContent = "这张挖空卡还没有挖空：回到卡片里选中关键词，点「挖空选中」。";
      body.append(warn);
    }
  }

  /** 背面只服务问答卡 —— 挖空卡是单面的 */
  #fillBackBody(body: HTMLElement, card: Card): void {
    const s = this.#study;
    body.replaceChildren();

    const badge = document.createElement("span");
    badge.className = "mm-type-badge basic";
    badge.textContent = "问答卡 · 答案";
    body.append(badge);

    if (card.question.trim()) {
      const context = document.createElement("div");
      context.className = "mm-study-context";
      this.#appendMarks(context, card, "question", { mask: false, holes: false });
      body.append(context);
    }

    const answer = document.createElement("div");
    answer.className = "mm-study-text";
    if (!card.answer.trim()) {
      answer.textContent = "（这张卡还没有写答案）";
      answer.classList.add("muted");
    } else {
      this.#appendMarks(answer, card, "answer", { mask: Boolean(s?.kwHidden), holes: true });
    }
    body.append(answer);
  }

  #appendCloze(
    parent: HTMLElement,
    card: Pick<Card, "id" | "answer">,
    opts: { revealAll: boolean; interactive: boolean },
  ): void {
    const text = card.answer;
    const holes = findHoles(text);

    if (holes.length === 0) {
      parent.append(document.createTextNode(text));
      return;
    }

    let cursor = 0;
    holes.forEach((hole, i) => {
      if (hole.start > cursor) {
        parent.append(document.createTextNode(text.slice(cursor, hole.start)));
      }

      const s = this.#study;
      const key = `${card.id}:${i}`;
      const revealed = opts.revealAll || Boolean(s?.revealed.has(key));

      const span = document.createElement("span");
      span.className = "mm-cloze" + (revealed ? " revealed" : "") + (!hole.answer ? " blank" : "");
      span.textContent = revealed ? hole.raw : maskHole(hole.answer);
      span.title = revealed ? (opts.interactive ? "点击遮住" : "已揭示") : "点击揭示";

      if (opts.interactive) {
        span.classList.add("can-click");
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          this.#toggleHole(card, key);
        });
      }

      parent.append(span);
      cursor = hole.end;
    });

    if (cursor < text.length) {
      parent.append(document.createTextNode(text.slice(cursor)));
    }
  }

  /**
   * 渲染带【关键词】的文本
   *
   * mask = 遮住状态：关键词收成 ▢，点一个放一个。此时点击必须被 span 吃掉，
   * 否则会冒到背面上去触发「翻回正面」。
   * holes = 普通文本段里还可能夹着（）挖空（答案有，问题没有）。
   */
  #appendMarks(
    parent: HTMLElement,
    card: Card,
    field: "question" | "answer",
    opts: { mask: boolean; holes: boolean },
  ): void {
    const text = card[field];
    const marks = findMarks(text);
    if (marks.length === 0) {
      this.#appendPlain(parent, text, opts.holes);
      return;
    }

    const s = this.#study;
    let cursor = 0;
    marks.forEach((m, i) => {
      if (m.start > cursor) {
        this.#appendPlain(parent, text.slice(cursor, m.start), opts.holes);
      }

      const key = `${card.id}:${i}`;
      const shown = !opts.mask || Boolean(s?.kwRevealed.has(key));

      const span = document.createElement("span");
      span.className = "mm-kw" + (shown ? "" : " masked");
      span.textContent = shown ? m.text : maskBlocks(m.text.length);
      span.title = opts.mask ? (shown ? "点击遮住" : "点击揭示") : "关键词";

      if (opts.mask) {
        span.classList.add("can-click");
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          const st = this.#study;
          if (!st) return;
          if (st.kwRevealed.has(key)) st.kwRevealed.delete(key);
          else st.kwRevealed.add(key);
          this.#refreshBackBody();
        });
      }

      parent.append(span);
      cursor = m.end;
    });

    if (cursor < text.length) {
      this.#appendPlain(parent, text.slice(cursor), opts.holes);
    }
  }

  #appendPlain(parent: HTMLElement, text: string, holes: boolean): void {
    if (!holes) {
      parent.append(document.createTextNode(text));
      return;
    }
    this.#appendCloze(parent, { id: "", answer: text }, { revealAll: true, interactive: false });
  }

  #toggleHole(card: Pick<Card, "id" | "answer">, key: string): void {
    const s = this.#study;
    if (!s) return;

    if (s.allRevealed) {
      // 「全部揭示」状态下点某一处：收起它，其余保持揭示
      s.allRevealed = false;
      s.revealed.clear();
      findHoles(card.answer).forEach((_, i) => {
        const k = `${card.id}:${i}`;
        if (k !== key) s.revealed.add(k);
      });
    } else if (s.revealed.has(key)) {
      s.revealed.delete(key);
    } else {
      s.revealed.add(key);
    }

    this.#refreshFrontCloze();
    this.#syncStudyControls();
  }

  /** 换卡 / 翻回正面 / 重新开始：揭示状态一律归零 */
  #resetReveal(): void {
    const s = this.#study;
    if (!s) return;
    s.revealed.clear();
    s.allRevealed = false;
    s.kwHidden = false;
    s.kwRevealed.clear();
  }

  /** 当前正在背的那张卡 */
  #studyCard(): Card | null {
    const s = this.#study;
    if (!s) return null;
    return this.#notebook()?.cards.find((c) => c.id === s.ids[s.index]) ?? null;
  }

  /** 挖空卡用这个代替翻面：一次揭示所有洞 / 全部收回 */
  #toggleRevealAll(): void {
    const s = this.#study;
    if (!s) return;
    s.allRevealed = !s.allRevealed;
    s.revealed.clear();
    this.#refreshFrontCloze();
    this.#syncStudyControls();
  }

  /** 问答卡背面：遮住 / 放出【关键词】 */
  #toggleKwHidden(): void {
    const s = this.#study;
    if (!s) return;
    s.kwHidden = !s.kwHidden;
    s.kwRevealed.clear();
    this.#refreshBackBody();
    this.#syncStudyControls();
  }

  /** 只重建背面的文本区（翻面动画由 CSS 类负责，这里不动它） */
  #refreshBackBody(): void {
    const card = this.#studyCard();
    if (!card) return;
    const body = this.#content.querySelector<HTMLElement>(
      ".mm-study-card .mm-flip-back .mm-flip-body",
    );
    if (!body) return;
    this.#fillBackBody(body, card);
  }

  /** 只重建正面（挖空卡唯一的那一面）的文本区 */
  #refreshFrontCloze(): void {
    const card = this.#studyCard();
    if (!card) return;
    const body = this.#content.querySelector<HTMLElement>(
      ".mm-study-card .mm-flip-front .mm-flip-body",
    );
    if (!body) return;
    this.#fillFrontBody(body, card, cardType(card));
  }

  /** 同步翻面 / 全部揭示按钮的显示与文字 */
  #syncStudyControls(): void {
    const s = this.#study;
    const card = this.#studyCard();
    if (!s) return;
    const isCloze = card !== null && cardType(card) === "cloze";

    const eyeBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="eye"]');
    if (eyeBtn) {
      const holes = card ? countHoles(card.answer) : 0;
      eyeBtn.style.display = isCloze && holes > 0 ? "" : "none";
      eyeBtn.textContent = s.allRevealed ? "👁 收起" : "👁 全部揭示";
    }

    const flipBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="flip"]');
    if (flipBtn) {
      flipBtn.style.display = isCloze ? "none" : "";
      flipBtn.textContent = s.flipped ? "翻回正面" : "翻面";
    }

    const kwBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="kw"]');
    if (kwBtn) {
      const kwCount = card && !isCloze ? countMarks(card.answer) : 0;
      kwBtn.style.display = kwCount > 0 && s.flipped ? "" : "none";
      kwBtn.textContent = s.kwHidden ? "📌 放出关键词" : "📌 遮住关键词";
    }

    const inner = this.#content.querySelector(".mm-flip-inner");
    inner?.classList.toggle("flipped", s.flipped);
  }

  async #rebuildStudy(note: Note, starOnly: boolean, shuffle: boolean): Promise<void> {
    // 同 #renderStudy：背诵中刚加的星还没进闭包，筛选必须按最新库算
    note = this.#notebook() ?? note;
    const chapterId = this.#study?.chapterId ?? null;
    const cards = studyCards(note, { starOnly, shuffle, chapterId });
    if (cards.length === 0) {
      await alertDialog(
        starOnly
          ? chapterId
            ? "这一章还没有星标卡。"
            : "这个卡库还没有星标卡。"
          : chapterId
            ? "这一章还没有卡片。"
            : "这个卡库还没有卡片。",
        "没得背",
      );
      return;
    }
    this.#study = {
      ids: cards.map((c) => c.id),
      index: 0,
      flipped: false,
      revealed: new Set(),
      allRevealed: false,
      kwHidden: false,
      kwRevealed: new Set(),
      starOnly,
      shuffle,
      chapterId,
    };
    this.#renderStudy(note);
  }

  #toggleFlip(): void {
    const s = this.#study;
    if (!s) return;
    s.flipped = !s.flipped;
    if (!s.flipped) {
      this.#resetReveal();
      this.#refreshFrontCloze();
      this.#refreshBackBody();
    }
    this.#syncStudyControls();
  }

  #navStudy(delta: number): void {
    const s = this.#study;
    const note = this.#notebook();
    if (!s || !note) return;
    const next = Math.max(0, Math.min(s.ids.length - 1, s.index + delta));
    if (next === s.index) return;
    s.index = next;
    s.flipped = false;
    this.#resetReveal();
    this.#renderStudy(note);
  }

  #exitStudy(): void {
    this.#study = null;
    this.#renderContent();
  }

  /** 返回键用：正在背诵就退回卡库页（手机上底部操作条此时是隐藏的，没别的出口） */
  closeStudy(): boolean {
    if (!this.#study) return false;
    this.#exitStudy();
    return true;
  }

  #onKeyDown(e: KeyboardEvent): void {
    // 科目弹层盖在最上面：Esc 先收它，别一路顺手把背诵也退了（它只有点遮罩这一条关法）
    if (e.key === "Escape" && !this.#sheetWrap.hidden) {
      e.preventDefault();
      this.#closeSubjectSheet();
      return;
    }
    const s = this.#study;
    if (!s) return;
    if (this.pane.style.display === "none") return;
    if (!this.pane.isConnected) return;

    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if ((e.key === " " || e.key === "Enter") && target?.closest("button")) return;

    if (e.key === "Escape") {
      e.preventDefault();
      this.#exitStudy();
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      this.#navStudy(-1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      this.#navStudy(1);
      return;
    }
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      const card = this.#studyCard();
      if (card && cardType(card) === "cloze") this.#toggleRevealAll();
      else this.#toggleFlip();
    }
  }
}
