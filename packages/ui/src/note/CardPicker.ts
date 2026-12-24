/**
 * 选卡弹层 —— 从本科室卡库里手选卡片挂到节点上
 *
 * 只做选择，不改数据：确定后调用方用 setNodeCards 落库。
 * 一张卡可以被多个节点共用，所以这里不排斥「已被别的节点挂过」。
 */

import type { Card } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import {
  cardAnswerSnippet,
  cardHaystack,
  cardQuestionPlain,
  cardType,
  normalizeQuery,
} from "../../../core/src/notes/notes.ts";
import { countHoles } from "../../../core/src/cloze/parse.ts";
import { countMarks } from "../../../core/src/cloze/keywords.ts";
import { panelDialog } from "../ui/dialogs.ts";

export interface CardPickerOptions {
  title: string;
  cards: Card[];
  /** 当前已经挂上的卡 id */
  selected: string[];
}

type Filter = "all" | "basic" | "cloze" | "star" | "double";

const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "all", label: "全部" },
  { key: "basic", label: "问答卡" },
  { key: "cloze", label: "挖空卡" },
  { key: "star", label: "星标" },
  { key: "double", label: "双星" },
];

/** 打开选卡弹层：确定返回选中的卡 id（按卡库顺序），取消返回 null */
export async function openCardPicker(opts: CardPickerOptions): Promise<string[] | null> {
  const selected = new Set(opts.selected);
  let filter: Filter = "all";
  let keyword = "";

  const body = document.createElement("div");
  body.className = "mm-card-picker";

  const search = document.createElement("input");
  search.type = "search";
  search.className = "mm-input mm-card-picker-search";
  search.placeholder = "搜问题或答案…";
  search.spellcheck = false;

  const filters = document.createElement("div");
  filters.className = "mm-card-picker-filters";

  const status = document.createElement("span");
  status.className = "mm-card-picker-status";

  const list = document.createElement("div");
  list.className = "mm-card-picker-list";

  body.append(search, filters, list, status);

  const refreshStatus = (): void => {
    status.textContent = selected.size > 0 ? `已选 ${selected.size} 张` : "还没选卡";
  };

  const matches = (card: Card): boolean => {
    const type = cardType(card);
    if (filter === "basic" && type !== "basic") return false;
    if (filter === "cloze" && type !== "cloze") return false;
    if (filter === "star" && !card.star) return false;
    if (filter === "double" && card.star !== 2) return false;
    if (!keyword) return true;
    return cardHaystack(card).includes(keyword);
  };

  /** 问题里直接有这个字（不是只在答案里提到） */
  const questionHit = (card: Card): boolean =>
    Boolean(keyword) && cardQuestionPlain(card).includes(keyword);

  const renderFilters = (): void => {
    // 按钮只建一次：重建会把刚点下去的那颗按钮换掉，焦点掉回 body，键盘用户要重新 Tab 一遍
    if (filters.childElementCount === 0) {
      for (const f of FILTERS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.filter = f.key;
        btn.textContent = f.label;
        btn.addEventListener("click", () => {
          filter = f.key;
          renderFilters();
          renderList();
        });
        filters.append(btn);
      }
    }
    for (const f of FILTERS) {
      const btn = filters.querySelector<HTMLButtonElement>(`[data-filter="${f.key}"]`);
      if (!btn) continue;
      btn.className = "mm-btn mm-btn-sm" + (filter === f.key ? " primary" : "");
      btn.setAttribute("aria-pressed", String(filter === f.key));
    }
  };

  const renderList = (): void => {
    replaceChildren(list);
    const shown = opts.cards.filter(matches);
    // 问题里命中的排前面；只有答案里提到的排后面，行下会注明答案命中片段
    if (keyword) shown.sort((a, b) => Number(questionHit(b)) - Number(questionHit(a)));
    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-card-picker-empty";
      empty.textContent = opts.cards.length === 0
        ? "本科室还没有卡片。先去「文字笔记」造两张，再回来关联。"
        : "没有符合条件的卡。";
      list.append(empty);
      return;
    }

    for (const card of shown) {
      const type = cardType(card);
      let row = rows.get(card.id);
      if (!row) {
        const label = document.createElement("label");
        label.className = "mm-card-picker-row";

        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = selected.has(card.id);
        box.dataset.cardId = card.id;
        box.addEventListener("change", () => {
          if (box.checked) selected.add(card.id);
          else selected.delete(card.id);
          refreshStatus();
        });

        const badge = document.createElement("span");
        badge.className = "mm-type-badge " + type;
        badge.textContent = type === "cloze" ? "挖空" : "问答";

        const main = document.createElement("span");
        main.className = "mm-card-picker-main";
        const text = document.createElement("span");
        text.className = "mm-card-picker-text";
        const first = card.question.trim() || card.answer.trim().split("\n")[0] || "（空白卡）";
        text.textContent = first;
        const snippet = document.createElement("span");
        snippet.className = "mm-card-picker-snippet";
        snippet.hidden = true;
        main.append(text, snippet);

        const meta = document.createElement("span");
        meta.className = "mm-card-picker-meta";
        const marks = type === "basic" ? countMarks(card.answer) : countHoles(card.answer);
        meta.textContent = type === "basic" ? `${marks} 处关键词` : `${marks} 处挖空`;
        if (card.star === 2) meta.textContent += " · ★★";
        else if (card.star) meta.textContent += " · ★";

        label.append(box, badge, main, meta);
        row = label;
        rows.set(card.id, label);
      } else {
        const box = row.querySelector<HTMLInputElement>("input");
        if (box) box.checked = selected.has(card.id);
      }
      // 标题没中、只在答案里提到时，把答案里命中的那一小段亮出来，免得看着像「不相关的卡混进来了」
      const snippet = row.querySelector<HTMLElement>(".mm-card-picker-snippet");
      if (snippet) {
        const hit = keyword && !questionHit(card) ? cardAnswerSnippet(card, keyword) : null;
        if (hit) {
          const before = document.createTextNode(`答案：${hit.before}`);
          const mark = document.createElement("span");
          mark.className = "mm-card-picker-hit";
          mark.textContent = hit.hit;
          const after = document.createTextNode(hit.after);
          replaceChildren(snippet, before, mark, after);
          snippet.hidden = false;
        } else if (!snippet.hidden) {
          snippet.hidden = true;
          replaceChildren(snippet);
        }
      }
      list.append(row);
    }
  };

  // 每张卡的行只建一次：筛选/搜索只在已有行之间挑，不反复重建 DOM
  const rows = new Map<string, HTMLElement>();
  let searchTimer = 0;
  search.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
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
    okText: "保存关联",
    cancelText: "取消",
    // 先让光标落在搜索框，长列表直接打字筛
    focus: "ok",
  });
  search.focus();
  const ok = await confirmed;
  if (!ok) return null;
  return opts.cards.filter((card) => selected.has(card.id)).map((card) => card.id);
}
