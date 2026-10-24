/**
 * 文字笔记模块 —— Anki 式卡片 + 挖空
 *
 * 结构：
 *   左边：笔记库（一份笔记 = 一组卡）
 *   右边：编辑 / 背诵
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

import type { Card, CardType, Note } from "../../../core/src/model/db.ts";
import { cardType, noteStats, studyCards } from "../../../core/src/notes/notes.ts";
import { countHoles, findHoles } from "../../../core/src/cloze/parse.ts";
import { countMarks, findMarks } from "../../../core/src/cloze/keywords.ts";
import { alertDialog, askText, confirmDialog } from "../ui/dialogs.ts";

const PHONE_MEDIA = "(max-width: 760px)";

function isPhone(): boolean {
  return window.matchMedia(PHONE_MEDIA).matches;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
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
  onSelectNote?: (noteId: string) => void;
  onCreateNote?: () => void;
  onRenameNote?: (noteId: string, title: string) => void;
  onDeleteNote?: (noteId: string) => void;
  onAddCard?: (type: CardType) => void;
  onRemoveCard?: (cardId: string) => void;
  onUpdateCard?: (cardId: string, patch: { question?: string; answer?: string }) => void;
  onSetCardType?: (cardId: string, type: CardType) => void;
  onToggleStar?: (cardId: string) => void;
  onMoveCard?: (cardId: string, direction: -1 | 1) => void;
  onImport?: () => void;
}

export interface NoteViewOptions {
  root: HTMLElement;
  callbacks?: NoteViewCallbacks;
}

interface PendingEdit {
  patch: { question?: string; answer?: string };
  timer: ReturnType<typeof setTimeout> | null;
}

/** 一个支持「划线标记关键词」的编辑框上下文 */
interface KeywordArea {
  ta: HTMLTextAreaElement;
  cardId: string;
  field: "question" | "answer";
  refresh: () => void;
  sync: () => void;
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
}

export class NoteView {
  readonly pane: HTMLElement;

  #cb: NoteViewCallbacks;
  #notes: Note[] = [];
  #currentId: string | null = null;
  #search = "";
  #searchInput: HTMLInputElement;
  #libCount: HTMLElement;
  #libList: HTMLElement;
  #content: HTMLElement;
  #titleEl: HTMLElement | null = null;
  #metaEl: HTMLElement | null = null;
  #structureKey: string | null = null;
  #study: StudySession | null = null;
  #pending = new Map<string, PendingEdit>();
  #kwAreas = new WeakMap<HTMLTextAreaElement, KeywordArea>();
  #kwSyncFrame = 0;
  #markFloat: HTMLButtonElement;
  #markCtx: KeywordArea | null = null;

  constructor(opts: NoteViewOptions) {
    this.#cb = opts.callbacks ?? {};

    this.pane = document.createElement("section");
    this.pane.className = "mm-notes-pane";
    this.pane.tabIndex = -1;

    const layout = document.createElement("div");
    layout.className = "mm-notes-layout";

    // ── 左侧笔记库 ──
    const side = document.createElement("aside");
    side.className = "mm-notes-side";

    const sideHead = document.createElement("div");
    sideHead.className = "mm-notes-side-head";

    const sideLabel = document.createElement("span");
    sideLabel.className = "mm-notes-side-label";
    sideLabel.textContent = "笔记库";

    this.#libCount = document.createElement("span");
    this.#libCount.className = "mm-notes-side-count";
    this.#libCount.textContent = "0";

    const createBtn = document.createElement("button");
    createBtn.className = "mm-btn mm-btn-sm";
    createBtn.textContent = "＋ 新建";
    createBtn.title = "新建一份笔记";
    createBtn.addEventListener("click", () => {
      this.flush();
      this.#cb.onCreateNote?.();
    });

    sideHead.append(sideLabel, this.#libCount, createBtn);

    this.#searchInput = document.createElement("input");
    this.#searchInput.type = "text";
    this.#searchInput.className = "mm-notes-search";
    this.#searchInput.placeholder = "搜索笔记 / 卡片…";
    this.#searchInput.addEventListener("input", () => {
      this.#search = this.#searchInput.value;
      this.#renderLibrary();
    });

    this.#libList = document.createElement("div");
    this.#libList.className = "mm-notes-list";

    const sideHint = document.createElement("div");
    sideHint.className = "mm-notes-side-hint";
    sideHint.textContent = "每份笔记是一组卡；背诵不记进度。";

    side.append(sideHead, this.#searchInput, this.#libList, sideHint);

    // ── 右侧内容 ──
    const main = document.createElement("section");
    main.className = "mm-note-main";
    this.#content = document.createElement("div");
    this.#content.className = "mm-note-content";
    main.append(this.#content);

    layout.append(side, main);
    this.pane.append(layout);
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
        this.#syncKeywordOverlays();
      });
    });
  }

  // ─────────────────────────── 公开 API ───────────────────────────

  /** 主应用每次数据变化都会调这个 */
  setNotes(notes: Note[], currentId: string | null): void {
    const changed = currentId !== this.#currentId;

    if (changed) {
      this.#flushAll();
      this.#study = null;
      // 哨兵必须是 null 而不是 ""：0 张卡的笔记 signature() 就是 ""，
      // 两边相等会跳过重绘，屏上留下上一份笔记的卡，打字全丢进不存在的卡 id 里
      this.#structureKey = null;
    }

    this.#notes = notes;
    this.#currentId = currentId;
    this.#renderLibrary();

    const note = this.#currentNote();

    // 背诵中不要被每次文本保存打断
    if (!changed && this.#study && note) return;

    const key = note ? this.#signature(note) : "empty";
    if (key !== this.#structureKey) {
      this.#renderContent();
    } else {
      this.#updateHead();
    }
  }

  /** 把还没写回输入框的改动立刻提交（切笔记 / 保存前调用） */
  flush(): void {
    this.#flushAll();
  }

  // ─────────────────────────── 数据定位 ───────────────────────────

  #currentNote(): Note | null {
    if (!this.#currentId) return null;
    return this.#notes.find((n) => n.id === this.#currentId) ?? null;
  }

  #signature(note: Note): string {
    return note.cards
      .map((card) => `${card.id}:${cardType(card)}:${card.star ? 1 : 0}`)
      .join("|");
  }

  #metaText(note: Note): string {
    const s = noteStats(note);
    if (s.cards === 0) return "还没有卡片";
    const bits = [`${s.cards} 张卡`];
    if (s.basic > 0) bits.push(`${s.basic} 问答`);
    if (s.cloze > 0) bits.push(`${s.cloze} 挖空`);
    if (s.holes > 0) bits.push(`${s.holes} 处挖空`);
    if (s.starred > 0) bits.push(`${s.starred} 星标`);
    return bits.join(" · ");
  }

  // ─────────────────────────── 笔记库 ───────────────────────────

  #renderLibrary(): void {
    this.#libCount.textContent = String(this.#notes.length);
    this.#libList.innerHTML = "";

    const kw = this.#search.trim().toLowerCase();
    const filtered = kw ? this.#notes.filter((n) => this.#matches(n, kw)) : this.#notes;

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-notes-empty";
      empty.textContent =
        this.#notes.length === 0
          ? "还没有笔记。\n点右上「＋ 新建」开始。"
          : "没找到匹配的笔记。";
      this.#libList.append(empty);
      return;
    }

    for (const note of filtered) {
      const row = document.createElement("button");
      row.className = "mm-notes-item" + (note.id === this.#currentId ? " active" : "");
      row.dataset.noteId = note.id;

      const title = document.createElement("span");
      title.className = "mm-notes-item-title";
      title.textContent = note.title;

      const meta = document.createElement("span");
      meta.className = "mm-notes-item-meta";
      const s = noteStats(note);
      meta.textContent =
        `${s.cards} 张` +
        (s.cloze ? ` · ${s.cloze} 挖空` : "") +
        (s.starred ? ` · ★${s.starred}` : "");

      row.append(title, meta);
      row.addEventListener("click", () => {
        this.flush();
        this.#cb.onSelectNote?.(note.id);
      });
      this.#libList.append(row);
    }
  }

  #matches(note: Note, kw: string): boolean {
    if (note.title.toLowerCase().includes(kw)) return true;
    return note.cards.some(
      (c) => c.question.toLowerCase().includes(kw) || c.answer.toLowerCase().includes(kw),
    );
  }

  // ─────────────────────────── 内容路由 ───────────────────────────

  #renderContent(): void {
    this.#hideMarkFloat();
    this.#content.innerHTML = "";
    this.#titleEl = null;
    this.#metaEl = null;

    const note = this.#currentNote();
    // 手机上背诵时收起笔记库，把整屏留给卡片
    this.pane.classList.toggle("studying", Boolean(this.#study && note));

    if (this.#study && note) {
      this.#structureKey = this.#signature(note);
      this.#renderStudy(note);
      return;
    }

    if (!note) {
      this.#study = null;
      this.#structureKey = "empty";
      this.#renderNoNote();
      return;
    }

    this.#structureKey = this.#signature(note);
    this.#renderEditor(note);
  }

  #renderNoNote(): void {
    const wrap = document.createElement("div");
    wrap.className = "mm-note-empty-state";

    const icon = document.createElement("div");
    icon.className = "mm-note-empty-icon";
    icon.textContent = "🗂";

    const text = document.createElement("div");
    text.className = "mm-note-empty-text";

    if (this.#notes.length > 0) {
      text.textContent = "从左边选一份笔记。";
      const open = document.createElement("button");
      open.className = "mm-btn primary";
      open.textContent = "打开最近编辑的笔记";
      open.addEventListener("click", () => this.#cb.onSelectNote?.(this.#notes[0]!.id));
      wrap.append(icon, text, open);
    } else {
      text.textContent = "文字笔记是独立的。\n一份笔记 = 一组卡，问答卡和挖空卡可以混着放。";
      const create = document.createElement("button");
      create.className = "mm-btn primary";
      create.textContent = "＋ 新建第一份笔记";
      create.addEventListener("click", () => this.#cb.onCreateNote?.());
      wrap.append(icon, text, create);
    }

    this.#content.append(wrap);
  }

  #updateHead(): void {
    const note = this.#currentNote();
    if (!note) return;
    if (this.#titleEl) this.#titleEl.textContent = note.title;
    if (this.#metaEl) this.#metaEl.textContent = this.#metaText(note);
  }

  // ─────────────────────────── 编辑视图 ───────────────────────────

  #renderEditor(note: Note): void {
    const head = document.createElement("header");
    head.className = "mm-note-head";

    const heading = document.createElement("div");
    heading.className = "mm-note-heading";

    const kicker = document.createElement("div");
    kicker.className = "mm-note-kicker";
    kicker.textContent = "文字笔记";

    const titleRow = document.createElement("div");
    titleRow.className = "mm-note-title-row";

    this.#titleEl = document.createElement("h2");
    this.#titleEl.className = "mm-note-title";
    this.#titleEl.textContent = note.title;
    this.#titleEl.title = "双击重命名";
    this.#titleEl.addEventListener("dblclick", () => void this.#renameCurrent(note));

    const renameBtn = document.createElement("button");
    renameBtn.className = "mm-card-icon-btn";
    renameBtn.textContent = "✎";
    renameBtn.title = "重命名笔记";
    renameBtn.addEventListener("click", () => void this.#renameCurrent(note));

    titleRow.append(this.#titleEl, renameBtn);

    this.#metaEl = document.createElement("div");
    this.#metaEl.className = "mm-note-meta";
    this.#metaEl.textContent = this.#metaText(note);

    heading.append(kicker, titleRow, this.#metaEl);

    const actions = document.createElement("div");
    actions.className = "mm-note-head-actions";

    const importBtn = document.createElement("button");
    importBtn.className = "mm-btn";
    importBtn.textContent = "⇪ 粘贴导入";
    importBtn.title = "把讲义原文切成卡片";
    importBtn.addEventListener("click", () => {
      this.flush();
      this.#cb.onImport?.();
    });

    const studyBtn = document.createElement("button");
    studyBtn.className = "mm-btn primary";
    studyBtn.textContent = "▶ 开始背诵";
    studyBtn.addEventListener("click", () => void this.#startStudy(note));

    const delBtn = document.createElement("button");
    delBtn.className = "mm-btn danger";
    delBtn.textContent = "删除";
    delBtn.title = "删除这份笔记（不影响导图）";
    delBtn.addEventListener("click", async () => {
      const ok = await confirmDialog({
        title: "删除笔记",
        message: `删除笔记「${note.title}」？\n里面的 ${note.cards.length} 张卡会一起删掉。`,
        okText: "删除",
        danger: true,
      });
      if (!ok) return;
      this.flush();
      this.#cb.onDeleteNote?.(note.id);
    });

    actions.append(importBtn, studyBtn, delBtn);
    head.append(heading, actions);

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

    if (note.cards.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-note-empty-state";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      text.textContent = "这张笔记还没有卡。\n先加一张问答卡，或把讲义原文粘进来。";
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
      list.append(empty);
    } else {
      note.cards.forEach((card, i) => {
        list.append(this.#renderCardRow(card, i, note.cards.length));
      });
    }

    this.#content.append(head, toolbar, list);
    // 卡片刚插进文档才有布局；第一帧补一次同步，显示层才能让出滚动条的宽度
    this.#syncKeywordOverlays();
  }

  async #renameCurrent(note: Note): Promise<void> {
    const value = await askText({ title: "笔记标题", value: note.title, okText: "保存" });
    if (value == null) return;
    const title = value.trim();
    if (!title || title === note.title) return;
    this.flush();
    this.#cb.onRenameNote?.(note.id, title);
  }

  #addCard(type: CardType): void {
    this.flush();
    this.#cb.onAddCard?.(type);
    // 等主应用同步、重渲染后，把光标放到新卡第一个输入框
    setTimeout(() => {
      const rows = this.#content.querySelectorAll<HTMLElement>(".mm-note-card");
      const last = rows[rows.length - 1];
      last?.querySelector<HTMLElement>("textarea, input")?.focus();
    }, 0);
  }

  #renderCardRow(card: Card, index: number, total: number): HTMLElement {
    const row = document.createElement("article");
    row.className = "mm-note-card";
    row.dataset.cardId = card.id;

    const type = cardType(card);

    const head = document.createElement("div");
    head.className = "mm-note-card-head";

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
      this.#cb.onSetCardType?.(card.id, typeSel.value as CardType);
    });

    const spacer = document.createElement("span");
    spacer.className = "mm-spacer";

    const starBtn = document.createElement("button");
    starBtn.className = "mm-card-icon-btn" + (card.star ? " star" : "");
    starBtn.textContent = card.star ? "★" : "☆";
    starBtn.title = card.star ? "取消星标" : "加星（可只看星标背诵）";
    starBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#cb.onToggleStar?.(card.id);
    });

    const upBtn = document.createElement("button");
    upBtn.className = "mm-card-icon-btn";
    upBtn.textContent = "↑";
    upBtn.title = "上移";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#cb.onMoveCard?.(card.id, -1);
    });

    const downBtn = document.createElement("button");
    downBtn.className = "mm-card-icon-btn";
    downBtn.textContent = "↓";
    downBtn.title = "下移";
    downBtn.disabled = index === total - 1;
    downBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#cb.onMoveCard?.(card.id, 1);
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
      this.#cb.onRemoveCard?.(card.id);
    });

    head.append(num, typeSel, spacer, starBtn, upBtn, downBtn, delBtn);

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

  #fieldLabel(text: string): HTMLElement {
    const label = document.createElement("label");
    label.className = "mm-field-label";
    label.textContent = text;
    return label;
  }

  #textArea(card: Card, field: "question" | "answer", rows: number, placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = `mm-field-input ${field}`;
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
    ta.rows = rows;
    ta.value = card[field];
    ta.placeholder = placeholder;

    const sync = (): void => {
      display.innerHTML = keywordMarkup(ta.value);
      display.scrollTop = ta.scrollTop;
      display.scrollLeft = ta.scrollLeft;
      const cs = getComputedStyle(ta);
      const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
      const borderRight = parseFloat(cs.borderRightWidth) || 0;
      // 出现纵向滚动条后正文变窄，显示层也要让出同样的宽度，否则折行错位
      const gutter = Math.max(0, ta.offsetWidth - ta.clientWidth - borderLeft - borderRight);
      display.style.right = `${borderRight + gutter}px`;
    };

    this.#kwAreas.set(ta, { ta, cardId: card.id, field, refresh, sync });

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

  #syncKeywordOverlays(): void {
    for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
      this.#kwAreas.get(ta)?.sync();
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
      item = { patch: {}, timer: null };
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
    this.#cb.onUpdateCard?.(cardId, item.patch);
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

  async #startStudy(note: Note): Promise<void> {
    this.flush();
    const cards = studyCards(note);
    if (cards.length === 0) {
      await alertDialog("这张笔记还没有卡片。先加一张问答卡，或把讲义原文粘进来。", "没法开始背诵");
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
    };
    this.#renderContent();
  }

  #renderStudy(note: Note): void {
    const s = this.#study;
    if (!s) {
      this.#renderContent();
      return;
    }

    const cards = s.ids
      .map((id) => note.cards.find((c) => c.id === id))
      .filter((c): c is Card => Boolean(c));

    if (cards.length === 0) {
      this.#study = null;
      this.#renderContent();
      return;
    }
    if (s.index >= cards.length) s.index = cards.length - 1;

    const card = cards[s.index]!;

    const wrap = document.createElement("div");
    wrap.className = "mm-study";

    // 顶栏
    const bar = document.createElement("div");
    bar.className = "mm-study-bar";

    const exitBtn = document.createElement("button");
    exitBtn.className = "mm-btn";
    exitBtn.textContent = "‹ 返回笔记";
    exitBtn.addEventListener("click", () => this.#exitStudy());

    const title = document.createElement("div");
    title.className = "mm-study-title";
    title.textContent = note.title;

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
      this.#cb.onToggleStar?.(card.id);
      starBtn.classList.toggle("on");
      const on = starBtn.classList.contains("on");
      starBtn.textContent = on ? "★ 已加星" : "☆ 加星";
      // 主应用同步后数据会更新，按钮文字以数据为准
      setTimeout(() => {
        const latest = this.#currentNote()?.cards.find((c) => c.id === card.id);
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
      warn.textContent = "这张挖空卡还没有挖空：回到笔记里选中关键词，点「挖空选中」。";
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
      span.textContent = revealed
        ? hole.raw
        : "（" + "▢".repeat(Math.min(Math.max(hole.answer.length, 2), 8)) + "）";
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
      span.textContent = shown
        ? m.text
        : "▢".repeat(Math.min(Math.max(m.text.length, 2), 8));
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
    return this.#currentNote()?.cards.find((c) => c.id === s.ids[s.index]) ?? null;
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
    const cards = studyCards(note, { starOnly, shuffle });
    if (cards.length === 0) {
      await alertDialog(
        starOnly ? "这张笔记还没有星标卡。" : "这张笔记还没有卡片。",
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
    const note = this.#currentNote();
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

  /** 返回键用：正在背诵就退回笔记列表（手机上底部操作条此时是隐藏的，没别的出口） */
  closeStudy(): boolean {
    if (!this.#study) return false;
    this.#exitStudy();
    return true;
  }

  #onKeyDown(e: KeyboardEvent): void {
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
