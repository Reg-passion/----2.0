/**
 * 节点旁看卡浮层 —— 点导图节点上的卡片徽标，就地看关联的笔记卡
 *
 * 只读：改卡仍回「文字笔记」，避免同一张卡出现两个编辑器。
 * 桌面贴着徽标弹；手机上换底部弹层（和菜单/对话框同一个落点习惯）。
 */

import type { Card } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import { cardType } from "../../../core/src/notes/notes.ts";
import { studyCardType } from "../../../core/src/notes/repair.ts";
import { isLayeredAnswerText, parseLayeredAnswer } from "../../../core/src/notes/layeredAnswer.ts";
import { countHoles, findHoles } from "../../../core/src/cloze/parse.ts";
import { countHides, countMarks } from "../../../core/src/cloze/keywords.ts";
import type { NodeCardsAnchor } from "../canvas/CanvasView.ts";
import { phoneMedia } from "../ui/media.ts";
import { focusableIn } from "../ui/a11y.ts";
import { pushLayer, removeLayer } from "../ui/layerStack.ts";
import { appendClozeText, appendMarkText } from "./cardMarkup.ts";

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
  /** 统一浮层栈里的层号：Esc / 返回键靠它知道该关哪一层 */
  #layerId: number | null = null;
  /** 打开前拿着焦点的那颗元素：关掉时把焦点还给它 */
  #opener: HTMLElement | null = null;

  get isOpen(): boolean {
    return this.#root !== null;
  }

  open(opts: CardPeekOptions): void {
    this.close();
    if (opts.cards.length === 0) return;

    const phone = phoneMedia().matches;
    const root = document.createElement("div");
    root.className = "mm-card-peek" + (phone ? " sheet" : "");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "关联的笔记卡");
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.#opener = opener;

    // 只挂一张卡时列表没有选择意义，直接进卡面，少点一层
    let current = opts.cards.length === 1 ? 0 : -1;
    // 平时翻卡就是看内容，答案直接摊开；复习模式仍先藏答案，留给自己想
    const openAnswers = new Set<string>(opts.review ? [] : opts.cards.map((c) => c.id));
    const kwRevealed = new Set<string>();
    const holesRevealed = new Set<string>();
    // 关键词遮罩按卡记：翻到下一张卡不该继承上一张的开关
    const kwMaskedCards = new Set<string>(opts.review ? opts.cards.map((c) => c.id) : []);
    // 分层卡的展开细节：复习抽背先只露骨架，平时看卡直接给全展开
    const detailOpenCards = new Set<string>(opts.review ? [] : opts.cards.map((c) => c.id));

    const position = (): void => {
      if (phone) return;
      const gap = 10;
      const w = root.offsetWidth;
      const h = root.offsetHeight;
      let left = opts.anchor.right + gap;
      if (left + w > window.innerWidth - gap) left = opts.anchor.left - w - gap;
      left = Math.min(Math.max(gap, left), window.innerWidth - w - gap);
      // 浮层顶端比徽标顶高 12px；但不能越过窗口顶边，窗口太矮时贴底
      let top = opts.anchor.top - 12;
      if (top < gap) top = gap;
      if (top + h > window.innerHeight - gap) top = window.innerHeight - h - gap;
      top = Math.max(gap, top);
      root.style.left = `${Math.round(left)}px`;
      root.style.top = `${Math.round(top)}px`;
    };

    const render = (): void => {
      const body = root.querySelector<HTMLElement>(".mm-card-peek-body");
      const keepScroll = body?.scrollTop ?? 0;
      const active = document.activeElement;
      const focusKey =
        active instanceof HTMLElement && root.contains(active)
          ? (active.dataset.peekKey ?? "")
          : "";
      replaceChildren(root, 
        ...(current < 0 ? renderList() : renderCard(opts.cards[current]!)),
      );
      const nextBody = root.querySelector<HTMLElement>(".mm-card-peek-body");
      if (nextBody) nextBody.scrollTop = keepScroll;
      position();
      if (focusKey) {
        const el = root.querySelector<HTMLElement>(`[data-peek-key="${focusKey}"]`);
        el?.focus({ preventScroll: true });
      } else if (document.activeElement === document.body) {
        // 焦点掉回 body 时放回浮层，Tab 不会从背后开始
        const items = root.querySelectorAll<HTMLElement>("button:not([disabled])");
        items[0]?.focus({ preventScroll: true });
      }
    };

    const head = (title: string, withBack: boolean): HTMLElement => {
      const bar = document.createElement("div");
      bar.className = "mm-card-peek-head";

      if (withBack) {
        const back = document.createElement("button");
        back.type = "button";
        back.className = "mm-card-peek-icon";
        back.dataset.peekKey = "back";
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
      close.dataset.peekKey = "close";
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
        row.dataset.peekKey = `card:${card.id}`;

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
        const layered = type === "basic" && isLayeredAnswerText(card.answer)
          ? parseLayeredAnswer(card.answer)
          : null;
        if (layered) {
          meta.textContent = `${layered.points.length} 个得分点`;
        } else {
          const n = type === "basic" ? countMarks(card.answer) : countHoles(card.answer);
          meta.textContent = type === "basic" ? `${n} 处得分词` : `${n} 处挖空`;
        }
        if (card.star === 2) meta.textContent += " · ★★";
        else if (card.star) meta.textContent += " · ★";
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
      which: "q" | "a",
      parenOpen = false,
      keyTag: string = which,
    ): void => {
      appendMarkText(parent, text, {
        shown: (i) => !masked || kwRevealed.has(`${cardId}:${keyTag}:${i}`),
        interactive: masked,
        onToggle: (i) => {
          const key = `${cardId}:${keyTag}:${i}`;
          if (kwRevealed.has(key)) kwRevealed.delete(key);
          else kwRevealed.add(key);
          render();
        },
        hideShown: (i) => !masked || kwRevealed.has(`${cardId}:${keyTag}:h${i}`),
        onToggleHide: (i) => {
          const key = `${cardId}:${keyTag}:h${i}`;
          if (kwRevealed.has(key)) kwRevealed.delete(key);
          else kwRevealed.add(key);
          render();
        },
        plain: (p, t, offset = 0) => {
          // parenOpen = true 时普通（）按纯文本露出（不套 .mm-cloze 胶囊壳，看着就是普通说明）；
          // 自测遮词交给上面的 〖〗 hide 段处理
          if (parenOpen || which === "q") {
            if (t) p.append(document.createTextNode(t));
            return;
          }
          if (!masked) {
            appendClozeText(p, t, { revealed: () => true, interactive: false });
            return;
          }
          const localHoles = findHoles(t);
          appendClozeText(p, t, {
            revealed: (i) => {
              const h = localHoles[i];
              return holesRevealed.has(`${cardId}:${keyTag}@${offset + (h ? h.start : i)}`);
            },
            interactive: true,
            onToggle: (i) => {
              const h = localHoles[i];
              if (!h) return;
              const key = `${cardId}:${keyTag}@${offset + h.start}`;
              if (holesRevealed.has(key)) holesRevealed.delete(key);
              else holesRevealed.add(key);
              render();
            },
          });
        },
      });
    };

    /** 分层问答卡在浮层里按总纲 / 要点 / 展开 / 补充结构显示，不把存储前缀当正文摊开 */
    const renderLayeredInPeek = (
      parent: HTMLElement,
      card: Card,
      masked: boolean,
    ): void => {
      const layers = parseLayeredAnswer(card.answer);
      if (!layers) return;
      // parenOpen=true 时普通（）保持露出，〖〗 与 【】 仍跟着「遮住标记」走；keyTag 按块隔离防连坐
      const block = (el: HTMLElement, text: string, keyTag: string): void => {
        appendMarks(el, text, card.id, masked, "a", Boolean(card.parenOpen), keyTag);
      };
      if (layers.summary.trim()) {
        const box = document.createElement("div");
        box.className = "mm-layer-summary";
        const cap = document.createElement("span");
        cap.className = "mm-layer-cap";
        cap.textContent = "总纲";
        const body = document.createElement("span");
        block(body, layers.summary, "pkSum");
        box.append(cap, body);
        parent.append(box);
      }
      const list = document.createElement("div");
      list.className = "mm-layer-points";
      layers.points.forEach((p, i) => {
        const item = document.createElement("div");
        item.className = "mm-layer-point";
        const headEl = document.createElement("div");
        headEl.className = "mm-layer-point-head";
        const no = document.createElement("span");
        no.className = "mm-layer-point-no";
        no.textContent = String(i + 1);
        const main = document.createElement("div");
        main.className = "mm-layer-point-main";
        if (p.label.trim()) {
          const strong = document.createElement("strong");
          strong.className = "mm-layer-point-label";
          strong.textContent = p.label;
          main.append(strong);
        }
        const core = document.createElement("span");
        core.className = "mm-layer-point-core";
        block(core, p.core, `pkC${i}`);
        main.append(core);
        headEl.append(no, main);
        item.append(headEl);
        if (p.detail.trim() && detailOpenCards.has(card.id)) {
          const det = document.createElement("div");
          det.className = "mm-layer-point-detail";
          block(det, p.detail, `pkD${i}`);
          item.append(det);
        }
        list.append(item);
      });
      parent.append(list);
      if (layers.extra.trim() && detailOpenCards.has(card.id)) {
        const box = document.createElement("div");
        box.className = "mm-layer-extra";
        box.style.marginTop = "8px";
        const cap = document.createElement("span");
        cap.className = "mm-layer-cap";
        cap.textContent = "补充";
        const body = document.createElement("span");
        block(body, layers.extra, "pkExtra");
        box.append(cap, body);
        parent.append(box);
      }
    };

    const appendCloze = (parent: HTMLElement, text: string, cardId: string): void => {
      appendClozeText(parent, text, {
        revealed: (i) => holesRevealed.has(`${cardId}:${i}`),
        interactive: true,
        onToggle: (i) => {
          const key = `${cardId}:${i}`;
          if (holesRevealed.has(key)) holesRevealed.delete(key);
          else holesRevealed.add(key);
          render();
        },
      });
    };

    const button = (label: string, onClick: () => void, key = label): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-btn mm-btn-sm";
      b.dataset.peekKey = key;
      b.textContent = label;
      b.addEventListener("click", onClick);
      return b;
    };

    const renderCard = (card: Card): HTMLElement[] => {
      // 复习抽背时 0 挖空的挖空卡也按问答卡走（先问题后「看答案」），不直接摊开全文
      const type = opts.review ? studyCardType(card) : cardType(card);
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
        // 问题里的〖隐藏〗同样跟着「遮住标记」走：遮住时收成 ▢、点一下揭晓
        if (card.question.trim())
          appendMarks(question, card.question, card.id, kwMaskedCards.has(card.id), "q");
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
        const hasMarks =
          countMarks(card.answer) +
            countHides(card.question) +
            countHides(card.answer) +
            (card.parenOpen ? 0 : countHoles(card.answer)) >
          0;
        if (open && hasMarks) {
          tools.append(
            button(kwMaskedCards.has(card.id) ? "显示标记" : "遮住标记", () => {
              if (kwMaskedCards.has(card.id)) kwMaskedCards.delete(card.id);
              else kwMaskedCards.add(card.id);
              for (const key of [...kwRevealed]) {
                if (key.startsWith(`${card.id}:`)) kwRevealed.delete(key);
              }
              for (const key of [...holesRevealed]) {
                if (key.startsWith(`${card.id}:`)) holesRevealed.delete(key);
              }
              render();
            }, "kwToggle"),
          );
        }
        const layers =
          open && isLayeredAnswerText(card.answer) ? parseLayeredAnswer(card.answer) : null;
        if (layers) {
          const hasDetail =
            layers.extra.trim().length > 0 || layers.points.some((p) => p.detail.trim().length > 0);
          if (hasDetail) {
            const detailsOpen = detailOpenCards.has(card.id);
            tools.append(
              button(detailsOpen ? "收起细节" : "展开细节", () => {
                if (detailOpenCards.has(card.id)) detailOpenCards.delete(card.id);
                else detailOpenCards.add(card.id);
                render();
              }, "detailToggle"),
            );
          }
        }
        body.append(tools);

        if (open) {
          const answer = document.createElement("div");
          answer.className = "mm-card-peek-answer";
          if (layers) {
            answer.classList.add("mm-card-peek-layered");
            renderLayeredInPeek(answer, card, kwMaskedCards.has(card.id));
          } else if (!card.answer.trim()) {
            answer.textContent = "（这张卡还没有写答案）";
            answer.classList.add("muted");
          } else {
            appendMarks(answer, card.answer, card.id, kwMaskedCards.has(card.id), "a", Boolean(card.parenOpen));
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
          warn.textContent = "这张挖空卡还没有挖空；回卡库点「修复空挖空」或「分点辅助挖空」可一键修好。";
          body.append(warn);
        } else {
          const allOn = findHoles(card.answer).every((_, i) => holesRevealed.has(`${card.id}:${i}`));
          const tools = document.createElement("div");
          tools.className = "mm-card-peek-tools";
          tools.append(
            button(allOn ? "重新遮住" : "全部揭示", () => {
              if (allOn) {
                for (const key of [...holesRevealed]) {
                  if (key.startsWith(`${card.id}:`)) holesRevealed.delete(key);
                }
              }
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
    // 打开就把焦点收进浮层：键盘用户 Tab 的第一站是浮层里的按钮，不是背后的画布
    const focusFirst = (): void => {
      const items = root.querySelectorAll<HTMLElement>(
        "button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex='-1'])",
      );
      const target = items[0];
      target?.focus({ preventScroll: true });
    };
    focusFirst();
    // 卡片里点遮罩/翻动会整块重建内容，焦点会掉回 body：重建后放回原来的 data-peek-key，
    // 没有就回到浮层里的第一颗按钮

    const onKey = (e: KeyboardEvent): void => {
      // Esc 不在这里处理：统一浮层栈（layerStack.ts）收栈顶，
      // 它按「谁盖在谁上面」的顺序收，和安卓返回键是同一套
      // 打开时焦点被移进浮层后，别让 Tab 跑到背后的画布/导轨上
      if (e.key === "Tab") {
        const items = focusableIn(root);
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !root.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !root.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    this.#onKey = onKey;
    // 登记进统一浮层栈：Esc 和返回键都靠它决定先关哪一层
    this.#layerId = pushLayer(() => this.close());

    // 徽标上的 pointerdown 会先把这里关掉，随后的 click 再开一次：行为上是「点一下开/关」
    const scrimEl = this.#scrim;
    const onOutside = (e: PointerEvent): void => {
      if (
        !(e.target instanceof Node) ||
        root.contains(e.target) ||
        (scrimEl !== null && scrimEl.contains(e.target))
      ) {
        return;
      }
      this.close();
    };
    document.addEventListener("pointerdown", onOutside, true);
    this.#onOutside = onOutside;

    const onResize = (): void => position();
    window.addEventListener("resize", onResize);
    this.#onResize = onResize;
  }

  close(): void {
    if (this.#layerId !== null) {
      removeLayer(this.#layerId);
      this.#layerId = null;
    }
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
    // 借来的焦点还回去（见 open 里把这颗浮层当成临时模态收焦点）
    const opener = this.#opener;
    this.#opener = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }
}
