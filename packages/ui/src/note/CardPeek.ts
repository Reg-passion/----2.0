/**
 * 节点旁看卡浮层 —— 点导图节点上的卡片徽标，就地看关联的笔记卡
 *
 * 只读：改卡仍回「文字笔记」，避免同一张卡出现两个编辑器。
 * 桌面贴着徽标弹；手机上换底部弹层（和菜单/对话框同一个落点习惯）。
 */

import type { Card } from "../../../core/src/model/db.ts";
import { cardType } from "../../../core/src/notes/notes.ts";
import { countHoles, findHoles } from "../../../core/src/cloze/parse.ts";
import { countMarks, findMarks } from "../../../core/src/cloze/keywords.ts";
import type { NodeCardsAnchor } from "../canvas/CanvasView.ts";

const PHONE_MEDIA = "(max-width: 760px)";

export interface CardPeekOptions {
  nodeText: string;
  cards: Card[];
  anchor: NodeCardsAnchor;
  /** 复习模式：答案里的关键词先遮住 */
  review: boolean;
}

export class CardPeek {
  #root: HTMLElement | null = null;
  #scrim: HTMLElement | null = null;
  #onKey: ((e: KeyboardEvent) => void) | null = null;
  #onOutside: ((e: PointerEvent) => void) | null = null;
  #onResize: (() => void) | null = null;

  get isOpen(): boolean {
    return this.#root !== null;
  }

  open(opts: CardPeekOptions): void {
    this.close();
    if (opts.cards.length === 0) return;

    const phone = window.matchMedia(PHONE_MEDIA).matches;
    const root = document.createElement("div");
    root.className = "mm-card-peek" + (phone ? " sheet" : "");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "关联的笔记卡");

    // 只挂一张卡时列表没有选择意义，直接进卡面，少点一层
    let current = opts.cards.length === 1 ? 0 : -1;
    // 平时翻卡就是看内容，答案直接摊开；复习模式仍先藏答案，留给自己想
    const openAnswers = new Set<string>(opts.review ? [] : opts.cards.map((c) => c.id));
    const kwRevealed = new Set<string>();
    const holesRevealed = new Set<string>();
    let kwMasked = opts.review;

    const position = (): void => {
      if (phone) return;
      const gap = 10;
      const w = root.offsetWidth;
      const h = root.offsetHeight;
      let left = opts.anchor.right + gap;
      if (left + w > window.innerWidth - gap) left = opts.anchor.left - w - gap;
      left = Math.min(Math.max(gap, left), window.innerWidth - w - gap);
      let top = opts.anchor.top - 12;
      if (top + h > window.innerHeight - gap) top = window.innerHeight - h - gap;
      top = Math.max(gap, top);
      root.style.left = `${Math.round(left)}px`;
      root.style.top = `${Math.round(top)}px`;
    };

    const render = (): void => {
      const body = root.querySelector<HTMLElement>(".mm-card-peek-body");
      const keepScroll = body?.scrollTop ?? 0;
      root.replaceChildren(
        ...(current < 0 ? renderList() : renderCard(opts.cards[current]!)),
      );
      const nextBody = root.querySelector<HTMLElement>(".mm-card-peek-body");
      if (nextBody) nextBody.scrollTop = keepScroll;
      position();
    };

    const head = (title: string, withBack: boolean): HTMLElement => {
      const bar = document.createElement("div");
      bar.className = "mm-card-peek-head";

      if (withBack) {
        const back = document.createElement("button");
        back.type = "button";
        back.className = "mm-card-peek-icon";
        back.textContent = "‹";
        back.title = "返回卡片列表";
        back.setAttribute("aria-label", "返回卡片列表");
        back.addEventListener("click", () => {
          current = -1;
          render();
        });
        bar.append(back);
      }

      const label = document.createElement("span");
      label.className = "mm-card-peek-title";
      label.textContent = title;
      bar.append(label);

      const sub = document.createElement("span");
      sub.className = "mm-card-peek-sub";
      sub.textContent = opts.nodeText;
      bar.append(sub);

      const close = document.createElement("button");
      close.type = "button";
      close.className = "mm-card-peek-icon";
      close.textContent = "✕";
      close.title = "关闭";
      close.setAttribute("aria-label", "关闭");
      close.addEventListener("click", () => this.close());
      bar.append(close);
      return bar;
    };

    const renderList = (): HTMLElement[] => {
      const out: HTMLElement[] = [];
      out.push(head(`笔记卡 · ${opts.cards.length}`, false));

      const body = document.createElement("div");
      body.className = "mm-card-peek-body";

      opts.cards.forEach((card, index) => {
        const type = cardType(card);
        const row = document.createElement("button");
        row.type = "button";
        row.className = "mm-card-peek-row";

        const badge = document.createElement("span");
        badge.className = "mm-type-badge " + type;
        badge.textContent = type === "cloze" ? "挖空" : "问答";

        const main = document.createElement("span");
        main.className = "mm-card-peek-row-main";
        const question = document.createElement("span");
        question.className = "mm-card-peek-row-title";
        question.textContent =
          card.question.trim() || card.answer.trim().split("\n")[0] || "（空白卡）";
        const meta = document.createElement("span");
        meta.className = "mm-card-peek-row-meta";
        const n = type === "basic" ? countMarks(card.answer) : countHoles(card.answer);
        meta.textContent = type === "basic" ? `${n} 处关键词` : `${n} 处挖空`;
        if (card.star) meta.textContent += " · ★";
        main.append(question, meta);

        row.append(badge, main);
        row.addEventListener("click", () => {
          current = index;
          render();
        });
        body.append(row);
      });

      const foot = document.createElement("div");
      foot.className = "mm-card-peek-foot";
      foot.textContent = "图里只读；改卡请回「文字笔记」";
      out.push(body, foot);
      return out;
    };

    const appendMarks = (
      parent: HTMLElement,
      text: string,
      cardId: string,
      masked: boolean,
    ): void => {
      const marks = findMarks(text);
      if (marks.length === 0) {
        parent.append(document.createTextNode(text));
        return;
      }
      let cursor = 0;
      marks.forEach((m, i) => {
        if (m.start > cursor) parent.append(document.createTextNode(text.slice(cursor, m.start)));
        const key = `${cardId}:${i}`;
        const shown = !masked || kwRevealed.has(key);
        const span = document.createElement("span");
        span.className = "mm-kw" + (shown ? "" : " masked");
        span.textContent = shown
          ? m.text
          : "▢".repeat(Math.min(Math.max(m.text.length, 2), 8));
        if (masked) {
          span.classList.add("can-click");
          span.title = shown ? "点击遮住" : "点击揭示";
          span.addEventListener("click", () => {
            if (kwRevealed.has(key)) kwRevealed.delete(key);
            else kwRevealed.add(key);
            render();
          });
        } else {
          span.title = "关键词";
        }
        parent.append(span);
        cursor = m.end;
      });
      if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
    };

    const appendCloze = (parent: HTMLElement, text: string, cardId: string): void => {
      const holes = findHoles(text);
      if (holes.length === 0) {
        parent.append(document.createTextNode(text));
        return;
      }
      let cursor = 0;
      holes.forEach((hole, i) => {
        if (hole.start > cursor) parent.append(document.createTextNode(text.slice(cursor, hole.start)));
        const key = `${cardId}:${i}`;
        const revealed = holesRevealed.has(key);
        const span = document.createElement("span");
        span.className =
          "mm-cloze can-click" + (revealed ? " revealed" : "") + (!hole.answer ? " blank" : "");
        span.textContent = revealed
          ? hole.raw
          : "（" + "▢".repeat(Math.min(Math.max(hole.answer.length, 2), 8)) + "）";
        span.title = revealed ? "点击遮住" : "点击揭示";
        span.addEventListener("click", (e) => {
          e.stopPropagation();
          if (holesRevealed.has(key)) holesRevealed.delete(key);
          else holesRevealed.add(key);
          render();
        });
        parent.append(span);
        cursor = hole.end;
      });
      if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
    };

    const button = (label: string, onClick: () => void): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-btn mm-btn-sm";
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };

    const renderCard = (card: Card): HTMLElement[] => {
      const type = cardType(card);
      const index = opts.cards.indexOf(card);
      const out: HTMLElement[] = [];
      out.push(
        head(
          opts.cards.length > 1 ? `第 ${index + 1} / ${opts.cards.length} 张` : "笔记卡",
          opts.cards.length > 1,
        ),
      );

      const body = document.createElement("div");
      body.className = "mm-card-peek-body";

      const badge = document.createElement("span");
      badge.className = "mm-type-badge " + type;
      badge.textContent = type === "cloze" ? "挖空卡" : "问答卡";
      body.append(badge);

      if (type === "basic") {
        const question = document.createElement("div");
        question.className = "mm-card-peek-question";
        if (card.question.trim()) appendMarks(question, card.question, card.id, false);
        else {
          question.textContent = "（未填写问题）";
          question.classList.add("muted");
        }
        body.append(question);

        const open = openAnswers.has(card.id);
        const tools = document.createElement("div");
        tools.className = "mm-card-peek-tools";
        tools.append(
          button(open ? "收起答案" : "看答案", () => {
            if (openAnswers.has(card.id)) openAnswers.delete(card.id);
            else openAnswers.add(card.id);
            render();
          }),
        );
        const hasMarks = countMarks(card.answer) > 0;
        if (open && hasMarks) {
          tools.append(
            button(kwMasked ? "显示关键词" : "遮住关键词", () => {
              kwMasked = !kwMasked;
              kwRevealed.clear();
              render();
            }),
          );
        }
        body.append(tools);

        if (open) {
          const answer = document.createElement("div");
          answer.className = "mm-card-peek-answer";
          if (!card.answer.trim()) {
            answer.textContent = "（这张卡还没有写答案）";
            answer.classList.add("muted");
          } else {
            appendMarks(answer, card.answer, card.id, kwMasked);
          }
          body.append(answer);
        }
      } else {
        if (card.question.trim()) {
          const context = document.createElement("div");
          context.className = "mm-card-peek-context";
          context.textContent = card.question;
          body.append(context);
        }
        const text = document.createElement("div");
        text.className = "mm-card-peek-answer";
        appendCloze(text, card.answer, card.id);
        body.append(text);

        if (countHoles(card.answer) === 0) {
          const warn = document.createElement("div");
          warn.className = "mm-card-peek-warning";
          warn.textContent = "这张挖空卡还没有挖空。";
          body.append(warn);
        } else {
          const allOn = findHoles(card.answer).every((_, i) => holesRevealed.has(`${card.id}:${i}`));
          const tools = document.createElement("div");
          tools.className = "mm-card-peek-tools";
          tools.append(
            button(allOn ? "重新遮住" : "全部揭示", () => {
              if (allOn) holesRevealed.clear();
              else findHoles(card.answer).forEach((_, i) => holesRevealed.add(`${card.id}:${i}`));
              render();
            }),
          );
          body.append(tools);
        }
      }

      const foot = document.createElement("div");
      foot.className = "mm-card-peek-foot";
      foot.textContent = "图里只读；改卡请回「文字笔记」";
      out.push(body, foot);
      return out;
    };

    if (phone) {
      const scrim = document.createElement("div");
      scrim.className = "mm-card-peek-scrim";
      scrim.addEventListener("pointerdown", () => this.close());
      document.body.append(scrim);
      this.#scrim = scrim;
    }

    document.body.append(root);
    this.#root = root;
    render();

    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
    document.addEventListener("keydown", onKey, true);
    this.#onKey = onKey;

    // 徽标上的 pointerdown 会先把这里关掉，随后的 click 再开一次：行为上是「点一下开/关」
    const onOutside = (e: PointerEvent): void => {
      if (!(e.target instanceof Node) || root.contains(e.target)) return;
      this.close();
    };
    document.addEventListener("pointerdown", onOutside, true);
    this.#onOutside = onOutside;

    const onResize = (): void => position();
    window.addEventListener("resize", onResize);
    this.#onResize = onResize;
  }

  close(): void {
    if (this.#onKey) {
      document.removeEventListener("keydown", this.#onKey, true);
      this.#onKey = null;
    }
    if (this.#onOutside) {
      document.removeEventListener("pointerdown", this.#onOutside, true);
      this.#onOutside = null;
    }
    if (this.#onResize) {
      window.removeEventListener("resize", this.#onResize);
      this.#onResize = null;
    }
    this.#root?.remove();
    this.#root = null;
    this.#scrim?.remove();
    this.#scrim = null;
  }
}
