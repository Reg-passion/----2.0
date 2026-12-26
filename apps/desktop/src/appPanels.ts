/**
 * 应用底栏抽屉与「设置」面板
 *
 * 设计原则（对应手机端 UI 精简共识）：
 * - 「新建」抽屉只做新建：导图给建节点瓷砖，笔记给造卡瓷砖 + 章节选择，不掺排版/备份/主题
 * - 「排版」「视图」「章节筛选」「设置」各自一个分组面板，不再三处重复同一堆菜单
 * - 所有面板统一进 layerStack：Esc、安卓返回键、点遮罩、右上 × 都关最上面这一层
 * - 外观遵循「纸与墨」：中性纸面 + 发丝线 + 墨底主操作，focus-visible 配纯 :focus 兜底
 */

import type { CardType, Settings, ViewState } from "../../../packages/core/src/model/db.ts";
import { pushLayer, removeLayer } from "../../../packages/ui/src/ui/layerStack.ts";
import { focusableIn } from "../../../packages/ui/src/ui/a11y.ts";
import { icon, type IconName } from "./icons.ts";

export interface ChapterSummary {
  id: string;
  name: string;
  count: number;
}

export interface NoteBookSummary {
  subjectName: string;
  totalCards: number;
  chapters: ChapterSummary[];
}

export interface PreImportItem {
  label: string;
  run: () => Promise<void>;
}

interface TileItem {
  icon?: IconName;
  glyph?: string;
  label: string;
  onClick: () => void;
}

export interface AppPanelDeps {
  view: { get(): ViewState };
  settings: { get(): Settings; update(fn: (s: Settings) => void): void };
  getLayoutModes: () => ReadonlyArray<{ value: ViewState["layoutMode"]; name: string; hint: string }>;
  setLayoutMode: (mode: ViewState["layoutMode"]) => void;
  tidyMap: () => void;
  toggleReview: () => void;
  overviewNow: () => boolean;
  currentMapTitle: () => string;
  centerSelected: () => void;
  overviewAll: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  createCenterNode: () => void;
  createChildNode: () => void;
  createSiblingNode: () => void;
  addAxisNode: () => void;
  pickAxisRefs: () => void;
  seedTimeline: () => void;
  hasAxisNodes: () => boolean;
  openRail: () => void;
  note: {
    flush: () => void;
    activeChapterId: () => string | null;
    openStudyModal: () => void;
    startStudyChapter: (chapterId: string | null) => void;
    selectLibraryChapter: (chapterId: string | null) => void;
  };
  getNoteBook: () => NoteBookSummary | null;
  createChapterForNote: () => Promise<string | null>;
  createCardInChapter: (type: CardType, chapterId: string) => boolean;
  importIntoChapter: (chapterId: string) => void;
  goLibrary: (chapterId: string | null) => void;
  getLibShowHidden: () => boolean;
  setLibShowHidden: (on: boolean) => void;
  getRetryGap: () => number;
  setRetryGap: (gap: number) => void;
  exportData: () => void;
  importData: () => void;
  getPreImports: () => PreImportItem[];
  buildId: string;
  checkBuild: (onDone: (msg: string) => void) => void;
  getBuildStatus: () => string;
}

export interface AppPanels {
  openSettings: () => void;
  openCreateMap: () => void;
  openLayoutMap: () => void;
  openViewMap: () => void;
  openCreateCard: () => void;
  openChapterFilter: () => void;
  close: () => void;
  isOpen: () => boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node: HTMLElement): void {
  node.textContent = "";
}

export function createAppPanels(deps: AppPanelDeps): AppPanels {
  let activeToken: { close: () => void } | null = null;

  /** 统一挂载一个面板；builder 返回重填内容的函数（供分段按钮/下拉改完即时刷新选中态） */
  function mount(opts: {
    title: string;
    subtitle?: string;
    ariaLabel: string;
    extraClass?: string;
    kind: string;
    build: (body: HTMLElement, close: () => void) => void | (() => void);
  }): void {
    // 链式切换面板时静默收旧层（不把焦点抢回旧按钮）
    if (activeToken) activeToken.close();
    deps.note.flush();

    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const mask = el("div", "mm-pnl-mask");
    mask.dataset.panel = opts.kind;
    const card = el("div", "mm-pnl-card");
    if (opts.extraClass) card.classList.add(opts.extraClass);
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-label", opts.ariaLabel);

    const grip = el("div", "mm-pnl-grip");
    grip.setAttribute("aria-hidden", "true");

    const head = el("div", "mm-pnl-head");
    const titleWrap = el("div", "mm-pnl-head-text");
    titleWrap.append(el("div", "mm-pnl-title", opts.title));
    if (opts.subtitle) {
      const sub = el("div", "mm-pnl-sub", opts.subtitle);
      sub.title = opts.subtitle;
      titleWrap.append(sub);
    }
    const closeBtn = el("button", "mm-pnl-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭面板");
    closeBtn.title = "关闭";
    closeBtn.append(icon("close"));
    closeBtn.addEventListener("click", () => doClose());
    head.append(titleWrap, closeBtn);

    const body = el("div", "mm-pnl-body");
    card.append(grip, head, body);
    mask.append(card);
    document.body.append(mask);

    let closed = false;
    const token = { close: (): void => doClose(false) };
    let refresh: () => void = () => {};
    const rerender = (): void => {
      const top = body.scrollTop;
      refresh();
      body.scrollTop = top;
    };

    let layerId: number | null = pushLayer(() => doClose(false));

    function doClose(restoreFocus = true): void {
      if (closed) return;
      closed = true;
      if (layerId !== null) {
        removeLayer(layerId);
        layerId = null;
      }
      document.removeEventListener("keydown", onKey, true);
      mask.remove();
      if (activeToken === token) activeToken = null;
      if (restoreFocus && opener?.isConnected) {
        try {
          opener.focus({ preventScroll: true });
        } catch {
          // 原按钮已被重绘拆掉时不强求
        }
      }
    }

    function onKey(e: KeyboardEvent): void {
      if (e.isComposing || e.key === "Process") return;
      if (e.key !== "Tab") return;
      // 面板上面又开了输入/确认对话框（如新建章节 askText）时，Tab 交给顶层对话框自己管
      if (document.querySelector(".mm-modal-mask")) return;
      const list = focusableIn(card);
      if (list.length === 0) {
        e.preventDefault();
        return;
      }
      const first = list[0]!;
      const last = list[list.length - 1]!;
      const cur = document.activeElement;
      const inside = cur instanceof Node && card.contains(cur);
      if (e.shiftKey && (!inside || cur === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || cur === last)) {
        e.preventDefault();
        first.focus();
      }
    }

    mask.addEventListener("mousedown", (e) => {
      if (e.target === mask) doClose();
    });
    document.addEventListener("keydown", onKey, true);

    activeToken = token;
    const built = opts.build(body, () => doClose());
    refresh = typeof built === "function" ? built : () => {};
    refresh();
  }

  // ── 小组件 ──

  function section(title?: string): HTMLDivElement {
    const sec = el("div", "mm-pnl-sec");
    if (title) sec.append(el("div", "mm-pnl-sec-title", title));
    return sec;
  }

  function segRow(
    label: string,
    options: ReadonlyArray<{ value: string; label: string }>,
    current: string,
    onPick: (value: string) => void,
  ): HTMLDivElement {
    const row = el("div", "mm-pnl-seg-row");
    row.append(el("div", "mm-pnl-field-label", label));
    const seg = el("div", "mm-pnl-seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", label);
    for (const o of options) {
      const b = el("button", "mm-pnl-seg-btn" + (o.value === current ? " on" : ""), o.label);
      b.type = "button";
      b.dataset.value = o.value;
      b.setAttribute("aria-pressed", String(o.value === current));
      b.addEventListener("click", () => {
        if (o.value !== current) onPick(o.value);
      });
      seg.append(b);
    }
    row.append(seg);
    return row;
  }

  function selectRow(
    label: string,
    hint: string | undefined,
    options: ReadonlyArray<{ value: string; label: string }>,
    current: string,
    onPick: (value: string) => void,
  ): HTMLDivElement {
    const wrap = el("div", "mm-pnl-select-row");
    const left = el("div", "mm-pnl-select-text");
    left.append(el("div", "mm-pnl-field-label", label));
    if (hint) left.append(el("div", "mm-pnl-field-hint", hint));
    const sel = el("select", "mm-select mm-pnl-select");
    sel.setAttribute("aria-label", label);
    for (const o of options) {
      sel.append(new Option(o.label, o.value, o.value === current, o.value === current));
    }
    sel.value = current;
    sel.addEventListener("change", () => onPick(sel.value));
    wrap.append(left, sel);
    return wrap;
  }

  function optList(
    items: ReadonlyArray<{
      label: string;
      desc?: string;
      on: boolean;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    }>,
  ): HTMLDivElement {
    const box = el("div", "mm-pnl-opt-list");
    for (const it of items) {
      const b = el("button", "mm-pnl-opt" + (it.on ? " on" : "") + (it.danger ? " danger" : ""));
      b.type = "button";
      b.disabled = Boolean(it.disabled);
      const text = el("span", "mm-pnl-opt-text");
      text.append(el("span", "mm-pnl-opt-label", it.label));
      if (it.desc) text.append(el("span", "mm-pnl-opt-desc", it.desc));
      b.append(text);
      if (it.on) {
        const mark = el("span", "mm-pnl-opt-check");
        mark.append(icon("check"));
        b.append(mark);
      } else {
        b.append(el("span", "mm-pnl-opt-arrow", "›"));
      }
      b.addEventListener("click", () => it.onClick());
      box.append(b);
    }
    return box;
  }

  function tilesGrid(items: ReadonlyArray<TileItem>): HTMLDivElement {
    const grid = el("div", "mm-pnl-tiles");
    grid.dataset.count = String(items.length);
    items.forEach((it, idx) => {
      const b = el("button", "mm-pnl-tile");
      b.type = "button";
      b.dataset.tileIndex = String(idx);
      const ic = el("span", "mm-pnl-tile-ic");
      if (it.icon) {
        ic.append(icon(it.icon));
      } else {
        ic.classList.add("is-text");
        ic.textContent = it.glyph ?? "";
      }
      b.append(ic, el("span", "mm-pnl-tile-label", it.label));
      b.addEventListener("click", () => it.onClick());
      grid.append(b);
    });
    return grid;
  }

  // ── 1. 导图「新建」：纯新建 ──

  function openCreateMap(): void {
    const st = deps.view.get();
    if (st.mode === "review") return;
    mount({
      title: "新建节点",
      subtitle: deps.currentMapTitle(),
      ariaLabel: "新建节点",
      kind: "create-map",
      build: (body, close) => () => {
        clear(body);
        if (deps.overviewNow()) {
          const list: TileItem[] = [
            { icon: "plus", label: "时间节点", onClick: () => { close(); deps.addAxisNode(); } },
            { glyph: "⇄", label: "挑知识点", onClick: () => { close(); deps.pickAxisRefs(); } },
          ];
          if (!deps.hasAxisNodes()) {
            list.push({ icon: "layout", label: "铺时间线", onClick: () => { close(); deps.seedTimeline(); } });
          }
          body.append(tilesGrid(list));
          body.append(
            el("p", "mm-pnl-hint", "先在导图里铺好时间节点，再从各章挑知识点挂到对应时期下。"),
          );
          return;
        }
        const cur = deps.view.get();
        const items: TileItem[] = [];
        if (cur.selectedNodeId) {
          items.push({ icon: "plus", label: "新建子节点", onClick: () => { close(); deps.createChildNode(); } });
          items.push({ glyph: "⇄", label: "新建同级节点", onClick: () => { close(); deps.createSiblingNode(); } });
        }
        items.push({ icon: "fit", label: "在画布中央新建", onClick: () => { close(); deps.createCenterNode(); } });
        body.append(tilesGrid(items));
        body.append(
          el(
            "p",
            "mm-pnl-hint",
            cur.selectedNodeId
              ? "提示：也可以直接双击节点建子卡、双击空白处在该处建卡。"
              : "当前没选中节点：双击画布任意空白处就能在那里建卡。",
          ),
        );
      },
    });
  }

  // ── 2. 导图「排版」 ──

  function openLayoutMap(): void {
    mount({
      title: "排版方向",
      subtitle: deps.currentMapTitle(),
      ariaLabel: "导图排版方向",
      kind: "layout-map",
      build: (body, close) => {
        const render = (): void => {
          clear(body);
          const cur = deps.view.get().layoutMode;
          const sec = section("选一种结构，整张图自动重排");
          sec.append(
            optList(
              deps.getLayoutModes().map((m) => ({
                label: m.name,
                desc: m.hint,
                on: cur === m.value,
                onClick: () => {
                  deps.setLayoutMode(m.value);
                  render();
                },
              })),
            ),
          );
          body.append(sec);
          const act = section();
          const tidyBtn = el("button", "mm-pnl-action-btn", "整理排版（保持当前方向，重新排齐间距）");
          tidyBtn.type = "button";
          tidyBtn.addEventListener("click", () => {
            close();
            deps.tidyMap();
          });
          act.append(tidyBtn);
          body.append(act);
        };
        return render;
      },
    });
  }

  // ── 3. 导图「视图」：回中/全览/缩放 + 导图复习 + 学科目录 ──

  function openViewMap(): void {
    mount({
      title: "视图与工具",
      subtitle: deps.currentMapTitle(),
      ariaLabel: "导图视图与工具",
      kind: "view-map",
      build: (body, close) => () => {
        clear(body);
        body.append(
          tilesGrid([
            { icon: "center", label: "回到中心", onClick: () => { close(); deps.centerSelected(); } },
            { icon: "fit", label: "全览整张图", onClick: () => { close(); deps.overviewAll(); } },
            { icon: "plus", label: "放大", onClick: () => { close(); deps.zoomIn(); } },
            { icon: "minus", label: "缩小", onClick: () => { close(); deps.zoomOut(); } },
            { glyph: "100%", label: "还原 100%", onClick: () => { close(); deps.zoomReset(); } },
          ]),
        );

        const inReview = deps.view.get().mode === "review";
        const s1 = section("导图");
        s1.append(
          optList([
            {
              label: inReview ? "退出导图复习模式" : "进入导图复习模式",
              desc: inReview ? "恢复显示全部节点文字" : "遮住节点文字按结构抽背",
              on: inReview,
              onClick: () => { close(); deps.toggleReview(); },
            },
          ]),
        );
        body.append(s1);

        const s2 = section("学科与章节");
        s2.append(
          optList([
            {
              label: "打开学科目录",
              desc: "切换科目、章、子图与关联总图，或新建/重命名/删除",
              on: false,
              onClick: () => {
                close();
                deps.openRail();
              },
            },
          ]),
        );
        body.append(s2);
      },
    });
  }

  // ── 4. 笔记「造卡」：纯造卡 + 选章 ──

  function openCreateCard(): void {
    const firstBook = deps.getNoteBook();
    if (!firstBook) {
      mount({
        title: "新建卡片",
      ariaLabel: "新建卡片",        kind: "create-card",
        build: (body, close) => {
          body.append(el("p", "mm-pnl-hint", "当前还没有可造卡的科目，先新建或选择一个学科。"));
          const b = el("button", "mm-pnl-action-btn", "打开学科目录选科目");
          b.type = "button";
          b.addEventListener("click", () => { close(); deps.openRail(); })
          body.append(b);
        },
      });
      return;
    }
    let chapterId: string | null = null;
    const curActive = deps.note.activeChapterId();
    if (curActive && firstBook.chapters.some((c) => c.id === curActive)) chapterId = curActive;
    else if (firstBook.chapters.length === 1) chapterId = firstBook.chapters[0]!.id;

    mount({
      title: "新建卡片",
      subtitle: firstBook.subjectName,
      ariaLabel: "新建卡片",
      kind: "create-card",
      build: (body, close) => {
        const render = (): void => {
          clear(body);
          const book = deps.getNoteBook() ?? firstBook;
          if (chapterId && !book.chapters.some((c) => c.id === chapterId)) chapterId = null;
          if (!chapterId && book.chapters.length > 0) chapterId = book.chapters[0]!.id;

          const s0 = section("放进哪一章");
          if (book.chapters.length > 0) {
            s0.append(
              selectRow(
                "目标章节",
                "新卡直接归入这一章",
                book.chapters.map((c) => ({ value: c.id, label: `${c.name}（${c.count} 张）` })),
                chapterId ?? book.chapters[0]!.id,
                (v) => { chapterId = v; },
              ),
            );
          } else {
            s0.append(el("p", "mm-pnl-hint", "这一科还没有卡片章节，先建一个章节就能直接写卡。"));
          }
          const chRow = el("div", "mm-pnl-inline-row");
          const newChBtn = el("button", "mm-pnl-small-btn", book.chapters.length > 0 ? "＋ 新建一个章节" : "＋ 先建第一章");
          newChBtn.type = "button";
          const chErr = el("span", "mm-pnl-hint");
          newChBtn.addEventListener("click", () => {
            newChBtn.disabled = true;
            chErr.textContent = "";
            void deps
              .createChapterForNote()
              .then((cid) => {
                if (!body.isConnected) return; // 面板已关：别再重画
                if (cid) chapterId = cid;
                render();
              })
              .catch(() => {
                if (!body.isConnected) return;
                newChBtn.disabled = false;
                chErr.textContent = "新建章节失败，请再试一次";
              });
          });
          chRow.append(newChBtn, chErr);
          s0.append(chRow);
          body.append(s0);

          const s1 = section("选卡片类型");
          const make = (type: CardType, label: string): void => {
            const target = chapterId ?? (deps.getNoteBook()?.chapters[0]?.id ?? null);
            if (!target) return;
            close();
            deps.createCardInChapter(type, target);
          };
          const grid = tilesGrid([
            { glyph: "问答", label: "问答卡", onClick: () => make("basic", "问答卡") },
            { glyph: "挖空", label: "挖空卡", onClick: () => make("cloze", "挖空卡") },
            {
              glyph: "导入",
              label: "粘贴导入",
              onClick: () => {
                const target = chapterId ?? (deps.getNoteBook()?.chapters[0]?.id ?? null);
                close();
                if (target) deps.importIntoChapter(target);
              },
            },
          ]);
          grid.classList.add("mm-pnl-tiles-create");
          s1.append(grid);
          body.append(s1);
          body.append(el("p", "mm-pnl-hint", "问答卡背骨架得分句；挖空卡把（关键词）遮成空位回忆；批量文字用「粘贴导入」。"));
        };
        return render;
      },
    });
  }

  // ── 5. 笔记「章节筛选」：筛卡 + 直接背某章 ──

  function openChapterFilter(): void {
    const book = deps.getNoteBook();
    mount({
      title: "按章节筛选与抽背",
      subtitle: book ? `${book.subjectName} · 共 ${book.totalCards} 张卡` : undefined,
      ariaLabel: "按章节筛选卡片",
      kind: "chapter-filter",
      build: (body, close) => () => {
        clear(body);
        if (!book || book.chapters.length === 0) {
          body.append(el("p", "mm-pnl-hint", "当前卡库还没有章节。去卡库点「＋ 新建章节」分章整理后，就能按章筛选和抽背。"));
          const go = el("button", "mm-pnl-action-btn", "打开卡库");
          go.type = "button";
          go.addEventListener("click", () => { close(); deps.goLibrary(null); });
          body.append(go);
          return;
        }

        const curFilter = deps.note.activeChapterId();
        const s0 = section("筛选卡库显示哪一章");
        const box = el("div", "mm-pnl-opt-list");

        const addChapterRow = (
          label: string,
          count: number,
          id: string | null,
          isOn: boolean,
          studyId: string | null,
        ): void => {
          const row = el("div", "mm-pnl-chapter-row");
          const main = el("button", "mm-pnl-chapter-pick" + (isOn ? " on" : ""));
          main.type = "button";
          main.append(el("span", "mm-pnl-chapter-name", label), el("span", "mm-pnl-chapter-count", `${count} 张`));
          if (isOn) {
            const chk = el("span", "mm-pnl-opt-check");
            chk.append(icon("check"));
            main.append(chk);
          }
          main.addEventListener("click", () => {
            close();
            deps.goLibrary(id);
          });
          row.append(main);
          const st = el("button", "mm-pnl-chapter-study", "背这章");
          st.type = "button";
          st.disabled = count === 0;
          st.addEventListener("click", () => {
            close();
            deps.note.startStudyChapter(studyId);
          });
          row.append(st);
          box.append(row);
        };

        addChapterRow("全部章节", book.totalCards, null, curFilter === null, null);
        for (const c of book.chapters) {
          addChapterRow(c.name, c.count, c.id, curFilter === c.id, c.id);
        }
        s0.append(box);
        body.append(s0);

        const act = section("更多");
        act.append(
          optList([
            {
              label: "打开「选择背诵范围」",
              desc: "自选整科、单章、星标范围后再开始",
              on: false,
              onClick: () => {
                close();
                deps.note.openStudyModal();
              },
            },
          ]),
        );
        body.append(act);
      },
    });
  }

  // ── 6. 设置（外观 / 导图 / 背诵 / 数据备份 / 关于） ──

  function openSettings(): void {
    mount({
      title: "设置",
      ariaLabel: "应用设置",
      kind: "settings",
      extraClass: "mm-pnl-settings",
      build: (body) => {
        const render = (): void => {
          clear(body);
          const s = deps.settings.get();

          // ① 外观
          const s1 = section("外观");
          s1.append(
            segRow("主题", [
              { value: "light", label: "浅色" },
              { value: "dark", label: "深色" },
            ], s.theme, (v) => {
              deps.settings.update((st) => { st.theme = v === "dark" ? "dark" : "light"; });
              render();
            }),
            segRow("界面字号", [
              { value: "sm", label: "小" },
              { value: "md", label: "标准" },
              { value: "lg", label: "大" },
            ], s.fontSize, (v) => {
              deps.settings.update((st) => { st.fontSize = v as Settings["fontSize"]; });
              render();
            }),
          );
          body.append(s1);

          // ② 导图排版
          const s2 = section("导图");
          const curMode = deps.view.get().layoutMode;
          s2.append(
            selectRow(
              "排版方向",
              "调整当前这张导图的结构形状",
              deps.getLayoutModes().map((m) => ({ value: m.value, label: m.name })),
              curMode,
              (v) => {
                deps.setLayoutMode(v as ViewState["layoutMode"]);
              },
            ),
          );
          body.append(s2);

          // ③ 背诵偏好（卡库隐藏内容 + 回炉卡壳重考间隔）
          const s3 = section("背诵");
          s3.append(
            selectRow(
              "卡库答案隐藏内容",
              "文字笔记卡库的阅读卡里，用「遮住考一考」包起来的内容（隐藏段）怎么显示",
              [
                { value: "0", label: "不显示（显示为……，点一下展开）" },
                { value: "1", label: "显示内容（直接露出原文）" },
              ],
              deps.getLibShowHidden() ? "1" : "0",
              (v) => {
                deps.setLibShowHidden(v === "1");
              },
            ),
          );
          s3.append(
            el(
              "p",
              "mm-pnl-field-hint",
              "骨架卡背面直接显示答案原文（含首行总起「总：…」和①②③）。被遮住的隐藏段点一下展开、再点收回；「展开隐藏」或在卡片上画圈可展开全部隐藏段；左右滑卡片换题。题干和助记小图在右上角「🧠 助记」里。",
            ),
          );
          const gap = deps.getRetryGap();
          s3.append(
            selectRow(
              "回炉「卡壳」后多久重考",
              "想起来了才减剩余数；卡壳的题按这里排回本轮队列",
              [
                { value: "-1", label: "回队尾重考（默认）" },
                { value: "0", label: "下一张立即重考" },
                { value: "1", label: "隔 1 张再考" },
                { value: "2", label: "隔 2 张再考" },
                { value: "3", label: "隔 3 张再考" },
              ],
              String(gap),
              (v) => {
                const n = Number(v);
                deps.setRetryGap(Number.isFinite(n) ? n : -1);
              },
            ),
          );
          body.append(s3);

          // ④ 数据与备份
          const s4 = section("数据与备份");
          const two = el("div", "mm-pnl-btn-pair");
          const exp = el("button", "mm-pnl-action-btn", "导出备份…");
          exp.type = "button";
          exp.addEventListener("click", () => deps.exportData());
          const imp = el("button", "mm-pnl-action-btn", "导入备份…");
          imp.type = "button";
          imp.addEventListener("click", () => deps.importData());
          two.append(exp, imp);
          s4.append(two);
          s4.append(el("p", "mm-pnl-field-hint mm-pnl-backup-hint", "导入会自动给当前数据留底，所以换设备或试备份都很安全。"));

          const pres = deps.getPreImports();
          if (pres.length > 0) {
            const det = el("details", "mm-pnl-details");
            const sum = el("summary", "mm-pnl-summary", `撤回导入留底（${pres.length} 份可用）`);
            det.append(sum);
            const inner = el("div", "mm-pnl-details-body");
            inner.append(el("p", "mm-pnl-field-hint", "导入前系统自动留的底，误导入时可以换回去（撤回前也会再给你确认）。"));
            for (const p of pres) {
              const rb = el("button", "mm-pnl-danger-row", p.label);
              rb.type = "button";
              rb.addEventListener("click", () => {
                void p.run().then(() => render());
              });
              inner.append(rb);
            }
            det.append(inner);
            s4.append(det);
          }
          body.append(s4);

          // ⑤ 关于与操作说明
          const s5 = section("关于与帮助");
          const buildRow = el("div", "mm-pnl-about-row");
          const bText = el("div", "mm-pnl-about-text");
          bText.append(el("div", "mm-pnl-field-label", "版本与更新"), el("div", "mm-pnl-build-id", `构建 ${deps.buildId || "本地开发"}`));
          const checkBtn = el("button", "mm-pnl-small-btn", "检查更新");
          checkBtn.type = "button";
          const statusEl = el(
            "div",
            "mm-pnl-build-status",
            deps.getBuildStatus() || "点「检查更新」对比服务器上的最新构建",
          );
          checkBtn.addEventListener("click", () => {
            checkBtn.disabled = true;
            checkBtn.textContent = "检查中…";
            deps.checkBuild((msg) => {
              if (!statusEl.isConnected) return; // 面板已关：只收尾按钮状态
              checkBtn.disabled = false;
              checkBtn.textContent = "检查更新";
              statusEl.textContent = msg;
            });
          });
          buildRow.append(bText, checkBtn);
          s5.append(buildRow, statusEl);

          const help = el("details", "mm-pnl-details");
          help.append(el("summary", "mm-pnl-summary", "背诵手势与快捷键说明"));
          const helpBody = el("div", "mm-pnl-details-body mm-pnl-help-list");
          for (const line of [
            "问答卡：正面看问题 → 点卡片翻面只看骨架得分句。",
            "补充分句：点句尾「……」单点展开该句补充；在卡片上画个圈，一键展开全部补充。",
            "切题：左滑下一张、右滑上一张；点空白不会误翻回正面，想翻回点底栏「翻回正面」。",
            "助记小导图：骨架背面右上角「🧠 助记」进入全屏助记空间，可遮住助记词单点回忆。",
            "电脑键盘：空格翻面 / 揭示，← → 换题，Esc 退出背诵；1 想起来了，2 卡壳了，Z 撤销判断（回炉模式）。",
            "修改卡片：背诵页只负责背；要改文字或助记图，回到「文字笔记」卡库点该卡的「编辑」或「🧠 助记导图」。",
          ]) {
            helpBody.append(el("p", "mm-pnl-help-line", line));
          }
          help.append(helpBody);
          s5.append(help);
          body.append(s5);
        };
        return render;
      },
    });
  }

  return {
    openSettings,
    openCreateMap,
    openLayoutMap,
    openViewMap,
    openCreateCard,
    openChapterFilter,
    close: () => {
      if (activeToken) activeToken.close();
    },
    isOpen: () => activeToken !== null,
  };
}
