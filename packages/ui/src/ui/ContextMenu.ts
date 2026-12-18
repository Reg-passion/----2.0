/**
 * 右键菜单 —— 节点上下文操作
 *
 * 原版的菜单是一堆 HTML 按钮 + 一堆 display 开关，逻辑散在各处。
 * 这里改成声明式：传一个菜单项数组，自动渲染和定位。
 */

import { pushLayer, removeLayer } from "./layerStack.ts";

export interface MenuItem {
  label: string;
  /** 危险操作（红色） */
  danger?: boolean;
  /** 分隔线（放在这一项前面） */
  divider?: boolean;
  onClick: () => void;
}

export interface MenuOpenOptions {
  /** 以某个元素为锚，把菜单摆在它正上方（手机底部操作条用） */
  above?: HTMLElement;
  /** 手机：整宽从底部升起的弹层，跟着拇指而不是跟着锚点 */
  sheet?: boolean;
}

export class ContextMenu {
  #el: HTMLElement | null = null;
  #scrim: HTMLElement | null = null;
  #opener: HTMLElement | null = null;
  /** 统一浮层栈里的层号：Esc / 返回键靠它知道该关哪一层 */
  #layerId: number | null = null;

  /** 在某个屏幕坐标处打开菜单 */
  open(x: number, y: number, items: MenuItem[], opts: MenuOpenOptions = {}): void {
    this.close();
    if (items.length === 0) return;

    this.#opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const el = document.createElement("div");
    el.className = opts.sheet ? "mm-context-menu mm-menu-sheet" : "mm-context-menu";
    el.setAttribute("role", "menu");
    el.setAttribute("aria-orientation", "vertical");

    for (const item of items) {
      if (item.divider) {
        const hr = document.createElement("div");
        hr.className = "mm-menu-divider";
        el.append(hr);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-menu-item" + (item.danger ? " danger" : "");
      btn.setAttribute("role", "menuitem");
      btn.textContent = item.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        // 关菜单时先不还焦点：动作本身可能开对话框，那边会自己接管焦点
        const opener = this.#opener;
        this.close(true);
        item.onClick();
        // 动作没有接管焦点（焦点掉回 body）时，把焦点还给触发元素 ——
        // 不还的话，键盘用户点完菜单就「丢」了当前位置
        const active = document.activeElement;
        if (opener?.isConnected && (!active || active === document.body)) {
          opener.focus({ preventScroll: true });
        }
      });
      el.append(btn);
    }

    if (opts.sheet) {
      // 弹层的位置全交给 CSS（贴底、整宽、带安全区），这里只补一层点哪都关的遮罩
      const scrim = document.createElement("div");
      scrim.className = "mm-menu-scrim";
      scrim.setAttribute("aria-hidden", "true");
      scrim.addEventListener("pointerdown", () => this.close());
      document.body.append(scrim, el);
      this.#scrim = scrim;
    } else {
      document.body.append(el);

      // 定位：不超出视口
      const rect = el.getBoundingClientRect();
      let left = Math.min(x, window.innerWidth - rect.width - 8);
      let top = Math.min(y, window.innerHeight - rect.height - 8);
      if (opts.above) {
        const anchor = opts.above.getBoundingClientRect();
        left = anchor.left;
        top = anchor.top - rect.height - 8;
      }
      el.style.left = `${Math.min(Math.max(8, left), window.innerWidth - rect.width - 8)}px`;
      el.style.top = `${Math.max(8, top)}px`;
    }

    this.#el = el;
    // 登记进统一浮层栈：菜单盖在别的浮层上面时，Esc 和返回键都先关它
    this.#layerId = pushLayer(() => this.close());

    const itemEls = el.querySelectorAll<HTMLElement>(".mm-menu-item");
    const firstItem = itemEls[0];
    if (firstItem) firstItem.focus({ preventScroll: true });
    el.addEventListener("keydown", (e) => {
      const list = Array.from(el.querySelectorAll<HTMLElement>(".mm-menu-item"));
      if (list.length === 0) return;
      const idx = list.indexOf(document.activeElement as HTMLElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(idx + 1 + list.length) % list.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(idx - 1 + list.length) % list.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        list[list.length - 1]?.focus();
      } else if (e.key === "Tab") {
        e.preventDefault();
        list[(idx + (e.shiftKey ? -1 : 1) + list.length) % list.length]?.focus();
      }
    });

    // 点别处关闭
    setTimeout(() => {
      // 这一帧里已经被关掉或换成别的菜单了：别再往窗口上挂一套没人收的监听
      if (this.#el !== el) return;
      // 别用 once：按在菜单自己的分隔线/空白上时 #onOutside 只「不关」而不注销，
      // 挂了 once 就等于这一次按完之后再点外面也关不掉了。
      window.addEventListener("mousedown", this.#onOutside);
      // 触屏上长按弹出的菜单没有 mousedown 路径，补一条 touchstart
      window.addEventListener("touchstart", this.#onOutside, { passive: true });
    }, 0);
  }

  /** 菜单是否正开着 —— 返回键要按「谁盖在最上面」决定退哪一格 */
  get isOpen(): boolean {
    return this.#el !== null;
  }

  close(keepFocus = false): void {
    if (this.#layerId !== null) {
      removeLayer(this.#layerId);
      this.#layerId = null;
    }
    if (this.#el) {
      this.#el.remove();
      this.#el = null;
    }
    if (this.#scrim) {
      this.#scrim.remove();
      this.#scrim = null;
    }
    window.removeEventListener("mousedown", this.#onOutside);
    window.removeEventListener("touchstart", this.#onOutside);
    if (!keepFocus && this.#opener?.isConnected) this.#opener.focus({ preventScroll: true });
    this.#opener = null;
  }

  #onOutside = (e: Event): void => {
    // 点在菜单自己身上不能关：mousedown 就关掉会让 click 永远落不到菜单项
    if (this.#el && e.target instanceof Node && this.#el.contains(e.target)) return;
    this.close();
  };

}
