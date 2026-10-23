/**
 * 笔记选择器 —— 关联已有笔记时用
 *
 * 一个浮层：搜索框 + 笔记列表 + 「新建」按钮。
 */

import type { Note } from "../../../core/src/model/db.ts";

export interface NotePickerOptions {
  notes: Note[];
  /** 选中一份笔记 */
  onPick: (noteId: string) => void;
  /** 新建一份笔记并关联 */
  onCreate: (title: string) => void;
  /** 取消 */
  onCancel: () => void;
  /** 默认标题（通常是节点名） */
  defaultTitle?: string;
}

export class NotePicker {
  #el: HTMLElement | null = null;

  open(opts: NotePickerOptions): void {
    this.close();

    const mask = document.createElement("div");
    mask.className = "mm-modal-mask";

    const panel = document.createElement("div");
    panel.className = "mm-modal";

    // 标题栏
    const head = document.createElement("div");
    head.className = "mm-modal-head";
    const h = document.createElement("div");
    h.textContent = "关联一份笔记";
    h.style.fontWeight = "600";
    const closeBtn = document.createElement("button");
    closeBtn.className = "mm-btn";
    closeBtn.textContent = "取消";
    closeBtn.addEventListener("click", () => {
      this.close();
      opts.onCancel();
    });
    head.append(h, closeBtn);

    // 新建区
    const createRow = document.createElement("div");
    createRow.className = "mm-modal-create";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "mm-input";
    input.placeholder = "新建笔记标题";
    input.value = opts.defaultTitle ?? "";
    const createBtn = document.createElement("button");
    createBtn.className = "mm-btn primary";
    createBtn.textContent = "新建并关联";
    const doCreate = (): void => {
      const title = input.value.trim();
      if (!title) return;
      this.close();
      opts.onCreate(title);
    };
    createBtn.addEventListener("click", doCreate);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doCreate();
    });
    createRow.append(input, createBtn);

    // 搜索
    const search = document.createElement("input");
    search.type = "text";
    search.className = "mm-input";
    search.placeholder = "搜索已有笔记…";
    search.style.margin = "0 0 8px";

    // 列表
    const list = document.createElement("div");
    list.className = "mm-modal-list";

    const renderList = (keyword: string): void => {
      list.innerHTML = "";
      const kw = keyword.trim().toLowerCase();
      const filtered = opts.notes.filter((n) => {
        if (!kw) return true;
        return (
          n.title.toLowerCase().includes(kw) ||
          n.cards.some((c) => c.question.toLowerCase().includes(kw) || c.answer.toLowerCase().includes(kw))
        );
      });

      if (filtered.length === 0) {
        const empty = document.createElement("div");
        empty.className = "mm-note-empty";
        empty.textContent = kw ? "没找到匹配的笔记" : "还没有笔记。上面输入标题新建一份。";
        list.append(empty);
        return;
      }

      for (const note of filtered) {
        const row = document.createElement("button");
        row.className = "mm-note-row";
        const t = document.createElement("div");
        t.className = "mm-note-row-title";
        t.textContent = note.title;
        const meta = document.createElement("div");
        meta.className = "mm-note-row-meta";
        meta.textContent = `${note.cards.length} 张`;
        row.append(t, meta);
        row.addEventListener("click", () => {
          this.close();
          opts.onPick(note.id);
        });
        list.append(row);
      }
    };

    search.addEventListener("input", () => renderList(search.value));

    panel.append(head, createRow, search, list);
    mask.append(panel);
    mask.addEventListener("mousedown", (e) => {
      if (e.target === mask) {
        this.close();
        opts.onCancel();
      }
    });

    document.body.append(mask);
    this.#el = mask;

    renderList("");
    setTimeout(() => input.focus(), 0);
  }

  close(): void {
    if (this.#el) {
      this.#el.remove();
      this.#el = null;
    }
  }
}


