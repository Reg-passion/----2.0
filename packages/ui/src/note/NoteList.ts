/**
 * 笔记列表侧栏
 *
 * 展示整个学科的所有笔记，点击直接切换。
 * 解决了「笔记是独立大区」后的一个体验问题：
 *   用户想找某份笔记，但不知道它挂在哪个节点上。
 */

import type { Note } from "../../../core/src/model/db.ts";
import { confirmDialog } from "../ui/dialogs.ts";

export interface NoteListCallbacks {
  /** 选中某份笔记 */
  onSelect: (noteId: string) => void;
  /** 新建笔记 */
  onCreate: () => void;
  /** 删除笔记 */
  onDelete: (noteId: string) => void;
}

export class NoteList {
  readonly el: HTMLElement;
  #listEl: HTMLElement;
  #callbacks: NoteListCallbacks;
  #notes: Note[] = [];
  #activeId: string | null = null;
  #open = false;

  constructor(callbacks: NoteListCallbacks) {
    this.#callbacks = callbacks;

    this.el = document.createElement("div");
    this.el.className = "mm-note-nav";

    this.#listEl = document.createElement("div");
    this.el.append(this.#listEl);
  }

  toggle(): void {
    this.#open = !this.#open;
    this.el.classList.toggle("open", this.#open);
  }

  get isOpen(): boolean {
    return this.#open;
  }

  setOpen(open: boolean): void {
    this.#open = open;
    this.el.classList.toggle("open", open);
  }

  setNotes(notes: Note[], activeId: string | null): void {
    this.#notes = notes;
    this.#activeId = activeId;
    this.render();
  }

  render(): void {
    this.#listEl.innerHTML = "";

    if (this.#notes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-note-empty";
      empty.style.padding = "16px";
      empty.textContent = "这个学科还没有笔记。右键节点可以新建。";
      this.#listEl.append(empty);
      return;
    }

    for (const note of this.#notes) {
      const row = document.createElement("button");
      row.className = "mm-note-nav-item" + (note.id === this.#activeId ? " active" : "");

      const title = document.createElement("span");
      title.className = "mm-note-nav-title";
      title.textContent = note.title;

      const count = document.createElement("span");
      count.className = "mm-note-nav-count";
      count.textContent = `${note.cards.length} 张`;

      row.append(title, count);
      row.addEventListener("click", () => this.#callbacks.onSelect(note.id));

      row.addEventListener("contextmenu", async (e) => {
        e.preventDefault();
        const ok = await confirmDialog({
          title: "删除笔记",
          message: `删除笔记「${note.title}」？\n（关联它的节点不会被删除，只是解除关联）`,
          okText: "删除",
          danger: true,
        });
        if (ok) this.#callbacks.onDelete(note.id);
      });

      this.#listEl.append(row);
    }
  }
}

