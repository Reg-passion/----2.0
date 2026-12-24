/**
 * JumpPicker / RefPicker 共用的挑选器零件
 *
 * 两个挑选器形状一样（搜索 + 按章筛 + 分组列表），只有「单选/多选、行里多写什么」不同。
 * 抽在这里，避免两份实现各自漂移。
 */

import type { NodeRef } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import { normalizeQuery } from "../../../core/src/notes/notes.ts";
// 引用怎么比、键怎么拼：只有 core 里那一份实现（那边还带「本学科 id」的归一）
import { refKey, sameRef } from "../../../core/src/graph/overview.ts";

export { refKey, sameRef };

export interface PickableSource {
  ref: NodeRef;
  text: string;
  chapterName: string;
  /** 源卡在别的学科的时候才写（分组头与筛选按钮上加学科名） */
  subjectName?: string;
  /** 「章主图」或子图名 */
  fileName: string;
  /** 章序号，用来给来源角签配色 */
  tone: number;
  hasSide: boolean;
}

export interface PickChapter {
  key: string;
  chapterId?: string;
  name: string;
}

/** 一章一组：别的学科的章跟本学科的章分开筛（学科名 + 章 id 一起认） */
export function chapterKeyOf(s: PickableSource): string {
  return `${s.subjectName ?? ""}\u0000${s.ref.chapterId}`;
}

/** 章名：别的学科的带上学科名，用户才知道这张卡从哪儿来 */
export function chapterTitle(s: PickableSource): string {
  return s.subjectName ? `${s.subjectName} · ${s.chapterName}` : s.chapterName;
}

export function chaptersOf(sources: PickableSource[]): PickChapter[] {
  const chapters: PickChapter[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    const key = chapterKeyOf(s);
    if (seen.has(key)) continue;
    seen.add(key);
    chapters.push({ key, chapterId: s.ref.chapterId, name: chapterTitle(s) });
  }
  return chapters;
}

export function filterPickables<T extends PickableSource>(
  sources: T[],
  chapterFilter: string,
  keyword: string,
): T[] {
  return sources.filter(
    (s) =>
      (chapterFilter === "all" || chapterKeyOf(s) === chapterFilter) &&
      (!keyword || normalizeQuery(s.text).includes(keyword)),
  );
}

/** 画筛选芯片；onSelect 在用户点某一章时调用，由调用方更新状态后重画自己 */
export function renderChapterChips(
  filters: HTMLElement,
  chapters: PickChapter[],
  current: string,
  onSelect: (c: PickChapter) => void,
): void {
  replaceChildren(filters);
  const all: PickChapter[] = [{ key: "all", name: "全部章" }, ...chapters];
  for (const c of all) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mm-btn mm-btn-sm" + (current === c.key ? " primary" : "");
    btn.textContent = c.name;
    btn.title = c.name;
    btn.addEventListener("click", () => onSelect(c));
    filters.append(btn);
  }
}

export interface PickerRowOptions<T extends PickableSource> {
  inputType: "radio" | "checkbox";
  /** radio 的 name */
  groupName?: string;
  checked: (s: T) => boolean;
  disabled?: (s: T) => boolean;
  rowClass?: (s: T) => string;
  /** 行尾补的说明（如「已在图上」） */
  extraMeta?: (s: T) => string[];
  onToggle: (s: T, checked: boolean, row: HTMLElement, input: HTMLInputElement) => void;
  /** 行缓存：筛选/搜索时复用已有行，不逐次重建 */
  cache?: Map<string, HTMLElement>;
  /** 本学科 id：ref 的归一（不带 subjectId = 本学科），见 sameRef */
  selfId?: string;
}

/**
 * 分组头元素：按列表容器存一份
 *
 * 分组头没有稳定身份（筛一下，组就换一批），只能按「第几组」认：
 * 第 i 组复用上次第 i 组那个头，标题 / 色调变了就改内容。
 * 不这么记的话，筛选一次就得把整批分组头重建一遍。
 */
const pickerGroupHeads = new WeakMap<HTMLElement, Map<string, HTMLElement>>();

function groupHead(list: HTMLElement, index: number, title: string, tone: string): HTMLElement {
  let heads = pickerGroupHeads.get(list);
  if (!heads) {
    heads = new Map<string, HTMLElement>();
    pickerGroupHeads.set(list, heads);
  }
  const key = `g${index}`;
  let head = heads.get(key);
  if (!head) {
    head = document.createElement("div");
    head.className = "mm-ref-picker-group";
    heads.set(key, head);
  }
  if (head.textContent !== title) head.textContent = title;
  if (head.dataset.tone !== tone) head.dataset.tone = tone;
  return head;
}

export function renderPickerRows<T extends PickableSource>(
  list: HTMLElement,
  shown: T[],
  opts: PickerRowOptions<T>,
): void {
  // 先列这一趟要摆的东西（分组头 + 行），再跟现有 DOM 对账：
  // 只挪 / 只删真正变了的那几个，其余的行原地不动。
  // ★ 以前每次筛选都 replaceChildren() 整棵重建：行元素虽然有缓存（省了创建），
  //   但每次输入都要把几百行拆了重装 —— 白拆白装，勾选态和滚动位置都跟着闪。
  const wanted: HTMLElement[] = [];
  const placed = new Set<HTMLElement>();
  let group = "";
  let groupIndex = 0;
  for (const s of shown) {
    const title = chapterTitle(s);
    if (title !== group) {
      group = title;
      wanted.push(groupHead(list, groupIndex, group, String(((s.tone % 6) + 6) % 6)));
      groupIndex++;
    }

    const cacheKey = refKey(s.ref, opts.selfId);
    let row = opts.cache?.get(cacheKey);
    let box: HTMLInputElement;
    if (!row) {
      row = document.createElement("label");
      row.className = "mm-card-picker-row";

      box = document.createElement("input");
      box.type = opts.inputType;
      if (opts.groupName) box.name = opts.groupName;
      box.addEventListener("change", () => opts.onToggle(s, box.checked, row!, box));

      const text = document.createElement("span");
      text.className = "mm-card-picker-text";
      text.textContent = s.text.trim() || "（空白卡）";

      const meta = document.createElement("span");
      meta.className = "mm-card-picker-meta";
      const bits: string[] = [];
      if (s.fileName !== "章主图") bits.push(s.fileName);
      if (s.hasSide) bits.push("带答案");
      if (opts.extraMeta) bits.push(...opts.extraMeta(s));
      meta.textContent = bits.join(" · ");

      row.append(box, text, meta);
      opts.cache?.set(cacheKey, row);
    } else {
      box = row.querySelector<HTMLInputElement>("input")!;
    }
    const cls = "mm-card-picker-row" + (opts.rowClass ? ` ${opts.rowClass(s)}` : "");
    if (row.className !== cls) row.className = cls;
    const checked = opts.checked(s);
    if (box.checked !== checked) box.checked = checked;
    const disabled = opts.disabled ? Boolean(opts.disabled(s)) : false;
    if (box.disabled !== disabled) box.disabled = disabled;
    // 同一个键只摆一次（键撞了就把后一个让给前一个，别让同一个元素在 DOM 里出现两回）
    if (!placed.has(row)) {
      placed.add(row);
      wanted.push(row);
    }
  }

  // 对账：按 wanted 的顺序走一遍现有 DOM —— 对得上的原地留着，位置不对的挪过去，
  // 多出来的（筛掉的旧行、旧的分组头）摘掉。
  let cursor = list.firstChild;
  for (const el of wanted) {
    if (el === cursor) {
      cursor = cursor.nextSibling;
    } else {
      list.insertBefore(el, cursor);
    }
  }
  while (cursor) {
    const next = cursor.nextSibling;
    list.removeChild(cursor);
    cursor = next;
  }
}
