/**
 * 应用内对话框（替代浏览器原生 prompt / confirm / alert）
 *
 * 为什么不用原生弹窗：
 *   1. 样式跟整套 token 化的界面脱节，顶栏/卡片都是自绘的，突然弹一个系统框很跳。
 *   2. 更严重的是「会静默失效」：嵌进 webview 或某些自动化宿主里，prompt() 直接返回
 *      null、confirm() 直接返回 false —— 实测点「重命名笔记」毫无反应，
 *      用户只会以为这个功能坏了。
 *
 * 三种形态共用同一套遮罩、Esc、点空白取消、焦点归还，调用点不必各自拼 DOM。
 */

export interface AskTextOptions {
  title: string;
  value?: string;
  placeholder?: string;
  multiline?: boolean;
  hint?: string;
  okText?: string;
}

import { closeTopModal, createModalLayer, type ModalLayer } from "./modal.ts";

let dialogSeq = 0;

export interface ConfirmOptions {
  title: string;
  /** 支持 \n 换行（用 pre-line 渲染） */
  message: string;
  okText?: string;
  cancelText?: string;
  /** 删除类操作：确认按钮走危险色，且键盘默认落在「取消」上 */
  danger?: boolean;
}

interface MountSpec {
  title: string;
  body: HTMLElement;
  hint?: string;
  okText: string;
  cancelText: string | null;
  /** 中间那颗中性按钮（三选对话框用）；给了 text 才渲染 */
  alt?: { text: string; danger?: boolean };
  danger: boolean;
  /** 打开后焦点落在哪个按钮上 */
  focus: "ok" | "cancel";
  /**
   * 回车怎么算确认。
   * `always` 直接提交；`modifier` 只认 Ctrl/⌘+回车（多行框里回车留给换行）；`never` 回车不动。
   */
  enterSubmits: "always" | "modifier" | "never";
  onOk: () => void;
  onAlt?: () => void;
  onCancel: () => void;
}

/**
 * 关掉最上面的弹层（等价于按取消 / Esc）；没开就返回 false，让调用方继续往下退。
 * 栈在 modal.ts 里，对话框和粘贴导入共用。
 */
export function closeTopDialog(): boolean {
  return closeTopModal();
}

function mount(spec: MountSpec): void {
  const opener = document.activeElement as HTMLElement | null;

  const panel = document.createElement("div");
  panel.className = "mm-modal mm-modal-prompt";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");

  const head = document.createElement("div");
  head.className = "mm-modal-head";
  const heading = document.createElement("div");
  heading.textContent = spec.title;
  const headingId = `mm-dialog-title-${++dialogSeq}`;
  heading.id = headingId;
  panel.setAttribute("aria-labelledby", headingId);
  head.append(heading);

  const foot = document.createElement("div");
  foot.className = "mm-modal-foot";

  if (spec.hint) {
    const hint = document.createElement("span");
    hint.className = "mm-prompt-hint";
    hint.style.marginRight = "auto";
    hint.style.marginTop = "0";
    hint.textContent = spec.hint;
    foot.append(hint);
  }

  let cancel: HTMLButtonElement | null = null;
  if (spec.cancelText) {
    cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "mm-btn";
    cancel.textContent = spec.cancelText;
  }

  let alt: HTMLButtonElement | null = null;
  if (spec.alt) {
    alt = document.createElement("button");
    alt.type = "button";
    alt.className = "mm-btn" + (spec.alt.danger ? " danger" : "");
    alt.textContent = spec.alt.text;
  }

  const ok = document.createElement("button");
  ok.type = "button";
  ok.className = "mm-btn " + (spec.danger ? "danger" : "primary");
  ok.textContent = spec.okText;

  if (cancel) foot.append(cancel);
  if (alt) foot.append(alt);
  foot.append(ok);

  panel.append(head, spec.body, foot);

  let done = false;
  let layer: ModalLayer | null = null;
  const dismiss = (): void => finish(spec.onCancel);
  const finish = (fn: () => void): void => {
    if (done) return;
    done = true;
    layer?.close();
    fn();
  };

  const onKey = (e: KeyboardEvent): void => {
    // 回车落在按钮上时交给按钮自己的默认动作：否则 Tab 到「取消」再回车会被当成确认
    if (e.key === "Enter" && e.target instanceof HTMLElement && e.target.closest("button")) return;
    if (e.key === "Enter" && spec.enterSubmits !== "never") {
      if (spec.enterSubmits === "modifier" && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(spec.onOk);
    }
  };

  layer = createModalLayer({ panel, opener, onDismiss: dismiss, onKey });
  const mask = layer.mask;
  cancel?.addEventListener("click", () => finish(spec.onCancel));
  if (alt && spec.onAlt) alt.addEventListener("click", () => finish(spec.onAlt!));
  ok.addEventListener("click", () => finish(spec.onOk));
  mask.addEventListener("mousedown", (e) => {
    if (e.target === mask) finish(spec.onCancel);
  });

  (spec.focus === "cancel" && cancel ? cancel : ok).focus();
}

function messageEl(message: string): HTMLElement {
  const p = document.createElement("div");
  p.className = "mm-modal-message";
  p.textContent = message;
  return p;
}

/** 要一句话：确定给文本、取消 / Esc 给 null */
export function askText(opts: AskTextOptions): Promise<string | null> {
  return new Promise((resolve) => {
    const control: HTMLInputElement | HTMLTextAreaElement = opts.multiline
      ? Object.assign(document.createElement("textarea"), {
          className: "mm-prompt-textarea",
          rows: 5,
          value: opts.value ?? "",
          placeholder: opts.placeholder ?? "",
        })
      : Object.assign(document.createElement("input"), {
          type: "text",
          className: "mm-input",
          value: opts.value ?? "",
          placeholder: opts.placeholder ?? "",
        });

    mount({
      title: opts.title,
      body: control,
      hint: opts.hint,
      okText: opts.okText ?? "确定",
      cancelText: "取消",
      danger: false,
      focus: "ok",
      // 多行框里的回车是换行，不是提交
      enterSubmits: opts.multiline ? "modifier" : "always",
      onOk: () => resolve(control.value),
      onCancel: () => resolve(null),
    });

    control.focus();
    if (control instanceof HTMLInputElement) control.select();
    else control.setSelectionRange(control.value.length, control.value.length);
  });
}

/** 要不要继续：确定 true，取消 / Esc / 点空白 false */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    mount({
      title: opts.title,
      body: messageEl(opts.message),
      okText: opts.okText ?? "确定",
      cancelText: opts.cancelText ?? "取消",
      danger: Boolean(opts.danger),
      // 删除类确认默认把焦点给「取消」：回车不该顺手删掉东西
      focus: opts.danger ? "cancel" : "ok",
      enterSubmits: "never",
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

export interface ChoiceOptions {
  title: string;
  /** 支持 \n 换行（用 pre-line 渲染） */
  message: string;
  /** 右边主按钮（推荐的那个，走主色） */
  okText?: string;
  /** 中间次选按钮（如「整库覆盖」，走危险色） */
  altText: string;
  cancelText?: string;
}

/** 三选：ok = 右边主按钮，alt = 中间次选，null = 取消 / Esc / 点空白 */
export function choiceDialog(opts: ChoiceOptions): Promise<"ok" | "alt" | null> {
  return new Promise((resolve) => {
    mount({
      title: opts.title,
      body: messageEl(opts.message),
      okText: opts.okText ?? "确定",
      cancelText: opts.cancelText ?? "取消",
      alt: { text: opts.altText, danger: true },
      danger: false,
      // 推荐项拿焦点，但它不危险：回车在这颗框里本来也不直接提交
      focus: "ok",
      enterSubmits: "never",
      onOk: () => resolve("ok"),
      onAlt: () => resolve("alt"),
      onCancel: () => resolve(null),
    });
  });
}

/** 只是告知 */
export function alertDialog(message: string, title = "提示"): Promise<void> {
  return new Promise((resolve) => {
    mount({
      title,
      body: messageEl(message),
      okText: "知道了",
      cancelText: null,
      danger: false,
      focus: "ok",
      enterSubmits: "always",
      onOk: () => resolve(),
      onCancel: () => resolve(),
    });
  });
}

export interface PanelOptions {
  title: string;
  /** 自定义正文；调用方自己往里塞控件 */
  body: HTMLElement;
  okText?: string;
  cancelText?: string;
  /** 打开后焦点落在哪颗按钮；正文里有输入框时自己再 focus */
  focus?: "ok" | "cancel";
}

/**
 * 自定义正文的对话框（选卡这类带列表/筛选的交互用）
 *
 * 和 alert / confirm 共用同一套遮罩、Esc、点空白取消和返回键栈。
 * 确定返回 true，取消 / Esc 返回 false。
 */
export function panelDialog(opts: PanelOptions): Promise<boolean> {
  return new Promise((resolve) => {
    mount({
      title: opts.title,
      body: opts.body,
      okText: opts.okText ?? "确定",
      cancelText: opts.cancelText ?? "取消",
      danger: false,
      focus: opts.focus ?? "ok",
      enterSubmits: "never",
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

export interface ShowTextOptions {
  title: string;
  /** 上面那段说明，支持 \n */
  message: string;
  /** 要交给用户的整段文本（备份 JSON 之类） */
  value: string;
  okText?: string;
  /** 打开即聚焦全选，用于剪贴板没能用、必须人工复制的场合 */
  selectValue?: boolean;
}

/**
 * 落不了盘时把文本原样摊在框里，让用户自己复制走
 *
 * 剪贴板通常已经装好了，这时不聚焦：全选 118KB 没意义，手机上还会顶出软键盘。
 * 只有复制也失败时才聚焦全选，让人 Ctrl+C 或长按选「全部复制」一步到位。
 * 回车不能关框（在 textarea 里回车是换行），所以只留一个「关闭」。
 */
export function showTextDialog(opts: ShowTextOptions): Promise<void> {
  return new Promise((resolve) => {
    const box = document.createElement("div");
    const ta = document.createElement("textarea");
    ta.className = "mm-prompt-textarea";
    ta.spellcheck = false;
    ta.setAttribute("autocapitalize", "off");
    ta.setAttribute("autocomplete", "off");
    ta.value = opts.value;
    ta.style.minHeight = "180px";
    ta.style.fontFamily =
      'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace';
    ta.style.fontSize = "11px";
    ta.style.lineHeight = "1.45";
    ta.style.whiteSpace = "pre";
    ta.style.wordBreak = "normal";
    box.append(messageEl(opts.message), ta);

    mount({
      title: opts.title,
      body: box,
      okText: opts.okText ?? "关闭",
      cancelText: null,
      danger: false,
      focus: "ok",
      enterSubmits: "never",
      onOk: () => resolve(),
      onCancel: () => resolve(),
    });

    if (opts.selectValue) {
      ta.focus();
      ta.setSelectionRange(0, ta.value.length);
    }
  });
}
