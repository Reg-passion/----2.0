import { type Node } from "../../../core/src/model/db.ts";
import { isFoldedIn } from "../../../core/src/graph/collapse.ts";
import { appendKeywordText } from "../note/cardMarkup.ts";

/** 导出 / 浮层定位用的锚点矩形（原定义在 CanvasView，搬到这里供节点 DOM 构建共用） */
export interface NodeCardsAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DetailGroupDeps {
  detailOpen: ReadonlySet<string>;
  onToggleDetailAt: (nodeId: string, index: number) => void;
}

export interface NodeDomDeps extends DetailGroupDeps {
  selectedId: string | null;
  collapsed: Record<string, boolean>;
  revealCounts: ReadonlyMap<string, number>;
  mask: ReadonlyMap<string, boolean> | null;
  layerOrigin: { x: number; y: number };
  callbacks: {
    onEditNode?: (id: string) => void;
    onToggleFold?: (id: string) => void;
    onOpenNodeCards?: (id: string, anchor: NodeCardsAnchor) => void;
    onOpenNodeSubmap?: (id: string, childId: string) => void;
    onCreateChildAt?: (parentId: string, x: number, y: number) => void;
  };
  finishEdit: () => void;
  selectNode: (id: string) => void;
}

export function detailKeyOf(id: string, index: number): string {
    return `${id}\u0000${index}`;
}

export function syncNodeText(el: HTMLElement, n: Node): boolean {
    const label = n.text || "空卡片";
    if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label);
    const span = el.querySelector(".mm-node-text");
    if (!span) return false;
    const text = n.text || "（空）";
    if (span.textContent === text) return false;
    span.textContent = text;
    return true;
}

/** 卡上的「答案 / 补充」区构造（整块从 CanvasView.#detailGroup 搬出） */
export function buildDetailGroup(n: Node, deps: DetailGroupDeps): HTMLElement | null {
    const sides = n.sides ?? [];
    const row = document.createElement("div");
    row.className = "mm-node-detail-row";
    const bodies: HTMLElement[] = [];

    for (let index = 0; index < sides.length; index++) {
      const text = sides[index];
      if (text == null || !text.trim()) continue;

      const label = sides.length > 1 ? `答案 ${index + 1}` : "答案";
      const open = deps.detailOpen.has(detailKeyOf(n.id, index));
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "mm-node-detail-toggle";
      toggle.textContent = `${open ? "▾" : "▸"} ${label}`;
      toggle.title = `${open ? "收起" : "展开"}${label} / 补充`;
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      toggle.addEventListener("click", (e) => {
        e.stopPropagation();
        deps.onToggleDetailAt(n.id, index);
      });
      row.append(toggle);

      if (open) {
        const side = document.createElement("span");
        side.className = "mm-node-side";
        appendKeywordText(side, text);
        bodies.push(side);
      }
    }

    if (row.childElementCount === 0) return null;
    const group = document.createElement("div");
    group.className = "mm-node-details";
    group.append(row);
    for (const body of bodies) group.append(body);
    return group;
}

/** 一张节点卡的 DOM 构建（整块从 CanvasView.#createNodeEl 搬出，事件走显式 deps） */
export function buildNodeEl(n: Node, level: number, kids: number, branch: number | undefined, deps: NodeDomDeps): HTMLElement {
    const el = document.createElement("div");
    el.className = "mm-node";
    el.dataset.id = n.id;
    if (branch !== undefined) el.dataset.branch = String(branch);

    // ★ 键盘可达：卡片本身能聚焦，Enter / F2 原地改字。
    //   没有这一步，键盘用户连「改一个字」「新建子卡」都做不了（鼠标能做的事键盘做不了）。
    //   角色用 group 而不是 button：卡里还嵌着折叠签 / 卡徽标 / 子图角签这些按钮，
    //   button 角色里再套可聚焦控件是无效结构，读屏软件会念错。
    el.tabIndex = 0;
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", n.text || "空卡片");
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "F2") return;
      // 卡片里的按钮 / 编辑框自己处理这两个键
      const target = e.target as HTMLElement;
      if (target.closest("button, textarea, input, select")) return;
      e.preventDefault();
      e.stopPropagation();
      deps.finishEdit();
      deps.selectNode(n.id);
      deps.callbacks.onEditNode?.(n.id);
    });

    const lvClass = `lv${Math.min(level, 9)}`;
    el.classList.add(lvClass);
    if (n.raw) el.classList.add("raw");
    if (n.wide) el.classList.add("wide");
    if (n.bold) el.classList.add("bold");
    if (deps.selectedId === n.id) el.classList.add("sel");
    // 遮字：复习模式下未揭示的卡片模糊
    const visible = deps.mask?.get(n.id) ?? true;
    if (!visible) el.classList.add("masked");

    el.style.left = `${n.x - deps.layerOrigin.x}px`;
    el.style.top = `${n.y - deps.layerOrigin.y}px`;

    const text = document.createElement("span");
    text.className = "mm-node-text";
    text.textContent = n.text || "（空）";
    el.append(text);

    // 答案 / 补充：默认折叠，抽背时先只看题干；可以有多块，按钮横排、各自展开
    const details = buildDetailGroup(n, deps);
    if (details) el.append(details);

    // 折叠按钮：任何有子节点的卡片都可以折叠
    if (kids > 0) {
      // 用 button 而不是 span：键盘能 Tab 过去、按回车折叠
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-fold-btn";
      const isCollapsed = isFoldedIn(n, deps.collapsed);
      // data-fold 给 CSS 用：展开态的「−」是纯装饰，只在悬停时露；折叠态的 N 是信息，常显。
      btn.dataset.fold = isCollapsed ? "on" : "off";
      if (isCollapsed) {
        const count = deps.revealCounts.get(n.id) ?? 0;
        btn.textContent = `+${count}`;
        btn.title = `展开（${count} 张）`;
        btn.setAttribute("aria-label", `展开，藏了 ${count} 张`);
        btn.setAttribute("aria-expanded", "false");
      } else {
        btn.textContent = "−";
        btn.title = "折叠";
        btn.setAttribute("aria-label", "折叠");
        btn.setAttribute("aria-expanded", "true");
      }
      btn.addEventListener("mousedown", (e) => {
        // 避免焦点从正在编辑的 textarea 移走；提交交给 click 里的 finishEdit
        e.stopPropagation();
        e.preventDefault();
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        deps.finishEdit();
        deps.callbacks.onToggleFold?.(n.id);
      });
      el.append(btn);
    }

    // 关联的笔记卡：右侧小签显示张数，点开就地看卡
    if (n.cards && n.cards.length > 0) {
      el.classList.add("has-cards");
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "mm-node-cards";
      badge.textContent = String(n.cards.length);
      badge.title = `关联 ${n.cards.length} 张笔记卡，点开查看`;
      badge.setAttribute("aria-label", badge.title);
      badge.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        deps.finishEdit();
        // 用整张卡当锚点：浮层翻到左侧时才能完全躲开卡片，而不是盖住它
        const r = el.getBoundingClientRect();
        deps.callbacks.onOpenNodeCards?.(n.id, {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        });
      });
      el.append(badge);
    }

    // 挂了子图：左上角长一截「子图」角签，点它直接进去（旧版 ▸ 角标的手感）
    const childId = n.child;
    if (childId) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.className = "mm-node-submap";
      tab.textContent = "子图";
      tab.title = "打开这节点的子图";
      tab.setAttribute("aria-label", tab.title);
      tab.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        e.preventDefault();
      });
      tab.addEventListener("click", (e) => {
        e.stopPropagation();
        deps.finishEdit();
        deps.callbacks.onOpenNodeSubmap?.(n.id, childId);
      });
      el.append(tab);
    }

    // 连线圆点：拖到空白长一张子卡，拖到别的卡上把它收编为子卡（按住 Ctrl 拖 = 关系线）
    // 用 button 而不是 span：键盘能 Tab 过去，按回车就在这张卡下面长一张子卡
    const linkHandle = document.createElement("button");
    linkHandle.type = "button";
    linkHandle.className = "mm-link-handle";
    linkHandle.title = "拖到空白长一张子卡；拖到别的卡上收编为子卡；按住 Ctrl 拖 = 关系线";
    linkHandle.setAttribute("aria-label", "新建子卡");
    linkHandle.addEventListener("click", (e) => {
      // 鼠标/触屏走的是拖拽那条路，这里只接键盘激活
      // （键盘点出来的 click 没有坐标：detail 为 0；鼠标点击 detail ≥ 1）
      if (e.detail !== 0) return;
      e.stopPropagation();
      deps.finishEdit();
      deps.callbacks.onCreateChildAt?.(n.id, n.x + 40, n.y + 15);
    });
    el.append(linkHandle);

    return el;
}
