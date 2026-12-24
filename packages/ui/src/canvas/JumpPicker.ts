/**
 * 挑一个跳转目标 —— 「这张卡讲的东西，细节在那一章的某张卡上」
 *
 * 和 RefPicker（跨章挑知识点进总图）是两件事：
 *   - 引用（ref）：卡上显示的是**源卡的内容**，只读，源卡改了这边跟着变；
 *   - 跳转（goto）：卡上是**自己写的内容**，点一下才跳到那张卡，各写各的。
 * 所以这里单选、不带「挂到哪一段」，只是定位一个目的地。
 */

import type { NodeRef } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import { normalizeQuery } from "../../../core/src/notes/notes.ts";
import { panelDialog } from "../ui/dialogs.ts";
import {
  chaptersOf,
  chapterTitle,
  filterPickables,
  refKey,
  renderChapterChips,
  renderPickerRows,
  sameRef,
  type PickableSource,
  type PickChapter,
} from "./pickerShared.ts";

export type JumpSource = PickableSource;

export interface JumpPickerOptions {
  title: string;
  sources: JumpSource[];
  /** 已有的目标，打开就选中（同时也用来给「换一个」定位） */
  current?: NodeRef | null;
  okText?: string;
  /** 本学科 id：ref 归一（库里旧 goto 可能带本学科 subjectId，见 sameRef） */
  selfId?: string;
}

export async function pickJumpTarget(opts: JumpPickerOptions): Promise<NodeRef | null> {
  let picked: NodeRef | null = opts.current ?? null;
  let chapterFilter = "all";
  let keyword = "";

  const body = document.createElement("div");
  body.className = "mm-card-picker mm-jump-picker";

  const search = document.createElement("input");
  search.type = "search";
  search.className = "mm-input mm-card-picker-search";
  search.placeholder = "搜目标知识点…";
  search.spellcheck = false;

  const filters = document.createElement("div");
  filters.className = "mm-card-picker-filters";

  const list = document.createElement("div");
  list.className = "mm-card-picker-list mm-jump-picker-list";

  const status = document.createElement("span");
  status.className = "mm-card-picker-status";

  body.append(search, filters, list, status);

  const chapters = chaptersOf(opts.sources);
  const hit0 = opts.current ? opts.sources.find((s) => sameRef(s.ref, opts.current!, opts.selfId)) : undefined;
  // 章筛选 key 必须带上学科名：同一章 id 可能出现在不同学科
  if (hit0) {
    chapterFilter = `${hit0.subjectName ?? ""}\u0000${hit0.ref.chapterId}`;
  }

  const refreshStatus = (): void => {
    const hit = picked ? opts.sources.find((s) => sameRef(s.ref, picked!, opts.selfId)) : undefined;
    status.textContent = hit
      ? `跳到：${chapterTitle(hit)} · ${hit.text.trim() || "（空白卡）"}`
      : "点一张卡当目标，它右边的细节就归到这张卡上";
  };

  const renderFilters = (): void => {
    renderChapterChips(filters, chapters, chapterFilter, (c: PickChapter) => {
      chapterFilter = c.key;
      renderFilters();
      renderList();
    });
  };

  const rows = new Map<string, HTMLElement>();
  const renderList = (): void => {
    const shown = filterPickables(opts.sources, chapterFilter, keyword);
    if (shown.length === 0) {
      replaceChildren(list);
      const empty = document.createElement("div");
      empty.className = "mm-card-picker-empty";
      empty.textContent =
        opts.sources.length === 0
          ? "这一科还没有别处的卡可跳。先去章里画几张卡。"
          : "没有符合条件的知识点。";
      list.append(empty);
      return;
    }
    renderPickerRows(list, shown, {
      inputType: "radio",
      groupName: "mm-jump-target",
      checked: (s) => picked !== null && sameRef(s.ref, picked, opts.selfId),
      rowClass: (s) =>
        "mm-jump-picker-row" + (picked !== null && sameRef(s.ref, picked, opts.selfId) ? " picked" : ""),
      onToggle: (s, _checked, row) => {
        picked = s.ref;
        // 单选换行只挪选中样式，不重建整张列表
        for (const el of list.querySelectorAll<HTMLElement>(".mm-jump-picker-row")) {
          el.classList.remove("picked");
        }
        row.classList.add("picked");
        refreshStatus();
      },
      cache: rows,
      selfId: opts.selfId,
    });
  };

  let timer = 0;
  search.addEventListener("input", () => {
    if (timer) clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      keyword = normalizeQuery(search.value);
      renderList();
    }, 120);
  });

  renderFilters();
  renderList();
  refreshStatus();

  const confirmed = panelDialog({
    title: opts.title,
    body,
    okText: opts.okText ?? "就此跳转",
    cancelText: "取消",
  });
  search.focus();
  if (!(await confirmed)) return null;
  return picked;
}
