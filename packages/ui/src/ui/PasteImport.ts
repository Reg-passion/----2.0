/**
 * 粘贴导入弹窗
 *
 * 用户把讲义原文粘进来 → 实时预览切成几块 → 确认后生成笔记块。
 *
 * 这是「录入提效」的核心界面：
 *   原来要一块一块手动加、手动整理括号，现在贴一次就完事。
 */

import {
  lineBlockToCard,
  parsePastedTextWithMode,
  summarizeBlocks,
  type ParsedBlock,
  type PasteMode,
} from "../../../core/src/import/paste.ts";
import { alertDialog } from "./dialogs.ts";
import { createModalLayer, type ModalLayer } from "./modal.ts";

export interface PasteImportOptions {
  /** 默认标题（通常是节点名） */
  defaultTitle?: string;
  /** 导入到已有笔记时隐藏标题输入（不新建笔记） */
  hideTitle?: boolean;
  /** 打开时的默认模式：blocks（默认）/ lines */
  mode?: PasteMode;
  /** 确认导入 */
  onConfirm: (result: { title: string; blocks: ParsedBlock[]; mode: PasteMode }) => void;
  /** 取消 */
  onCancel: () => void;
}

export class PasteImport {
  #layer: ModalLayer | null = null;
  #previewTimer: number | null = null;
  #focusTimer: number | null = null;

  open(opts: PasteImportOptions): void {
    this.close();

    const panel = document.createElement("div");
    panel.className = "mm-modal mm-modal-wide";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");

    // 标题栏
    const head = document.createElement("div");
    head.className = "mm-modal-head";
    const h = document.createElement("div");
    h.textContent = "粘贴讲义导入";
    h.style.fontWeight = "600";
    h.id = "mm-paste-import-title";
    panel.setAttribute("aria-labelledby", h.id);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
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

    // 模式切换：自动分块 / 一行一卡
    let mode: PasteMode = opts.mode ?? "blocks";
    const modeRow = document.createElement("div");
    modeRow.className = "mm-paste-mode";
    modeRow.setAttribute("role", "group");
    modeRow.setAttribute("aria-label", "导入方式");
    const modeButtons = new Map<PasteMode, HTMLButtonElement>();
    const syncModeButtons = (): void => {
      for (const [m, btn] of modeButtons) {
        btn.classList.toggle("active", m === mode);
        btn.setAttribute("aria-pressed", String(m === mode));
      }
    };
    for (const [m, label, hint] of [
      ["blocks", "自动分块", "按空行 / 编号切块，适合整段讲义"],
      ["lines", "一行一卡", "每行一张卡：正面 | 背面（| 分列，可多列）"],
    ] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-btn mm-paste-mode-btn";
      btn.textContent = label;
      btn.title = hint;
      btn.addEventListener("click", () => {
        if (mode === m) return;
        mode = m;
        syncModeButtons();
        ta.placeholder = mode === "lines" ? LINES_PLACEHOLDER : BLOCKS_PLACEHOLDER;
        if (this.#previewTimer !== null) {
          clearTimeout(this.#previewTimer);
          this.#previewTimer = null;
        }
        updatePreview();
        ta.focus();
      });
      modeButtons.set(m, btn);
      modeRow.append(btn);
    }
    syncModeButtons();

    // 原文输入
    const ta = document.createElement("textarea");
    ta.className = "mm-paste-input";
    ta.placeholder = mode === "lines" ? LINES_PLACEHOLDER : BLOCKS_PLACEHOLDER;

    // 预览区
    const previewTitle = document.createElement("div");
    previewTitle.className = "mm-paste-summary";

    const preview = document.createElement("div");
    preview.className = "mm-paste-preview";

    const updatePreview = (): void => {
      const blocks = parsePastedTextWithMode(ta.value, mode);
      preview.innerHTML = "";

      if (blocks.length === 0) {
        previewTitle.textContent = "粘贴内容后这里显示预览";
        previewTitle.style.color = "var(--dim)";
        return;
      }

      const s = summarizeBlocks(blocks);
      previewTitle.style.color = "var(--accent)";
      if (mode === "lines") {
        const cloze = blocks.filter((b) => b.holeCount > 0).length;
        const qa = blocks.length - cloze;
        previewTitle.textContent =
          `将生成 ${s.total} 张卡` +
          (cloze ? ` · ${cloze} 张挖空卡` : "") +
          (qa ? ` · ${qa} 张问答卡` : "") +
          (s.totalHoles ? ` · 共 ${s.totalHoles} 处挖空` : "");
      } else {
        previewTitle.textContent =
          `将生成 ${s.total} 个块` +
          (s.withHoles ? ` · ${s.withHoles} 块含挖空 · 共 ${s.totalHoles} 处挖空` : " · 没有挖空") +
          (s.headings ? ` · ${s.headings} 个标题` : "");
      }

      // 最多预览 30 块（性能 + 视觉）
      const shown = blocks.slice(0, 30);
      for (const b of shown) {
        const row = document.createElement("div");
        row.className = "mm-paste-block" + (b.isHeading ? " heading" : "");

        const mark = document.createElement("span");
        mark.className = "mm-paste-mark";
        mark.textContent = b.isHeading ? "标题" : String(b.holeCount || "");

        if (mode === "lines") {
          // 预览直接走最终成卡函数：正面自动生成「请默写…」或背面待补时，预览和落库一字不差
          const card = lineBlockToCard(b);
          const isCloze = card.type === "cloze";
          mark.textContent = isCloze ? "挖空" : "问答";
          const qText = card.question || "（无正面）";
          const aText = card.answer || "（背面留空待补）";
          const q = document.createElement("span");
          q.className = "mm-paste-q";
          q.textContent = qText.length > 60 ? qText.slice(0, 60) + "…" : qText;
          const a = document.createElement("span");
          a.className = "mm-paste-a";
          a.textContent = aText.length > 90 ? aText.slice(0, 90) + "…" : aText;
          row.append(mark, q, a);
        } else {
          const text = document.createElement("span");
          text.className = "mm-paste-text";
          text.textContent = b.text.length > 120 ? b.text.slice(0, 120) + "…" : b.text;
          row.append(mark, text);
        }
        preview.append(row);
      }

      if (blocks.length > 30) {
        const more = document.createElement("div");
        more.className = "mm-paste-more";
        more.textContent = `…还有 ${blocks.length - 30} 块`;
        preview.append(more);
      }
    };

    // 长文每键全量重解析太贵：输入停下来 120ms 再更新预览
    ta.addEventListener("input", () => this.#schedulePreview(updatePreview));

    // 底部按钮
    const foot = document.createElement("div");
    foot.className = "mm-modal-foot";

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "mm-btn";
    previewBtn.textContent = "试试示例";
    previewBtn.addEventListener("click", () => {
      ta.value = mode === "lines" ? SAMPLE_LINES : SAMPLE;
      updatePreview();
    });

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "mm-btn primary";
    confirmBtn.textContent = "导入";
    confirmBtn.title = "确认导入（Ctrl / ⌘ + Enter）";
    confirmBtn.addEventListener("click", async () => {
      const blocks = parsePastedTextWithMode(ta.value, mode);
      if (blocks.length === 0) {
        await alertDialog(
          mode === "lines"
            ? "粘贴框里还没有内容。每行写一张卡：正面 | 背面，下面会实时预览。"
            : "粘贴框里还没有内容。贴一段讲义原文进来，下面会实时预览切成几张卡。",
          "没什么可导入",
        );
        return;
      }
      this.close();
      opts.onConfirm({
        title: opts.hideTitle
          ? opts.defaultTitle ?? "导入的笔记"
          : titleInput.value.trim() || opts.defaultTitle || "导入的笔记",
        blocks,
        mode,
      });
    });

    // 批量整理讲义时常用键盘：Ctrl/⌘+Enter 不伸手摸鼠标直接导入
    ta.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        confirmBtn.click();
      }
    });

    foot.append(previewBtn, confirmBtn);

    panel.append(head);
    if (!opts.hideTitle) {
      panel.append(titleRow);
    }
    panel.append(modeRow, ta, previewTitle, preview, foot);

    const layer = createModalLayer({
      panel,
      onDismiss: () => {
        this.close();
        opts.onCancel();
      },
    });
    this.#layer = layer;

    layer.mask.addEventListener("mousedown", (e) => {
      if (e.target !== layer.mask) return;
      this.close();
      opts.onCancel();
    });

    updatePreview();
    this.#focusTimer = window.setTimeout(() => {
      this.#focusTimer = null;
      if (this.#layer) ta.focus();
    }, 0);
  }

  /** 弹窗是否正开着（和对话框共用 modal.ts 的弹层栈） */
  get isOpen(): boolean {
    return this.#layer !== null;
  }

  close(): void {
    if (this.#previewTimer !== null) {
      clearTimeout(this.#previewTimer);
      this.#previewTimer = null;
    }
    if (this.#focusTimer !== null) {
      clearTimeout(this.#focusTimer);
      this.#focusTimer = null;
    }
    if (this.#layer) {
      this.#layer.close();
      this.#layer = null;
    }
  }

  #schedulePreview(update: () => void): void {
    if (this.#previewTimer !== null) clearTimeout(this.#previewTimer);
    this.#previewTimer = window.setTimeout(() => {
      this.#previewTimer = null;
      update();
    }, 120);
  }
}

const SAMPLE = `2. 资本主义工商业的社会主义改造
第一，用（　　）的方法改造资本主义工商业。
第二，采取从低级到高级的（国家资本主义）的过渡形式。
初级形式的国家资本主义是国家对私营工商业实行委托加工、计划订货、统购包销、代销销售等；高级形式的国家资本主义是（公私合营，包括个别企业的公私合营和全行业公私合营）。
三个步骤：初级形式的国家资本主义、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。
第三，把资本主义工商业者改造成为自食其力的社会主义劳动者。`;

const BLOCKS_PLACEHOLDER =
  "把讲义原文粘进来。\n\n自动识别：\n· 空行分段\n· 第一/第二/1./①② 等编号\n· （）括号里的内容 = 挖空";

const LINES_PLACEHOLDER =
  "每行一张卡，用 | 分列（按 Ctrl/⌘+Enter 直接导入）：\n左列（语境/出处，可空） | 右列（这句话）\n\n· 一列问句：作正面，背面留空待补\n· 一列陈述：自动加「请默写…」正面，整句作背面\n· 两列以上：前面几列合成左列，最后一列是右列\n· 右列里的（）算挖空 → 生成挖空卡\n　例：井冈山道路 | 走（农村包围城市）、武装夺取政权道路";

const SAMPLE_LINES = `1927.8.7 八七会议 | 枪杆子里面出政权
1935.1 遵义会议 | 第一次独立自主地解决自己的路线问题
1938 六届六中全会 | 毛泽东作《论新阶段》，首次提出（马克思主义中国化）的命题
1945 七大 | 毛泽东思想确立为党的指导思想，写（党章）
中共八大主要矛盾 | 人民对于经济文化迅速发展的需要同当前经济文化不能满足人民需要的状况之间的矛盾
实事求是`;
