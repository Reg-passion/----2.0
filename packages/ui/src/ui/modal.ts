/**
 * 模态弹层的统一挂载与栈
 *
 * 对话框（dialogs.ts）和粘贴导入（PasteImport.ts）共用这一层：
 * 遮罩、追加到 body、打开顺序栈、Tab 焦点圈、Esc 只关最上层、关闭后归还焦点。
 * 这样「谁盖在谁上面」只有一个答案，返回键与 Esc 也用同一个栈。
 */

import { trapTabKey } from "./a11y.ts";
import { pushLayer, removeLayer } from "./layerStack.ts";

export interface ModalLayerOptions {
  panel: HTMLElement;
  /** 打开前聚焦的元素，关掉后归还焦点；不传则取当前 activeElement */
  opener?: HTMLElement | null;
  /** Esc / 返回键关最上层时调用；调用方负责收尾（通常里面会调用 layer.close()） */
  onDismiss: () => void;
  /** Esc 以外的按键（Tab 已被焦点圈拦下）；Enter 提交等交给调用方 */
  onKey?: (e: KeyboardEvent) => void;
}

export interface ModalLayer {
  mask: HTMLElement;
  panel: HTMLElement;
  close(): void;
}

interface StackEntry {
  mask: HTMLElement;
  panel: HTMLElement;
  dismiss: () => void;
  onKey?: (e: KeyboardEvent) => void;
}

const stack: StackEntry[] = [];
let listenInstalled = false;

/**
 * 把弹层后面的东西从交互树里摘掉
 *
 * 读屏与 Tab 不该走到弹层背后去。`inert` 比 `aria-hidden` 强：
 * 它连焦点都不给进去（aria-hidden 挡不住 Tab，还会触发浏览器的可访问性告警）。
 * 老 WebView 不认 inert 时这行等于没做，行为跟从前一样，不会弄坏什么。
 *
 * 只动 body 的直接子元素：应用根（顶栏 / 主区 / 底栏）都是 body 的直接子节点，
 * 弹层遮罩也是，所以「除最上层遮罩外全标 inert」正好覆盖到。
 */
function applyInert(): void {
  const top = stack.length > 0 ? stack[stack.length - 1]!.mask : null;
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (top === null || child === top) child.removeAttribute("inert");
    else child.setAttribute("inert", "");
  }
}

function handleKey(e: KeyboardEvent): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  // 输入法组合中的按键（含回车上屏）不交给弹层快捷键
  if (e.isComposing || e.key === "Process" || e.keyCode === 229) return;
  if (trapTabKey(top.panel, e)) return;
  // Esc 不在这里处理：统一浮层栈（layerStack.ts）收栈顶。
  // 它知道卡背浮层、手机「＋」弹层这些盖在对话框上面的层，
  // 顺序跟安卓返回键完全一致（以前这里按冒泡、别处按捕获，两边关的不是同一层）。
  if (e.key === "Escape") return;
  top.onKey?.(e);
}

export function createModalLayer(opts: ModalLayerOptions): ModalLayer {
  const opener =
    opts.opener !== undefined
      ? opts.opener
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  const mask = document.createElement("div");
  mask.className = "mm-modal-mask";
  mask.append(opts.panel);

  const entry: StackEntry = {
    mask,
    panel: opts.panel,
    dismiss: opts.onDismiss,
    onKey: opts.onKey,
  };

  let closed = false;
  // 登记进统一浮层栈：Esc 和返回键都靠它决定「先关哪一层」
  const layerId = pushLayer(() => opts.onDismiss());
  const layer: ModalLayer = {
    mask,
    panel: opts.panel,
    close: () => {
      if (closed) return;
      closed = true;
      removeLayer(layerId);
      const at = stack.indexOf(entry);
      if (at >= 0) stack.splice(at, 1);
      if (stack.length === 0) {
        document.removeEventListener("keydown", handleKey);
        listenInstalled = false;
      }
      mask.remove();
      // 先撤 inert 再还焦点：元素还 inert 时 focus() 是不作数的
      applyInert();
      if (opener?.isConnected) opener.focus();
    },
  };

  stack.push(entry);
  document.body.append(mask);
  applyInert();
  if (!listenInstalled) {
    listenInstalled = true;
    document.addEventListener("keydown", handleKey);
  }
  return layer;
}

/** 关掉最上面一层（等价于按取消 / Esc）；没开就返回 false */
export function closeTopModal(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.dismiss();
  return true;
}
