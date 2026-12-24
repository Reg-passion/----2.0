/**
 * 跨章挑知识点 —— 把各章的卡挑进学科级关联总图
 *
 * 只做选择，不改数据：确定后调用方用 addRefNode 落库（引用，不是复制）。
 * 已经在总图上的源卡仍然列出来，但勾不动 —— 一张源卡在总图上只该有一张卡，
 * 看不见它反而会让用户以为「刚才没加成功」。
 */

import type { NodeRef } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import { normalizeQuery } from "../../../core/src/notes/notes.ts";
import { panelDialog } from "../ui/dialogs.ts";
import {
  chaptersOf,
  filterPickables,
  refKey,
  renderChapterChips,
  renderPickerRows,
  sameRef,
  type PickableSource,
  type PickChapter,
} from "./pickerShared.ts";

export interface RefPickSource extends PickableSource {
  /** 已经在总图上（勾不动） */
  inMap: boolean;
}

export interface RefPickerOptions {
  title: string;
  sources: RefPickSource[];
  /** 时间轴上的段，挑完挂在哪一段下面 */
  segments: Array<{ id: string; text: string }>;
  parentId: string | null;
  /** 某一章已经有卡挂着的那一段：切章筛选时把「挂到」跟着挪过去 */
  segmentForChapter?: (chapterId: string) => string | null;
  /** 打开就勾上的源卡（从某张卡的右键菜单进来时） */
  preselect?: NodeRef[];
  okText?: string;
  /** 本学科 id：ref 归一（库里旧引用可能带本学科 subjectId，见 sameRef） */
  selfId?: string;
}

export interface RefPickResult {
  refs: NodeRef[];
  parentId: string | null;
}

const LOOSE = "";

/** 打开挑选器：确定返回选中的源卡与目标段，取消返回 null */
export async function openRefPicker(opts: RefPickerOptions): Promise<RefPickResult | null> {
  const picked = new Map<string, NodeRef>();
  for (const ref of opts.preselect ?? []) {
    const hit = opts.sources.find((s) => sameRef(s.ref, ref, opts.selfId) && !s.inMap);
    if (hit) picked.set(refKey(hit.ref, opts.selfId), hit.ref);
  }

  let chapterFilter = "all";
  let keyword = "";
  let parentId = opts.segments.some((s) => s.id === opts.parentId)
    ? opts.parentId
    : opts.segments[0]?.id ?? null;

  const body = document.createElement("div");
  body.className = "mm-card-picker mm-ref-picker";

  const target = document.createElement("label");
  target.className = "mm-ref-picker-target";
  const targetLabel = document.createElement("span");
  targetLabel.textContent = "挂到";
  const select = document.createElement("select");
  select.className = "mm-input mm-ref-picker-select";
  for (const seg of opts.segments) {
    const opt = document.createElement("option");
    opt.value = seg.id;
    opt.textContent = seg.text.trim() || "（未命名时期）";
    select.append(opt);
  }
  const loose = document.createElement("option");
  loose.value = LOOSE;
  loose.textContent = opts.segments.length > 0 ? "不挂（排在轴下面）" : "不挂（还没有时期）";
  select.append(loose);
  select.value = parentId ?? LOOSE;
  // 调用方点了某一段时期进来 = 目标已经定死；只有默认落在第一段时才跟着筛选走。
  // 用户自己挑过段之后同理，别把人家的选择改掉。
  let targetTouched = opts.parentId != null && opts.segments.some((s) => s.id === opts.parentId);
  select.addEventListener("change", () => {
    targetTouched = true;
    parentId = select.value === LOOSE ? null : select.value;
  });
  target.append(targetLabel, select);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "mm-input mm-card-picker-search";
  search.placeholder = "搜知识点…";
  search.spellcheck = false;

  const filters = document.createElement("div");
  filters.className = "mm-card-picker-filters";

  const list = document.createElement("div");
  list.className = "mm-card-picker-list mm-ref-picker-list";

  const status = document.createElement("span");
  status.className = "mm-card-picker-status";

  body.append(target, search, filters, list, status);

  const refreshStatus = (): void => {
    status.textContent =
      picked.size > 0 ? `已选 ${picked.size} 个知识点` : "勾几个知识点，确定后挂到选中的时期下";
  };

  const chapters = chaptersOf(opts.sources);
  const firstPick = opts.preselect?.[0];
  const firstHit = firstPick ? opts.sources.find((s) => sameRef(s.ref, firstPick, opts.selfId)) : undefined;
  if (firstHit) {
    chapterFilter = `${firstHit.subjectName ?? ""}\u0000${firstHit.ref.chapterId}`;
  }

  const renderFilters = (): void => {
    renderChapterChips(filters, chapters, chapterFilter, (c: PickChapter) => {
      chapterFilter = c.key;
      // 筛到某一章 = 正在给这一章找位置：默认段跟着走，否则第四章的卡会挂到第一章下面
      if (!targetTouched && c.chapterId) {
        const seg = opts.segmentForChapter?.(c.chapterId);
        if (seg && opts.segments.some((s) => s.id === seg)) {
          parentId = seg;
          select.value = seg;
        }
      }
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
          ? "这一科还没有知识点。先去章里画几张卡，再回来串时间线。"
          : "没有符合条件的知识点。";
      list.append(empty);
      return;
    }
    renderPickerRows(list, shown, {
      inputType: "checkbox",
      checked: (s) => s.inMap || picked.has(refKey(s.ref, opts.selfId)),
      disabled: (s) => s.inMap,
      extraMeta: (s) => (s.inMap ? ["已在图上"] : []),
      rowClass: (s) =>
        "mm-ref-picker-row" + (s.inMap ? " in-map" : "") +
        (!s.inMap && picked.has(refKey(s.ref, opts.selfId)) ? " picked" : ""),
      onToggle: (s, checked, row) => {
        const key = refKey(s.ref, opts.selfId);
        if (checked) picked.set(key, s.ref);
        else picked.delete(key);
        row.classList.toggle("picked", checked && !s.inMap);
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
    okText: opts.okText ?? "加入总图",
    cancelText: "取消",
  });
  search.focus();
  if (!(await confirmed)) return null;
  return { refs: [...picked.values()], parentId };
}
