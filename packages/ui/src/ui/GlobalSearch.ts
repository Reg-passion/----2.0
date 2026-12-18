/**
 * 全局搜索弹层
 *
 * Ctrl/⌘+K 或顶栏「搜索」打开：一个输入框，同时搜导图节点与随身记卡片，
 * 分组列出、键盘 ↑↓ 选、Enter 或点击跳到那张卡。
 *
 * 只负责展示与键盘选择；真正的数据源与跳转交给调用方的回调。
 */

import type { SearchResult } from "../../../core/src/search/search.ts";
import { normalizeQuery } from "../../../core/src/notes/notes.ts";
import { createModalLayer, type ModalLayer } from "./modal.ts";

export interface GlobalSearchOptions {
  /** 每次打开时取一份最新结果（空串 → 空结果） */
  search: (query: string) => { items: SearchResult[]; nodeTotal: number; cardTotal: number };
  /** 选中一条：调用方负责关弹层并跳过去 */
  onPick: (result: SearchResult) => void;
}

const DEBOUNCE_MS = 120;
const MAX_PER_GROUP = 20;

export class GlobalSearch {
  #layer: ModalLayer | null = null;
  #timer: number | null = null;
  #items: SearchResult[] = [];
  /** 命中总数（真实值）：分组标题用它，别用「只截了前 20 条」的列表长度 */
  #nodeTotal = 0;
  #cardTotal = 0;
  #selected = 0;
  #rows: HTMLElement[] = [];
  #listEl: HTMLElement | null = null;
  #emptyEl: HTMLElement | null = null;
  #countEl: HTMLElement | null = null;

  constructor(private readonly opts: GlobalSearchOptions) {}

  get isOpen(): boolean {
    return this.#layer !== null;
  }

  open(): void {
    if (this.#layer) {
      this.#focusInput();
      return;
    }

    const panel = document.createElement("div");
    panel.className = "mm-modal mm-global-search";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "全局搜索");

    const head = document.createElement("div");
    head.className = "mm-search-head";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "mm-search-input";
    input.placeholder = "搜索节点和卡片…（↑↓ 选择 · Enter 打开 · Esc 关闭）";
    input.setAttribute("aria-label", "全局搜索");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    head.append(input);

    const meta = document.createElement("div");
    meta.className = "mm-search-meta";
    const count = document.createElement("span");
    count.className = "mm-search-count";
    const hint = document.createElement("span");
    hint.className = "mm-search-hint";
    hint.textContent = "↑↓ 选择 · Enter 打开 · Esc 关闭";
    meta.append(count, hint);

    const list = document.createElement("div");
    list.className = "mm-search-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "搜索结果");

    const empty = document.createElement("div");
    empty.className = "mm-search-empty";
    empty.textContent = "输入关键词，搜索所有学科的节点与卡片";
    empty.hidden = true;

    panel.append(head, meta, empty, list);

    this.#listEl = list;
    this.#emptyEl = empty;
    this.#countEl = count;

    const render = (q: string): void => {
      const out = this.opts.search(q);
      this.#items = out.items;
      this.#nodeTotal = out.nodeTotal;
      this.#cardTotal = out.cardTotal;
      this.#selected = 0;
      this.#renderList(q);
      const trimmed = q.trim();
      if (!trimmed) {
        count.textContent = "";
        empty.hidden = false;
        empty.textContent = "输入关键词，搜索所有学科的节点与卡片";
      } else if (out.items.length === 0) {
        count.textContent = "";
        empty.hidden = false;
        empty.textContent = `没有找到「${trimmed}」相关的节点或卡片`;
      } else {
        empty.hidden = true;
        count.textContent = `节点 ${out.nodeTotal} 条 · 卡片 ${out.cardTotal} 条`;
      }
      meta.dataset.hasCount = count.textContent ? "1" : "";
    };

    const schedule = (): void => {
      if (this.#timer !== null) clearTimeout(this.#timer);
      this.#timer = window.setTimeout(() => {
        this.#timer = null;
        render(input.value);
      }, DEBOUNCE_MS);
    };

    input.addEventListener("input", schedule);

    const layer = createModalLayer({
      panel,
      onDismiss: () => this.close(),
      onKey: (e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          this.#move(1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          this.#move(-1);
        } else if (e.key === "Enter") {
          if (e.isComposing || this.#items.length === 0) return;
          e.preventDefault();
          const hit = this.#items[this.#selected];
          if (hit) this.#pick(hit);
        }
      },
    });
    this.#layer = layer;
    layer.mask.addEventListener("mousedown", (e) => {
      if (e.target === layer.mask) this.close();
    });
    // 点结果行：交给 onPick；用事件委托，列表重建不用重绑
    list.addEventListener("click", (e) => {
      const target = e.target instanceof HTMLElement ? e.target.closest(".mm-search-row") : null;
      if (!(target instanceof HTMLElement)) return;
      const idx = Number(target.dataset.idx);
      const hit = this.#items[idx];
      if (hit) this.#pick(hit);
    });
    list.addEventListener("mousemove", (e) => {
      const target = e.target instanceof HTMLElement ? e.target.closest(".mm-search-row") : null;
      if (!(target instanceof HTMLElement)) return;
      const idx = Number(target.dataset.idx);
      if (Number.isFinite(idx) && idx !== this.#selected && idx >= 0 && idx < this.#items.length) {
        this.#selected = idx;
        this.#paintSelection();
      }
    });

    render("");
    this.#focusInput();
  }

  close(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#layer) {
      this.#layer.close();
      this.#layer = null;
    }
    this.#items = [];
    this.#nodeTotal = 0;
    this.#cardTotal = 0;
    this.#rows = [];
    this.#listEl = null;
    this.#emptyEl = null;
    this.#countEl = null;
  }

  #focusInput(): void {
    const input = this.#layer?.panel.querySelector<HTMLInputElement>(".mm-search-input");
    input?.focus();
    input?.select();
  }

  #pick(hit: SearchResult): void {
    this.close();
    this.opts.onPick(hit);
  }

  #move(delta: number): void {
    if (this.#items.length === 0) return;
    this.#selected = (this.#selected + delta + this.#items.length) % this.#items.length;
    this.#paintSelection();
    this.#rows[this.#selected]?.scrollIntoView({ block: "nearest" });
  }

  #paintSelection(): void {
    this.#rows.forEach((row, i) => {
      const on = i === this.#selected;
      row.classList.toggle("sel", on);
      row.setAttribute("aria-selected", String(on));
    });
  }

  #renderList(q: string): void {
    const list = this.#listEl;
    if (!list) return;
    list.innerHTML = "";
    this.#rows = [];
    // 归一化口径跟搜索本身一致（core/search 用 normalizeQuery）：
    // 两边各写各的就会出现「搜到了却不高亮」
    const query = normalizeQuery(q);
    if (!query || this.#items.length === 0) return;

    const nodes = this.#items.filter((x) => x.kind === "node");
    const cards = this.#items.filter((x) => x.kind === "card");

    const addGroup = (title: string, total: number, items: SearchResult[]): void => {
      if (items.length === 0) return;
      const group = document.createElement("div");
      group.className = "mm-search-group";
      const label = document.createElement("div");
      label.className = "mm-search-group-title";
      label.textContent =
        items.length < total ? `${title}（${total} 条，显示前 ${items.length} 条）` : `${title}（${total} 条）`;
      group.append(label);
      for (const hit of items) {
        const idx = this.#items.indexOf(hit);
        group.append(this.#buildRow(hit, idx, query));
      }
      list.append(group);
    };

    // 分组标题用「真实命中数」（#nodeTotal / #cardTotal），
    // 列表才是截断后的前 20 条 —— 用列表长度会写成「节点（20 条）」，
    // 跟上面的「节点 300 条」自相矛盾，用户以为只有 20 条
    addGroup("节点", this.#nodeTotal, nodes.slice(0, MAX_PER_GROUP));
    addGroup("卡片", this.#cardTotal, cards.slice(0, MAX_PER_GROUP));
    this.#paintSelection();
  }

  #buildRow(hit: SearchResult, idx: number, query: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-search-row";
    row.setAttribute("role", "option");
    row.dataset.idx = String(idx);
    row.setAttribute("aria-selected", "false");

    const tag = document.createElement("span");
    tag.className = "mm-search-tag" + (hit.kind === "card" ? " card" : "");
    const main = document.createElement("span");
    main.className = "mm-search-main";
    const sub = document.createElement("span");
    sub.className = "mm-search-sub";

    if (hit.kind === "node") {
      tag.textContent = hit.overview ? "总图" : hit.subMapId ? "子图" : "节点";
      appendHighlight(main, hit.text, query);
      sub.textContent = hit.path;
    } else {
      tag.textContent = hit.type === "cloze" ? "挖空" : "问答";
      const question = hit.question.trim();
      appendHighlight(main, question || hit.answer, query, 80);
      const extra =
        (hit.chapterName ? `【${hit.chapterName}】 ` : "") +
        (question ? hit.answer : "");
      if (extra.trim()) {
        const a = document.createElement("span");
        a.className = "mm-search-answer";
        appendHighlight(a, extra.length > 90 ? extra.slice(0, 90) + "…" : extra, query);
        sub.append(a);
      } else {
        sub.textContent = hit.chapterName ? `【${hit.chapterName}】` : "";
      }
    }

    row.append(tag, main, sub);
    this.#rows.push(row);
    return row;
  }
}

/** 把 text 中命中的 query 用 <mark> 包起来；全程 textContent，不拼 HTML */
function appendHighlight(parent: HTMLElement, text: string, query: string, maxLen?: number): void {
  const shown = maxLen && text.length > maxLen ? text.slice(0, maxLen) + "…" : text;
  if (!query) {
    parent.textContent = shown;
    return;
  }
  const hay = shown.toLowerCase();
  const needle = query.toLowerCase();
  let from = 0;
  while (from < shown.length) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    if (at > from) parent.append(document.createTextNode(shown.slice(from, at)));
    const mark = document.createElement("mark");
    mark.textContent = shown.slice(at, at + needle.length);
    parent.append(mark);
    from = at + needle.length;
  }
  if (from < shown.length) parent.append(document.createTextNode(shown.slice(from)));
}
