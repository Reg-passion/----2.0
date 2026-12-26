/**
 * 每卡助记小导图 UI：
 *   1. 思维导图空间（背诵时右上角「🧠 助记」进入的全屏覆盖层：拖动、捏合/滚轮缩放、点节点折叠、遮助记单揭）
 *   2. 卡库卡片编辑里的画板弹窗（复用主画布 CanvasView：双击改字 / 双击空白长枝 / 拖圆点长枝 / 拖卡摆位 / 自动排布）
 *
 * 两个都走统一 createModalLayer / panelDialog：自动继承 Esc / 安卓返回键栈、焦点归还、遮罩与 inert。
 */
import type { MapDoc } from "../../../core/src/model/db.ts";
import {
  childIdsOf,
  cloneCardMap,
  createEmptyCardMap,
  layoutCardMap,
  parentIdOf,
  removeCardMapSubtree,
} from "../../../core/src/notes/cardMapTree.ts";
import {
  parseSkeletonAnswer,
  stripSkeletonHides,
  type ParsedSkeleton,
} from "../../../core/src/notes/skeletonAnswer.ts";
import { findMarks } from "../../../core/src/cloze/keywords.ts";
import {
  CanvasView,
  type InlineEditCommit,
  type InlineEditNext,
} from "../canvas/CanvasView.ts";
import { createModalLayer, type ModalLayer } from "../ui/modal.ts";
import { confirmDialog, panelDialog } from "../ui/dialogs.ts";

function shortRootTitle(question: string): string {
  const clean = question.replace(/[【】〖〗（）]/g, "").trim();
  return clean.length > 26 ? `${clean.slice(0, 25)}…` : clean || "本题骨架";
}

/** 没有现成 cardMaps 时按①骨架实时兜底出一份预览小导图（只读展示，不落库） */
export function derivePreviewCardMap(
  question: string,
  answer: string,
  parsed?: ParsedSkeleton | null,
): MapDoc {
  const rootText = shortRootTitle(question);
  const skel = parsed !== undefined ? parsed : parseSkeletonAnswer(answer);
  if (!skel) return createEmptyCardMap(rootText);
  const map = createEmptyCardMap(rootText);
  // 直接按序遍历建节点，不走 addCardMapChild（后者每加一个节点都全表扫一遍找空号）
  let seq = 0;
  skel.points.forEach((pt) => {
    // 助记钩子只取「背的时候看得见的骨架」：〖隐藏〗里的扩展句不带上
    const visible = stripSkeletonHides(pt.text);
    const cleanText = visible.replace(/【|】/g, "");
    const hookText = cleanText.length > 16 ? `${cleanText.slice(0, 15)}…` : cleanText;
    const hookId = `m${++seq}`;
    map.nodes.push({ id: hookId, text: hookText.trim() || "新小枝", x: 0, y: 0 });
    map.links.push({ from: "root", to: hookId });
    const marks = findMarks(visible).map((m) => m.text);
    for (const m of marks) {
      const leafId = `m${++seq}`;
      map.nodes.push({ id: leafId, text: m.trim() || "新小枝", x: 0, y: 0 });
      map.links.push({ from: hookId, to: leafId });
    }
  });
  return map;
}

// ═══════════════════════ 1. 思维导图空间（全屏背诵覆盖层） ═══════════════════════

export function openCardMapSpace(opts: {
  question: string;
  preamble?: string[];
  map: MapDoc;
  isFallback?: boolean;
  onClosed?: () => void;
}): { close(): void; layer: ModalLayer } {
  const panel = document.createElement("div");
  panel.className = "mm-card-map-space";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", "思维导图空间");

  // 顶栏：返回背诵 + 题干（没有任何改图/改卡入口）
  const bar = document.createElement("div");
  bar.className = "mm-cms-bar";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "mm-btn mm-cms-back";
  backBtn.dataset.role = "cms-back";
  backBtn.textContent = "‹ 返回背诵";
  const title = document.createElement("div");
  title.className = "mm-cms-title";
  title.textContent = "助记小导图";
  title.title = opts.question;
  bar.append(backBtn, title);

  // 被从背诵背面收起的题干与「一句话」总纲放在助记空间里：翻开助记就能看到完整题干与总起定义
  const briefLines = (opts.preamble ?? []).map((l) => stripSkeletonHides(l).trim()).filter(Boolean);
  let brief: HTMLDivElement | null = null;
  if (opts.question.trim() || briefLines.length > 0) {
    brief = document.createElement("div");
    brief.className = "mm-cms-brief";
    brief.dataset.role = "cms-brief";
    if (opts.question.trim()) {
      const q = document.createElement("div");
      q.className = "mm-cms-brief-q";
      q.textContent = "题干：" + opts.question.trim();
      brief.append(q);
    }
    if (briefLines.length > 0) {
      const label = document.createElement("div");
      label.className = "mm-cms-brief-label";
      label.textContent = "一句话总纲（理解记忆用，答题写下面骨架要点）";
      brief.append(label);
      for (const line of briefLines) {
        const div = document.createElement("div");
        div.className = "mm-cms-brief-line";
        div.textContent = line;
        brief.append(div);
      }
    }
  }

  // 视口与世界容器
  const vp = document.createElement("div");
  vp.className = "mm-cms-viewport";
  vp.dataset.role = "cms-viewport";
  const world = document.createElement("div");
  world.className = "mm-cms-world";
  vp.append(world);

  // 底栏：遮住助记 + 适应屏幕 + 手势提示
  const foot = document.createElement("div");
  foot.className = "mm-cms-foot";
  const maskBtn = document.createElement("button");
  maskBtn.type = "button";
  maskBtn.className = "mm-btn mm-cms-mask-btn";
  maskBtn.dataset.role = "cms-mask";
  const fitBtn = document.createElement("button");
  fitBtn.type = "button";
  fitBtn.className = "mm-btn mm-cms-fit-btn";
  fitBtn.dataset.role = "cms-fit";
  fitBtn.textContent = "适应屏幕";
  const hint = document.createElement("span");
  hint.className = "mm-cms-hint";
  hint.textContent = opts.isFallback
    ? "按骨架自动预览 · 点分支折叠 · 在卡库可自定义小导图"
    : "拖动平移 · 双指/滚轮缩放 · 点分支折叠";
  foot.append(maskBtn, fitBtn, hint);

  if (brief) panel.append(bar, brief, vp, foot);
  else panel.append(bar, vp, foot);

  const state = {
    collapsed: new Set<string>(),
    revealed: new Set<string>(),
    masked: false,
    tx: 0,
    ty: 0,
    zoom: 1,
    layout: layoutCardMap(opts.map),
  };

  let closed = false;
  const layer = createModalLayer({
    panel,
    onDismiss: () => close(),
    onKey: (e) => {
      if (e.key === " ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleMask();
      }
    },
  });
  layer.mask.classList.add("mm-cms-mask");

  function applyTransform(): void {
    world.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.zoom})`;
  }

  function fitToScreen(): void {
    const vw = vp.clientWidth || window.innerWidth || 360;
    const vh = vp.clientHeight || window.innerHeight || 560;
    const lw = Math.max(120, state.layout.width);
    const lh = Math.max(80, state.layout.height);
    const z = Math.min((vw - 36) / lw, (vh - 36) / lh, 1.45);
    const zoom = Math.max(0.28, z);
    state.zoom = zoom;
    state.tx = (vw - lw * zoom) / 2;
    state.ty = (vh - lh * zoom) / 2;
    applyTransform();
  }

  let nodeViews: { el: HTMLElement; label: HTMLElement; depth: number; id: string }[] = [];

  /** 只切「遮/揭」外观，不重排不重建 DOM（几何与遮罩无关） */
  function syncMaskView(): void {
    for (const v of nodeViews) {
      const masked = Boolean(state.masked && v.depth >= 1 && !state.revealed.has(v.id));
      v.el.classList.toggle("masked", masked);
      const b = state.layout.boxes.find((box) => box.id === v.id);
      if (b) {
        b.masked = masked;
        v.label.textContent = masked ? "▢▢▢" : b.text;
      }
    }
    maskBtn.classList.toggle("on", state.masked);
    maskBtn.textContent = state.masked ? "🙈 放出助记" : "🙈 遮住助记";
  }

  function renderWorld(): void {
    state.layout = layoutCardMap(opts.map, {
      collapsedIds: state.collapsed,
      maskedMnemonic: state.masked,
      revealedIds: state.revealed,
    });
    const l = state.layout;
    nodeViews = [];
    while (world.firstChild) world.removeChild(world.firstChild);
    world.style.width = `${l.width}px`;
    world.style.height = `${l.height}px`;

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "mm-cms-svg");
    svg.setAttribute("width", String(l.width));
    svg.setAttribute("height", String(l.height));
    for (const e of l.edges) {
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", e.path);
      path.setAttribute("class", "mm-cms-edge");
      svg.append(path);
    }
    world.append(svg);

    for (const b of l.boxes) {
      const el = document.createElement("div");
      el.className =
        `mm-cms-node ${b.kind}` +
        (b.masked ? " masked" : "") +
        (b.collapsed ? " collapsed" : "");
      el.style.left = `${b.x}px`;
      el.style.top = `${b.y}px`;
      el.style.width = `${b.w}px`;
      el.style.height = `${b.h}px`;
      el.dataset.cmNode = b.id;
      el.dataset.cmKind = b.kind;
      const label = document.createElement("span");
      label.className = "mm-cms-node-text";
      label.textContent = b.masked ? "▢▢▢" : b.text;
      el.append(label);
      nodeViews.push({ el, label, depth: b.depth, id: b.id });
      if (b.hasChildren && b.kind !== "root") {
        const badge = document.createElement("span");
        badge.className = "mm-cms-node-badge";
        badge.textContent = b.collapsed ? `${b.childCount}` : "−";
        el.append(badge);
      }
      world.append(el);
    }

    maskBtn.classList.toggle("on", state.masked);
    maskBtn.textContent = state.masked ? "🙈 放出助记" : "🙈 遮住助记";
    applyTransform();
  }

  function toggleMask(): void {
    state.masked = !state.masked;
    if (!state.masked) state.revealed.clear();
    syncMaskView();
  }

  maskBtn.addEventListener("click", () => toggleMask());
  fitBtn.addEventListener("click", () => fitToScreen());

  // 手势：单指平移 + 点节点；双指捏合缩放；桌面滚轮以光标为中心缩放
  const pointers = new Map<number, { x: number; y: number }>();
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let startTx = 0;
  let startTy = 0;
  let startZoom = 1;
  let pinchDist = 0;
  let moved = false;
  let pinched = false;
  let pressNodeId: string | null = null;

  vp.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      vp.setPointerCapture(e.pointerId);
    } catch {
      // 合成事件无活动指针时忽略
    }
    if (pointers.size === 1) {
      startX = lastX = e.clientX;
      startY = lastY = e.clientY;
      startTx = state.tx;
      startTy = state.ty;
      moved = false;
      pinched = false;
      const target = e.target as HTMLElement | null;
      pressNodeId = target ? target.closest<HTMLElement>("[data-cm-node]")?.dataset.cmNode ?? null : null;
    } else if (pointers.size === 2) {
      pinched = true;
      moved = true;
      pressNodeId = null;
      const pts = Array.from(pointers.values());
      pinchDist = Math.max(10, Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y));
      startZoom = state.zoom;
      startTx = state.tx;
      startTy = state.ty;
      startX = (pts[0]!.x + pts[1]!.x) / 2;
      startY = (pts[0]!.y + pts[1]!.y) / 2;
      lastX = startX;
      lastY = startY;
    }
  });

  vp.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinched) {
      const pts = Array.from(pointers.values());
      const dist = Math.max(10, Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y));
      const midX = (pts[0]!.x + pts[1]!.x) / 2;
      const midY = (pts[0]!.y + pts[1]!.y) / 2;
      const nextZoom = Math.min(2.6, Math.max(0.25, startZoom * (dist / pinchDist)));
      // 以初始中点在屏幕上的对应位置为锚点缩放，再叠加中点移动
      const anchorX = startX - startTx;
      const anchorY = startY - startTy;
      const ratio = nextZoom / startZoom;
      state.zoom = nextZoom;
      state.tx = midX - anchorX * ratio;
      state.ty = midY - anchorY * ratio;
      applyTransform();
      return;
    }
    if (pointers.size !== 1) return;
    lastX = e.clientX;
    lastY = e.clientY;
    if (Math.hypot(lastX - startX, lastY - startY) > 7) moved = true;
    if (moved) {
      state.tx = startTx + (lastX - startX);
      state.ty = startTy + (lastY - startY);
      applyTransform();
    }
  });

  const onPointerEnd = (e: PointerEvent): void => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      if (!moved && !pinched && pressNodeId) {
        const id = pressNodeId;
        const box = state.layout.boxes.find((b) => b.id === id);
        if (box) {
          if (box.masked) {
            state.revealed.add(id);
            syncMaskView();
          } else if (box.hasChildren) {
            if (state.collapsed.has(id)) state.collapsed.delete(id);
            else state.collapsed.add(id);
            renderWorld();
          }
        }
      }
      pressNodeId = null;
    }
  };
  vp.addEventListener("pointerup", onPointerEnd);
  vp.addEventListener("pointercancel", onPointerEnd);
  vp.addEventListener("lostpointercapture", onPointerEnd);

  vp.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const nextZoom = Math.min(2.6, Math.max(0.25, state.zoom * Math.exp(-e.deltaY * 0.0015)));
      const ratio = nextZoom / state.zoom;
      state.tx = cx - (cx - state.tx) * ratio;
      state.ty = cy - (cy - state.ty) * ratio;
      state.zoom = nextZoom;
      applyTransform();
    },
    { passive: false },
  );

  function close(): void {
    if (closed) return;
    closed = true;
    layer.close();
    opts.onClosed?.();
  }

  backBtn.addEventListener("click", () => close());

  renderWorld();
  // 等 DOM 挂好、拿到真实视口尺寸再居中适应一次
  requestAnimationFrame(() => {
    if (!closed) fitToScreen();
  });
  return { close, layer };
}
// ═══════════════════════ 2. 卡库·助记小导图画板弹窗 ═══════════════════════

type SizeMap = Map<string, { w: number; h: number }>;

/** 节点尺寸：优先用画布实测值；折叠藏起来量不到时按字宽估一个（口径同 layoutCardMap） */
function boardNodeSize(map: MapDoc, id: string, sizes?: SizeMap): { w: number; h: number } {
  const real = sizes?.get(id);
  if (real && real.w > 0 && real.h > 0) return real;
  const text = map.nodes.find((n) => n.id === id)?.text ?? "";
  let w = 0;
  for (const ch of text) w += ch.charCodeAt(0) > 255 ? 15.5 : 8.5;
  const isRoot = (map.nodes.find((n) => n.raw === 1) ?? map.nodes[0])?.id === id;
  return { w: Math.min(300, Math.max(112, w + 44)), h: isRoot ? 50 : 42 };
}

function boardRectsHit(
  map: MapDoc,
  rect: { x: number; y: number; w: number; h: number },
  sizes: SizeMap | undefined,
  skipId: string | null,
): boolean {
  const GAP = 10;
  for (const n of map.nodes) {
    if (n.id === skipId) continue;
    const s = boardNodeSize(map, n.id, sizes);
    if (
      rect.x < n.x + s.w + GAP &&
      rect.x + rect.w + GAP > n.x &&
      rect.y < n.y + s.h + GAP &&
      rect.y + rect.h + GAP > n.y
    ) {
      return true;
    }
  }
  return false;
}

/** 从 startY 往下找第一个不压任何卡的位置（x 听调用方的） */
function boardFreeY(
  map: MapDoc,
  x: number,
  startY: number,
  w: number,
  h: number,
  sizes: SizeMap | undefined,
  skipId: string | null,
): number {
  let y = Math.round(startY);
  for (let guard = 0; guard < 400; guard++) {
    if (!boardRectsHit(map, { x, y, w, h }, sizes, skipId)) return y;
    let next = y + 14;
    for (const n of map.nodes) {
      if (n.id === skipId) continue;
      const s = boardNodeSize(map, n.id, sizes);
      if (x < n.x + s.w + 10 && x + w + 10 > n.x && y < n.y + s.h + 10 && y + h + 10 > n.y) {
        next = Math.max(next, n.y + s.h + 14);
      }
    }
    y = Math.round(next);
  }
  return y;
}

/** 新卡还没输入文字时的占位尺寸 */
const NEW_NODE_W = 160;
const NEW_NODE_H = 40;

/** 新子卡：父卡右边一列；已有子卡就接在最下面那张之后，避开别的卡 */
function boardChildPosition(
  map: MapDoc,
  parentId: string,
  sizes?: SizeMap,
  skipId: string | null = null,
): { x: number; y: number } {
  const parent = map.nodes.find((n) => n.id === parentId);
  if (!parent) return { x: 0, y: 0 };
  const ps = boardNodeSize(map, parentId, sizes);
  const x = Math.round(parent.x + ps.w + 52);
  let startY = Math.round(parent.y);
  for (const kid of childIdsOf(map, parentId)) {
    if (kid === skipId) continue;
    const kn = map.nodes.find((n) => n.id === kid);
    if (!kn) continue;
    const ks = boardNodeSize(map, kid, sizes);
    startY = Math.max(startY, Math.round(kn.y + ks.h + 14));
  }
  return { x, y: boardFreeY(map, x, startY, NEW_NODE_W, NEW_NODE_H, sizes, skipId) };
}

/** 新同级卡：就在这张卡下面，避开别的卡 */
function boardSiblingPosition(map: MapDoc, nodeId: string, sizes?: SizeMap): { x: number; y: number } {
  const node = map.nodes.find((n) => n.id === nodeId);
  if (!node) return { x: 0, y: 0 };
  const ns = boardNodeSize(map, nodeId, sizes);
  const x = Math.round(node.x);
  const startY = Math.round(node.y + ns.h + 14);
  return { x, y: boardFreeY(map, x, startY, NEW_NODE_W, NEW_NODE_H, sizes, null) };
}

function boardNextId(map: MapDoc): string {
  const used = new Set(map.nodes.map((n) => n.id));
  let i = 1;
  while (used.has(`m${i}`)) i++;
  return `m${i}`;
}

/** 把 layoutCardMap 的排版坐标写回节点（画板拖动读的就是 node.x / node.y） */
function boardApplyLayout(map: MapDoc): MapDoc {
  const next = cloneCardMap(map);
  const layout = layoutCardMap(next);
  for (const b of layout.boxes) {
    const n = next.nodes.find((item) => item.id === b.id);
    if (n) {
      n.x = Math.round(b.x);
      n.y = Math.round(b.y);
    }
  }
  return next;
}

export async function openCardMapEditorDialog(opts: {
  question: string;
  answer: string;
  initialMap: MapDoc | null;
  onSave(map: MapDoc | null): void;
}): Promise<void> {
  const rootText = shortRootTitle(opts.question);
  let draft: MapDoc = opts.initialMap
    ? cloneCardMap(opts.initialMap)
    : derivePreviewCardMap(opts.question, opts.answer);
  // 老的文字列表编辑存下来的坐标全是 0：第一次进画板先按骨架排一次版，免得叠成一摞
  if (draft.nodes.length > 1 && draft.nodes.some((n) => n.x === 0 && n.y === 0)) {
    draft = boardApplyLayout(draft);
  }

  let removed = false;
  let selectedId: string | null = null;
  let disposed = false;
  let collapsed: Record<string, boolean> = {};
  let canvas!: CanvasView;

  const rootIdOf = (): string => (draft.nodes.find((n) => n.raw === 1) ?? draft.nodes[0])?.id ?? "root";

  const body = document.createElement("div");
  body.className = "mm-cm-edit";

  const intro = document.createElement("p");
  intro.className = "mm-cm-edit-intro";
  intro.textContent =
    "直接在这张画板上画：双击空白长一张新卡，双击卡片改字（Enter 接着写同级、Tab 在它下面长子卡），拖卡片摆位。画板只放记忆钩子（中心主题 → 骨架词 → 口诀 / 联想）；背诵背面先遮成「……」的扩展句不在这里——它们是「背面·答案」里紧跟①要点下面的非编号行，回卡片里直接改。";
  body.append(intro);

  const actions = document.createElement("div");
  actions.className = "mm-cm-edit-actions";
  actions.setAttribute("role", "toolbar");
  actions.setAttribute("aria-label", "小导图画板工具");

  const mkBtn = (text: string, role: string, title: string, primary = false): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `mm-btn mm-btn-sm${primary ? " primary" : ""}`;
    b.dataset.role = role;
    b.textContent = text;
    b.title = title;
    return b;
  };

  const addChildBtn = mkBtn("＋ 子节点", "cm-add-child", "在选中的卡片下面长一张子卡（没选中就用中心主题）", true);
  const addSiblingBtn = mkBtn("＋ 同级", "cm-add-sibling", "在选中的卡片旁边长一张同级卡（选中中心时等同子节点）");
  const renameBtn = mkBtn("改字", "cm-rename", "给选中的卡片改文字（也可以双击卡片）");
  const deleteBtn = mkBtn("删分支", "cm-delete", "删掉选中的卡片和它下面挂的所有小枝（中心主题不能删）");
  deleteBtn.classList.add("danger");
  const tidyBtn = mkBtn("自动排布", "cm-tidy", "按当前骨架关系重新排一次位置");
  const fitBtn = mkBtn("适应屏幕", "cm-fit", "把整张小导图缩进画板里");
  const regenBtn = mkBtn(
    "按①骨架重出草稿",
    "cm-regen",
    "按「背面·答案」里现在的①骨架重新生成一张草稿（会覆盖画板上的改动）",
  );
  const removeBtn = mkBtn("清空小导图", "cm-remove", "保存后移除这张卡的小导图；背诵时🧠仍可按①骨架临时生成预览");
  removeBtn.classList.add("mm-cm-remove-btn");
  actions.append(addChildBtn, addSiblingBtn, renameBtn, deleteBtn, tidyBtn, fitBtn, regenBtn, removeBtn);
  body.append(actions);

  const status = document.createElement("div");
  status.className = "mm-cm-edit-status";
  status.dataset.role = "cm-status";
  status.setAttribute("aria-live", "polite");
  body.append(status);

  const boardHost = document.createElement("div");
  boardHost.className = "mm-cm-board";
  body.append(boardHost);

  const removedNote = document.createElement("div");
  removedNote.className = "mm-cm-board-removed";
  removedNote.style.display = "none";
  removedNote.textContent =
    "保存后会移除这张卡的小导图：背诵时右上角 🧠 仍可按①骨架临时生成预览。点「恢复编辑」回到画板。";
  boardHost.append(removedNote);

  function refreshStatus(): void {
    removeBtn.textContent = removed ? "恢复编辑" : "清空小导图";
    const hasSel = Boolean(selectedId && draft.nodes.some((n) => n.id === selectedId));
    const sel = hasSel ? draft.nodes.find((n) => n.id === selectedId) : null;
    renameBtn.disabled = removed || !hasSel;
    deleteBtn.disabled = removed || !hasSel || selectedId === rootIdOf();
    addSiblingBtn.disabled = removed;
    addChildBtn.disabled = removed;
    tidyBtn.disabled = removed;
    regenBtn.disabled = removed;
    if (removed) {
      status.textContent = "保存后会移除这张卡的小导图（背诵时 🧠 按①骨架临时生成预览）。";
      return;
    }
    if (sel) {
      const clean = sel.text.trim() || "（空）";
      const label = clean.length > 16 ? `${clean.slice(0, 15)}…` : clean;
      status.textContent = `共 ${draft.nodes.length} 张卡 · 已选「${label}」${sel.id === rootIdOf() ? "（中心主题）" : ""}`;
    } else {
      status.textContent = `共 ${draft.nodes.length} 张卡 · 点一下画板上的卡选中它`;
    }
  }

  /** 把 draft 整份克隆一份交给画布：画布手里的 #map 不能和我们手里的 draft 是同一个对象，
   *  否则原地改字后 setData 会误判成「只有坐标变了」而只挪位置、不重画文字。 */
  function render(): void {
    if (disposed) return;
    canvas.setData(cloneCardMap(draft), { ...collapsed }, selectedId);
    refreshStatus();
  }

  function fitBoard(): void {
    requestAnimationFrame(() => {
      if (disposed) return;
      canvas.fit();
    });
  }

  function outdentNode(id: string): void {
    const parentId = parentIdOf(draft, id);
    if (!parentId) return;
    const grandId = parentIdOf(draft, parentId);
    if (!grandId) return; // 父级已经是中心主题，提不上去了
    draft.links = draft.links.filter((l) => !(l.from === parentId && l.to === id));
    draft.links.push({ from: grandId, to: id });
    const node = draft.nodes.find((n) => n.id === id);
    const parent = draft.nodes.find((n) => n.id === parentId);
    if (node && parent) {
      const ps = boardNodeSize(draft, parentId, canvas.cardSizes());
      node.x = Math.round(parent.x);
      node.y = Math.round(parent.y + ps.h + 14);
    }
    render();
  }

  function attachChild(parentId: string, childId: string): void {
    if (removed || parentId === childId) return;
    if (!draft.nodes.some((n) => n.id === parentId) || !draft.nodes.some((n) => n.id === childId)) return;
    // 防环：childId 的子树里不能出现 parentId
    const seen = new Set<string>();
    const stack = [childId];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === parentId) return;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const l of draft.links) {
        if (l.kind !== "relation" && l.from === cur) stack.push(l.to);
      }
    }
    // 先按「还没挂上去」算位置（跳过它自己原来的框），再换父线
    const pos = boardChildPosition(draft, parentId, canvas.cardSizes(), childId);
    draft.links = draft.links.filter((l) => !(l.kind !== "relation" && l.to === childId));
    draft.links.push({ from: parentId, to: childId });
    const node = draft.nodes.find((n) => n.id === childId);
    if (node) {
      node.x = pos.x;
      node.y = pos.y;
    }
    render();
  }

  function commitInlineEdit(edit: InlineEditCommit): InlineEditNext | null {
    if (removed) return null;
    let nodeId = edit.nodeId;
    if (nodeId == null) {
      const text = edit.text.trim();
      if (!text) return null;
      const id = boardNextId(draft);
      draft.nodes.push({ id, text, x: Math.round(edit.x), y: Math.round(edit.y) });
      if (edit.parentId && draft.nodes.some((n) => n.id === edit.parentId)) {
        draft.links.push({ from: edit.parentId, to: id });
      }
      nodeId = id;
      selectedId = id;
      render();
    } else {
      const node = draft.nodes.find((n) => n.id === nodeId);
      if (!node) return null;
      // 已有卡片被清空文字时保留原文字，不把卡擦成空白
      const text = edit.text.trim() ? edit.text : node.text;
      if (node.text !== text) {
        node.text = text;
        render();
      }
    }

    if (edit.action === "done") return null;
    if (edit.action === "outdent") {
      outdentNode(nodeId);
      return null;
    }

    const sizes = canvas.cardSizes();
    if (edit.action === "child") {
      const pos = boardChildPosition(draft, nodeId, sizes);
      return { x: pos.x, y: pos.y, parentId: nodeId };
    }
    // sibling：中心主题回车 = 接着长一条骨架分支
    const parentId = parentIdOf(draft, nodeId);
    if (parentId == null) {
      const pos = boardChildPosition(draft, nodeId, sizes);
      return { x: pos.x, y: pos.y, parentId: nodeId };
    }
    const pos = boardSiblingPosition(draft, nodeId, sizes);
    return { x: pos.x, y: pos.y, parentId };
  }

  canvas = new CanvasView({
    root: boardHost,
    embedded: true,
    callbacks: {
      onCreateNode: (x, y) => {
        if (removed) return;
        canvas.startNewNode(x, y, null);
      },
      onEditNode: (id) => {
        if (removed) return;
        canvas.startEditNode(id);
      },
      onSelectNode: (id) => {
        selectedId = id;
        refreshStatus();
      },
      onNodeMoved: (id, x, y) => {
        const n = draft.nodes.find((item) => item.id === id);
        if (!n) return;
        n.x = Math.round(x);
        n.y = Math.round(y);
        render();
      },
      onToggleFold: (id) => {
        collapsed = { ...collapsed, [id]: !collapsed[id] };
        render();
      },
      onCreateChildAt: (parentId, x, y) => {
        if (removed) return;
        canvas.startNewNode(x, y, parentId);
      },
      onAttachChild: (parentId, childId) => attachChild(parentId, childId),
      onInlineEditCommit: (edit) => commitInlineEdit(edit),
    },
  });

  // 弹窗里按 Esc：正在内联编辑（新建草稿卡 / 改字）时只取消这一次编辑，不关整个弹窗。
  // 全局浮层栈在 document 的捕获阶段收层，比 textarea 上的 keydown 更早；这里抢在 window 捕获阶段先接住。
  // 没在编辑时返回 false，让 Esc 照常交给浮层栈关弹窗。
  function onBoardEscapeCapture(e: KeyboardEvent): void {
    if (e.key !== "Escape" || e.isComposing) return;
    if (!canvas.cancelEditing()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener("keydown", onBoardEscapeCapture, true);

  function startNewChild(): void {
    if (removed) return;
    const pid = selectedId && draft.nodes.some((n) => n.id === selectedId) ? selectedId : rootIdOf();
    const pos = boardChildPosition(draft, pid, canvas.cardSizes());
    canvas.startNewNode(pos.x, pos.y, pid);
  }

  function startNewSibling(): void {
    if (removed) return;
    const id = selectedId;
    if (!id || !draft.nodes.some((n) => n.id === id) || id === rootIdOf()) {
      startNewChild();
      return;
    }
    const pos = boardSiblingPosition(draft, id, canvas.cardSizes());
    const parentId = parentIdOf(draft, id);
    canvas.startNewNode(pos.x, pos.y, parentId);
  }

  addChildBtn.addEventListener("click", () => startNewChild());
  addSiblingBtn.addEventListener("click", () => startNewSibling());
  renameBtn.addEventListener("click", () => {
    if (removed || !selectedId) return;
    canvas.startEditNode(selectedId);
  });
  deleteBtn.addEventListener("click", () => {
    const id = selectedId;
    if (removed || !id || id === rootIdOf()) return;
    if (!removeCardMapSubtree(draft, id)) return;
    selectedId = null;
    render();
  });
  tidyBtn.addEventListener("click", () => {
    if (removed) return;
    draft = boardApplyLayout(draft);
    collapsed = {};
    render();
    fitBoard();
  });
  fitBtn.addEventListener("click", () => fitBoard());
  regenBtn.addEventListener("click", () => {
    if (removed) return;
    void (async () => {
      const ok = await confirmDialog({
        title: "按①骨架重出草稿？",
        message:
          "会用「背面·答案」里现在的①骨架重新生成一张小导图草稿，画板上手改的节点会被覆盖。\n（还没保存；重出不满意可以点「取消」关掉弹窗，什么都不改。）",
        okText: "重出草稿",
        cancelText: "再想想",
        danger: true,
      });
      if (!ok || disposed) return;
      draft = boardApplyLayout(derivePreviewCardMap(opts.question, opts.answer));
      collapsed = {};
      selectedId = null;
      render();
      fitBoard();
    })();
  });
  removeBtn.addEventListener("click", () => {
    removed = !removed;
    boardHost.classList.toggle("removed", removed);
    removedNote.style.display = removed ? "" : "none";
    refreshStatus();
    if (!removed) fitBoard();
  });

  render();
  const done = panelDialog({
    title: "编辑助记小导图（画板）",
    body,
    okText: "保存小导图",
    cancelText: "取消",
    focus: "cancel",
    panelClass: "mm-modal-card-map-edit",
  });
  // 给画板弹窗所在遮罩打专用标记：关掉全屏毛玻璃（拖动画布时不必每帧重算背景模糊）
  body.closest(".mm-modal-mask")?.classList.add("mm-board-modal-mask");
  // panelDialog 同步把弹窗挂进 DOM；等一帧拿到画板真实宽高后再整图适配
  requestAnimationFrame(() => {
    if (disposed) return;
    canvas.fit();
  });

  let ok = false;
  try {
    ok = await done;
  } finally {
    disposed = true;
    window.removeEventListener("keydown", onBoardEscapeCapture, true);
    canvas.dispose();
  }
  if (!ok) return;
  if (removed) {
    opts.onSave(null);
    return;
  }
  // 清理用户清空的空文本枝（避免空白方框进导图），中心空文本补回题干短名
  const cleaned = cloneCardMap(draft);
  const rootId = (cleaned.nodes.find((n) => n.raw === 1) ?? cleaned.nodes[0])?.id;
  for (const n of cleaned.nodes) {
    if (!n.text.trim()) n.text = n.id === rootId ? rootText : "（空）";
  }
  if (!cleaned.nodes.some((n) => n.id === rootId)) {
    cleaned.nodes = [{ id: "root", text: rootText, x: 0, y: 0, raw: 1 }];
  }
  opts.onSave(cleaned);
}
