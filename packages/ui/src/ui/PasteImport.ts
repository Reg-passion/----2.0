/**
 * 粘贴导入弹窗
 *
 * 用户把讲义原文粘进来 → 实时预览切成几块 → 确认后生成笔记块。
 *
 * 这是「录入提效」的核心界面：
 *   原来要一块一块手动加、手动整理括号，现在贴一次就完事。
 */

import { parsePastedText, summarizeBlocks, type ParsedBlock } from "../../../core/src/import/paste.ts";
import { alertDialog } from "./dialogs.ts";

export interface PasteImportOptions {
  /** 默认标题（通常是节点名） */
  defaultTitle?: string;
  /** 导入到已有笔记时隐藏标题输入（不新建笔记） */
  hideTitle?: boolean;
  /** 确认导入 */
  onConfirm: (result: { title: string; blocks: ParsedBlock[] }) => void;
  /** 取消 */
  onCancel: () => void;
}

export class PasteImport {
  #el: HTMLElement | null = null;
  #onKey: ((e: KeyboardEvent) => void) | null = null;
  #opener: HTMLElement | null = null;

  open(opts: PasteImportOptions): void {
    this.close();
    this.#opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const mask = document.createElement("div");
    mask.className = "mm-modal-mask";

    const panel = document.createElement("div");
    panel.className = "mm-modal mm-modal-wide";

    // 标题栏
    const head = document.createElement("div");
    head.className = "mm-modal-head";
    const h = document.createElement("div");
    h.textContent = "粘贴讲义导入";
    h.style.fontWeight = "600";

    const cancelBtn = document.createElement("button");
    cancelBtn.className = "mm-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", () => {
      this.close();
      opts.onCancel();
    });
    head.append(h, cancelBtn);

    // 标题输入
    const titleRow = document.createElement("div");
    titleRow.className = "mm-modal-create";
    const titleLabel = document.createElement("span");
    titleLabel.textContent = "笔记标题";
    titleLabel.style.fontSize = "13px";
    titleLabel.style.color = "var(--dim)";
    titleLabel.style.alignSelf = "center";
    titleLabel.style.flex = "0 0 auto";

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.className = "mm-input";
    titleInput.value = opts.defaultTitle ?? "";
    titleInput.placeholder = "笔记标题";
    titleRow.append(titleLabel, titleInput);

    // 原文输入
    const ta = document.createElement("textarea");
    ta.className = "mm-paste-input";
    ta.placeholder =
      "把讲义原文粘进来。\n\n自动识别：\n· 空行分段\n· 第一/第二/1./①② 等编号\n· （）括号里的内容 = 挖空";

    // 预览区
    const previewTitle = document.createElement("div");
    previewTitle.className = "mm-paste-summary";

    const preview = document.createElement("div");
    preview.className = "mm-paste-preview";

    const updatePreview = (): void => {
      const blocks = parsePastedText(ta.value);
      preview.innerHTML = "";

      if (blocks.length === 0) {
        previewTitle.textContent = "粘贴内容后这里显示预览";
        previewTitle.style.color = "var(--dim)";
        return;
      }

      const s = summarizeBlocks(blocks);
      previewTitle.style.color = "var(--accent)";
      previewTitle.textContent =
        `将生成 ${s.total} 个块` +
        (s.withHoles ? ` · ${s.withHoles} 块含挖空 · 共 ${s.totalHoles} 处挖空` : " · 没有挖空") +
        (s.headings ? ` · ${s.headings} 个标题` : "");

      // 最多预览 30 块（性能 + 视觉）
      const shown = blocks.slice(0, 30);
      for (const b of shown) {
        const row = document.createElement("div");
        row.className = "mm-paste-block" + (b.isHeading ? " heading" : "");

        const mark = document.createElement("span");
        mark.className = "mm-paste-mark";
        mark.textContent = b.isHeading ? "标题" : String(b.holeCount || "");

        const text = document.createElement("span");
        text.className = "mm-paste-text";
        text.textContent = b.text.length > 120 ? b.text.slice(0, 120) + "…" : b.text;

        row.append(mark, text);
        preview.append(row);
      }

      if (blocks.length > 30) {
        const more = document.createElement("div");
        more.className = "mm-paste-more";
        more.textContent = `…还有 ${blocks.length - 30} 块`;
        preview.append(more);
      }
    };

    ta.addEventListener("input", updatePreview);

    // 底部按钮
    const foot = document.createElement("div");
    foot.className = "mm-modal-foot";

    const previewBtn = document.createElement("button");
    previewBtn.className = "mm-btn";
    previewBtn.textContent = "试试示例";
    previewBtn.addEventListener("click", () => {
      ta.value = SAMPLE;
      updatePreview();
    });

    const confirmBtn = document.createElement("button");
    confirmBtn.className = "mm-btn primary";
    confirmBtn.textContent = "导入";
    confirmBtn.addEventListener("click", async () => {
      const blocks = parsePastedText(ta.value);
      if (blocks.length === 0) {
        await alertDialog("粘贴框里还没有内容。贴一段讲义原文进来，下面会实时预览切成几张卡。", "没什么可导入");
        return;
      }
      this.close();
      opts.onConfirm({
        title: opts.hideTitle
          ? opts.defaultTitle ?? "导入的笔记"
          : titleInput.value.trim() || opts.defaultTitle || "导入的笔记",
        blocks,
      });
    });

    foot.append(previewBtn, confirmBtn);

    panel.append(head);
    if (!opts.hideTitle) {
      panel.append(titleRow);
    }
    panel.append(ta, previewTitle, preview, foot);
    mask.append(panel);
    mask.addEventListener("mousedown", (e) => {
      if (e.target === mask) {
        this.close();
        opts.onCancel();
      }
    });

    document.body.append(mask);
    this.#el = mask;

    // Esc 只退最上面这层：叠了对话框时让对话框先关
    this.#onKey = (e) => {
      if (e.key !== "Escape") return;
      const masks = document.querySelectorAll(".mm-modal-mask");
      if (masks[masks.length - 1] !== mask) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
      opts.onCancel();
    };
    document.addEventListener("keydown", this.#onKey);

    updatePreview();
    setTimeout(() => ta.focus(), 0);
  }

  /** 弹窗是否正开着 —— 它和 dialogs.ts 各挂各的 .mm-modal-mask，返回键得分开问 */
  get isOpen(): boolean {
    return this.#el !== null;
  }

  close(): void {
    if (this.#onKey) {
      document.removeEventListener("keydown", this.#onKey);
      this.#onKey = null;
    }
    if (this.#el) {
      this.#el.remove();
      this.#el = null;
    }
    if (this.#opener?.isConnected) this.#opener.focus();
    this.#opener = null;
  }
}

const SAMPLE = `2. 资本主义工商业的社会主义改造
第一，用（　　）的方法改造资本主义工商业。
第二，采取从低级到高级的（国家资本主义）的过渡形式。
初级形式的国家资本主义是国家对私营工商业实行委托加工、计划订货、统购包销、代销销售等；高级形式的国家资本主义是（公私合营，包括个别企业的公私合营和全行业公私合营）。
三个步骤：初级形式的国家资本主义、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。
第三，把资本主义工商业者改造成为自食其力的社会主义劳动者。`;
