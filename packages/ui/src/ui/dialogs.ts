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

export interface AskSideBlocksOptions {
  title: string;
  /** 现有的答案 / 补充块（按顺序） */
  values: string[];
  placeholder?: string;
  hint?: string;
  okText?: string;
}

import { closeTopModal, createModalLayer, type ModalLayer } from "./modal.ts";
import { createKeywordInput, type KeywordInput } from "./keywordInput.ts";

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
  /** 弹层挂好之后调用（拿得到遮罩层，浮动按钮要挂进去） */
  onMounted?: (mask: HTMLElement) => void;
  /** 关闭前收尾（摘监听、摘浮动按钮） */
  onDispose?: () => void;
  /** 额外加在 .mm-modal 面板上的类名（用于个别弹窗放宽宽度） */
  panelClass?: string;
}

function mount(spec: MountSpec): void {
  const opener = document.activeElement as HTMLElement | null;

  const panel = document.createElement("div");
  panel.className = "mm-modal mm-modal-prompt";
  if (spec.panelClass) panel.classList.add(spec.panelClass);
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
    spec.onDispose?.();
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
  // 挂载回调放在默认聚焦之后：自定义控件（如带标记的答案框）要自己接管焦点，
  // 否则焦点会被默认按钮抢走，输入框里的选区浮钮也就永远不出现
  spec.onMounted?.(mask);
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

/**
 * 编辑一张卡的「答案 / 补充」块（可多块）：返回按顺序过滤掉空块后的数组；取消 / Esc 给 null。
 * 每块都是带关键词标记的多行框，和问答卡编辑器同一套交互；浮动按钮挂进遮罩（挂 body 会被 inert 掉）。
 */
export function askSideBlocks(opts: AskSideBlocksOptions): Promise<string[] | null> {
  return new Promise((resolve) => {
    const editor = document.createElement("div");
    editor.className = "mm-side-editor";
    const list = document.createElement("div");
    list.className = "mm-side-list";
    const add = document.createElement("button");
    add.type = "button";
    add.className = "mm-btn mm-btn-sm mm-side-add";
    add.textContent = "＋ 新建一个";
    add.title = "再加一块答案 / 补充";
    editor.append(list, add);

    const inputs: KeywordInput[] = [];
    const blocks: HTMLElement[] = [];

    /** 块数变了就重排：>1 块时露出「答案 N」和「删除」，只剩一块时都藏起来 */
    const refresh = (): void => {
      const many = blocks.length > 1;
      for (let i = 0; i < blocks.length; i++) {
        const head = blocks[i]!.querySelector<HTMLElement>(".mm-side-block-head");
        const label = blocks[i]!.querySelector<HTMLElement>(".mm-side-block-label");
        if (head) head.style.display = many ? "" : "none";
        if (label) label.textContent = `答案 ${i + 1}`;
      }
    };

    const addBlock = (value: string, focus: boolean): void => {
      const block = document.createElement("div");
      block.className = "mm-side-block";
      const head = document.createElement("div");
      head.className = "mm-side-block-head";
      const label = document.createElement("span");
      label.className = "mm-side-block-label";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mm-btn mm-btn-sm mm-side-remove";
      remove.textContent = "删除";
      remove.title = "删掉这一块";
      remove.addEventListener("click", () => {
        if (blocks.length <= 1) return;
        const at = blocks.indexOf(block);
        const dead = inputs.splice(at, 1)[0];
        blocks.splice(at, 1);
        dead?.destroy();
        block.remove();
        refresh();
        const next = inputs[Math.min(at, inputs.length - 1)];
        next?.ta.focus();
      });
      head.append(label, remove);
      block.append(head);
      blocks.push(block);
      list.append(block);
      refresh();
      // 控件要等块进了文档、遮罩挂好之后才能建（量位置、挂浮动按钮都靠它）
      const input = createKeywordInput({
        value,
        placeholder: opts.placeholder ?? "",
        rows: 3,
        floatHost: floatHost,
      });
      inputs.push(input);
      block.append(input.wrap);
      input.refresh();
      if (focus) {
        input.ta.focus();
        input.ta.setSelectionRange(input.ta.value.length, input.ta.value.length);
      }
    };

    let floatHost: HTMLElement = document.body;
    const initial = opts.values.filter((v) => v.trim() !== "");
    mount({
      title: opts.title,
      body: editor,
      hint: opts.hint,
      okText: opts.okText ?? "确定",
      cancelText: "取消",
      danger: false,
      focus: "ok",
      enterSubmits: "modifier",
      onMounted: (mask) => {
        floatHost = mask;
        if (initial.length === 0) addBlock("", true);
        else {
          for (const value of initial) addBlock(value, false);
          // 和单块时一样：打开就把光标放到第一块末尾，直接能改
          const first = inputs[0];
          if (first) {
            first.ta.focus();
            first.ta.setSelectionRange(first.ta.value.length, first.ta.value.length);
          }
        }
        add.addEventListener("click", () => {
          addBlock("", true);
          list.scrollTop = list.scrollHeight;
        });
      },
      onDispose: () => {
        for (const input of inputs) input.destroy();
      },
      onOk: () => {
        const kept = inputs.map((i) => i.ta.value).filter((v) => v.trim() !== "");
        resolve(kept);
      },
      onCancel: () => resolve(null),
    });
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
  /** 额外加在 .mm-modal 面板上的类名（用于个别弹窗放宽宽度） */
  panelClass?: string;
}

/**
 * 自定义正文的对话框（选卡这类带列表/筛选的交互用）
 *
 * 和 alert / confirm 共用同一套遮罩、Esc、点空白取消和返回键栈。
 * 确定返回 true，取消 / Esc 返回 false。
 */
export function panelDialog(opts: PanelOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // 自定义正文放进 flex 弹窗前加 mm-panel-body：允许收缩并内部滚动，
    // 避免行数多时把底部「确定/取消」按钮挤出弹窗外（手机与矮屏笔记本必现）
    opts.body.classList.add("mm-panel-body");
    mount({
      title: opts.title,
      body: opts.body,
      okText: opts.okText ?? "确定",
      cancelText: opts.cancelText ?? "取消",
      danger: false,
      focus: opts.focus ?? "ok",
      enterSubmits: "never",
      panelClass: opts.panelClass,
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
