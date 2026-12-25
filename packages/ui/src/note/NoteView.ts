/**
 * 卡库模块 —— 造卡台 + 卡库
 *
 * 结构：
 *   手机：造卡台（home，一次造一张，划走 / 点保存，下一张空白卡滑上来）
 *         → 卡库（存好的卡：改卡、排序、背诵；顶部芯片唤起科目弹层换科/建科）
 *   桌面：左侧学科导轨选科（main 管），这里只放当前科目的卡库；造卡台只在手机出现
 *
 * 两种卡：
 *   问答卡  正面问题 → 翻面看答案；答案里的（）和〖〗默认收成 ▢ 可单点揭示，【关键词】高亮（可一键遮）
 *   挖空卡  只有一面：原文遮洞，点洞逐个揭示，点空白 / 空格 一次全揭示
 *           ——没标（）洞的空挖空卡背诵时按问答卡兜底，绝不把答案全文直接亮出来
 *
 * 标记分工：（）是要背出的洞（背面默认遮住），【】是关键词（背时盯住哪个词），
 * 〖〗是隐藏段：背诵时默认收成 ▢（正面问题、背面答案、背面回显的问题都一样），
 * 点 ▢ 单独揭晓；【关键词】默认高亮，按「📌 遮住标记」才收成 ▢。
 *
 * 背诵不记进度、不排复习计划——用户明确不要「掌握度」那套。
 * 只保留最基本的：上一张 / 下一张 / 翻面（问答卡）/ 全部揭示（挖空卡）/ 遮住标记 / 打乱 / 只看星标 / 只看双星。
 */

import type { Card, CardType, Note, NoteChapter, Subject } from "../../../core/src/model/db.ts";
import { replaceChildren } from "../util/dom.ts";
import {
  cardHaystack,
  cardQuestionPlain,
  cardType,
  cardsInChapter,
  chaptersOf,
  notebookOf,
  normalizeQuery,
  noteStats,
  studyCards,
} from "../../../core/src/notes/notes.ts";
import { countHoles, findHoles, toPlainText } from "../../../core/src/cloze/parse.ts";
import {
  isLayeredAnswerText,
  layeredSummaryText,
  parseLayeredAnswer,
  selfTestCountOf,
  serializeLayeredAnswer,
  suggestLayeredDraft,
  type LayeredAnswer,
} from "../../../core/src/notes/layeredAnswer.ts";
import { detectMultiQuestions, suggestCardSplit, type SplitChildSpec } from "../../../core/src/notes/splitCard.ts";
import { DEFAULT_DAILY_NEW_CARDS } from "../../../core/src/notes/reviewSchedule.ts";
import {
  buildEmptyClozeFixOps,
  countEmptyClozes,
  studyCardType,
  suggestClozeText,
  toBasicPatch,
  type CardRepairOp,
} from "../../../core/src/notes/repair.ts";
import {
  countDuplicateGroups,
  findDuplicateGroups,
  type DedupeMergeChoice,
} from "../../../core/src/notes/dedupe.ts";
import {
  createReviewQueue,
  currentReviewCardId,
  isQueueFinished,
  pruneReviewQueue,
  stepReviewQueue,
  type ReviewQueueState,
} from "../../../core/src/notes/studySession.ts";
import { countHides, countMarks, findHides, stripHiddenMarks } from "../../../core/src/cloze/keywords.ts";
import {
  alertDialog,
  askText,
  choiceDialog,
  confirmDialog,
  panelDialog,
} from "../ui/dialogs.ts";
import { dropIndexForFilteredRow, dropPosFromMids } from "./dragOrder.ts";
import { nearestPageIndex, shrinkScaleToFit } from "./feedFit.ts";
import { isPhone, phoneMedia } from "../ui/media.ts";
import { pushLayer, removeLayer } from "../ui/layerStack.ts";
import { appendClozeText, appendKeywordText, appendMarkText } from "./cardMarkup.ts";
import {
  findLeadLabelRanges,
  listHoleEntries,
  unwrapHoleAt,
  wrapOrUnwrapSelection,
} from "../../../core/src/cloze/editCloze.ts";
import { KwGeometryEpoch, KwLayer, insetPx, measureThenApply, staleAreas } from "./kwHighlight.ts";
import { ListenerBag } from "../util/listeners.ts";
import { subjectsSig } from "./subjectsSig.ts";
import { caretPoint, escapeHtml, keywordMarkup } from "../ui/keywordText.ts";

/** 翻页里字号系数 --fit 的下限：再小就认不清字了，放不下的那部分留给卡内滚动 */
const FEED_FIT_MIN = 0.65;

/** 多选行上的一行预览：扒掉（）【】标记、压成一行，太长留给 CSS 截断 */
function plainPreview(text: string): string {
  return stripHiddenMarks(toPlainText(text))
    .replace(/[【】〖〗]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 纯文本段里把合法〖隐藏〗包成高亮（括号隐形占位），其余按原样转义 */
function hideMarkup(text: string): string {
  const hides = findHides(text);
  if (hides.length === 0) return escapeHtml(text);
  let html = "";
  let at = 0;
  for (const h of hides) {
    html += escapeHtml(text.slice(at, h.start));
    html +=
      `<span class="mm-kw-edit hide"><span class="mm-kw-bracket">〖</span>` +
      `${escapeHtml(h.text)}<span class="mm-kw-bracket">〗</span></span>`;
    at = h.end;
  }
  html += escapeHtml(text.slice(at));
  return html;
}

export interface NoteViewCallbacks {
  /** 科目弹层里点行：切到该科（不换页，留在造卡台） */
  onSelectSubject?: (subjectId: string) => void;
  onCreateSubject?: () => void;
  /** 页头 ✎ 重命名科目（main 走 askText 流程） */
  onRenameSubject?: (subjectId: string) => void;
  /** 行上 ⋯ 菜单（重命名 / 删除），锚在按钮旁；main 决定弹层形态 */
  onSubjectMenu?: (subjectId: string, anchor: HTMLElement) => void;
  /** 卡库页的 ← 返回（手机回造卡台） */
  onBackToHome?: () => void;
  /** 造卡台上点「卡库」：去看这个科目存好的卡 */
  onOpenCards?: () => void;
  /** 造卡台存一张：subjectId 是「按下保存那一刻」的科目，动画这 200ms 里换了科也不会串到别科 */
  /** 存一张：subjectId / chapterId 都是「按下保存那一刻」的，动画期间换科换章不串 */
  onSaveCard?: (
    question: string,
    answer: string,
    type: CardType,
    subjectId: string,
    chapterId: string,
  ) => void;
  /** ＋问答卡 / ＋挖空卡；同上，章节视图里建的卡直接归进这一章 */
  onAddCard?: (type: CardType, chapterId?: string | null) => void;
  /**
   * 下面这一组都要带 subjectId：卡片改动有 220ms 防抖，落笔时用户可能已经切了科、
   * 甚至那一科已经没了。让 main 在写库那一刻才去问「当下是哪科」就会把字塞进别的本子里，
   * 或者干脆塞不进任何本子。
   */
  onRemoveCard?: (cardId: string, subjectId: string) => void;
  onUpdateCard?: (
    cardId: string,
    patch: { question?: string; answer?: string },
    subjectId: string,
  ) => void;
  onSetCardType?: (cardId: string, type: CardType, subjectId: string) => void;
  /** 开启后普通中文括号（）在问答卡背面不自动当洞遮；自测遮词用〖〗 */
  onSetParenOpen?: (cardId: string, parenOpen: boolean, subjectId: string) => void;
  /** 一次可撤销地把一张卡拆成多张子卡（第 1 张沿用原卡 id，节点挂接随迁），返回新卡 id 列表 */
  onSplitCard?: (cardId: string, children: SplitChildSpec[], subjectId: string) => string[];
  onToggleStar?: (cardId: string, subjectId: string) => void;
  /** 按星标数整理卡库（「一键整理」）：双星标 → 星标 → 没星，同档保持原顺序 */
  onSortCardsByStar?: (subjectId: string) => void;
  /** 批量修卡（空挖空卡转问答、清星标等）：main 在一次 mutateDB 里落库，只占一步撤销；返回实际改动张数 */
  onRepairCards?: (ops: CardRepairOp[], subjectId: string) => number;
  /** 安全查重合并：先迁移节点挂卡引用再删被合并卡，整批一次写库（可 Ctrl+Z 一步撤销） */
  onMergeDuplicateCards?: (
    choices: DedupeMergeChoice[],
    subjectId: string,
  ) => { removedCards: number; migratedRefs: number };
  /** 回炉排期概览：今日到期 due、顽固池 stuck、未入池 unenrolled（不做掌握度评分） */
  onReviewSummary?: (
    subjectId: string,
    chapterId: string | null,
  ) => { due: number; stuck: number; unenrolled: number; tomorrow?: number };
  onGetReviewIds?: (subjectId: string, chapterId: string | null, mode: "due" | "stuck") => string[];
  onRecordReview?: (cardId: string, result: "known" | "stuck", subjectId: string) => void | boolean;
  /** 撤销一次回炉判分：main 负责恢复排期簿并返回是否成功（cardId 需与栈顶一致防跨会话错配） */
  onUndoReview?: (cardId: string, subjectId: string) => boolean;
  /** 新开一轮回炉 / 退出回炉时清空排期撤销栈 */
  onResetReviewUndo?: () => void;
  /** 卡壳重考间隔（-1 回队尾；0..10 隔 N 张重考），持久化在 main */
  onGetReviewRetryGap?: () => number;
  onSetReviewRetryGap?: (gap: number) => void;
  onEnrollReview?: (subjectId: string, chapterId: string | null, when: "today" | "tomorrow", limit?: number) => number;
  onMoveCard?: (cardId: string, direction: -1 | 1, subjectId: string) => void;
  /** 拖拽排序落点：toIndex 是「抽出来之后」的目标下标 */
  onReorderCard?: (cardId: string, toIndex: number, subjectId: string) => void;
  /**
   * 章节：从总卡库挑几张卡 → 新建章节 / 归入已有章。
   * 建章要回传新章 id，视图好把筛选落在这章上（main 同步建完就能拿到）。
   */
  onCreateChapter?: (
    name: string,
    cardIds: string[],
    subjectId: string,
  ) => string | undefined;
  onRenameChapter?: (chapterId: string, name: string, subjectId: string) => void;
  /** 删章只摘卡的归属，卡一张不删（core deleteChapter 保证） */
  onDeleteChapter?: (chapterId: string, subjectId: string) => void;
  /** chapterId = null 表示移出章节 */
  onAssignChapter?: (cardIds: string[], chapterId: string | null, subjectId: string) => void;
  /**
   * 跨科目复制 / 转移卡片；返回真正处理了几张。
   * mode = copy 源库保留（目标里是独立副本），move 从源库移除。
   */
  onTransferCards?: (
    cardIds: string[],
    targetSubjectId: string,
    mode: "copy" | "move",
    subjectId: string,
  ) => number;
  /** 粘贴导入；正看着某一章时 chapterId 非空，导进来的卡直接归进这一章 */
  onImport?: (chapterId?: string | null) => void;
  /** 换造卡台 / 卡库当前选中的章（null = 还没选）；新卡一律落这一章 */
  onSelectDeckChapter?: (chapterId: string | null) => void;
}

export interface NoteViewOptions {
  root: HTMLElement;
  callbacks?: NoteViewCallbacks;
}

export interface NotesViewFlags {
  /** 手机上是否停在造卡台（桌面无意义，侧栏常开） */
  home: boolean;
  /** 造卡台当前选中的章（卡本的章 id）；没选 / 指向已删的章 → null */
  noteChapter?: string | null;
}

interface PendingEdit {
  patch: { question?: string; answer?: string };
  timer: ReturnType<typeof setTimeout> | null;
  /** 敲下这一下时屏上显示的是哪一科的卡：防抖到点时可能已经换科了 */
  subjectId: string;
}

/** 一个支持「划线标记关键词」的编辑框上下文 */
interface KeywordArea {
  ta: HTMLTextAreaElement;
  cardId: string;
  field: "question" | "answer";
  refresh: () => void;
  sync: () => void;
  /** 量一次让位宽度（纯读）：显示层右边该让出多少 px */
  measureInset: () => number;
  /** 把量到的让位宽度写回显示层（纯写，值没变就不动 DOM） */
  applyInset: (px: number) => void;
  /** 上次量的布局代号：跟当前代号对不上，这一张的缓存就过期了 */
  geoStamp: number;
}

interface StudySession {
  ids: string[];
  index: number;
  flipped: boolean;
  /** 挖空卡的已揭示洞（cardId:下标） */
  revealed: Set<string>;
  allRevealed: boolean;
  /** 问答卡背面被单独点开的（）洞：键 = cardId:字段@洞在整段文本里的起始下标（跨【】分段不撞号） */
  backHolesRevealed: Set<string>;
  /** 问答卡背面（）是否一键全揭 */
  backAllHoles: boolean;
  /** 问答卡背面的【关键词】是否收成 ▢ */
  kwHidden: boolean;
  /** 隐藏段（〖〗）是否收成 ▢：背诵默认遮住，点一下放一个 */
  hideMasked: boolean;
  /** 遮住状态下被单独点开的关键词 */
  kwRevealed: Set<string>;
  /** 遮住状态下被单独点开的隐藏段（〖〗） */
  hideRevealed: Set<string>;
  starOnly: boolean;
  /** 只背双星标卡（比星标更重要）；与 starOnly 互斥 */
  doubleStarOnly: boolean;
  shuffle: boolean;
  /** 背哪一章；null = 整库（开始背诵那一刻定下，中途不变） */
  chapterId: string | null;
  /** 回炉队列状态机（null = 普通自由背诵，不排期、不显示想起来了/卡壳了按钮） */
  reviewQ: ReviewQueueState | null;
  reviewKind: "due" | "stuck" | "branch" | null;
  /** branch 抽背的自定义标题（如「本支·群众路线」）；空则按 kind 显示默认名 */
  reviewLabel?: string;
  /** 本轮卡壳重考间隔：-1 回队尾（默认），0..N 隔 N 张重考 */
  reviewRetryGap?: number;
  /** 分层问答卡揭示档位：0 正面题干，1 骨架层（总纲+标签与核心句），2 完整展开；非分层卡恒为 0 */
  layerStage: number;
  /** 开启 parenOpen 的卡片背面：一键全揭/收起〖自测遮词〗 */
  backHidesAll: boolean;
  /** 挖空卡背诵：遮住时只露首字作线索（纯会话状态，换卡/退出自动复位） */
  clozeFirstChar?: boolean;
}

/** 星标档位：0 无星、1 星标、2 双星标（比星标更重要，排最顶上） */
function starLevel(card: { star?: 1 | 2 }): 0 | 1 | 2 {
  return card.star ?? 0;
}

function reviewKindTitle(kind: "due" | "stuck" | "branch" | null, label?: string): string {
  if (kind === "stuck") return "顽固卡加练";
  if (kind === "branch") return label?.trim() || "挂卡抽背";
  return "今日回炉";
}

function reviewFootHint(isCloze: boolean, gap: number): string {
  const lead = isCloze ? "空格 全部揭示" : "空格翻面";
  return `${lead} · 1 想起 · 2 卡壳（${gap < 0 ? "自动回队尾" : retryGapText(gap)}） · Z 撤销判断`;
}

function retryGapText(gap: number): string {
  if (gap < 0) return "回队尾重考";
  if (gap === 0) return "下一张重考";
  return `隔 ${gap} 张重考`;
}

/** 点一下星标按钮后的下一档：无星 → 星标 → 双星标 → 无星 */
function nextStarLevel(level: 0 | 1 | 2): 0 | 1 | 2 {
  return level === 0 ? 1 : level === 1 ? 2 : 0;
}

/** 星标按钮的文案与提示（编辑行、阅读卡、背诵底栏共用同一套档位） */
function starFace(level: 0 | 1 | 2): { text: string; title: string } {
  if (level === 2) return { text: "★★", title: "双星标（比星标更重要）：再点一次取消星标" };
  if (level === 1) return { text: "★", title: "星标：再点一次变双星标" };
  return {
    text: "☆",
    title: "加星标（再点变双星标）；位置不变，想按星标排一起用「一键整理」",
  };
}

/** 背诵底栏星标按钮的文字 */
function starFootText(level: 0 | 1 | 2): string {
  if (level === 2) return "★★ 双星标";
  if (level === 1) return "★ 星标";
  return "☆ 加星";
}

/** 一次进行中的卡片拖拽 */
interface CardDrag {
  cardId: string;
  row: HTMLElement;
  list: HTMLElement;
  /** 拖动开始时 row 的后一个兄弟：Esc 取消时插回原位用 */
  originalNext: Element | null;
  startIndex: number;
  /** 拖动开始时这张卡在可见行里的位置：没挪动过就按原位落 */
  startPos: number;
  /** 发起这次拖动的指针：window 上的兜底监听只认它，第二根手指不算 */
  pointerId: number;
  /** 最近一次指针 Y（视口坐标）：自动滚动时落点要跟着重算 */
  lastY: number;
  /** 每帧滚动的像素数，0 = 不在边缘 */
  edge: number;
  frame: number;
  /** pointermove 合帧用的 rAF：一帧最多算一次落点，高刷屏连发 pointermove 不反复量 DOM */
  moveRaf: number;
  /** 缓存的其余可见行中点 Y（视口坐标）与行引用：不换位就不读布局 */
  mids: number[];
  rowRefs: HTMLElement[];
  /** 拖动期间内容滚动区的上下边界（贴边自动滚动判定用，拖动开始量一次） */
  contentBox: { top: number; bottom: number } | null;
  /** 摘掉挂在 window 与 document 上的监听、取消逐帧滚动：正常松手和被列表打断都走这一段 */
  cleanup: () => void;
}

export class NoteView {
  readonly pane: HTMLElement;

  #cb: NoteViewCallbacks;
  #subjects: Subject[] = [];
  #currentSid: string | null = null;
  /** 造卡台当前选中的章（main 从 ViewState.noteChapter 喂进来）；无效 → 见 #deckChapterId() */
  #deckChapter: string | null = null;
  /** 造卡台顶部的章选择 chip */
  #deckChapterChip: HTMLButtonElement;
  #home = false;
  #content: HTMLElement;
  // 造卡台
  #deckChip: HTMLButtonElement;
  #deckLib: HTMLButtonElement;
  #deckStage: HTMLElement;
  #deckCardHost: HTMLElement;
  #deckSaveBtn: HTMLButtonElement;
  /** 造卡台底部「⇪ 导入」：没选章时禁用（导入的卡也得有章可落） */
  #deckImportBtn: HTMLButtonElement;
  #deckFoot: HTMLElement;
  #deckMode: CardType = "basic";
  #deckBusy = false;
  /** 存卡飞出的定时器；换科 / 离开时要能取消，别让旧卡晚 200ms 落进新页面 */
  #deckTimer: number | null = null;
  /** 刚存完一张：下次重渲染给新卡 .enter 入场动画，且不带旧草稿 */
  #deckSaved = false;
  #deckKey: string | null = null;
  // 科目弹层
  #sheetWrap: HTMLElement;
  #sheetList: HTMLElement;
  #sheetCount: HTMLElement;
  /** 弹层没开着时列表不建，数据变了就把这里置真，开弹层那一下再补（见 #renderSubjects） */
  #sheetStale = true;
  /** 弹层那一串 DOM 的指纹：看得见的内容没变就别重画（见 #renderSubjectsIfChanged） */
  #subjectsSig = "";
  /** 打开弹层前的焦点元素：关掉后把焦点还回去，键盘用户不至于掉到 body */
  #sheetOpener: HTMLElement | null = null;
  /** 统一浮层栈里的层号：Esc / 返回键靠它知道该关哪一层 */
  #sheetLayerId: number | null = null;
  #sheetCloseBtn: HTMLButtonElement | null = null;
  #titleEl: HTMLElement | null = null;
  #metaEl: HTMLElement | null = null;
  /** 上一次画出来的结构快照：章（id+名）与卡（id+类型+归属章），用来判断要不要重建列表 */
  #structChapters: Array<{ id: string; name: string }> = [];
  #structCards: Array<{ id: string; type: string; chapterId: string }> = [];
  #structEmpty = false;
  #structValid = false;
  #study: StudySession | null = null;
  /** 桌面卡库当前处于编辑态的卡 id（其余卡只读展示，库不再是一排表单） */
  #editingCards = new Set<string>();
  /** 卡库阅读卡「遮住自测」开关中的卡 id（纯界面内存态，不落库、不进撤销栈） */
  #clozeReaderSelfTest = new Set<string>();
  /** 阅读卡就地自测里已被单揭的全局洞序号（card.id → Set<全局洞序号>） */
  #clozeReaderOpened = new Map<string, Set<number>>();
  /** 编辑态下每张卡「分层编辑 / 原文编辑」的手动覆盖选择；不设则按当前文本是否规范分层自动决定 */
  #structuredEditCards = new Map<string, boolean>();
  /** 分层编辑器实例的外部同步回调（WeakMap 以行元素为键，行被换掉自动回收） */
  #layerSyncers = new WeakMap<HTMLElement, (answerText: string) => void>();
  /** 回炉判分前的队列快照（O(1) 引用，上限 50 步）：配合 main 的排期快照做双向撤销 */
  #reviewUndo: Array<{ cardId: string; queue: ReviewQueueState }> = [];
  /** 「查重 (N)」轻量计数缓存：卡内容没变（按 updatedAt + 卡数认）不重复全库分组 */
  #dupCountMemo: { updatedAt: number; length: number; count: number } | null = null;
  #pending = new Map<string, PendingEdit>();
  /** 上一次已经同步进输入框的文本：只有变过的卡才去查 DOM */
  #syncedFields = new Map<string, { question: string; answer: string }>();
  #kwAreas = new WeakMap<HTMLTextAreaElement, KeywordArea>();
  #kwSyncFrame = 0;
  /** 几何合批的合帧句柄：待量的那些排进来，下一帧统一量一次 */
  #kwGeoFrame = 0;
  /** 整屏重扫的合帧句柄（卡库重画 / 窗口尺寸变了）：跟合批分开，两边各排各的 */
  #kwScanFrame = 0;
  /** 待量的那些：textarea → 它那一张（同一批里只量一次） */
  #kwGeoPending = new Map<HTMLTextAreaElement, KeywordArea>();
  /** 布局代号：换主题/字号/字体/尺寸/筛选都让它 +1，几何缓存一律作废 */
  #kwGeoEpoch = new KwGeometryEpoch();
  /** 主题 / 字号变化的观察者：根元素属性一变就让几何缓存作废 */
  #kwThemeRO: MutationObserver | null = null;
  /** 面板宽度变化的观察者：导轨收放 / 面板拖宽这类「窗口没变、里面变了」的布局改动 */
  #kwSizeRO: ResizeObserver | null = null;
  /** 上一次量到的面板宽度：只有宽度真的变了才让几何缓存作废 */
  #kwPaneWidth = -1;
  /** 选区旁浮出的一组按钮：标成关键词【】 / 标成隐藏〖〗 */
  #markFloat: HTMLDivElement;
  /**
   * 常驻监听的登记簿（window / document / 面板上的那些）
   *
   * 卡上的按钮、行上的监听不用记：元素被重画换掉时监听跟着元素一起没。
   * 挂在 window / document 上的不一样 —— 元素走了监听还在，不摘就是永久泄漏。
   */
  #listeners = new ListenerBag();
  /** 拆过一次就不再拆（dispose 允许重复调用） */
  #disposed = false;
  #markCtx: KeywordArea | null = null;
  #cardDrag: CardDrag | null = null;
  // 卡库页内筛选：只在视图层存在，不进库、不进结构签名
  #libQuery = "";
  #libList: HTMLElement | null = null;
  #libInput: HTMLInputElement | null = null;
  #libCount: HTMLElement | null = null;
  #libTimer: number | null = null;
  // 章节筛选：null = 全部；章节是总库之上的分组，筛选同样只看视图
  #libChapter: string | null = null;
  // 多选：挑总库里的卡建章 / 归章
  #selecting = false;
  #selected = new Set<string>();
  #pickCountEl: HTMLElement | null = null;
  #pickCreateBtn: HTMLButtonElement | null = null;
  #pickAssignBtn: HTMLButtonElement | null = null;
  #pickTransferBtn: HTMLButtonElement | null = null;

  // 手机端卡库的「一屏一张」翻页：独立于背诵 #study，只在 ≤760px 的卡库里生效
  #feedIndex = 0;
  #feedHost: HTMLElement | null = null;
  #feedScroller: HTMLElement | null = null;
  #feedIds: string[] = [];
  #feedEntries: Array<{ card: Card; index: number }> = [];
  /** 大库非编辑态走虚拟窗口：DOM 只挂当前页 ±4 页，上下用等高占位块保持精确 scrollTop */
  #feedVirtual = false;
  #feedPageMap = new Map<number, HTMLElement>();
  #feedTopSpacer: HTMLElement | null = null;
  #feedBottomSpacer: HTMLElement | null = null;
  #feedPageH = 0;
  #feedScrollRaf = 0;
  // 进度条那条线（短视频那一条）：--feed-p = 当前第几张 / 共几张
  #feedProgressEl: HTMLElement | null = null;
  // 翻页里被点开「编辑」的卡：默认只读，点了才换成编辑行
  #feedEditing = new Set<string>();
  // 翻页区最底下那条「怎么翻」的说明：只在第一张出现，翻过一次就收
  #feedHintEl: HTMLElement | null = null;
  #feedHintDone = false;
  // 整张卡要塞进一屏：量容器、定字号的节奏由这两个管
  #feedRO: ResizeObserver | null = null;
  #feedFitRaf = 0;
  // 页头那颗放大镜：搜索框默认收起，点一下才露出来
  #feedSearchOpen = false;

  constructor(opts: NoteViewOptions) {
    this.#cb = opts.callbacks ?? {};

    this.pane = document.createElement("section");
    this.pane.className = "mm-notes-pane";
    this.pane.tabIndex = -1;

    // ── 造卡台（手机 home；桌面由 CSS 整页隐藏）──
    const deck = document.createElement("div");
    deck.className = "mm-deck-page";

    const deckTop = document.createElement("div");
    deckTop.className = "mm-deck-top";

    this.#deckChip = document.createElement("button");
    this.#deckChip.type = "button";
    this.#deckChip.className = "mm-deck-chip";
    this.#deckChip.title = "换科目 / 新建科目";
    this.#deckChip.addEventListener("click", () => this.#openSubjectSheet());

    this.#deckChapterChip = document.createElement("button");
    this.#deckChapterChip.type = "button";
    this.#deckChapterChip.className = "mm-deck-chip mm-deck-chapter";
    this.#deckChapterChip.title = "选择要造卡的章节";
    this.#deckChapterChip.addEventListener("click", () => void this.#openDeckChapterPicker());

    this.#deckLib = document.createElement("button");
    this.#deckLib.type = "button";
    this.#deckLib.className = "mm-deck-lib";
    this.#deckLib.title = "看这个科目的卡库";
    this.#deckLib.addEventListener("click", () => this.#cb.onOpenCards?.());

    const deckTopRow2 = document.createElement("div");
    deckTopRow2.className = "mm-deck-top mm-deck-top-row2";
    deckTopRow2.append(this.#deckChapterChip);

    deckTop.append(this.#deckChip, this.#deckLib);

    // 卡堆舞台：底片永远垫在当前卡后面，存一张顶上来一张
    this.#deckStage = document.createElement("div");
    this.#deckStage.className = "mm-deck-stage";

    const under2 = document.createElement("div");
    under2.className = "mm-deck-under u2";
    const under1 = document.createElement("div");
    under1.className = "mm-deck-under u1";

    const deckScroll = document.createElement("div");
    deckScroll.className = "mm-deck-scroll";
    this.#deckCardHost = document.createElement("div");
    this.#deckCardHost.className = "mm-deck-host";
    deckScroll.append(this.#deckCardHost);

    this.#deckStage.append(under2, under1, deckScroll);

    this.#deckFoot = document.createElement("div");
    this.#deckFoot.className = "mm-deck-foot";

    const deckImport = document.createElement("button");
    deckImport.type = "button";
    deckImport.className = "mm-btn mm-deck-import";
    deckImport.textContent = "⇪ 导入";
    deckImport.title = "把讲义原文粘贴切成卡片";
    deckImport.addEventListener("click", () => {
      this.flush();
      // 造卡台的导入也归当前选中的章；没选章 → 不导（弹窗层还会再兜一次）
      const chapterId = this.#deckChapterId();
      if (!chapterId) {
        void alertDialog("先选一个章节（点上方「章节」chip），再导入。", "还没有选章节");
        return;
      }
      this.#cb.onImport?.(chapterId);
    });
    this.#deckImportBtn = deckImport;

    this.#deckSaveBtn = document.createElement("button");
    this.#deckSaveBtn.type = "button";
    this.#deckSaveBtn.className = "mm-btn primary mm-deck-save";
    this.#deckSaveBtn.textContent = "保存并下一张";
    this.#deckSaveBtn.disabled = true;
    this.#deckSaveBtn.addEventListener("click", () => this.#commitDeck(0));

    this.#deckFoot.append(deckImport, this.#deckSaveBtn);

    deck.append(deckTop, deckTopRow2, this.#deckStage, this.#deckFoot);

    // ── 科目弹层（造卡台顶部芯片唤起）──
    this.#sheetWrap = document.createElement("div");
    this.#sheetWrap.className = "mm-subj-sheet";
    this.#sheetWrap.hidden = true;

    const sheetMask = document.createElement("div");
    sheetMask.className = "mm-subj-sheet-mask";
    sheetMask.addEventListener("click", () => this.#closeSubjectSheet());

    const sheetPanel = document.createElement("div");
    sheetPanel.className = "mm-subj-sheet-panel";
    sheetPanel.setAttribute("role", "dialog");
    sheetPanel.setAttribute("aria-modal", "true");
    sheetPanel.setAttribute("aria-label", "选择科目");

    const sheetHead = document.createElement("div");
    sheetHead.className = "mm-subjects-head";

    const sheetLabel = document.createElement("span");
    sheetLabel.className = "mm-subjects-label";
    sheetLabel.textContent = "科目";

    this.#sheetCount = document.createElement("span");
    this.#sheetCount.className = "mm-subjects-count";
    this.#sheetCount.textContent = "0";

    const sheetClose = document.createElement("button");
    sheetClose.type = "button";
    sheetClose.className = "mm-subj-sheet-close";
    sheetClose.textContent = "✕";
    sheetClose.setAttribute("aria-label", "关闭科目列表");
    sheetClose.addEventListener("click", () => this.#closeSubjectSheet());
    this.#sheetCloseBtn = sheetClose;

    const sheetCreate = document.createElement("button");
    sheetCreate.type = "button";
    sheetCreate.className = "mm-btn mm-btn-sm";
    sheetCreate.textContent = "＋ 新建科目";
    sheetCreate.addEventListener("click", () => {
      this.#closeSubjectSheet();
      this.#cb.onCreateSubject?.();
    });

    sheetHead.append(sheetLabel, this.#sheetCount, sheetClose, sheetCreate);

    this.#sheetList = document.createElement("div");
    this.#sheetList.className = "mm-subjects-list mm-subj-sheet-list";

    sheetPanel.append(sheetHead, this.#sheetList);
    this.#sheetWrap.append(sheetMask, sheetPanel);

    // ── 卡库内容（桌面由左侧学科导轨选科，这里只放内容） ──
    const layout = document.createElement("div");
    layout.className = "mm-notes-layout";

    const main = document.createElement("section");
    main.className = "mm-note-main";
    this.#content = document.createElement("div");
    this.#content.className = "mm-note-content";
    main.append(this.#content);

    layout.append(main);
    this.pane.append(deck, layout, this.#sheetWrap);
    opts.root.append(this.pane);

    // 背诵快捷键：只在背诵模式生效；输入框/下拉里不抢键
    this.#listeners.listen(window, "keydown", (e) => this.#onKeyDown(e));
    this.#listeners.listen(window, "beforeunload", () => this.flush());

    // ── 选区旁浮出的一组「标记」按钮：关键词【】 / 隐藏〖〗 ──
    this.#markFloat = document.createElement("div");
    this.#markFloat.className = "mm-kw-float";
    const kwBtn = document.createElement("button");
    kwBtn.type = "button";
    kwBtn.className = "mm-btn primary mm-btn-sm";
    kwBtn.textContent = "标记";
    kwBtn.title = "把选中的文字标成关键词（存成【】）";
    kwBtn.addEventListener("click", () => this.#markSelection("kw"));
    const hideBtn = document.createElement("button");
    hideBtn.type = "button";
    hideBtn.className = "mm-btn mm-btn-sm";
    hideBtn.textContent = "隐藏";
    hideBtn.title = "把选中的文字标成隐藏段（存成〖〗），背的时候遮住、点一下才揭晓";
    hideBtn.addEventListener("click", () => this.#markSelection("hide"));
    // 别让按钮抢走 textarea 的选区（整组一起拦）
    this.#markFloat.addEventListener("mousedown", (e) => e.preventDefault());
    this.#markFloat.append(kwBtn, hideBtn);
    document.body.append(this.#markFloat);

    // 鼠标拖选常常在 textarea 外松手，所以监听放在 document 上
    this.#listeners.listen(document, "mouseup", () => this.#syncMarkFloat());
    this.#listeners.listen(window, "keyup", () => this.#syncMarkFloat());
    this.#listeners.listen(
      document,
      "scroll",
      () => {
        if (!this.#markCtx) return;
        this.#hideMarkFloat();
      },
      true,
    );
    this.#listeners.listen(window, "blur", () => this.#hideMarkFloat());
    this.#listeners.listen(window, "resize", () => {
      this.#hideMarkFloat();
      // 宽度一变，滚动条出现与否会变，显示层要让出同样的宽度：几何缓存一律作废
      this.#kwGeoEpoch.invalidate();
      if (this.#kwSyncFrame) cancelAnimationFrame(this.#kwSyncFrame);
      this.#kwSyncFrame = requestAnimationFrame(() => {
        this.#kwSyncFrame = 0;
        this.#syncKeywordGeometry();
      });
    });
    // 主题 / 字号一换，框的折行和纵向滚动条出没都可能变，几何缓存必须作废：
    // 根元素上挂着 data-theme（主题）、data-font（字号），字号还写在 --fs-k 里
    if (typeof MutationObserver === "function") {
      this.#kwThemeRO = new MutationObserver(() => this.#invalidateKeywordGeometry());
      this.#kwThemeRO.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-font", "style"],
      });
    }
    // 字体加载完折行会变（让位宽度跟着变），同样得作废
    if (document.fonts) {
      this.#listeners.listen(document.fonts, "loadingdone", () => this.#invalidateKeywordGeometry());
    }
    // 面板宽度一变（导轨收放、面板拖宽、页面缩放），框里的折行和纵向滚动条出没都可能变：
    // 这种「窗口没变、里面变了」的改动不会触发 resize 事件，靠 ResizeObserver 盯宽度。
    // 只认宽度：高度变（卡片增减）不影响让位宽度，不必重量。
    if (typeof ResizeObserver === "function") {
      this.#kwSizeRO = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = entry.contentRect.width;
          if (w === this.#kwPaneWidth) continue;
          this.#kwPaneWidth = w;
          this.#invalidateKeywordGeometry();
        }
      });
      this.#kwSizeRO.observe(this.pane);
    }
    // 跨断点回桌面要补算：手机端 sync() 早退（镜像层被 CSS 藏了），层里可能还是
    // 切到手机之前那份旧正文；一旦回到桌面，那层就是用户唯一能看见的字，
    // 不重算就会「高亮层是旧字、textarea 是新字」错位。切到手机则什么都不用做。
    this.#listeners.listen(phoneMedia(), "change", (e) => {
      // 跨断点：翻页容器 / 长列表谁上场归 .feeding 说了算。
      // 只有「卡库真的画在屏上」才算：造卡台在手机上也会在后台重画卡库，
      // 那时候整屏给的是造卡台，不能把底栏收掉
      this.#setModeClass("feeding", e.matches && !this.#home && this.#libList !== null);
      if (e.matches) {
        // 桌面切到手机：桌面平时不建翻页 DOM，进断点时按需补上
        const book = this.#notebook();
        if (book) this.#renderFeed(this.#shownEntries(book));
        return;
      }
      for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
        this.#kwAreas.get(ta)?.sync();
      }
    });
    this.#bindKeyboardReveal();
  }

  /**
   * 手机键盘一弹，可视区矮掉一大截，正在编辑的输入框会被留在键盘和底栏后面，
   * 而 WebView 不会自己把内层滚动容器滚回来。聚焦和视口变化时补滚一次：
   * 只滚到「刚好看见」，已经在视野里就不动，免得打字时页面乱跳。
   */
  #bindKeyboardReveal(): void {
    const reveal = (): void => {
      if (!isPhone()) return;
      const el = document.activeElement;
      if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return;
      if (!this.pane.contains(el)) return;
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    this.#listeners.listen(this.pane, "focusin", (e) => {
      if (!isPhone()) return;
      const target = e.target;
      if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return;
      // 键盘要过一两帧才把布局压下去，等压完再滚；之后 visualViewport 的 resize 再兜一次
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (document.activeElement === target) reveal();
        }),
      );
    });
    if (window.visualViewport) this.#listeners.listen(window.visualViewport, "resize", reveal);
  }

  // ─────────────────────────── 公开 API ───────────────────────────

  /**
   * 同步模式类到面板与 document.body（body 上那份替代 Chrome 105+ 的 :has() 选择器，
   * 供 main.css 收手机底栏用；两个类名只允许由这里写，避免两处状态分叉）
   */
  #setModeClass(name: "feeding" | "studying", on: boolean): void {
    this.pane.classList.toggle(name, on);
    document.body.classList.toggle("mm-note-" + name, on);
  }

  /**
   * 拆掉常驻监听与观察器（视图不再用的时候叫一次）
   *
   * 视图平时是「一个会话一个」，页面还在就不必拆；但真拆的时候必须干净：
   *   - window / document 上的监听摘不掉 = 页面活多久就泄漏多久；
   *   - MutationObserver / ResizeObserver 不 disconnect = 它们一直盯着，早没人管了还在回调；
   *   - 标记浮层挂在 document.body 上（不在面板里），不摘就留在页面上；
   *   - 在飞的帧不取消 = 回调里摸的是已经拆掉的视图。
   *
   * ★ 幂等：重复调用只生效一次（第二次是空动作）。
   */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;

    this.#listeners.dispose();
    this.#kwThemeRO?.disconnect();
    this.#kwThemeRO = null;
    this.#kwSizeRO?.disconnect();
    this.#kwSizeRO = null;
    this.#feedRO?.disconnect();
    this.#feedRO = null;

    // 标记浮层挂在 body 上（浮在输入框旁边），面板被拆了它也得跟着走
    this.#markFloat.remove();

    if (this.#deckTimer !== null) {
      window.clearTimeout(this.#deckTimer);
      this.#deckTimer = null;
    }
    if (this.#libTimer !== null) {
      window.clearTimeout(this.#libTimer);
      this.#libTimer = null;
    }
    for (const id of [this.#kwSyncFrame, this.#kwGeoFrame, this.#kwScanFrame]) {
      if (id) cancelAnimationFrame(id);
    }
    this.#kwSyncFrame = 0;
    this.#kwGeoFrame = 0;
    this.#kwScanFrame = 0;

    // 拖到一半拆掉：手柄状态也得清，否则下次进来还攥着上一张卡
    this.#abortDrag();
    this.#markCtx = null;
    document.body.classList.remove("mm-note-feeding", "mm-note-studying");
  }

  /** 主应用每次数据变化都会调这个 */
  setSubjects(subjects: Subject[], currentSubjectId: string | null, flags: NotesViewFlags): void {
    const changed = currentSubjectId !== this.#currentSid;
    // 换科和造卡台 / 卡库互换都是整屏换内容，滚动该回顶部；
    // 其余结构重绘（改类型、删卡、撤销）不归零，别把正在看的那一行甩走
    let resetScroll = changed;

    if (changed) {
      this.#flushAll();
      this.#study = null;
      this.#resetReviewUndo();
      if (this.#deckTimer !== null) window.clearTimeout(this.#deckTimer);
      this.#deckTimer = null;
      this.#deckBusy = false;
      this.#deckSaved = false;
      this.#deckStage.classList.remove("saving");
      // 哨兵必须是「无效」而不是空库快照：两边相等会跳过重绘，
      // 屏上留下上一科的卡，打字全丢进不存在的卡 id 里
      this.#structValid = false;
      // 筛选是「这一科里」的事：换科还留着旧关键词，手机上又只有一个被 CSS 藏掉的
      // 清筛按钮，看起来就像卡库被清空了
      if (this.#libTimer !== null) clearTimeout(this.#libTimer);
      this.#libTimer = null;
      this.#libQuery = "";
      this.#libChapter = null;
      this.#selecting = false;
      this.#selected.clear();
      this.#syncedFields.clear();
      // 翻页也从头开始：上一科翻到第 40 张，换了科还停在第 40 张只会是一片空白
      this.#feedIndex = 0;
      this.#feedIds = [];
      this.#feedEditing.clear();
      this.#editingCards.clear();
      this.#structuredEditCards.clear();
    }

    if (flags.home !== this.#home) {
      this.#home = flags.home;
      this.#structValid = false;
      resetScroll = true;
      // 回造卡台就收掉多选：再回来时不该还挂着一排勾
      if (this.#home) {
        this.#selecting = false;
        this.#selected.clear();
      }
    }
    this.pane.classList.toggle("home", this.#home);

    this.#subjects = subjects;
    this.#currentSid = currentSubjectId;
    // 选中的章由 main 喂进来；指向别科 / 已删的章 → 视为没选（见 #deckChapterId）
    this.#deckChapter = flags.noteChapter ?? null;
    this.#renderSubjectsIfChanged();
    this.#syncDeckHead();

    // 造卡台只在「科目 / 卡数 / 当前章」变了时重建；平时重绘不动它，草稿才留得住
    const deckKey = `${currentSubjectId ?? ""}:${this.#notebook()?.cards.length ?? 0}:${this.#deckChapterId() ?? ""}`;
    if (deckKey !== this.#deckKey) {
      this.#deckKey = deckKey;
      this.#renderDeck();
    }

    const book = this.#notebook();
    // 章被删了（本页删的、撤销的、别处改的）：筛选落空就当「全部」，别让列表看着像整库空了
    if (book && this.#libChapter && !chaptersOf(book).some((ch) => ch.id === this.#libChapter)) {
      this.#libChapter = null;
      this.#structValid = false;
    }

    const sameStructure = this.#structureMatches(book);
    // 背诵中不要被文本 / 星标保存打断；但结构真的变了（撤销删卡、建章、导入）要跟上
    if (!changed && this.#study && book && sameStructure) return;

    if (!sameStructure) {
      this.#renderContent(resetScroll);
    } else {
      this.#updateHead();
      // 列表不重建的那条路：文本还是要跟着库走，否则撤销之后屏上留着旧字
      if (book) this.#syncFields(book);
      // 文本改动 / 撤销合并可能改变重复组数（结构签名不含文本），同步一下工具栏查重按钮
      this.#syncSortTools();
    }
  }

  /** 把还没写回输入框的改动立刻提交（切科目 / 保存前调用） */
  flush(): void {
    this.#flushAll();
  }

  /** 卡库当前筛在哪一章（只读）；「全部」或这一章已经不在了 → null */
  activeChapterId(): string | null {
    const book = this.#notebook();
    return book ? this.#activeChapter(book)?.id ?? null : null;
  }

  /** 当前科里这个章节还在不在（章节可能是别处删了，跳转前先用它兜底） */
  hasChapter(chapterId: string): boolean {
    const book = this.#notebook();
    return Boolean(book && chaptersOf(book).some((ch) => ch.id === chapterId));
  }

  /**
   * 全局搜索跳转落到卡库：清掉页内搜索与章节筛选，重建列表，
   * 再把那一行滚进视野、闪一下边框。
   *
   * 调用方要先切好科目、等 setSubjects 跑完（本方法只在当前科上生效），
   * 并保证卡库页可见（桌面由 CSS 常显，手机要 notesView = "book"）。
   */
  locateCard(cardId: string): boolean {
    const book = this.#notebook();
    if (!book || !book.cards.some((card) => card.id === cardId)) return false;
    this.flush();
    this.#libQuery = "";
    if (this.#libInput) this.#libInput.value = "";
    this.#libChapter = null;
    this.#renderContent(true);
    if (this.#feedVirtual && this.#feedScroller) {
      // 虚拟窗口只挂了 ±3 页，目标卡可能不在当前窗口里：先按逻辑下标把窗口移过去再定位
      const idx = this.#feedEntries.findIndex((e) => e.card.id === cardId);
      if (idx >= 0) {
        this.#feedIndex = idx;
        this.#mountFeedWindow(this.#feedEntries, idx);
        const targetPage = this.#feedPageMap.get(idx);
        if (targetPage) this.#jumpFeedScrollTo(targetPage.offsetTop, idx);
      }
    }
    // 手机卡库：屏上真正在翻的是 .mm-lib-feed 那一层，它的行才是「看得见的那张」
    const feeding = this.pane.classList.contains("feeding");
    const searchRoot = feeding && this.#feedScroller ? this.#feedScroller : this.#libList;
    const row = [...searchRoot?.querySelectorAll<HTMLElement>(".mm-note-card[data-card-id]") ?? []].find(
      (el) => el.dataset.cardId === cardId,
    );
    if (!row) return false;
    const reveal = (): void => {
      row.scrollIntoView({ block: "center", inline: "nearest" });
    };
    requestAnimationFrame(reveal);
    // 卡库刚整块重建，字号 / 镜像层可能晚一帧才量好布局：再兜一帧
    requestAnimationFrame(() => requestAnimationFrame(reveal));
    row.classList.add("flash");
    row.addEventListener(
      "animationend",
      () => {
        row.classList.remove("flash");
      },
      { once: true },
    );
    return true;
  }

  // ─────────────────────────── 数据定位 ───────────────────────────

  #currentSubject(): Subject | null {
    if (!this.#currentSid) return null;
    return this.#subjects.find((s) => s.id === this.#currentSid) ?? null;
  }

  #notebook(): Note | null {
    const subject = this.#currentSubject();
    return subject ? notebookOf(subject) : null;
  }

  /** 当前筛选落到的那一章；「全部」或章节已被删 → null */
  #activeChapter(book: Note): NoteChapter | null {
    if (!this.#libChapter) return null;
    return chaptersOf(book).find((ch) => ch.id === this.#libChapter) ?? null;
  }

  /**
   * 卡库列表的「结构指纹」：只有真需要重排列表的变化才算变了——
   * 卡的顺序（id 序列）和类型（决定行里有哪些输入框）。
   * 星标不进这里：它为一张钮拆掉整个列表不值得（滚动位置、光标全丢），
   * 点星时自己改按钮，页头统计走 #updateHead()。
   * 章节名和卡上的归属要进：芯片、分组和按章背诵都靠它们。
   *
   * 逐项比、遇到不同就停，不拼整串：打字时每 220ms 都会走一趟，
   * 几百张卡拼字符串的分配比比较本身贵得多。
   */
  #structureMatches(note: Note | null): boolean {
    if (!this.#structValid) return false;
    if (!note) return this.#structEmpty;
    if (this.#structEmpty) return false;
    const chapters = chaptersOf(note);
    if (chapters.length !== this.#structChapters.length) return false;
    for (let i = 0; i < chapters.length; i += 1) {
      const ch = chapters[i]!;
      const prev = this.#structChapters[i]!;
      if (ch.id !== prev.id || ch.name !== prev.name) return false;
    }
    const cards = note.cards;
    if (cards.length !== this.#structCards.length) return false;
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i]!;
      const prev = this.#structCards[i]!;
      if (card.id !== prev.id || cardType(card) !== prev.type || (card.chapterId ?? "") !== prev.chapterId) {
        return false;
      }
    }
    return true;
  }

  #rememberStructure(note: Note | null): void {
    this.#structValid = true;
    this.#structEmpty = note === null;
    if (!note) {
      this.#structChapters = [];
      this.#structCards = [];
      return;
    }
    this.#structChapters = chaptersOf(note).map((ch) => ({ id: ch.id, name: ch.name }));
    this.#structCards = note.cards.map((card) => ({
      id: card.id,
      type: cardType(card),
      chapterId: card.chapterId ?? "",
    }));
  }

  #metaText(note: Note): string {
    const s = noteStats(note);
    if (s.cards === 0) return "还没有卡片";
    const bits = [`${s.cards} 张卡`];
    if (s.basic > 0) bits.push(`${s.basic} 问答`);
    if (s.cloze > 0) bits.push(`${s.cloze} 挖空`);
    if (s.holes > 0) bits.push(`${s.holes} 处挖空`);
    if (s.starred > 0) bits.push(`${s.starred} 星标`);
    if (s.doubleStarred > 0) bits.push(`${s.doubleStarred} 双星`);
    const chapters = chaptersOf(note).length;
    if (chapters > 0) bits.push(`${chapters} 章`);
    return bits.join(" · ");
  }

  #subjectMeta(subject: Subject): string {
    const book = notebookOf(subject);
    if (!book) return "还没记过";
    const s = noteStats(book);
    if (s.cards === 0) return "还没记过";
    const bits = [`${s.cards} 张`];
    if (s.cloze > 0) bits.push(`${s.cloze} 挖空`);
    if (s.starred > 0) bits.push(`★${s.starred}`);
    if (s.doubleStarred > 0) bits.push(`★★${s.doubleStarred}`);
    return bits.join(" · ");
  }

  /** 造卡台有效当前章：存在且在本科的章列表里才算，否则 null（= 还没选） */
  #deckChapterId(): string | null {
    const book = this.#notebook();
    if (!book || !this.#deckChapter) return null;
    return chaptersOf(book).some((ch) => ch.id === this.#deckChapter) ? this.#deckChapter : null;
  }

  /** 造卡台顶部章 chip 的文字与显隐 */
  #syncDeckChapterChip(): void {
    const subject = this.#currentSubject();
    const book = this.#notebook();
    const chapters = book ? chaptersOf(book) : [];
    const chapterId = this.#deckChapterId();
    const chapter = chapterId ? chapters.find((ch) => ch.id === chapterId) : null;
    this.#deckChapterChip.style.display = subject ? "" : "none";
    if (!subject) return;
    if (chapter) {
      const count = book ? cardsInChapter(book, chapter.id).length : 0;
      this.#deckChapterChip.textContent = `${chapter.name} · ${count} ▾`;
      this.#deckChapterChip.title = `新卡落进「${chapter.name}」，点这里换章节`;
    } else if (chapters.length === 0) {
      this.#deckChapterChip.textContent = "＋ 建第一个章";
      this.#deckChapterChip.title = "还没有章节，先建一个才能造卡";
    } else {
      this.#deckChapterChip.textContent = "选章节 ▾";
      this.#deckChapterChip.title = "先选一个章节，再开始造卡";
    }
  }

  /** 打开章节选择弹层：列各章 + 「＋ 新建章节…」；选中后通知 main 写视图态 */
  async #openDeckChapterPicker(): Promise<void> {
    const subject = this.#currentSubject();
    const book = this.#notebook();
    if (!subject) return;
    this.flush();
    const chapters = book ? chaptersOf(book) : [];
    const current = this.#deckChapterId();

    if (chapters.length === 0) {
      await this.#createChapterFlow();
      return;
    }

    const body = document.createElement("div");
    body.className = "mm-chapter-target";
    const group = `mm-deck-chapter-${Math.random().toString(36).slice(2, 8)}`;
    for (const ch of chapters) {
      const count = book ? cardsInChapter(book, ch.id).length : 0;
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = group;
      radio.value = ch.id;
      radio.checked = ch.id === current;
      const text = document.createElement("span");
      text.className = "mm-transfer-mode-label";
      text.textContent = `${ch.name} · ${count} 张`;
      row.append(radio, text);
      body.append(row);
    }

    const ok = await panelDialog({
      title: "选择造卡的章节",
      body,
      okText: "确定",
      focus: "cancel",
    });
    if (!ok) return;
    const checked = body.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`);
    if (!checked) return;
    this.#cb.onSelectDeckChapter?.(checked.value);
  }

  /** 「＋ 新建章节…」：问名字 → 建空章 → 选中它 */
  async #createChapterFlow(): Promise<void> {
    const sid = this.#currentSid;
    if (!sid) return;
    const name = await askText({
      title: "新建章节",
      placeholder: "例如：第九章 习概导论",
      okText: "创建",
    });
    if (!name?.trim()) return;
    const id = this.#cb.onCreateChapter?.(name.trim(), [], sid);
    if (!id) return;
    this.#cb.onSelectDeckChapter?.(id);
  }

  // ─────────────────────────── 造卡台 ───────────────────────────

  #syncDeckHead(): void {
    const subject = this.#currentSubject();
    this.#deckChip.textContent = subject ? `${subject.name} ▾` : "选择科目 ▾";
    const book = this.#notebook();
    this.#deckLib.textContent = `卡库 · ${book ? book.cards.length : 0}`;
    this.#deckLib.style.display = subject ? "" : "none";
    this.#sheetCount.textContent = String(this.#subjects.length);
    this.#syncDeckChapterChip();
  }

  /** 重建造卡台上的当前卡。草稿（没存过的字）会原样带回新卡里 */
  #renderDeck(): void {
    const host = this.#deckCardHost;
    if (this.#deckTimer !== null) window.clearTimeout(this.#deckTimer);
    this.#deckTimer = null;
    this.#deckStage.classList.remove("saving");
    this.#deckBusy = false;

    const subject = this.#currentSubject();
    if (!subject) {
      this.#deckFoot.style.display = "none";
      host.innerHTML = "";
      const empty = document.createElement("div");
      empty.className = "mm-deck-empty";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      const btn = document.createElement("button");
      btn.className = "mm-btn primary";
      if (this.#subjects.length > 0) {
        text.textContent = "先选一个科目，再开始造卡。";
        btn.textContent = "打开第一个科目";
        btn.addEventListener("click", () => this.#cb.onSelectSubject?.(this.#subjects[0]!.id));
      } else {
        text.textContent = "卡按科目各存一个卡库。\n先建一个科目，再开始造卡。";
        btn.textContent = "＋ 新建第一个科目";
        btn.addEventListener("click", () => this.#cb.onCreateSubject?.());
      }
      empty.append(text, btn);
      host.append(empty);
      return;
    }

    this.#deckFoot.style.display = "";

    // 必须先选章才能造卡：没选且本科还没章 → 引导建第一个章；有章没选 → 引导选章
    const deckChapter = this.#deckChapterId();
    if (!deckChapter) {
      // 可能正等着存卡动画收尾：把这次清理掉，草稿照旧带走
      if (this.#deckTimer !== null) window.clearTimeout(this.#deckTimer);
      this.#deckTimer = null;
      this.#deckStage.classList.remove("saving");
      this.#deckBusy = false;
      host.innerHTML = "";
      const empty = document.createElement("div");
      empty.className = "mm-deck-empty";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      const chapters = chaptersOf(this.#notebook() ?? ({} as Note));
      text.textContent =
        chapters.length === 0
          ? "这个科目还没有章节。\n先建一个章节，再开始造卡。"
          : "先选一个章节，再开始造卡。\n新卡会落进选中的章节。";
      const btns = document.createElement("div");
      btns.className = "mm-note-empty-actions";
      if (chapters.length === 0) {
        const b = document.createElement("button");
        b.className = "mm-btn primary";
        b.textContent = "＋ 新建章节";
        b.addEventListener("click", () => void this.#createChapterFlow());
        btns.append(b);
      } else {
        const b1 = document.createElement("button");
        b1.className = "mm-btn primary";
        b1.textContent = "选择章节";
        b1.addEventListener("click", () => void this.#openDeckChapterPicker());
        const b2 = document.createElement("button");
        b2.className = "mm-btn";
        b2.textContent = "＋ 新建章节";
        b2.addEventListener("click", () => void this.#createChapterFlow());
        btns.append(b1, b2);
      }
      empty.append(text, btns);
      host.append(empty);
      this.#deckSaveBtn.disabled = true;
      this.#deckImportBtn.disabled = true;
      return;
    }
    this.#deckImportBtn.disabled = false;

    // 没在存卡动画里就带走草稿：无关的数据变化不该让用户白打字
    const draft: Record<string, string> = {};
    if (!this.#deckSaved) {
      for (const ta of host.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
        draft[ta.dataset.slot!] = ta.value;
      }
    }

    const card = document.createElement("div");
    card.className = "mm-deck-card" + (this.#deckSaved ? " enter" : "");
    this.#deckSaved = false;

    const seg = document.createElement("div");
    seg.className = "mm-deck-seg";
    for (const [value, label] of [
      ["basic", "问答卡"],
      ["cloze", "挖空卡"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-deck-seg-btn";
      b.textContent = label;
      b.classList.toggle("on", this.#deckMode === value);
      b.addEventListener("click", () => {
        if (this.#deckMode === value || this.#deckBusy) return;
        const carry = this.#readDeckFields();
        this.#deckMode = value;
        this.#renderDeck();
        this.#seedDeckFields(carry);
      });
      seg.append(b);
    }

    const fields = document.createElement("div");
    fields.className = "mm-deck-fields";

    if (this.#deckMode === "basic") {
      const q = this.#deckArea("q", 1, "问什么？");
      q.classList.add("mm-deck-question");
      fields.append(
        q,
        this.#deckDivider("背面 · 答案"),
        this.#deckArea(
          "a",
          3,
          "写要点。答案里可用【关键词】标出背时想盯住的词；想遮住时才揭晓的内容用〖〗。",
        ),
      );
    } else {
      const ta = this.#deckArea(
        "t",
        3,
        "贴要背的原文，用（）圈住要背出的答案。",
      );
      const preview = document.createElement("div");
      preview.className = "mm-deck-preview";
      const refresh = (): void => {
        this.#fillClozePreview(preview, ta.value);
        this.#refreshDeckReady();
      };
      ta.addEventListener("input", refresh);
      fields.append(this.#deckDivider("挖空原文"), ta, preview);
      refresh();
    }

    const hint = document.createElement("div");
    hint.className = "mm-deck-hint";
    hint.textContent = "划一下存进卡库，或点下面的按钮";

    card.append(seg, fields, hint);
    host.innerHTML = "";
    host.append(card);

    // 恢复草稿：走 input 事件，预览 / 自适应高度 / 按钮状态一起跟上
    for (const [slot, value] of Object.entries(draft)) {
      const ta = card.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`);
      if (ta && value) {
        ta.value = value;
        ta.dispatchEvent(new Event("input"));
      }
    }

    // 首帧把自适应高度跑一遍：占位符两行的问题框不留半截（隐藏态 scrollHeight 为 0，跳过留给 rows）
    for (const ta of card.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
      ta.style.height = "auto";
      if (ta.scrollHeight > 0) ta.style.height = `${ta.scrollHeight}px`;
    }

    this.#bindDeckSwipe(card);
    this.#refreshDeckReady();
  }

  /** 分区头：小标签 + 拉通右缘的发丝线，把标题区和内容区分开 */
  #deckDivider(text: string): HTMLElement {
    const div = document.createElement("div");
    div.className = "mm-deck-divider";
    const label = document.createElement("span");
    label.textContent = text;
    div.append(label);
    return div;
  }

  #deckArea(slot: "q" | "a" | "t", rows: number, placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = "mm-deck-field";
    ta.dataset.slot = slot;
    ta.rows = rows;
    ta.placeholder = placeholder;
    ta.addEventListener("input", () => {
      // 自适应高度：内容长了卡就长，划动舞台自己会滚；合并到下一帧，避免每键读 scrollHeight 强制回流
      this.#scheduleGrow(ta);
      this.#refreshDeckReady();
    });
    return ta;
  }

  #growRaf = 0;
  #growTargets: HTMLTextAreaElement[] = [];

  #scheduleGrow(ta: HTMLTextAreaElement): void {
    if (!this.#growTargets.includes(ta)) this.#growTargets.push(ta);
    if (this.#growRaf) return;
    this.#growRaf = requestAnimationFrame(() => {
      this.#growRaf = 0;
      const targets = this.#growTargets;
      this.#growTargets = [];
      for (const t of targets) {
        if (!t.isConnected) continue;
        t.style.height = "auto";
        t.style.height = `${t.scrollHeight}px`;
        // 自适应高度：编辑卡的文字变长后，卡片行自己撑开，页面该滚就滚
        if (t.classList.contains("mm-grow-ta")) this.#growCardTextarea(t);
      }
    });
  }

  /** 翻页里处于编辑态的那张（以及桌面长列表里所有编辑行）的 textarea 补量一次高度 */
  #growEditingCards(): void {
    const targets = this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-grow-ta");
    for (const ta of targets) this.#scheduleGrow(ta);
  }

  /** 编辑卡 textarea 随内容长高后：让高亮镜像层的几何缓存作废，下一帧重量一次 */
  #growCardTextarea(ta: HTMLTextAreaElement): void {
    if (isPhone()) return;
    const area = this.#kwAreas.get(ta);
    if (!area) return;
    area.geoStamp = -1;
    this.#queueKeywordGeometry(area);
  }

  #readDeckFields(): { question: string; answer: string } {
    const val = (slot: string): string =>
      this.#deckCardHost.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`)?.value ?? "";
    if (this.#deckMode === "cloze") return { question: "", answer: val("t").trim() };
    return { question: val("q").trim(), answer: val("a").trim() };
  }

  /** 换卡片类型时把已写的字带过去，别让用户白打 */
  #seedDeckFields(carry: { question: string; answer: string }): void {
    const fill = (slot: string, value: string): void => {
      if (!value) return;
      const ta = this.#deckCardHost.querySelector<HTMLTextAreaElement>(`[data-slot="${slot}"]`);
      if (!ta) return;
      ta.value = value;
      ta.dispatchEvent(new Event("input"));
    };
    if (this.#deckMode === "cloze") {
      fill("t", [carry.question, carry.answer].filter(Boolean).join("\n"));
    } else {
      fill("a", carry.answer || carry.question);
    }
  }

  #fillClozePreview(preview: HTMLElement, text: string): void {
    preview.innerHTML = "";
    const holes = findHoles(text);
    const tip = (msg: string): void => {
      const span = document.createElement("span");
      span.className = "mm-deck-preview-tip";
      span.textContent = msg;
      preview.append(span);
    };

    if (!text.trim()) {
      tip("预览：写上原文，这里会显示挖空效果。");
      return;
    }
    if (holes.length === 0) {
      tip("还没挖空：用（）把要背的词圈起来。");
    }

    appendClozeText(preview, text, {
      revealed: () => true,
      blank: false,
    });
  }

  #refreshDeckReady(): void {
    let has = false;
    for (const ta of this.#deckCardHost.querySelectorAll<HTMLTextAreaElement>("textarea[data-slot]")) {
      if (ta.value.trim()) {
        has = true;
        break;
      }
    }
    this.#deckSaveBtn.disabled = !has || this.#deckBusy || !this.#deckChapterId();
  }

  /**
   * 存一张：dir = -1 左划 / 1 右划 / 0 点保存（往上收）。
   * 先让这张卡飞出去，动画完再落库——落库会整卡重渲染，先飞才能看见。
   */
  #commitDeck(dir: -1 | 0 | 1): boolean {
    if (this.#deckBusy) return false;
    const sid = this.#currentSid;
    if (!sid) return false;
    const { question, answer } = this.#readDeckFields();
    if (!question && !answer) return false;
    const chapterId = this.#deckChapterId();
    if (!chapterId) return false;
    this.#deckBusy = true;
    this.#deckSaveBtn.disabled = true;

    const card = this.#deckCardHost.querySelector<HTMLElement>(".mm-deck-card");
    this.#deckStage.classList.add("saving");
    if (card) {
      card.style.transition = "none";
      card.classList.add(dir === 0 ? "out-up" : dir < 0 ? "out-left" : "out-right");
    }

    // 科目认这一刻的：动画期间用户可能已经点了别的科，落卡不能跟着跑
    this.#deckTimer = window.setTimeout(() => {
      this.#deckTimer = null;
      if (this.#currentSid !== sid || this.#deckChapterId() !== chapterId || !this.pane.isConnected) {
        this.#deckBusy = false;
        this.#deckSaved = false;
        this.#deckStage.classList.remove("saving");
        return;
      }
      this.#deckSaved = true;
      this.#cb.onSaveCard?.(question, answer, this.#deckMode, sid, chapterId);
      // onSaveCard 会触发主应用同步 → setSubjects → 重建造卡台。
      // 万一调用方没刷，这里兜底清场；保持 deckSaved，让 renderDeck 走存卡后路径（不捡旧草稿）
      if (this.#deckSaved) this.#renderDeck();
    }, 200);
    return true;
  }

  /** 划卡手势：从卡的空白处（非输入框 / 按钮）横向拖，过线或快甩就存 */
  #bindDeckSwipe(card: HTMLElement): void {
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let tracking = false;
    // 手势意图：竖向交给原生滚动，横向才转卡片。斜着划时先定轴，别让滚动带出歪斜
    let axis: "x" | "y" | null = null;

    const springBack = (): void => {
      card.style.transform = "";
      card.style.transition = "";
    };

    const detach = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };

    const stop = (): void => {
      tracking = false;
      detach();
    };

    const onMove = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      // 列表重画把这张卡换掉了：收摊，别攥着旧卡继续算
      if (!card.isConnected) {
        stop();
        return;
      }
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!axis) {
        if (Math.hypot(dx, dy) < 8) return;
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      }
      if (axis !== "x") return;
      card.style.transform = `translateX(${dx}px) rotate(${dx * 0.04}deg)`;
    };

    const onUp = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      stop();
      const dx = e.clientX - startX;
      const dt = performance.now() - startT;
      const width = card.offsetWidth || 320;
      const far = Math.abs(dx) > Math.min(110, width * 0.28);
      const flick = Math.abs(dx) > 44 && dt < 220;
      if (axis !== "x" || !card.isConnected || (!far && !flick)) {
        springBack();
        return;
      }
      // 空白卡存不进去：commit 会原地返回，卡还歪在半路，这里必须扶正
      if (!this.#commitDeck(dx < 0 ? -1 : 1)) springBack();
    };

    // 系统把手势抢走（来电、通知）等价于松手前被打断：扶正
    const onCancel = (e: PointerEvent): void => {
      if (!tracking || e.pointerId !== pointerId) return;
      stop();
      springBack();
    };

    card.addEventListener("pointerdown", (e) => {
      if (this.#deckBusy || !e.isPrimary) return;
      // 输入框 / 按钮上的按下是打字和点击，不是划卡
      if ((e.target as HTMLElement).closest("textarea, input, button, select")) return;
      // 上一次手势没收到 up（合成事件 / 系统打断）时卡可能还歪着：新的一按先复位
      springBack();
      tracking = true;
      axis = null;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startT = performance.now();
      try {
        card.setPointerCapture(e.pointerId);
      } catch {
        // 合成事件没有活跃 pointer：move / up 由下面挂在 window 上的监听兜住
      }
      card.style.transition = "none";
      // 挂在 window 上而不是卡上：指针挪出卡（甚至划到操作条上）也不会丢 up
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  }

  // ─────────────────────────── 科目弹层 ───────────────────────────

  #openSubjectSheet(): void {
    if (!this.#sheetWrap.hidden) return;
    this.#sheetOpener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.#sheetWrap.hidden = false;
    // 登记进统一浮层栈：科目弹层盖在背诵/别的浮层上面时，Esc 和返回键都先关它
    this.#sheetLayerId = pushLayer(() => this.#closeSubjectSheet());
    // 列表平时不建（见 #renderSubjects）：打开这一下才补上当前科目和卡数
    if (this.#sheetStale) this.#renderSubjects();
    // 焦点紧接着收进弹层：放在 rAF 里会让「刚打开就 Tab」落到遮罩背后的页面
    this.#sheetCloseBtn?.focus();
    requestAnimationFrame(() => {
      if (!this.#sheetWrap.hidden) this.#sheetWrap.classList.add("open");
    });
  }

  /** 返回键用：弹层开着就收掉。收了返回 true */
  closeSubjectSheet(): boolean {
    if (this.#sheetWrap.hidden) return false;
    this.#closeSubjectSheet();
    return true;
  }

  #closeSubjectSheet(): void {
    if (this.#sheetWrap.hidden) return;
    if (this.#sheetLayerId !== null) {
      removeLayer(this.#sheetLayerId);
      this.#sheetLayerId = null;
    }
    this.#sheetWrap.classList.remove("open");
    this.#sheetWrap.hidden = true;
    const opener = this.#sheetOpener;
    this.#sheetOpener = null;
    if (opener?.isConnected) opener.focus();
  }

  #renderSubjects(): void {
    this.#sheetCount.textContent = String(this.#subjects.length);
    // 弹层没开着就不建：这函数是每趟渲染（改一张卡、切一次页签）都会跑到的，
    // 而科目列表只有在用户点「换科目」时才看得见。开弹层时补一次（见 #openSubjectSheet）。
    if (this.#sheetWrap.hidden) {
      this.#sheetStale = true;
      return;
    }
    this.#sheetStale = false;
    const list = this.#sheetList;
    list.innerHTML = "";

    if (this.#subjects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-notes-empty";
      empty.textContent = "还没有科目。\n点「＋ 新建科目」开始。";
      list.append(empty);
      this.#subjectsSig = subjectsSig(this.#currentSid, []);
      return;
    }

    // 统计文字算一次，既给行用也给指纹用（#subjectMeta 要数卡片，别算两遍）
    const metas = this.#subjects.map((s) => this.#subjectMeta(s));
    for (const [i, subject] of this.#subjects.entries()) {
      list.append(this.#subjectRow(subject, metas[i]!));
    }
    this.#subjectsSig = subjectsSig(
      this.#currentSid,
      this.#subjects.map((s, i) => ({ id: s.id, name: s.name, meta: metas[i]! })),
    );
  }

  /**
   * 科目弹层那一串 DOM：看得见的内容没变就别重画
   *
   * 每趟渲染（改一张卡、切一次页签）都会走到这儿，但弹层里的行只有三样看得见：
   * 科目名、那段统计、当前科目的高亮。三样都没变，重画出来的 DOM 跟上一趟一模一样。
   *
   * 只在弹层开着的时候算指纹：关着时列表本来就不建（见 #renderSubjects），
   * 这会儿给每门科目数一遍卡片是白数。
   */
  #renderSubjectsIfChanged(): void {
    if (this.#sheetWrap.hidden) {
      this.#renderSubjects();
      return;
    }
    if (this.#currentSubjectsSig() === this.#subjectsSig) return;
    this.#renderSubjects();
  }

  /** 科目弹层现在看得见的内容的指纹（名字 / 统计 / 当前科目高亮） */
  #currentSubjectsSig(): string {
    return subjectsSig(
      this.#currentSid,
      this.#subjects.map((s) => ({ id: s.id, name: s.name, meta: this.#subjectMeta(s) })),
    );
  }

  #subjectRow(subject: Subject, metaText: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-subject-item" + (subject.id === this.#currentSid ? " active" : "");
    row.dataset.subjectId = subject.id;

    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-subject-pick";
    if (subject.id === this.#currentSid) pick.setAttribute("aria-current", "true");

    const title = document.createElement("span");
    title.className = "mm-subject-title";
    title.textContent = subject.name;

    const meta = document.createElement("span");
    meta.className = "mm-subject-meta";
    meta.textContent = metaText;

    pick.append(title, meta);
    pick.addEventListener("click", () => {
      this.flush();
      this.#closeSubjectSheet();
      this.#cb.onSelectSubject?.(subject.id);
    });
    row.append(pick);

    const more = document.createElement("button");
    more.type = "button";
    more.className = "mm-subject-more";
    more.textContent = "⋯";
    more.setAttribute("aria-label", `${subject.name} 的更多操作`);
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#cb.onSubjectMenu?.(subject.id, more);
    });
    row.append(more);

    return row;
  }

  // ─────────────────────────── 内容路由 ───────────────────────────

  #renderContent(resetScroll = false): void {
    this.#hideMarkFloat();
    // 整块换内容会把滚动位置冲回 0：先记下来，等新内容建好再放回去。
    // 换科 / 换章是整屏换内容，滚动本来就该从头开始，不记。
    // ★ 加星 / 取消星标挪的是卡，视角不动（2026-12-07 用户定的口径）：
    //   列表重画后把滚动位置原样放回去，用户眼前那一屏不被拽走。
    const keepScroll = resetScroll ? 0 : this.#content.scrollTop;
    // 换科 / 换章是整屏换内容，滚动从头开始；改卡、删卡这类列表重建留在原位
    if (resetScroll) this.#content.scrollTop = 0;
    // 整块内容要换成新的：手上那场拖拽的监听和自动滚动先收掉，别留下挂死的 #cardDrag
    this.#abortDrag();
    this.#content.innerHTML = "";
    this.#titleEl = null;
    this.#metaEl = null;
    // 列表容器要被换成新的了：旧引用一律作废，防抖里那条待渲染的定时器也不能再动它
    if (this.#libTimer !== null) clearTimeout(this.#libTimer);
    this.#libTimer = null;
    this.#libList = null;
    this.#libInput = null;
    this.#libCount = null;
    // 章节条每次整条重画，旧的勾选计数 / 按钮引用一律作废
    this.#pickCountEl = null;
    this.#pickCreateBtn = null;
    this.#pickAssignBtn = null;
    this.#pickTransferBtn = null;
    // 手机卡库翻页容器同样整块换掉，旧引用作废
    this.#feedHost = null;
    this.#feedScroller = null;
    this.#feedProgressEl = null;
    this.#feedHintEl = null;
    this.#feedIds = [];
    this.#feedEntries = [];
    this.#feedVirtual = false;
    this.#feedPageMap.clear();
    this.#feedTopSpacer = null;
    this.#feedBottomSpacer = null;
    if (this.#feedScrollRaf) cancelAnimationFrame(this.#feedScrollRaf);
    this.#feedScrollRaf = 0;
    this.#feedRO?.disconnect();
    this.#feedRO = null;
    if (this.#feedFitRaf) cancelAnimationFrame(this.#feedFitRaf);
    this.#feedFitRaf = 0;

    const subject = this.#currentSubject();
    const book = this.#notebook();
    // 手机上背诵时收起造卡台，把整屏留给卡片
    this.#setModeClass("studying", Boolean(this.#study && book));
    // 翻页只在手机上接管，而且得等卡库真的画出来（见 #renderEditor）：
    // 背诵 / 没有科目 / 没有卡库这三条路都没有翻页容器，挂着 .feeding 会误收底栏
    this.#setModeClass("feeding", false);
    this.pane.classList.toggle("searching", false);
    this.#feedSearchOpen = false;

    if (this.#study && book) {
      this.#rememberStructure(book);
      this.#renderStudy(book);
      return;
    }

    if (!subject) {
      this.#study = null;
      this.#rememberStructure(null);
      this.#renderNoSubject();
      return;
    }

    if (!book) {
      this.#study = null;
      this.#rememberStructure(null);
      this.#renderEmptyBook(subject);
      return;
    }

    this.#rememberStructure(book);
    this.#renderEditor(subject, book);
    // 位置放回去：改卡、删卡、加星、撤销这些重建不该把正在看的那一行甩走
    if (keepScroll > 0) this.#content.scrollTop = keepScroll;
  }

  #renderNoSubject(): void {
    const wrap = document.createElement("div");
    wrap.className = "mm-note-empty-state";

    const icon = document.createElement("div");
    icon.className = "mm-note-empty-icon";
    icon.textContent = "🗂";

    const text = document.createElement("div");
    text.className = "mm-note-empty-text";

    if (this.#subjects.length > 0) {
      text.textContent = "选一个科目，看它的卡库。";
      const open = document.createElement("button");
      open.className = "mm-btn primary";
      open.textContent = "打开第一个科目";
      open.addEventListener("click", () => this.#cb.onSelectSubject?.(this.#subjects[0]!.id));
      wrap.append(icon, text, open);
    } else {
      text.textContent = "卡按科目各存一个卡库。\n问答卡和挖空卡可以混着放。";
      const create = document.createElement("button");
      create.className = "mm-btn primary";
      create.textContent = "＋ 新建第一个科目";
      create.addEventListener("click", () => this.#cb.onCreateSubject?.());
      wrap.append(icon, text, create);
    }

    this.#content.append(wrap);
  }

  /** 科目在、卡库还没建（一张卡都没记过） */
  #renderEmptyBook(subject: Subject): void {
    const head = this.#bookHead(subject, null);
    const empty = document.createElement("div");
    empty.className = "mm-note-empty-state";
    const text = document.createElement("div");
    text.className = "mm-note-empty-text";
    text.textContent = "这个科目的卡库还是空的。\n先在页头「＋ 新建章节」建一个章节，再往章节里造卡。";
    const row = document.createElement("div");
    row.className = "mm-note-empty-actions";

    const b1 = document.createElement("button");
    b1.className = "mm-btn primary";
    b1.textContent = "＋ 问答卡";
    b1.addEventListener("click", () => this.#addCard("basic"));

    const b2 = document.createElement("button");
    b2.className = "mm-btn";
    b2.textContent = "＋ 挖空卡";
    b2.addEventListener("click", () => this.#addCard("cloze"));

    const b3 = document.createElement("button");
    b3.className = "mm-btn";
    b3.textContent = "⇪ 粘贴导入";
    b3.addEventListener("click", () => {
      this.flush();
      this.#cb.onImport?.(this.#libChapter ?? this.#deckChapterId());
    });

    const b4 = document.createElement("button");
    b4.className = "mm-btn";
    b4.textContent = "＋ 新建章节";
    b4.addEventListener("click", () => void this.#createChapterFlow());

    row.append(b4, b1, b2, b3);
    empty.append(text, row);
    this.#content.append(head, empty);
  }

  /**
   * 结构没变、文本却可能被外面换过（撤销/重做把整块库盖回来、粘贴导入）时，
   * 列表不会重建 —— 屏上就留着上一次打的字，库里已经是旧值，两边各说各话。
   * 这里按库里的值把输入框补回去。压着还没回写的那张卡跳过：
   * 它正等着 220ms 定时器把用户手里的字交给主应用，盖回去等于吞字。
   */
  #syncFields(note: Note): void {
    // 只对内容真的变过的卡查 DOM；几百张卡的库每敲一次字都整棵子树找一遍的话手就顿住
    let rows: Map<string, HTMLElement> | null = null;
    for (const card of note.cards) {
      if (this.#pending.has(card.id)) continue;
      const prev = this.#syncedFields.get(card.id);
      if (prev && prev.question === card.question && prev.answer === card.answer) continue;
      if (!rows) {
        rows = new Map<string, HTMLElement>();
        // 只查桌面编辑列表的直接子行：手机翻页的 .mm-feed-reader 也带 .mm-note-card 和同一 cardId，
        // 混查会让它把桌面输入行覆盖掉，结果改了库里、桌面框里的字却没写回
        const scope = this.#libList ?? this.#content;
        for (const row of scope.querySelectorAll<HTMLElement>(".mm-note-card")) {
          if (row.classList.contains("mm-feed-reader") || row.classList.contains("mm-lib-reader")) continue;
          if (row.dataset.cardId) rows.set(row.dataset.cardId, row);
        }
      }
      const row = rows.get(card.id);
      this.#syncedFields.set(card.id, { question: card.question, answer: card.answer });
      if (!row) continue;
      for (const field of ["question", "answer"] as const) {
        if (field === "answer" && row.dataset.answerMode === "layered") {
          this.#layerSyncers.get(row)?.(card.answer);
          continue;
        }
        const el = row.querySelector(`[data-field="${field}"]`);
        if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement)) continue;
        if (el.value === card[field]) continue;
        el.value = card[field];
        const area = el instanceof HTMLTextAreaElement ? this.#kwAreas.get(el) : undefined;
        if (area) {
          area.sync();
          area.refresh();
        } else if (field === "answer") {
          const countEl = row.querySelector(".mm-cloze-count");
          if (countEl) countEl.textContent = `${countHoles(el.value)} 处挖空`;
        }
      }
    }
    // 删掉的卡不能一直留在表里：卡库越用越大时这张表会只涨不降。
    // 只有表比卡多时才建 alive 集合，平时打字不白分配一个 Set。
    if (this.#syncedFields.size > note.cards.length) {
      const alive = new Set(note.cards.map((card) => card.id));
      for (const id of this.#syncedFields.keys()) {
        if (!alive.has(id)) this.#syncedFields.delete(id);
      }
    }
  }

  #updateHead(): void {
    const subject = this.#currentSubject();
    if (!subject) return;
    // 文本没变就别写：setSubjects 每次状态变化都走这里（打字防抖、点星、选中），
    // 而 textContent 一写就是一次 DOM 变更，页头那行统计还会连带量一次不换行的宽度。
    if (this.#titleEl && this.#titleEl.textContent !== subject.name) {
      this.#titleEl.textContent = subject.name;
    }
    const book = this.#notebook();
    if (this.#metaEl) {
      const meta = book ? this.#metaText(book) : "还没记过";
      if (this.#metaEl.textContent !== meta) this.#metaEl.textContent = meta;
    }
  }

  // ─────────────────────────── 编辑视图 ───────────────────────────

  /** 卡库页头：← 返回造卡台 + 科目名 + 统计 + 导入 / 背诵 */
  #bookHead(subject: Subject, book: Note | null): HTMLElement {
    const head = document.createElement("header");
    head.className = "mm-note-head";

    const heading = document.createElement("div");
    heading.className = "mm-note-heading";

    const kickerRow = document.createElement("div");
    kickerRow.className = "mm-note-kicker-row";

    const back = document.createElement("button");
    back.type = "button";
    back.className = "mm-note-back";
    back.title = "回造卡台";
    // 翻页模式页头只留箭头（CSS 藏掉后半截），桌面照旧显示四个字
    const backMark = document.createElement("span");
    backMark.className = "mm-note-back-mark";
    backMark.textContent = "‹";
    const backText = document.createElement("span");
    backText.className = "mm-note-back-text";
    backText.textContent = " 造卡";
    back.append(backMark, backText);
    back.addEventListener("click", () => this.#cb.onBackToHome?.());

    const kicker = document.createElement("div");
    kicker.className = "mm-note-kicker";
    kicker.textContent = "卡库";

    kickerRow.append(back, kicker);

    const titleRow = document.createElement("div");
    titleRow.className = "mm-note-title-row";

    this.#titleEl = document.createElement("h2");
    this.#titleEl.className = "mm-note-title";
    this.#titleEl.textContent = subject.name;

    const renameBtn = document.createElement("button");
    renameBtn.className = "mm-card-icon-btn";
    renameBtn.textContent = "✎";
    renameBtn.title = "重命名科目";
    renameBtn.addEventListener("click", (e) => {
      // 别顺着冒泡去开科目弹层（整行是换科入口，见下）
      e.stopPropagation();
      this.#cb.onRenameSubject?.(subject.id);
    });

    // 手机卡库：点科目名换科目。造卡台那颗科目芯片在卡库页够不着，
    // 换科得先回造卡台再点一下；桌面不设，左侧导轨本来就常开
    const switchMark = document.createElement("span");
    switchMark.className = "mm-note-title-switch";
    switchMark.textContent = "▾";
    switchMark.setAttribute("aria-hidden", "true");

    titleRow.append(this.#titleEl, switchMark, renameBtn);
    titleRow.addEventListener("click", () => {
      if (!isPhone()) return;
      this.#openSubjectSheet();
    });

    this.#metaEl = document.createElement("div");
    this.#metaEl.className = "mm-note-meta";
    this.#metaEl.textContent = book ? this.#metaText(book) : "还没记过";

    heading.append(kickerRow, titleRow, this.#metaEl);

    const actions = document.createElement("div");
    actions.className = "mm-note-head-actions";

    const chapter = book ? this.#activeChapter(book) : null;

    const importBtn = document.createElement("button");
    importBtn.className = "mm-btn";
    importBtn.textContent = "⇪ 粘贴导入";
    importBtn.title = chapter
      ? `把讲义原文切成卡片，归进「${chapter.name}」`
      : "把讲义原文切成卡片（有选中的造卡章则归该章，否则放未分章，不会丢卡）";
    importBtn.disabled = !book;
    importBtn.addEventListener("click", () => {
      this.flush();
      // 章节视图里导入的卡直接归这一章；「全部」时归当前选中的章
      this.#cb.onImport?.(chapter?.id ?? this.#deckChapterId());
    });

    const scopeCount = !book ? 0 : book.cards.length;
    const studyCount = chapter ? cardsInChapter(book!, chapter.id).length : scopeCount;

    const studyBtn = document.createElement("button");
    studyBtn.className = "mm-btn primary";
    studyBtn.textContent = "▶ 背诵";
    studyBtn.disabled = scopeCount === 0;
    studyBtn.title =
      chapter && book
        ? `背「${chapter.name}」的 ${studyCount} 张，或选其他范围`
        : "选择背诵范围：整科或某一章";
    studyBtn.addEventListener("click", () => {
      this.flush();
      const target = this.#notebook();
      if (target) void this.#pickStudyScope(target);
    });

    const summary = this.#reviewSummaryForScope(this.#libChapter);
    const dueBtn = document.createElement("button");
    dueBtn.className = "mm-btn mm-review-due-btn";
    dueBtn.dataset.role = "review-due";
    dueBtn.textContent = summary.due > 0 ? `今日回炉 (${summary.due})` : "今日回炉";
    dueBtn.title =
      summary.due > 0
        ? `今天到期的回炉卡 ${summary.due} 张（固定阶梯 1天→3天→7天→15天，不打分）`
        : summary.unenrolled > 0
          ? "当前范围还没有到期卡；点这里可把未入池的卡加入计划开始第 1 轮"
          : "今天到期的卡已处理完；已入池的卡会在下次排期日出现";
    dueBtn.disabled = !book || (summary.due === 0 && summary.unenrolled === 0);
    dueBtn.addEventListener("click", () => void this.#startDueReviewFlow());

    const stuckPoolBtn = document.createElement("button");
    stuckPoolBtn.className = "mm-btn mm-review-stuck-btn";
    stuckPoolBtn.dataset.role = "review-stuck-pool";
    stuckPoolBtn.textContent = `顽固卡 (${summary.stuck})`;
    stuckPoolBtn.title = `回炉时卡过壳、还没消化完的卡（当前 ${summary.stuck} 张），可主动加练；点「想起来了」会逐步走出顽固池`;
    stuckPoolBtn.disabled = !book || summary.stuck === 0;
    stuckPoolBtn.addEventListener("click", () => this.#startStuckReviewFlow());

    const newChapterBtn = document.createElement("button");
    newChapterBtn.className = "mm-btn";
    newChapterBtn.textContent = "＋ 新建章节";
    newChapterBtn.title = "新建一个章节";
    newChapterBtn.addEventListener("click", () => void this.#createChapterFlow());

    actions.append(importBtn, newChapterBtn, dueBtn, stuckPoolBtn, studyBtn);

    // 手机翻页模式的页头工具：搜索框默认收起，勾选归章也收成一颗图标，
    // 页头只留一行，把屏高让给卡片（CSS 只在 .feeding 里显示它们）
    const feedTools = document.createElement("div");
    feedTools.className = "mm-feed-tools";

    const searchBtn = document.createElement("button");
    searchBtn.type = "button";
    searchBtn.className = "mm-card-icon-btn mm-feed-tool";
    searchBtn.title = "搜这一科的卡";
    searchBtn.setAttribute("aria-label", "搜这一科的卡");
    searchBtn.append(this.#magnifierIcon());
    searchBtn.addEventListener("click", () => {
      this.#feedSearchOpen = !this.#feedSearchOpen;
      if (this.#feedSearchOpen) {
        this.pane.classList.add("searching");
        this.#libInput?.focus();
        return;
      }
      // 收起：带着字的筛选一并清掉，免得留着一个看不见的筛选
      if (this.#libQuery) {
        this.#libQuery = "";
        if (this.#libInput) this.#libInput.value = "";
        const target = this.#notebook();
        if (target) this.#renderList(target);
      }
      this.pane.classList.remove("searching");
    });

    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.className = "mm-card-icon-btn mm-feed-tool";
    pickBtn.textContent = "☑";
    pickBtn.title = "勾几张卡，给它们起个章节名";
    pickBtn.setAttribute("aria-label", pickBtn.title);
    pickBtn.addEventListener("click", () => this.#enterSelection());

    const dedupeTool = document.createElement("button");
    dedupeTool.type = "button";
    dedupeTool.className = "mm-card-icon-btn mm-feed-tool mm-dedupe-feed-btn";
    dedupeTool.textContent = "查";
    const initDupCount = this.#duplicateGroupCount(book ?? null);
    dedupeTool.style.display = initDupCount > 0 ? "" : "none";
    dedupeTool.title = "查重合并重复卡（保留导图挂接）";
    dedupeTool.setAttribute("aria-label", dedupeTool.title);
    dedupeTool.addEventListener("click", () => void this.#openDedupeMergeDialog());

    const sortTool = document.createElement("button");
    sortTool.type = "button";
    sortTool.className = "mm-card-icon-btn mm-feed-tool mm-sort-star-btn";
    sortTool.textContent = "⇅";
    sortTool.title = "按星标数整理：双星标 → 星标 → 没星，同档保持原顺序";
    sortTool.setAttribute("aria-label", sortTool.title);
    sortTool.disabled = !book || !book.cards.some((c) => c.star);
    sortTool.addEventListener("click", () => {
      this.flush();
      this.#cb.onSortCardsByStar?.(this.#owningSid());
    });

    feedTools.append(searchBtn, dedupeTool, sortTool, pickBtn);
    actions.prepend(feedTools);
    head.append(heading, actions);
    return head;
  }

  /** 放大镜（页头那颗搜索开关）：内联 SVG，不指望 emoji 字体 */
  #magnifierIcon(): SVGSVGElement {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "20");
    svg.setAttribute("height", "20");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("aria-hidden", "true");
    const lens = document.createElementNS(ns, "circle");
    lens.setAttribute("cx", "11");
    lens.setAttribute("cy", "11");
    lens.setAttribute("r", "6.5");
    const handle = document.createElementNS(ns, "path");
    handle.setAttribute("d", "M20 20l-4.6-4.6");
    svg.append(lens, handle);
    return svg;
  }

  /** 「开始背诵」弹层：整科（一键全章）或某一章 */
  async #pickStudyScope(book: Note): Promise<void> {
    const chapters = chaptersOf(book);
    if (book.cards.length === 0) {
      await alertDialog("这个卡库还没有卡片。回造卡台做几张再来背。", "没法开始背诵");
      return;
    }
    const body = document.createElement("div");
    body.className = "mm-chapter-target";
    const group = `mm-study-scope-${Math.random().toString(36).slice(2, 8)}`;
    const options: Array<{ id: string | null; label: string; count: number }> = [
      { id: null, label: "整科 · 所有章节", count: book.cards.length },
      ...chapters.map((ch) => ({
        id: ch.id,
        label: ch.name,
        count: cardsInChapter(book, ch.id).length,
      })),
    ];
    options.forEach((opt, i) => {
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = group;
      radio.value = opt.id ?? "";
      radio.checked = opt.id === this.#libChapter || (!this.#libChapter && i === 0);
      const text = document.createElement("span");
      text.className = "mm-transfer-mode-label";
      text.textContent = `${opt.label} · ${opt.count} 张`;
      row.append(radio, text);
      body.append(row);
    });
    const ok = await panelDialog({
      title: "选择背诵范围",
      body,
      okText: "开始背诵",
      focus: "cancel",
    });
    if (!ok) return;
    const checked = body.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`);
    if (!checked) return;
    const chapterId = checked.value === "" ? null : checked.value;
    const fresh = this.#notebook() ?? book;
    void this.#startStudy(fresh, chapterId);
  }

  // ─────────────────────────── 回炉背诵（固定阶梯，无掌握度评分） ───────────────────────────

  #reviewSummaryForScope(chapterId: string | null): {
    due: number;
    stuck: number;
    unenrolled: number;
    tomorrow?: number;
  } {
    return this.#cb.onReviewSummary?.(this.#owningSid(), chapterId) ?? { due: 0, stuck: 0, unenrolled: 0 };
  }

  /** 点「今日回炉」：有到期的直接开背；没到期但有未入池卡 → 询问是否加入计划后开背 */
  async #startDueReviewFlow(): Promise<void> {
    const note = this.#notebook();
    if (!note) return;
    this.flush();
    const chapterId = this.#libChapter;
    const summary = this.#reviewSummaryForScope(chapterId);
    if (summary.due > 0) {
      this.#startReviewQueueSession(note, "due");
      return;
    }
    if (summary.unenrolled > 0) {
      const scopeText = chapterId
        ? `本章（${chaptersOf(note).find((ch) => ch.id === chapterId)?.name ?? ""}）`
        : "本科全部";
      const batch = Math.min(DEFAULT_DAILY_NEW_CARDS, summary.unenrolled);
      const tomorrowBase = summary.tomorrow ?? 0;
      let limit: number | undefined = undefined;
      if (summary.unenrolled > batch) {
        // 未入池超过每日建议批量：默认给星标优先的小批入池，也允许取消勾选一次全加（不强制限额）
        const body = document.createElement("div");
        const p = document.createElement("p");
        p.style.margin = "0 0 10px";
        p.style.lineHeight = "1.6";
        p.textContent =
          `${scopeText}还有 ${summary.unenrolled} 张卡没入池。首轮间隔是 1 天，全部今天入池意味着明天至少 ${tomorrowBase + summary.unenrolled} 张到期。`;
        const label = document.createElement("label");
        label.style.display = "flex";
        label.style.alignItems = "flex-start";
        label.style.gap = "8px";
        label.style.cursor = "pointer";
        label.style.lineHeight = "1.5";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = true;
        const labelText = document.createElement("span");
        labelText.textContent = `本次先加 ${batch} 张（按 ★★ / ★ 星标优先挑选；取消勾选则全部 ${summary.unenrolled} 张一次加入）`;
        label.append(cb, labelText);
        const tip = document.createElement("p");
        tip.style.margin = "10px 0 0";
        tip.style.color = "var(--dim)";
        tip.style.fontSize = "13px";
        const syncTip = (): void => {
          limit = cb.checked ? batch : undefined;
          const batchNow = cb.checked ? batch : summary.unenrolled;
          tip.textContent =
            `预计明天到期约 ${tomorrowBase + batchNow} 张（已排 ${tomorrowBase} 张 + 本批 ${batchNow} 张；本批今天无论想起还是卡壳，下次都排在明天）。`;
        };
        cb.addEventListener("change", syncTip);
        syncTip();
        body.append(p, label, tip);
        const ok = await panelDialog({
          title: "开始回炉计划",
          body,
          okText: "加入并开背",
          cancelText: "再看看",
          focus: "ok",
        });
        if (!ok) return;
      } else {
        const ok = await confirmDialog({
          title: "开始回炉计划",
          message:
            `${scopeText}还有 ${summary.unenrolled} 张卡没加入回炉计划。现在把它们加入「今日回炉」开始第 1 轮？\n\n` +
            "背的时候只需在「想起来了 / 卡壳了」里二选一：想起来了按 1天→3天→7天→15天 排下次日期；卡壳了当轮末尾重考一次、明天再来。",
          okText: "加入并开背",
          cancelText: "再看看",
        });
        if (!ok) return;
      }
      this.#cb.onEnrollReview?.(this.#owningSid(), chapterId, "today", limit);
      this.#startReviewQueueSession(note, "due");
      return;
    }
    await alertDialog(
      "今天到期的回炉卡都处理完了！已入池的卡会在下次到期日自动出现。想再巩固可点「顽固卡」或用「▶ 背诵」自由练。",
      "今日任务已清",
    );
  }

  #startStuckReviewFlow(): void {
    const note = this.#notebook();
    if (!note) return;
    this.flush();
    this.#startReviewQueueSession(note, "stuck");
  }

  #startReviewQueueSession(note: Note, mode: "due" | "stuck"): void {
    const ids = this.#cb.onGetReviewIds?.(this.#owningSid(), this.#libChapter, mode) ?? [];
    this.#openReviewQueueSession(note, ids, mode, undefined, this.#libChapter);
  }

  /**
   * 导图复习 / 右键菜单联动入口：直接抽背指定的一批挂卡（仅收本科仍存在的卡并去重）。
   * 判分与「今日回炉」一样写入回炉排期，支持 Z 撤销；不沿用卡库页的旧章节筛选。
   */
  startBranchCardReview(cardIds: readonly string[], label = "本支挂卡"): boolean {
    this.flush();
    const note = this.#notebook();
    if (!note) return false;
    return this.#openReviewQueueSession(note, cardIds, "branch", label, null);
  }

  #openReviewQueueSession(
    note: Note,
    rawIds: readonly string[],
    kind: "due" | "stuck" | "branch",
    label: string | undefined,
    chapterId: string | null,
  ): boolean {
    this.#resetReviewUndo();
    const alive = new Set(note.cards.map((c) => c.id));
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const id of rawIds) {
      if (!alive.has(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    if (ids.length === 0) {
      void alertDialog(
        kind === "branch" ? "这批挂卡已不在当前科目的卡库里，没法开背。" : "这个范围暂时没有符合条件的卡。",
        "没得背",
      );
      return false;
    }
    const reviewQ = createReviewQueue(ids);
    this.#study = {
      ids: [...reviewQ.ids],
      index: 0,
      flipped: false,
      revealed: new Set(),
      allRevealed: false,
      backHolesRevealed: new Set(),
      backAllHoles: false,
      kwHidden: false,
      hideMasked: true,
      kwRevealed: new Set(),
      hideRevealed: new Set(),
      starOnly: false,
      doubleStarOnly: false,
      shuffle: false,
      chapterId,
      reviewQ,
      reviewKind: kind,
      reviewLabel: label,
      reviewRetryGap: this.#cb.onGetReviewRetryGap?.() ?? -1,
      layerStage: 0,
      backHidesAll: false,
    };
    this.#renderContent();
    return true;
  }

  /** 回炉模式判分：写排期 + 推进纯函数队列（卡壳按本轮重考间隔设置重考）；判前快照供一键撤销 */
  #answerCurrentReview(result: "known" | "stuck"): void {
    const s = this.#study;
    if (!s || !s.reviewQ || isQueueFinished(s.reviewQ)) return;
    const card = this.#studyCard();
    if (!card) return;
    const recorded = this.#cb.onRecordReview?.(card.id, result, this.#owningSid());
    if (recorded !== false) {
      this.#reviewUndo.push({ cardId: card.id, queue: s.reviewQ });
      if (this.#reviewUndo.length > 50) this.#reviewUndo.shift();
    }
    const nextQ = stepReviewQueue(s.reviewQ, card.id, result, s.reviewRetryGap ?? -1);
    s.reviewQ = nextQ;
    s.ids = [...nextQ.ids];
    s.index = nextQ.index;
    s.flipped = false;
    this.#resetReveal();
    const note = this.#notebook();
    if (!note) {
      this.#exitStudy();
      return;
    }
    if (isQueueFinished(nextQ)) {
      this.#renderReviewRoundDone(note);
      return;
    }
    this.#renderStudy(note);
  }

  #resetReviewUndo(): void {
    this.#reviewUndo = [];
    this.#cb.onResetReviewUndo?.();
  }

  /** 撤销上一次回炉判分（Z / Ctrl+Z / 撤销按钮）：同时回滚排期簿和本轮队列位置 */
  undoReviewJudgment(): boolean {
    const s = this.#study;
    if (!s || !s.reviewQ || this.#reviewUndo.length === 0) return false;
    const last = this.#reviewUndo[this.#reviewUndo.length - 1]!;
    const ok = this.#cb.onUndoReview
      ? this.#cb.onUndoReview(last.cardId, this.#owningSid())
      : true;
    if (!ok) return false;
    this.#reviewUndo.pop();
    s.reviewQ = last.queue;
    s.ids = [...last.queue.ids];
    s.index = last.queue.index;
    s.flipped = false;
    this.#resetReveal();
    const note = this.#notebook();
    if (note) this.#renderStudy(note);
    else this.#renderContent();
    return true;
  }

  #renderReviewRoundDone(note: Note): void {
    const s = this.#study;
    if (!s || !s.reviewQ) return;
    const q = s.reviewQ;
    const wrap = document.createElement("div");
    wrap.className = "mm-study mm-review-done";

    const bar = document.createElement("div");
    bar.className = "mm-study-bar";
    const exitBtn = document.createElement("button");
    exitBtn.className = "mm-btn";
    exitBtn.textContent = "‹ 返回";
    exitBtn.addEventListener("click", () => this.#exitStudy());
    const title = document.createElement("div");
    title.className = "mm-study-title";
    title.textContent = reviewKindTitle(s.reviewKind, s.reviewLabel);
    bar.append(exitBtn, title);

    const stage = document.createElement("div");
    stage.className = "mm-study-stage";
    const panel = document.createElement("div");
    panel.className = "mm-study-done-card";

    const h = document.createElement("h3");
    h.textContent = "✓ 本轮回炉完成";
    const statsLine = document.createElement("p");
    statsLine.textContent = `本轮共判断 ${q.knownCount + q.stuckCount} 次：想起来了 ${q.knownCount} 次，卡壳 ${q.stuckCount} 次（队列 ${q.ids.length} 张次含重考）。`;
    const tip = document.createElement("p");
    tip.className = "mm-study-done-tip";
    tip.textContent = "已排期的卡会在到期那天自动进「今日回炉」；卡过壳的卡明天还会再来。";
    panel.append(h, statsLine, tip);

    const actions = document.createElement("div");
    actions.className = "mm-review-done-actions";
    if (this.#reviewUndo.length > 0) {
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "mm-btn mm-review-undo";
      undoBtn.dataset.role = "review-undo";
      undoBtn.textContent = "↩ 撤销上次判断 (Z)";
      undoBtn.title = "回到上一题并恢复它原来的排期（也可按 Z 或 Ctrl+Z）";
      undoBtn.addEventListener("click", () => this.undoReviewJudgment());
      actions.append(undoBtn);
    }
    const backBtn = document.createElement("button");
    backBtn.className = "mm-btn primary";
    backBtn.textContent = "返回卡库";
    backBtn.addEventListener("click", () => this.#exitStudy());
    actions.append(backBtn);

    const freshNote = this.#notebook() ?? note;
    const summary = this.#reviewSummaryForScope(s.chapterId);
    if (summary.stuck > 0) {
      const moreStuck = document.createElement("button");
      moreStuck.className = "mm-btn";
      moreStuck.textContent = `接着清顽固卡 (${summary.stuck})`;
      moreStuck.addEventListener("click", () => this.#startReviewQueueSession(freshNote, "stuck"));
      actions.append(moreStuck);
    }
    panel.append(actions);
    stage.append(panel);
    wrap.append(bar, stage);
    replaceChildren(this.#content, wrap);
    this.#content.scrollTop = 0;
  }

  #renderEditor(subject: Subject, book: Note): void {
    const head = this.#bookHead(subject, book);

    // 勾选表里只留还存在的卡：删卡 / 并本之后不能让幽灵 id 混进章节
    if (this.#selecting) {
      const ids = new Set(book.cards.map((c) => c.id));
      for (const id of [...this.#selected]) {
        if (!ids.has(id)) this.#selected.delete(id);
      }
    } else {
      this.#selected.clear();
    }

    const toolbar = document.createElement("div");
    toolbar.className = "mm-note-toolbar";

    const addBasic = document.createElement("button");
    addBasic.className = "mm-btn";
    addBasic.textContent = "＋ 问答卡";
    addBasic.addEventListener("click", () => this.#addCard("basic"));

    const addCloze = document.createElement("button");
    addCloze.className = "mm-btn";
    addCloze.textContent = "＋ 挖空卡";
    addCloze.addEventListener("click", () => this.#addCard("cloze"));

    const sortBtn = document.createElement("button");
    sortBtn.type = "button";
    sortBtn.className = "mm-btn mm-sort-star-btn";
    sortBtn.textContent = "⇅ 一键整理";
    sortBtn.title = "按星标数整理：双星标 → 星标 → 没星，同档保持原顺序";
    sortBtn.disabled = !book.cards.some((c) => c.star);
    sortBtn.addEventListener("click", () => {
      this.flush();
      this.#cb.onSortCardsByStar?.(this.#owningSid());
    });

    const repairBtn = document.createElement("button");
    repairBtn.type = "button";
    repairBtn.className = "mm-btn mm-repair-empty-btn";
    const emptyNow = countEmptyClozes(book);
    repairBtn.textContent = emptyNow > 0 ? `修复空挖空 (${emptyNow})` : "修复空挖空";
    repairBtn.style.display = emptyNow > 0 ? "" : "none";
    repairBtn.title = "把标了挖空但没写（）的卡一次性转成问答卡，背的时候先想后看";
    repairBtn.addEventListener("click", () => void this.#openEmptyClozeRepairDialog());

    const dedupeBtn = document.createElement("button");
    dedupeBtn.type = "button";
    dedupeBtn.className = "mm-btn mm-dedupe-btn";
    const initialDupCount = this.#duplicateGroupCount(book);
    dedupeBtn.textContent = initialDupCount > 0 ? `查重 (${initialDupCount})` : "查重";
    dedupeBtn.style.display = initialDupCount > 0 ? "" : "none";
    dedupeBtn.title =
      "把问题和答案文字相同的重复卡合并：保留卡的原文不动，导图上的挂卡引用自动转过去，Ctrl+Z 可撤销";
    dedupeBtn.addEventListener("click", () => void this.#openDedupeMergeDialog());

    const hint = document.createElement("span");
    hint.className = "mm-note-toolbar-hint";
    hint.textContent = "遮洞（关键词）背面自动遮 · 关键词【】 · 隐藏〖〗";

    toolbar.append(addBasic, addCloze, sortBtn, repairBtn, dedupeBtn, hint);
    this.#syncSortTools();

    const list = document.createElement("div");
    list.className = "mm-note-card-list";
    this.#libList = list;

    // 手机端卡库：一屏一张的翻页容器（桌面不放；由 CSS 决定显隐）
    const feed = this.#feedShell();

    this.#content.append(
      head,
      toolbar,
      this.#libSearchRow(),
      this.#chapterBar(book),
      list,
      feed,
    );
    // 翻页只在手机上接管：桌面（>760px）CSS 把 .mm-lib-feed 藏掉，列表照常。
    // 造卡台在手机上也会在后台画这份卡库，但整屏给的是造卡台，不能算翻页
    const feeding = isPhone() && !this.#home;
    this.#setModeClass("feeding", feeding);
    this.pane.classList.toggle("searching", feeding && (this.#feedSearchOpen || this.#libQuery !== ""));
    this.#renderList(book);
    // 编辑卡 textarea 插进文档后才量得到高度：补一次自适应高度
    this.#growEditingCards();
    // 卡片刚插进文档才有布局；补一次让位同步，显示层才能让出滚动条的宽度
    this.#syncKeywordGeometry();
  }

  /**
   * 卡库页内的筛选行：只管这一科的列表，搜的是「屏上看得见的字」。
   * 状态停在视图里（#libQuery），重绘卡库时带着它一起复原。
   */
  #libSearchRow(): HTMLElement {
    const row = document.createElement("div");
    row.className = "mm-lib-search";

    const input = document.createElement("input");
    input.type = "search";
    input.className = "mm-input mm-lib-search-input";
    input.placeholder = "搜问题或答案…";
    input.spellcheck = false;
    input.value = this.#libQuery;
    input.setAttribute("aria-label", "在这一科的卡库里搜问题或答案");

    const count = document.createElement("span");
    count.className = "mm-lib-search-count";

    // 输入框自己带 ×（type=search），清空走同一条路：值一变就重排列表
    input.addEventListener("input", () => {
      const raw = input.value;
      if (this.#libTimer !== null) clearTimeout(this.#libTimer);
      // 一行卡要重建两张带划线层的 textarea，几百张时逐字重排会把手绊住
      this.#libTimer = window.setTimeout(() => {
        this.#libTimer = null;
        this.#setQuery(raw);
      }, 160);
    });

    this.#libInput = input;
    this.#libCount = count;
    row.append(input, count);
    return row;
  }

  #setQuery(raw: string): void {
    const q = normalizeQuery(raw);
    if (q === this.#libQuery) return;
    this.#libQuery = q;
    // 筛选换了：屏上哪些行变了、框宽也可能跟着变（保守起见都当变了），
    // 让位宽度不能沿用旧的 —— 几何缓存一律作废
    this.#invalidateKeywordGeometry();
    const book = this.#notebook();
    if (book) this.#renderList(book);
  }

  // ─────────────────────────── 章节条 + 多选 ───────────────────────────

  /**
   * 卡库上方的章节条：`选择` + 芯片（全部 / 各章 N 张）。
   *
   * 用户定的模型：总卡库不变，需要细分时从总库挑几张卡、再命名章节。
   * 多选时整条换成操作行 —— 挑卡 →「新建章节…」或「归入…」。
   */
  #chapterBar(book: Note): HTMLElement {
    const bar = document.createElement("div");
    bar.className = "mm-chapter-bar" + (this.#selecting ? " picking" : "");
    this.pane.classList.toggle("chapter-picking", this.#selecting);
    if (this.#selecting) {
      this.#fillPickBar(bar, book);
      return bar;
    }

    const selectBtn = document.createElement("button");
    selectBtn.type = "button";
    selectBtn.className = "mm-chapter-select";
    selectBtn.textContent = "☑ 选择";
    selectBtn.title = "勾几张卡，给它们起个章节名";
    selectBtn.addEventListener("click", () => this.#enterSelection());

    const scroll = document.createElement("div");
    scroll.className = "mm-chapter-scroll";
    scroll.append(this.#chapterChip(null, "全部", book.cards.length));

    const chapters = chaptersOf(book);
    for (const chapter of chapters) {
      scroll.append(
        this.#chapterChip(chapter, chapter.name, cardsInChapter(book, chapter.id).length),
      );
    }

    if (chapters.length === 0) {
      const hint = document.createElement("span");
      hint.className = "mm-chapter-hint";
      hint.textContent = "选几张卡，给它们起个章节名";
      scroll.append(hint);
    }

    bar.append(selectBtn, scroll);
    return bar;
  }

  /** 一颗章节芯片；章节那颗带 ⋯（重命名 / 删章），「全部」那颗没有 */
  #chapterChip(chapter: NoteChapter | null, name: string, count: number): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "mm-chapter-chip";

    const active = this.#libChapter === (chapter ? chapter.id : null);
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "mm-chapter-pick" + (active ? " on" : "");
    pick.textContent = `${name} ${count}`;
    pick.title = chapter ? `只看「${name}」里的卡` : "看整库";
    if (active) pick.setAttribute("aria-current", "true");
    pick.addEventListener("click", () => this.#setChapterFilter(chapter ? chapter.id : null));
    wrap.append(pick);

    if (chapter) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mm-chapter-more";
      more.textContent = "⋯";
      more.title = `重命名 / 删除「${name}」`;
      more.setAttribute("aria-label", `管理章节「${name}」`);
      more.addEventListener("click", () => void this.#chapterMenu(chapter));
      wrap.append(more);
    }
    return wrap;
  }

  #setChapterFilter(id: string | null): void {
    if (id === this.#libChapter) return;
    this.flush();
    this.#libChapter = id;
    // 换章也是换筛选：屏上换了哪些行、框宽都可能跟着变，让位宽度不能沿用旧的
    this.#invalidateKeywordGeometry();
    this.#renderContent(true);
  }

  /** 多选时那条操作行：已选几张 / 全选 / 新建章节 / 归入 / 取消 */
  #fillPickBar(bar: HTMLElement, book: Note): void {
    const count = document.createElement("span");
    count.className = "mm-pick-count";
    this.#pickCountEl = count;

    const makeBtn = (label: string, primary = false): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mm-btn mm-btn-sm" + (primary ? " primary" : "");
      btn.textContent = label;
      return btn;
    };

    const all = makeBtn("全选");
    all.title = "勾上当前筛出来的全部卡";
    all.addEventListener("click", () => this.#pickAll(book));

    const create = makeBtn("新建章节…", true);
    create.addEventListener("click", () => void this.#createChapterFromSelection());
    this.#pickCreateBtn = create;

    let assign: HTMLButtonElement | null = null;
    if (chaptersOf(book).length > 0) {
      assign = makeBtn("归入…");
      assign.title = "把勾中的卡归进已有章节，或移出章节";
      assign.addEventListener("click", () => void this.#assignSelection());
      this.#pickAssignBtn = assign;
    } else {
      this.#pickAssignBtn = null;
    }

    let transfer: HTMLButtonElement | null = null;
    if (this.#subjects.some((s) => s.id !== this.#currentSid)) {
      transfer = makeBtn("复制 / 移到…");
      transfer.title = "把这些卡复制一份到其他科目，或整体转移过去";
      transfer.addEventListener("click", () => void this.#transferSelection());
      this.#pickTransferBtn = transfer;
    } else {
      this.#pickTransferBtn = null;
    }

    const cancel = makeBtn("取消");
    cancel.addEventListener("click", () => this.#exitSelection());

    bar.append(count, all, create, ...(assign ? [assign] : []), ...(transfer ? [transfer] : []), cancel);
    this.#syncPickBar();
  }

  #syncPickBar(): void {
    const n = this.#selected.size;
    if (this.#pickCountEl) this.#pickCountEl.textContent = `已选 ${n} 张`;
    if (this.#pickCreateBtn) this.#pickCreateBtn.disabled = n === 0;
    if (this.#pickAssignBtn) this.#pickAssignBtn.disabled = n === 0;
    if (this.#pickTransferBtn) this.#pickTransferBtn.disabled = n === 0;
  }

  #enterSelection(): void {
    this.flush();
    this.#selecting = true;
    this.#selected.clear();
    this.#renderContent();
  }

  #exitSelection(): void {
    this.#selecting = false;
    this.#selected.clear();
    this.#renderContent();
  }

  /** 全选 / 取消全选：只作用于当前屏上筛出来的卡 */
  #pickAll(book: Note): void {
    const shown = this.#shownEntries(book);
    const allPicked = shown.length > 0 && shown.every((entry) => this.#selected.has(entry.card.id));
    for (const entry of shown) {
      if (allPicked) this.#selected.delete(entry.card.id);
      else this.#selected.add(entry.card.id);
    }
    this.#renderList(book);
    this.#syncPickBar();
  }

  #togglePicked(cardId: string, row: HTMLElement): void {
    const on = !this.#selected.has(cardId);
    if (on) this.#selected.add(cardId);
    else this.#selected.delete(cardId);
    row.classList.toggle("selected", on);
    row.setAttribute("aria-checked", on ? "true" : "false");
    const box = row.querySelector(".mm-select-box");
    if (box) box.textContent = on ? "✓" : "";
    this.#syncPickBar();
  }

  async #createChapterFromSelection(): Promise<void> {
    const book = this.#notebook();
    if (!book || this.#selected.size === 0) return;
    const name = await askText({
      title: "新建章节",
      value: `第 ${chaptersOf(book).length + 1} 章`,
      placeholder: "例如：第一章 马克思主义",
      hint: `已选 ${this.#selected.size} 张卡`,
    });
    if (name === null) return;
    if (!name.trim()) {
      await alertDialog("先给章节起个名字。", "没建成");
      return;
    }
    // 弹框期间数据可能被撤销 / 别处改过：只拿此刻还存在的卡去建章
    const latest = this.#notebook();
    if (!latest) return;
    for (const id of [...this.#selected]) {
      if (!latest.cards.some((card) => card.id === id)) this.#selected.delete(id);
    }
    if (this.#selected.size === 0) return;

    this.flush();
    const id = this.#cb.onCreateChapter?.(name.trim(), [...this.#selected], this.#owningSid());
    this.#selecting = false;
    this.#selected.clear();
    // 建完直接停在这章上看结果；main 没接回调就退回全部
    this.#libChapter = id ?? null;
    this.#renderContent();
  }

  async #assignSelection(): Promise<void> {
    const book = this.#notebook();
    if (!book || this.#selected.size === 0) return;
    const chapters = chaptersOf(book);
    if (chapters.length === 0) return;

    const target = await this.#askChapterTarget(chapters, this.#selected.size);
    if (target === undefined) return;

    const latest = this.#notebook();
    if (!latest) return;
    const ids = [...this.#selected].filter((id) => latest.cards.some((card) => card.id === id));
    if (ids.length === 0) return;

    this.flush();
    this.#cb.onAssignChapter?.(ids, target, this.#owningSid());
    this.#selecting = false;
    this.#selected.clear();
    // 归进哪章就停在哪章看结果；移出则留在原视图，卡从当前筛选里消失是预期
    if (target) this.#libChapter = target;
    this.#renderContent();
  }

  /** 复制 / 移到其他科目：先挑目标科目，再选复制还是转移；取消返回 undefined */
  async #transferSelection(): Promise<void> {
    const book = this.#notebook();
    if (!book || this.#selected.size === 0) return;
    const targets = this.#subjects.filter((s) => s.id !== this.#currentSid);
    if (targets.length === 0) {
      await alertDialog("先在左侧新建一个科目，卡才有地方可去。", "只有一个科目");
      return;
    }

    const picked = await this.#askTransferTarget(targets, this.#selected.size);
    if (!picked) return;

    // 弹框期间数据可能被撤销 / 别处改过：只拿此刻还存在的卡去转
    const latest = this.#notebook();
    if (!latest) return;
    const ids = [...this.#selected].filter((id) => latest.cards.some((card) => card.id === id));
    if (ids.length === 0) return;
    const targetName = targets.find((s) => s.id === picked.subjectId)?.name ?? "目标科目";

    this.flush();
    const moved =
      this.#cb.onTransferCards?.(ids, picked.subjectId, picked.mode, this.#owningSid()) ??
      ids.length;
    this.#selecting = false;
    this.#selected.clear();
    this.#renderContent();

    await alertDialog(
      picked.mode === "copy"
        ? `已复制 ${moved} 张卡到「${targetName}」，本科的卡原样保留。\n复制出来的是独立副本，两边各自修改、互不影响。`
        : `已把 ${moved} 张卡移到「${targetName}」，本科卡库里已移除。\n章节归属不会带过去，本科导图上挂着的关联也已解除。`,
      picked.mode === "copy" ? "复制完成" : "转移完成",
    );
  }

  /**
   * 复制 / 移到哪个科目：科目单选 + 模式单选
   *
   * 默认复制：用户最常做的是「同一批卡两个科目都要背」，
   * 转移是会从本科消失的动作，放在第二项、不抢默认焦点。
   */
  async #askTransferTarget(
    targets: Subject[],
    count: number,
  ): Promise<{ subjectId: string; mode: "copy" | "move" } | undefined> {
    const body = document.createElement("div");
    body.className = "mm-transfer";

    const list = document.createElement("div");
    list.className = "mm-chapter-target mm-transfer-subjects";
    const subjectGroup = `mm-transfer-subject-${Math.random().toString(36).slice(2, 8)}`;
    targets.forEach((subject, i) => {
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = subjectGroup;
      radio.value = subject.id;
      radio.checked = i === 0;
      const name = document.createElement("span");
      name.className = "mm-transfer-name";
      name.textContent = subject.name;
      const meta = document.createElement("span");
      meta.className = "mm-transfer-meta";
      const n = notebookOf(subject)?.cards.length ?? 0;
      meta.textContent = n > 0 ? `${n} 张卡` : "还没有卡";
      row.append(radio, name, meta);
      list.append(row);
    });

    const divider = document.createElement("div");
    divider.className = "mm-transfer-divider";

    const modes = document.createElement("div");
    modes.className = "mm-chapter-target mm-transfer-modes";
    const modeGroup = `mm-transfer-mode-${Math.random().toString(36).slice(2, 8)}`;
    const modeOptions: Array<{ value: "copy" | "move"; label: string; desc: string }> = [
      { value: "copy", label: "复制一份", desc: "本科保留；两边是独立副本，各改各的" },
      { value: "move", label: "转移过去", desc: "本科移除；导图上挂着的关联一并解除" },
    ];
    for (const [i, opt] of modeOptions.entries()) {
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = modeGroup;
      radio.value = opt.value;
      radio.checked = i === 0;
      const text = document.createElement("span");
      text.className = "mm-transfer-mode";
      const label = document.createElement("span");
      label.className = "mm-transfer-mode-label";
      label.textContent = opt.label;
      const desc = document.createElement("span");
      desc.className = "mm-transfer-mode-desc";
      desc.textContent = opt.desc;
      text.append(label, desc);
      row.append(radio, text);
      modes.append(row);
    }

    body.append(list, divider, modes);

    const ok = await panelDialog({
      title: `复制 / 移到其他科目 · 已选 ${count} 张`,
      body,
      okText: "确定",
    });
    if (!ok) return undefined;
    const subject = body.querySelector<HTMLInputElement>(`input[name="${subjectGroup}"]:checked`);
    const mode = body.querySelector<HTMLInputElement>(`input[name="${modeGroup}"]:checked`);
    if (!subject || !mode) return undefined;
    return { subjectId: subject.value, mode: mode.value === "move" ? "move" : "copy" };
  }

  /** 归入哪一章：单选列表（章节 + 「移出章节」）；取消返回 undefined */
  async #askChapterTarget(
    chapters: NoteChapter[],
    count: number,
  ): Promise<string | null | undefined> {
    const body = document.createElement("div");
    body.className = "mm-chapter-target";
    const group = `mm-chapter-target-${Math.random().toString(36).slice(2, 8)}`;
    const options: Array<{ id: string | null; label: string }> = [
      ...chapters.map((ch) => ({ id: ch.id, label: ch.name })),
      { id: null, label: "不归入任何章节（移出）" },
    ];
    options.forEach((opt, i) => {
      const row = document.createElement("label");
      row.className = "mm-chapter-target-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = group;
      radio.value = opt.id ?? "";
      radio.checked = i === 0;
      const text = document.createElement("span");
      text.textContent = opt.label;
      row.append(radio, text);
      body.append(row);
    });

    const ok = await panelDialog({
      title: `归入章节 · 已选 ${count} 张`,
      body,
      okText: "确定",
      focus: "cancel",
    });
    if (!ok) return undefined;
    const checked = body.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`);
    if (!checked) return undefined;
    return checked.value === "" ? null : checked.value;
  }

  async #chapterMenu(chapter: NoteChapter): Promise<void> {
    const action = await choiceDialog({
      title: `章节「${chapter.name}」`,
      message: "要重命名，还是删掉这个章节？\n删掉章节不会删卡，卡都留在总卡库里。",
      okText: "重命名…",
      altText: "删除章节",
    });
    if (action === "ok") await this.#renameChapterFlow(chapter);
    else if (action === "alt") await this.#deleteChapterFlow(chapter);
  }

  async #renameChapterFlow(chapter: NoteChapter): Promise<void> {
    const name = await askText({ title: "重命名章节", value: chapter.name });
    if (name === null) return;
    if (!name.trim()) {
      await alertDialog("章节名不能为空。", "没改成");
      return;
    }
    this.flush();
    this.#cb.onRenameChapter?.(chapter.id, name.trim(), this.#owningSid());
    this.#renderContent();
  }

  async #deleteChapterFlow(chapter: NoteChapter): Promise<void> {
    const book = this.#notebook();
    const count = book ? cardsInChapter(book, chapter.id).length : 0;
    const ok = await confirmDialog({
      title: "删除章节",
      message: `删除「${chapter.name}」？\n章节里的 ${count} 张卡会回到总卡库（未分章），一张不删。`,
      okText: "删除章节",
      danger: true,
    });
    if (!ok) return;
    this.flush();
    this.#cb.onDeleteChapter?.(chapter.id, this.#owningSid());
    if (this.#libChapter === chapter.id) this.#libChapter = null;
    this.#renderContent();
  }

  #matchesQuery(card: Card): boolean {
    if (!this.#libQuery) return true;
    return cardHaystack(card).includes(this.#libQuery);
  }

  /** 当前屏上应该出现的卡（章节筛选 + 页内搜索），带库里的真下标 */
  #shownEntries(book: Note): Array<{ card: Card; index: number }> {
    const chapter = this.#activeChapter(book);
    const entries = book.cards
      .map((card, index) => ({ card, index }))
      .filter(
        (entry) =>
          (!chapter || entry.card.chapterId === chapter.id) && this.#matchesQuery(entry.card),
      );
    // 搜词时：题干里有的排前面，只在答案里提到的排后面（同选卡弹层的口径）
    if (this.#libQuery) {
      const q = this.#libQuery;
      entries.sort(
        (a, b) =>
          Number(cardQuestionPlain(b.card).includes(q)) -
          Number(cardQuestionPlain(a.card).includes(q)),
      );
    }
    return entries;
  }

  /** 只换列表容器里的行：搜索行不动，敲到一半的字和光标才不会被吞掉 */
  #renderList(book: Note): void {
    const list = this.#libList;
    if (!list) return;
    if (this.#editingCards.size > 0) {
      const aliveCardIds = new Set(book.cards.map((c) => c.id));
      for (const id of [...this.#editingCards]) if (!aliveCardIds.has(id)) this.#editingCards.delete(id);
    }
    // 正要重建这一批行，手上那场拖拽就已经是孤儿了：先把监听和自动滚动收掉
    this.#abortDrag();
    this.#hideMarkFloat();
    const total = book.cards.length;
    const chapter = this.#activeChapter(book);
    const shown = this.#shownEntries(book);
    const filtered = Boolean(this.#libQuery || chapter);

    if (this.#libCount) {
      this.#libCount.textContent = filtered
        ? `${shown.length} / ${total} 张`
        : total > 0
          ? `${total} 张`
          : "";
    }

    if (shown.length === 0) {
      const empty = document.createElement("div");
      empty.className = "mm-note-empty-state";
      const text = document.createElement("div");
      text.className = "mm-note-empty-text";
      const actions = document.createElement("div");
      // 制卡那几个按钮手机上要藏（卡库不承担制卡），清筛那颗不能跟着一起藏：
      // 筛到 0 张时它是唯一的出口，所以两种空态分两个容器类
      actions.className = total === 0 ? "mm-note-empty-actions" : "mm-lib-empty-actions";
      if (total === 0) {
        text.textContent = "卡库空了。\n回造卡台补几张，回来接着背。";
        const b1 = this.#emptyAddButton("＋ 问答卡", "basic");
        const b2 = this.#emptyAddButton("＋ 挖空卡", "cloze");
        const b3 = document.createElement("button");
        b3.className = "mm-btn";
        b3.textContent = "⇪ 粘贴导入";
        b3.addEventListener("click", () => {
          this.flush();
          // 正看着某一章时导进来的卡直接归这一章，和页头导入同一口径
          this.#cb.onImport?.(chapter?.id ?? null);
        });
        actions.append(b1, b2, b3);
      } else if (chapter && !this.#libQuery) {
        text.textContent = `「${chapter.name}」里还没有卡。\n回到「全部」勾几张进来。`;
        const all = document.createElement("button");
        all.className = "mm-btn primary";
        all.textContent = "看全部";
        all.addEventListener("click", () => this.#setChapterFilter(null));
        actions.append(all);
      } else {
        text.textContent = chapter
          ? `「${chapter.name}」里没有含「${this.#libQuery}」的卡。`
          : `这一科里没有含「${this.#libQuery}」的卡。`;
        const clear = document.createElement("button");
        clear.className = "mm-btn primary";
        clear.textContent = "清掉筛选";
        clear.addEventListener("click", () => {
          if (this.#libInput) this.#libInput.value = "";
          this.#setQuery("");
          this.#libInput?.focus();
        });
        actions.append(clear);
        if (chapter) {
          const all = document.createElement("button");
          all.className = "mm-btn";
          all.textContent = "看全部";
          all.addEventListener("click", () => {
            if (this.#libInput) this.#libInput.value = "";
            this.#libQuery = "";
            this.#setChapterFilter(null);
          });
          actions.append(all);
        }
      }
      empty.append(text, actions);
      replaceChildren(list, empty);
      // 筛空了：手机翻页容器也得清掉，别留着上一轮的那些页
      this.#renderFeed([]);
      return;
    }

    // 序号用「库里第几张」的真下标：筛着的行号不是行号。
    // 行签名刻意不含 index / 可见位置：否则敲一个筛选词、挪一张卡，后面所有行签名全变、整表重建输入框。
    const visibleIds = shown.map((entry) => entry.card.id);
    const oldRows = new Map<string, { el: HTMLElement; sig: string }>();
    for (const el of list.querySelectorAll<HTMLElement>(":scope > .mm-note-card")) {
      const id = el.dataset.cardId;
      const sig = el.dataset.rowSig;
      if (id && sig) oldRows.set(id, { el, sig });
    }
    const nextRows: HTMLElement[] = [];
    for (const entry of shown) {
      const editing = !this.#selecting && this.#editingCards.has(entry.card.id);
      const modeOverride = this.#structuredEditCards.get(entry.card.id);
      const sig = `${entry.card.question}\u0001${entry.card.answer}\u0001${entry.card.type}\u0001${
        entry.card.star ?? 0
      }\u0001${this.#selecting ? 1 : 0}\u0001${editing ? 1 : 0}\u0001${entry.card.parenOpen ? 1 : 0}\u0001${
        modeOverride === undefined ? "auto" : modeOverride ? "L" : "P"
      }`;
      const cached = oldRows.get(entry.card.id);
      if (cached && cached.sig === sig) {
        nextRows.push(cached.el);
        continue;
      }
      const row = editing
        ? this.#renderCardRow(entry.card, entry.index, total, visibleIds, "list")
        : this.#renderLibraryReader(entry.card, entry.index, total, visibleIds);
      row.dataset.cardId = entry.card.id;
      row.dataset.rowSig = sig;
      nextRows.push(row);
    }
    // 按新顺序原位调和：只有位置真的不对的子节点才 insertBefore（不做全量 append 搬动 DOM）。
    for (let i = 0; i < nextRows.length; i++) {
      const el = nextRows[i]!;
      if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
    }
    while (list.children.length > nextRows.length) list.lastElementChild?.remove();
    // 序号与上下按钮可用态按新顺序原地刷，不重拆行
    for (let i = 0; i < nextRows.length; i++) {
      this.#syncRowPosition(nextRows[i]!, shown[i]!.index, nextRows.length);
    }
    // 手机端的「一屏一张」翻页容器跟同一份 shown 走；桌面用 CSS 藏翻页层，不再白建整套隐藏 DOM
    if (isPhone()) this.#renderFeed(shown);
    else this.#renderFeed([]);
  }

  // ─────────────────────── 手机卡库：一屏一张的翻页 ───────────────────────

  /**
   * 翻页壳：一条细进度线，下面是竖向 scroll-snap 的滚动区，最底下一行翻页说明。
   * 桌面不放：CSS 在 ≤760px 之外把 .mm-lib-feed 藏掉，列表 shim 照旧。
   */
  #feedShell(): HTMLElement {
    const host = document.createElement("div");
    host.className = "mm-lib-feed";

    const bar = document.createElement("div");
    bar.className = "mm-lib-feed-bar";

    // 短视频那一条线：滑到第几张就走到哪
    const progress = document.createElement("div");
    progress.className = "mm-lib-feed-progress";
    const fill = document.createElement("span");
    progress.append(fill);
    this.#feedProgressEl = fill;

    bar.append(progress);

    const scroller = document.createElement("div");
    scroller.className = "mm-lib-feed-scroller";
    this.#feedScroller = scroller;
    // 滚到位 → 记下第几张：进度文案 + #feedIndex 都跟着它走
    scroller.addEventListener(
      "scroll",
      () => {
        if (this.#feedScrollRaf) return;
        this.#feedScrollRaf = requestAnimationFrame(() => {
          this.#feedScrollRaf = 0;
          this.#syncFeedFromScroll();
        });
      },
      { passive: true },
    );

    // 说明占着固定高度（收起时只是看不见），卡片高度不跟着跳
    const hint = document.createElement("div");
    hint.className = "mm-lib-feed-hint";
    hint.textContent = "下滑下一张 · 上滑上一张";
    this.#feedHintEl = hint;

    host.append(bar, scroller, hint);
    this.#feedHost = host;

    // 页头一压缩、软键盘一顶，卡片可用高度就变了：跟着容器尺寸重新量字号
    if (typeof ResizeObserver !== "undefined") {
      this.#feedRO?.disconnect();
      this.#feedRO = new ResizeObserver(() => this.#scheduleFeedFit());
      this.#feedRO.observe(scroller);
    }
    return host;
  }

  /**
   * 把屏上该出现的卡铺进翻页容器。
   * 每张卡包在一页定格高的 .mm-lib-feed-page 里；默认是只读的阅读卡，
   * 点「编辑」的那张（或正在勾选归章时）才是同一套编辑行。
   */
  /**
   * 立即跳滚到指定逻辑页：先同步把目标窗口挂进 DOM，并临时关掉 CSS smooth 与 mandatory snap
   * （否则跳到未挂载区域时，浏览器会立刻吸附回当前窗口边缘那一页，窗口永远过不去），落位对齐后再恢复 snap。
   */
  #jumpFeedScrollTo(top: number, centerIndex?: number): void {
    const scroller = this.#feedScroller;
    if (!scroller) return;
    const prevBehavior = scroller.style.scrollBehavior;
    const prevSnap = scroller.style.scrollSnapType;
    scroller.style.scrollBehavior = "auto";
    scroller.style.scrollSnapType = "none";
    if (centerIndex !== undefined) this.#mountFeedWindow(this.#feedEntries, centerIndex);
    scroller.scrollTop = top;
    void scroller.scrollHeight; // 强制一次同步布局：让刚挂载的目标页先成为有效 snap 点
    scroller.style.scrollSnapType = prevSnap;
    scroller.style.scrollBehavior = prevBehavior;
  }

  #makeFeedPage(
    entry: { card: Card; index: number },
    total: number,
    ids: string[],
  ): HTMLElement {
    const page = document.createElement("div");
    page.className = "mm-lib-feed-page";
    page.dataset.cardId = entry.card.id;
    // 多选（勾卡归章）时还是那一排勾选行；平时默认只读，点「编辑」才换回编辑行
    const editing = this.#selecting || this.#feedEditing.has(entry.card.id);
    if (editing) page.classList.add("editing");
    const row = editing
      ? this.#renderCardRow(entry.card, entry.index, total, ids, "feed")
      : this.#renderFeedReader(entry.card, entry.index);
    if (editing && !this.#selecting) {
      const head = row.querySelector(".mm-note-card-head");
      const del = head?.querySelector(".mm-card-icon-btn.danger") ?? null;
      head?.insertBefore(this.#feedDoneButton(entry.card), del);
    }
    page.append(row);
    return page;
  }

  /**
   * 虚拟窗口挂载：只保留当前逻辑页 center ±4 页在 DOM 里，上方/下方用占位块补足高度。
   * 窗口边缘变化时满足「顶部占位增加多少 px 就删多少 px 的旧页」，中间仍在屏幕上的页流式坐标不变。
   */
  #mountFeedWindow(shown: Array<{ card: Card; index: number }>, center: number): boolean {
    const scroller = this.#feedScroller;
    if (!scroller || !this.#feedVirtual || shown.length === 0) return false;
    const measuredH = scroller.clientHeight;
    const pageH = measuredH > 0 ? measuredH : this.#feedPageH || 480;
    const heightChanged = this.#feedPageH !== pageH;
    this.#feedPageH = pageH;

    let topSp = this.#feedTopSpacer;
    let bottomSp = this.#feedBottomSpacer;
    if (!topSp || !bottomSp || topSp.parentNode !== scroller || bottomSp.parentNode !== scroller) {
      topSp = document.createElement("div");
      bottomSp = document.createElement("div");
      for (const sp of [topSp, bottomSp]) {
        sp.className = "mm-lib-feed-spacer";
        sp.style.padding = "0";
        sp.style.margin = "0";
        sp.style.boxSizing = "border-box";
        sp.style.scrollSnapAlign = "none";
      }
      this.#feedPageMap.clear();
      this.#feedTopSpacer = topSp;
      this.#feedBottomSpacer = bottomSp;
      replaceChildren(scroller, topSp, bottomSp);
    }

    const from = Math.max(0, center - 4);
    const to = Math.min(shown.length - 1, center + 4);
    let changed = heightChanged;
    for (const [i, el] of [...this.#feedPageMap]) {
      if (i < from || i > to) {
        el.remove();
        this.#feedPageMap.delete(i);
        changed = true;
      }
    }
    const topH = `${Math.round(from * pageH)}px`;
    const botH = `${Math.round((shown.length - 1 - to) * pageH)}px`;
    if (topSp.style.height !== topH) {
      topSp.style.height = topH;
      changed = true;
    }
    if (bottomSp.style.height !== botH) {
      bottomSp.style.height = botH;
      changed = true;
    }

    const total = this.#notebook()?.cards.length ?? shown.length;
    const ids = this.#feedIds;
    for (let i = from; i <= to; i++) {
      if (this.#feedPageMap.has(i)) continue;
      const entry = shown[i];
      if (!entry) continue;
      const el = this.#makeFeedPage(entry, total, ids);
      el.style.boxSizing = "border-box";
      el.style.height = `${Math.round(pageH)}px`;
      el.dataset.feedIndex = String(i);
      this.#feedPageMap.set(i, el);
      let ref: HTMLElement = bottomSp;
      for (let j = i + 1; j <= to; j++) {
        const nextEl = this.#feedPageMap.get(j);
        if (nextEl && nextEl !== el) {
          ref = nextEl;
          break;
        }
      }
      scroller.insertBefore(el, ref);
      changed = true;
    }
    if (heightChanged) {
      for (const el of this.#feedPageMap.values()) el.style.height = `${Math.round(pageH)}px`;
    }
    return changed;
  }

  #renderFeed(shown: Array<{ card: Card; index: number }>): void {
    const scroller = this.#feedScroller;
    if (!scroller) return;
    const total = this.#notebook()?.cards.length ?? shown.length;
    const ids = shown.map((entry) => entry.card.id);
    // 换章 / 换筛选 / 删卡后原来的下标可能落空：按 id 认回，认不回就夹回合法区间
    const prevId = this.#feedIds[this.#feedIndex];
    let next = prevId ? ids.indexOf(prevId) : -1;
    if (next < 0) next = Math.min(Math.max(this.#feedIndex, 0), Math.max(ids.length - 1, 0));
    this.#feedIds = ids;
    this.#feedIndex = next;
    this.#feedEntries = shown;
    // 被筛掉 / 删掉的卡，编辑态跟着一起收
    const alive = new Set(ids);
    for (const id of this.#feedEditing) {
      if (!alive.has(id)) this.#feedEditing.delete(id);
    }

    // 只在「大库 + 纯只读翻页」启用虚拟 DOM：编辑行高度不固定、多选行要勾全，回退全量渲染最稳
    this.#feedVirtual =
      isPhone() && !this.#selecting && this.#feedEditing.size === 0 && shown.length > 24;
    if (this.#feedVirtual) {
      this.#mountFeedWindow(shown, this.#feedIndex);
    } else {
      this.#feedPageMap.clear();
      this.#feedTopSpacer = null;
      this.#feedBottomSpacer = null;
      const pages: HTMLElement[] = [];
      for (const entry of shown) pages.push(this.#makeFeedPage(entry, total, ids));
      replaceChildren(scroller, ...pages);
    }
    this.#syncFeedCount();
    this.#feedHintEl?.classList.toggle("gone", this.#feedHintDone || this.#feedIndex > 0);
    this.#scheduleFeedFit();

    // 恢复滚到当前这张：虚拟模式直接按精确页高定位（不走 CSS 平滑滚动穿过中间未挂载页）
    requestAnimationFrame(() => {
      if (!scroller.isConnected || !this.#feedVirtual) return;
      this.#jumpFeedScrollTo(this.#feedIndex * (this.#feedPageH || scroller.clientHeight), this.#feedIndex);
    });
    // 编辑态的行是「随内容长高」的，插入文档后先把高度量一遍
    if (!this.#feedVirtual) this.#growEditingCards();
  }

  #syncFeedCount(): void {
    const n = this.#feedIds.length;
    this.#feedProgressEl?.style.setProperty(
      "--feed-p",
      n > 0 ? String((this.#feedIndex + 1) / n) : "0",
    );
  }

  /** 容器高度变了（页头压缩、软键盘、旋屏）就重新量；一帧只量一次 */
  #scheduleFeedFit(): void {
    if (this.#feedFitRaf) return;
    this.#feedFitRaf = requestAnimationFrame(() => {
      this.#feedFitRaf = 0;
      this.#fitFeedPages();
    });
  }

  /**
   * 整张卡要完整落在一屏里：量内容高，超过可用高就把这一页的字号系数 --fit 调小。
   * 放得下就原样（1）；缩到下限还放不下，才留给 .mm-feed-body 自己滚。
   */
  #fitFeedPages(): void {
    const scroller = this.#feedScroller;
    // 造卡台在后台也画着这份卡库：那时整块 display:none，量出来全是 0
    if (!scroller || !scroller.isConnected || scroller.clientHeight === 0) return;

    // 只量当前页前后 4 页（一屏一张本来也只看得见当前页）：
    // 原来每次重画都撤掉全量 N 页字号再逐页量，500 张卡就是 1000 次几何读取 + 大量线性试字号回流。
    let pages: HTMLElement[];
    if (this.#feedVirtual) {
      const resized = this.#feedPageH > 0 && Math.abs(scroller.clientHeight - this.#feedPageH) > 1;
      this.#mountFeedWindow(this.#feedEntries, this.#feedIndex);
      if (resized && this.#feedPageH > 0) {
        this.#jumpFeedScrollTo(this.#feedIndex * this.#feedPageH, this.#feedIndex);
      }
      pages = [];
      for (let i = Math.max(0, this.#feedIndex - 1); i <= Math.min(this.#feedIds.length - 1, this.#feedIndex + 2); i++) {
        const p = this.#feedPageMap.get(i);
        if (p) pages.push(p);
      }
    } else {
      const allPages = Array.from(scroller.children) as HTMLElement[];
      const from = Math.max(0, this.#feedIndex - 1);
      const to = Math.min(allPages.length - 1, this.#feedIndex + 2);
      pages = allPages.slice(from, to + 1);
    }
    // 先把这几页上一次定的字号全撤掉，再统一量：读之前不夹写，免得逐页强制布局
    for (const page of pages) {
      page.querySelector<HTMLElement>(".mm-feed-inner")?.style.removeProperty("--fit");
      delete page.dataset.fit;
    }
    const over: Array<{ page: HTMLElement; inner: HTMLElement; room: number; full: number }> = [];
    for (const page of pages) {
      const body = page.querySelector<HTMLElement>(".mm-feed-body");
      const inner = page.querySelector<HTMLElement>(".mm-feed-inner");
      if (!body || !inner) continue;
      const room = body.clientHeight;
      const full = inner.scrollHeight;
      if (room > 0 && full > room) over.push({ page, inner, room, full });
    }

    for (const job of over) {
      // 二分缩字号（最多 8 次测量）替代每次 -0.04 线性硬试（常要 10+ 次强制回流）
      const s = shrinkScaleToFit(job.room, job.full, FEED_FIT_MIN, (scale) => {
        job.inner.style.setProperty("--fit", scale.toFixed(3));
        return job.inner.scrollHeight;
      });
      job.inner.style.setProperty("--fit", s.toFixed(3));
      job.page.dataset.fit = s.toFixed(2);
    }
  }

  /** 只重画翻页容器：手机上长列表本来就藏着，不必为一张卡把整块列表重建一遍 */
  #refreshFeed(): void {
    const book = this.#notebook();
    if (!book || !this.#feedScroller) return;
    this.#renderFeed(this.#shownEntries(book));
  }

  /** 编辑行右上角的「完成」：把没落盘的字冲进库，再换回只读的阅读卡 */
  #feedDoneButton(card: Card): HTMLButtonElement {
    const done = document.createElement("button");
    done.type = "button";
    done.className = "mm-btn mm-btn-sm mm-feed-done";
    done.textContent = "完成";
    done.title = "改完了，换回只读";
    done.addEventListener("click", () => {
      this.flush();
      this.#feedEditing.delete(card.id);
      this.#refreshFeed();
    });
    return done;
  }

  /**
   * 翻页里的阅读卡：默认只读。
   *
   * 手指在长答案上滑动只是滚字，不会像编辑行那样一碰就弹键盘把半张卡顶出屏幕；
   * 关键词照常高亮，挖空按原文显示。要改点右上角「编辑」，改完点「完成」。
   */
  #renderFeedReader(card: Card, index: number): HTMLElement {
    const type = cardType(card);
    const row = document.createElement("article");
    row.className = "mm-note-card mm-feed-reader";
    row.dataset.cardId = card.id;

    const head = document.createElement("div");
    head.className = "mm-note-card-head";

    const num = document.createElement("span");
    num.className = "mm-note-card-num";
    num.textContent = String(index + 1);

    const badge = document.createElement("span");
    badge.className = "mm-type-badge " + type;
    badge.textContent = type === "cloze" ? "挖空卡" : "问答卡";

    const spacer = document.createElement("span");
    spacer.className = "mm-spacer";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "mm-btn mm-btn-sm mm-feed-edit";
    editBtn.textContent = "编辑";
    editBtn.title = "改这张卡";
    editBtn.addEventListener("click", () => {
      this.#feedEditing.add(card.id);
      this.#refreshFeed();
      this.#growEditingCards();
    });

    head.append(num, badge, spacer, this.#starButton(card), editBtn);

    const body = document.createElement("div");
    body.className = "mm-feed-body";
    const inner = document.createElement("div");
    inner.className = "mm-feed-inner";

    if (type === "basic") {
      const q = document.createElement("div");
      q.className = "mm-feed-q";
      if (card.question.trim()) {
        this.#appendMarks(q, card, "question", { maskKw: false, maskHide: false, holes: false });
      } else {
        q.textContent = "（这张卡还没有写问题）";
        q.classList.add("mm-feed-empty");
      }
      const a = document.createElement("div");
      a.className = "mm-feed-a";
      const layers =
        card.answer.trim() && isLayeredAnswerText(card.answer)
          ? parseLayeredAnswer(card.answer)
          : null;
      if (layers) {
        a.classList.add("mm-feed-layered");
        this.#appendLayeredView(a, card, layers, false, false);
      } else if (card.answer.trim()) {
        // 阅读态按原文显示（含普通（）），不走 #study 的背诵遮洞（否则未进背诵时 s 为空会永远点不开）
        this.#appendMarks(a, card, "answer", { maskKw: false, maskHide: false, holes: false });
      } else {
        a.textContent = "（这张卡还没有写答案）";
        a.classList.add("mm-feed-empty");
      }
      inner.append(q, a);
    } else {
      this.#appendClozeReaderSection(inner, card, "mm-feed-a");
    }

    body.append(inner);
    row.append(head, body);
    return row;
  }

  /** 滚动停下后按滚动位置反推现在是第几张（scroll-snap 保证落点对准一张的顶边） */
  #syncFeedFromScroll(): void {
    const scroller = this.#feedScroller;
    if (!scroller) return;
    const y = scroller.scrollTop;
    if (this.#feedVirtual) {
      if (this.#feedIds.length === 0 || this.#feedPageH <= 0) return;
      // 等高一屏虚拟页：纯数学定位当前页，0 次 DOM 几何读取；窗口滑动靠等高占位块不换行、不跳顶
      const best = Math.max(0, Math.min(this.#feedIds.length - 1, Math.round(y / this.#feedPageH)));
      const idxChanged = best !== this.#feedIndex;
      if (idxChanged) {
        this.#feedIndex = best;
        this.#feedHintDone = true;
        this.#feedHintEl?.classList.add("gone");
        this.#syncFeedCount();
      }
      const winChanged = this.#mountFeedWindow(this.#feedEntries, best);
      if (idxChanged || winChanged) this.#scheduleFeedFit();
      return;
    }
    if (scroller.children.length === 0) return;
    // 二分找最近页（O(log N) 次 offsetTop 读取）：原来每次滚动帧都对全部页读一遍 offsetTop
    const best = nearestPageIndex(
      (i) => (scroller.children[i] as HTMLElement).offsetTop,
      scroller.children.length,
      y,
    );
    if (best !== this.#feedIndex) {
      this.#feedIndex = best;
      this.#feedHintDone = true;
      this.#feedHintEl?.classList.add("gone");
      this.#syncFeedCount();
      this.#scheduleFeedFit();
    }
  }

  /** 键盘 / 按钮翻页：滚到下一张（滚到位后 scroll 事件会把 #feedIndex 同步回来） */
  #pageFeed(delta: number): void {
    const scroller = this.#feedScroller;
    if (!scroller) return;
    if (this.#feedVirtual) {
      const last = this.#feedIds.length - 1;
      if (last < 0) return;
      const next = Math.min(Math.max(this.#feedIndex + delta, 0), last);
      if (next === this.#feedIndex) return;
      this.#feedIndex = next;
      this.#feedHintDone = true;
      this.#feedHintEl?.classList.add("gone");
      this.#syncFeedCount();
      this.#mountFeedWindow(this.#feedEntries, next);
      this.#scheduleFeedFit();
      const target = this.#feedPageMap.get(next);
      scroller.scrollTo({
        top: target ? target.offsetTop : next * this.#feedPageH,
        behavior: "smooth",
      });
      return;
    }
    const last = scroller.children.length - 1;
    if (last < 0) return;
    const next = Math.min(Math.max(this.#feedIndex + delta, 0), last);
    if (next === this.#feedIndex) return;
    const page = scroller.children[next] as HTMLElement | undefined;
    if (!page) return;
    this.#feedIndex = next;
    this.#feedHintDone = true;
    this.#feedHintEl?.classList.add("gone");
    this.#syncFeedCount();
    this.#scheduleFeedFit();
    scroller.scrollTo({ top: page.offsetTop, behavior: "smooth" });
  }

  #emptyAddButton(label: string, type: CardType): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "mm-btn primary";
    btn.textContent = label;
    btn.addEventListener("click", () => this.#addCard(type));
    return btn;
  }
  #addCard(type: CardType): void {
    this.flush();
    // 新卡是空的，多半不在这几条命中里：与其把光标塞进别人的卡里，不如先把筛掉的那层掀开
    if (this.#libQuery) {
      this.#libQuery = "";
      if (this.#libInput) this.#libInput.value = "";
    }
    // 新卡归哪章：正看着某一章 → 这一章；「全部」→ 当前选中的造卡章；
    // 都没有 → 不落未分章
    const chapterId = this.#libChapter ?? this.#deckChapterId();
    if (!chapterId) {
      void alertDialog("先选一个章节（页头「＋ 新建章节」或点造卡台的章节 chip），再建卡。", "还没有选章节");
      return;
    }
    this.#selecting = false;
    this.#selected.clear();
    const beforeIds = new Set((this.#notebook()?.cards ?? []).map((c) => c.id));
    this.#cb.onAddCard?.(type, chapterId);
    // 新卡建好后直接处于编辑态，不用先点一次「编辑」才能写字
    setTimeout(() => {
      const latest = this.#notebook();
      if (!latest) return;
      const fresh = latest.cards.filter((c) => !beforeIds.has(c.id));
      const target = fresh[fresh.length - 1];
      if (target) {
        this.#editingCards.add(target.id);
        this.#renderLibraryListNow();
        const row = this.#libList?.querySelector<HTMLElement>(`.mm-note-card[data-card-id="${target.id}"]`);
        row?.querySelector<HTMLElement>("textarea.mm-kw-input, textarea.mm-layer-grow, input.mm-field-input")?.focus();
      }
    }, 0);
  }

  /** 点一下翻档：无星 → 星标 → 双星标 → 无星（不改位置；「一键整理」才按星标数排） */
  #starButton(card: Card): HTMLButtonElement {
    const starBtn = document.createElement("button");
    starBtn.type = "button";
    let level = starLevel(card);
    const paint = (next: 0 | 1 | 2): void => {
      const face = starFace(next);
      starBtn.className =
        "mm-card-icon-btn" + (next ? " star" : "") + (next === 2 ? " double" : "");
      starBtn.textContent = face.text;
      starBtn.title = face.title;
    };
    paint(level);
    starBtn.addEventListener("click", () => {
      // 先把别处没落盘的字冲进库，别被重绘吞掉
      this.flush();
      // 星标不进结构签名（列表不重建），按钮先自己翻到下一档，手感不等数据回来
      level = nextStarLevel(level);
      paint(level);
      this.#cb.onToggleStar?.(card.id, this.#owningSid());
      // 位置不动：卡的顺序是用户自己排的，想按星标排一起用「一键整理」
      // 星标变了但列表没重建 →「一键整理」的可点状态得自己同步
      this.#syncSortTools();
    });
    return starBtn;
  }

  /** 「一键整理 / 修复空挖空卡 / 查重」：库里有对应目标才显示或可点（列表不重建时手动同步） */
  #duplicateGroupCount(note: Note | null): number {
    if (!note) return 0;
    const memo = this.#dupCountMemo;
    if (memo && memo.updatedAt === note.updatedAt && memo.length === note.cards.length) return memo.count;
    const count = countDuplicateGroups(note);
    this.#dupCountMemo = { updatedAt: note.updatedAt, length: note.cards.length, count };
    return count;
  }

  #syncSortTools(): void {
    const note = this.#notebook();
    const hasStar = !!note && note.cards.some((c) => c.star);
    for (const el of this.pane.querySelectorAll<HTMLButtonElement>(".mm-sort-star-btn")) {
      el.disabled = !hasStar;
    }
    const emptyCount = note ? countEmptyClozes(note) : 0;
    for (const el of this.pane.querySelectorAll<HTMLButtonElement>(".mm-repair-empty-btn")) {
      el.textContent = emptyCount > 0 ? `修复空挖空 (${emptyCount})` : "修复空挖空";
      el.style.display = emptyCount > 0 ? "" : "none";
    }
    const dupCount = this.#duplicateGroupCount(note);
    for (const el of this.pane.querySelectorAll<HTMLButtonElement>(".mm-dedupe-btn")) {
      el.textContent = dupCount > 0 ? `查重 (${dupCount})` : "查重";
      el.style.display = dupCount > 0 ? "" : "none";
    }
    for (const el of this.pane.querySelectorAll<HTMLButtonElement>(".mm-dedupe-feed-btn")) {
      el.style.display = dupCount > 0 ? "" : "none";
      el.title = dupCount > 0 ? `查重合并重复卡（发现 ${dupCount} 组重复）` : "查重合并重复卡（保留导图挂接）";
    }
  }

  /** 单卡「分点辅助挖空」：生成建议稿放进可编辑预览框，用户改完括号点确认才写回 */
  async #openClozeSuggestDialog(cardId: string, currentAnswer: string): Promise<void> {
    const suggestion = suggestClozeText(currentAnswer);
    const box = document.createElement("div");
    const tip = document.createElement("p");
    tip.style.margin = "0 0 8px";
    tip.style.lineHeight = "1.6";
    tip.textContent =
      suggestion.added > 0
        ? `已按分点结构建议加 ${suggestion.added} 处（）。（）里的字背诵时遮住，可直接增删括号调整后再确认。`
        : "没自动找到合适的分点词。你可以在下面原文里直接用中文括号（答案）包上要遮的词，再点确认。";
    const ta = document.createElement("textarea");
    ta.className = "mm-field-input";
    ta.rows = 10;
    ta.value = suggestion.text;
    ta.style.width = "100%";
    ta.style.boxSizing = "border-box";
    ta.style.fontFamily = "inherit";
    ta.setAttribute("aria-label", "辅助挖空预览（可直接修改括号位置）");
    box.append(tip, ta);

    const ok = await panelDialog({
      title: "分点辅助挖空预览",
      body: box,
      okText: "确认用这份挖空",
      cancelText: "取消",
      focus: "ok",
    });
    if (!ok) return;
    const nextAnswer = ta.value;
    if (nextAnswer === currentAnswer) return;
    this.#cb.onRepairCards?.([{ cardId, answer: nextAnswer }], this.#owningSid());
  }

  /** 批量修复当前卡库（或正看着的一章）里的 0 挖空挖空卡，可选顺带清星；一次落库只占一步撤销 */
  async #openEmptyClozeRepairDialog(): Promise<void> {
    const note = this.#notebook();
    if (!note) return;
    const chapterId = this.#libChapter;
    const chapterName = chapterId
      ? chaptersOf(note).find((ch) => ch.id === chapterId)?.name ?? null
      : null;
    const emptyInScope = countEmptyClozes(note, chapterId);
    if (emptyInScope === 0) {
      await alertDialog(
        chapterName
          ? `「${chapterName}」里没有需要修复的空挖空卡。`
          : "当前卡库里没有需要修复的空挖空卡（挖空卡都有（）洞）。",
        "不用修",
      );
      return;
    }

    let starredInScope = 0;
    let totalInScope = 0;
    for (const c of note.cards) {
      if (chapterId && c.chapterId !== chapterId) continue;
      totalInScope++;
      if (c.star) starredInScope++;
    }

    const box = document.createElement("div");
    const scopeText = chapterName ? `本章「${chapterName}」` : "当前卡库全部范围";
    const p1 = document.createElement("p");
    p1.style.margin = "0 0 10px";
    p1.style.lineHeight = "1.6";
    p1.textContent = `${scopeText}里有 ${emptyInScope} 张标了「挖空卡」、但正文没有（）挖空的卡。现在会把它们全部转为「问答卡」：正面保留你的问题，答案原文一字不动，翻面才显示答案。`;
    const p2 = document.createElement("p");
    p2.style.margin = "0 0 12px";
    p2.style.lineHeight = "1.6";
    p2.textContent = "确认后整批只占一步撤销（电脑 Ctrl+Z / 撤销按钮可一次退回）。想保留挖空形式的单卡，也可以不批量转，回卡库逐张点「分点辅助挖空」。";

    const starLabel = document.createElement("label");
    starLabel.style.display = "flex";
    starLabel.style.alignItems = "flex-start";
    starLabel.style.gap = "8px";
    starLabel.style.cursor = "pointer";
    starLabel.style.lineHeight = "1.5";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    // 星标占比超过七成时默认建议清空重标（全标星等于没筛），其余情况默认不动星标
    cb.checked = starredInScope > 0 && starredInScope / Math.max(1, totalInScope) >= 0.7;
    const starText = document.createElement("span");
    starText.textContent = `同时清空${scopeText}的星标（现有 ${starredInScope} / ${totalInScope} 张带星；全标星筛不出重点，清空后可按 2027 大纲应用层考点重新分层）`;
    starLabel.append(cb, starText);
    box.append(p1, p2, starLabel);

    const ok = await panelDialog({
      title: `修复 ${emptyInScope} 张空挖空卡`,
      body: box,
      okText: "确认批量修复",
      cancelText: "取消",
      focus: "ok",
    });
    if (!ok) return;
    this.flush();
    const freshNote = this.#notebook() ?? note;
    const ops = buildEmptyClozeFixOps(freshNote, chapterId, cb.checked);
    const changed = this.#cb.onRepairCards?.(ops, this.#owningSid()) ?? 0;
    this.#syncSortTools();
    await alertDialog(`已修复 ${changed} 张卡（空挖空卡已转为问答卡）。`, "修复完成");
  }

  /**
   * 安全查重合并弹窗：每组单选「保留哪张」（radio 天然保证一组最多选一个），
   * 展示原文（含括号挖空位置）、卡型、星标、分组与导图挂接位置，用户确认后才执行。
   */
  async #openDedupeMergeDialog(): Promise<void> {
    this.flush();
    const note = this.#notebook();
    const subject = this.#currentSubject();
    if (!note || !subject) return;
    const groups = findDuplicateGroups(note, subject);
    const removeTotal = groups.reduce((sum, g) => sum + (g.members.length - 1), 0);
    if (groups.length === 0 || removeTotal === 0) {
      await alertDialog("当前卡库没有发现内容重复的卡片。", "查重合并");
      return;
    }

    const chapterName = (cid?: string): string => {
      if (!cid) return "未分章";
      const ch = chaptersOf(note).find((c) => c.id === cid);
      return ch ? ch.name : "未分章";
    };

    const body = document.createElement("div");
    body.className = "mm-dedupe-body";

    const intro = document.createElement("div");
    intro.className = "mm-dedupe-intro";
    intro.textContent =
      "只列「问题与答案文字完全一致」的卡（忽略（）挖空位置、【】/〖〗标记、空白与标点差异）；答案相同但问法不同的不列入。";
    body.append(intro);

    const groupBoxes: Array<{ group: (typeof groups)[number]; idx: number }> = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi]!;
      groupBoxes.push({ group: g, idx: gi });
      const box = document.createElement("div");
      box.className = "mm-dedupe-group";
      box.dataset.groupIndex = String(gi);

      const gHead = document.createElement("div");
      gHead.className = "mm-dedupe-group-head";
      const gTitle = document.createElement("strong");
      gTitle.textContent = `第 ${gi + 1} 组 · ${g.members.length} 张重复`;
      const gSub = document.createElement("span");
      gSub.textContent = `保留 1 张，删除其余 ${g.members.length - 1} 张`;
      gHead.append(gTitle, gSub);
      box.append(gHead);

      for (const m of g.members) {
        const label = document.createElement("label");
        const isChecked = m.card.id === g.keepCardId;
        label.className = isChecked ? "mm-dedupe-opt mm-selected" : "mm-dedupe-opt";
        label.dataset.keepOption = m.card.id;
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = `mm-dedupe-keep-${gi}`;
        radio.value = m.card.id;
        radio.checked = isChecked;

        const txt = document.createElement("div");
        txt.className = "mm-dedupe-opt-text";
        const meta = document.createElement("div");
        meta.className = "mm-dedupe-meta";
        const typeLabel = cardType(m.card) === "cloze" ? "挖空卡" : "问答卡";
        const starLabel = m.card.star === 2 ? " · ★★双星" : m.card.star ? " · ★星标" : "";
        meta.textContent = `卡库第 ${m.index + 1} 张 · ${typeLabel}${starLabel} · ${chapterName(m.card.chapterId)} · ${
          m.refCount > 0 ? `挂图 ${m.refCount} 处` : "未挂图"
        }`;
        txt.append(meta);

        if (m.card.question.trim()) {
          const qLine = document.createElement("div");
          qLine.className = "mm-dedupe-line";
          qLine.textContent = `问：${m.card.question}`;
          txt.append(qLine);
        }
        const aLine = document.createElement("div");
        aLine.className = "mm-dedupe-line mm-dedupe-answer";
        aLine.textContent = `答：${m.card.answer}`;
        txt.append(aLine);

        if (m.siteHints.length > 0) {
          const sLine = document.createElement("div");
          sLine.className = "mm-dedupe-sites";
          sLine.textContent = `挂在：${m.siteHints.join("、")}${
            m.refCount > m.siteHints.length ? " 等" : ""
          }`;
          txt.append(sLine);
        }

        label.append(radio, txt);
        box.append(label);
      }
      body.append(box);
    }

    const footNote = document.createElement("div");
    footNote.className = "mm-dedupe-foot-note";
    footNote.textContent =
      "合并后：保留卡原文与分组不变；被删卡的导图挂接全部转到保留卡（不丢挂接、不重复）；星标取最大；回炉排期取更早到期。";
    body.append(footNote);

    // 不用 :has()（守 Chrome 80）：radio 变化时手动同步所在选项行的高亮类
    body.addEventListener("change", (ev) => {
      const target = ev.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "radio") return;
      for (const opt of body.querySelectorAll<HTMLElement>(".mm-dedupe-opt")) {
        const r = opt.querySelector<HTMLInputElement>('input[type="radio"]');
        opt.classList.toggle("mm-selected", Boolean(r && r.checked));
      }
    });

    const ok = await panelDialog({
      title: `卡库查重合并（${groups.length} 组重复）`,
      body,
      okText: `合并并删除 ${removeTotal} 张重复卡`,
      cancelText: "取消",
      focus: "cancel",
      panelClass: "mm-modal-dedupe",
    });
    if (!ok) return;

    // 弹窗期间卡库若有新改动，执行器内部会按最新卡库与内容一致性再校验一次
    this.flush();
    const choices: DedupeMergeChoice[] = [];
    for (const { group, idx } of groupBoxes) {
      const checked = body.querySelector<HTMLInputElement>(
        `input[name="mm-dedupe-keep-${idx}"]:checked`,
      );
      const keepId = checked ? checked.value : group.keepCardId;
      choices.push({
        keepId,
        removeIds: group.members.map((m) => m.card.id).filter((id) => id !== keepId),
      });
    }

    const res = this.#cb.onMergeDuplicateCards?.(choices, this.#owningSid()) ?? {
      removedCards: 0,
      migratedRefs: 0,
    };
    this.#syncSortTools();
    await alertDialog(
      res.removedCards > 0
        ? `已合并清理 ${res.removedCards} 张重复卡，迁移 ${res.migratedRefs} 处导图挂接。需要反悔可按 Ctrl+Z 一步撤销。`
        : "没有执行合并（相关卡片在弹窗期间已发生变化，或所选卡不存在）。",
      "查重完成",
    );
  }

  #syncRowPosition(row: HTMLElement, index: number, visibleCount: number): void {
    const num = row.querySelector<HTMLElement>(".mm-note-card-num");
    if (num && num.textContent !== String(index + 1)) num.textContent = String(index + 1);
    const btns = row.querySelectorAll<HTMLButtonElement>("button.updown");
    const upDisabled = index === 0;
    if (btns[0] && btns[0].disabled !== upDisabled) btns[0].disabled = upDisabled;
    const downDisabled = index >= visibleCount - 1;
    if (btns[1] && btns[1].disabled !== downDisabled) btns[1].disabled = downDisabled;
  }

  /** 点击上下移那一刻才现算可见邻居（行 DOM 复用后闭包里的旧邻居不会过期） */
  #visibleNeighbors(cardId: string): { prev?: string; next?: string } {
    const book = this.#notebook();
    if (!book) return {};
    const ids = this.#shownEntries(book).map((e) => e.card.id);
    const pos = ids.indexOf(cardId);
    if (pos < 0) return {};
    return {
      prev: pos > 0 ? ids[pos - 1] : undefined,
      next: pos < ids.length - 1 ? ids[pos + 1] : undefined,
    };
  }

  #renderCardRow(card: Card, index: number, total: number, visibleIds?: string[], source: "list" | "feed" = "list"): HTMLElement {
    if (this.#selecting) return this.#renderPickRow(card, index);
    const initialPos = visibleIds ? visibleIds.indexOf(card.id) : index;
    const initialLen = visibleIds ? visibleIds.length : total;

    const row = document.createElement("article");
    row.className = "mm-note-card";
    row.dataset.cardId = card.id;

    const type = cardType(card);

    const head = document.createElement("div");
    head.className = "mm-note-card-head";

    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "mm-card-icon-btn mm-card-grip";
    grip.textContent = "⠿";
    grip.title = "按住拖动，调整这张卡的顺序";
    grip.setAttribute("aria-label", "拖动排序");
    grip.addEventListener("pointerdown", (e) => this.#startCardDrag(e, card.id, row));

    const num = document.createElement("span");
    num.className = "mm-note-card-num";
    num.textContent = String(index + 1);

    const typeSel = document.createElement("select");
    typeSel.className = "mm-type-select";
    typeSel.title = "切换卡片类型";
    for (const [value, label] of [
      ["basic", "问答卡"],
      ["cloze", "挖空卡"],
    ] as const) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      typeSel.append(opt);
    }
    typeSel.value = type;
    typeSel.addEventListener("change", () => {
      this.#flushCard(card.id);
      this.#cb.onSetCardType?.(card.id, typeSel.value as CardType, this.#owningSid());
    });

    const spacer = document.createElement("span");
    spacer.className = "mm-spacer";

    const starBtn = this.#starButton(card);

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "mm-card-icon-btn updown";
    upBtn.textContent = "↑";
    upBtn.title = "上移";
    upBtn.setAttribute("aria-label", "上移");
    upBtn.disabled = initialPos <= 0;
    upBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      const prevId = this.#visibleNeighbors(card.id).prev;
      if (prevId) {
        const target = this.#realIndexOf(prevId);
        if (target >= 0) this.#cb.onReorderCard?.(card.id, target, this.#owningSid());
      } else {
        this.#cb.onMoveCard?.(card.id, -1, this.#owningSid());
      }
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "mm-card-icon-btn updown";
    downBtn.textContent = "↓";
    downBtn.title = "下移";
    downBtn.setAttribute("aria-label", "下移");
    downBtn.disabled = initialPos < 0 || initialPos >= initialLen - 1;
    downBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      const nextId = this.#visibleNeighbors(card.id).next;
      if (nextId) {
        const nextIndex = this.#realIndexOf(nextId);
        // moveCardTo 的下标是「摘掉自己之后」的插入位：插到下一张可见卡后面 = 它的原下标
        if (nextIndex >= 0) this.#cb.onReorderCard?.(card.id, nextIndex, this.#owningSid());
      } else {
        this.#cb.onMoveCard?.(card.id, 1, this.#owningSid());
      }
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mm-card-icon-btn danger";
    delBtn.textContent = "✕";
    delBtn.title = "删除这张卡";
    delBtn.setAttribute("aria-label", "删除这张卡");
    delBtn.addEventListener("click", () => void this.#confirmRemoveCard(card));

    head.append(grip, num, typeSel, spacer, starBtn, upBtn, downBtn, delBtn);
    if (source === "list" && this.#editingCards.has(card.id)) {
      const doneBtn = document.createElement("button");
      doneBtn.type = "button";
      doneBtn.className = "mm-btn mm-btn-sm mm-lib-edit-done";
      doneBtn.textContent = "完成";
      doneBtn.title = "已自动保存；收起编辑，回到整洁的阅读卡";
      doneBtn.addEventListener("click", () => {
        this.#flushCard(card.id);
        this.#editingCards.delete(card.id);
        this.#renderLibraryListNow();
      });
      head.insertBefore(doneBtn, delBtn);
    }

    const fields = document.createElement("div");
    fields.className = "mm-note-card-fields";

    if (type === "basic") {
      const layerOverride = this.#structuredEditCards.get(card.id);
      const useLayered = layerOverride !== undefined ? layerOverride : isLayeredAnswerText(card.answer);
      if (useLayered) {
        this.#buildLayeredAnswerEditor(card, row, fields);
      } else {
      row.dataset.answerMode = "plain";
      // 输入框先建，计数文案要引用它们；refreshCount 用一层闭包绕开先后顺序
      let refreshCount = (): void => {};
      const qArea = this.#keywordArea(
        card,
        "question",
        2,
        "输入问题，例如：为什么要马克思主义中国化时代化？",
        () => refreshCount(),
      );
      const aArea = this.#keywordArea(
        card,
        "answer",
        5,
        "输入要点。选中想盯住的词 → 点「标记」；想遮住时才揭晓的内容用〖〗包起来。",
        () => refreshCount(),
      );
      const qTa = qArea.ta;
      const aTa = aArea.ta;

      fields.append(
        this.#fieldLabel("正面 · 问题"),
        qArea.wrap,
        this.#fieldLabel("背面 · 答案"),
        aArea.wrap,
      );

      // 标的是最后一次聚焦的那个框：题干里的限定词同样值得盯
      let target: HTMLTextAreaElement = aTa;
      qTa.addEventListener("focus", () => {
        target = qTa;
      });
      aTa.addEventListener("focus", () => {
        target = aTa;
      });

      const tools = document.createElement("div");
      tools.className = "mm-cloze-tools";

      let parenOpenNow = Boolean(card.parenOpen);
      const selfTestLabel = (raw: string): number => {
        const h = countHides(raw);
        return parenOpenNow ? h : countHoles(raw);
      };
      const selfToggleLabel = document.createElement("label");
      selfToggleLabel.className = "mm-paren-open-toggle";
      selfToggleLabel.title = "开启后，背面普通中文括号（如（效率））保持原文露出，不再自动遮成洞；自测遮词由下方「遮住考一考」按钮添加";
      const selfToggleCb = document.createElement("input");
      selfToggleCb.type = "checkbox";
      selfToggleCb.dataset.role = "paren-open-cb";
      selfToggleCb.checked = parenOpenNow;
      selfToggleCb.addEventListener("change", () => {
        parenOpenNow = selfToggleCb.checked;
        this.#flushCard(card.id);
        this.#cb.onSetParenOpen?.(card.id, parenOpenNow, this.#owningSid());
        refreshCount();
      });
      selfToggleLabel.append(selfToggleCb, document.createTextNode("普通（）不自动遮"));

      const selfTestBtn = document.createElement("button");
      selfTestBtn.type = "button";
      selfTestBtn.className = "mm-btn mm-btn-sm mm-self-test-btn";
      selfTestBtn.textContent = "遮住考一考";
      selfTestBtn.title = "把选中的词标成自测遮词（默认遮住、点一下揭晓）";
      selfTestBtn.addEventListener("mousedown", (e) => e.preventDefault());
      selfTestBtn.addEventListener("click", () => {
        const ta = target;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        const selected = ta.value.slice(start, end);
        const [open, close] = parenOpenNow ? ["〖", "〗"] : ["（", "）"];
        const inserted = selected ? `${open}${selected}${close}` : `${open}${close}`;
        ta.setRangeText(inserted, start, end, "end");
        ta.focus();
        ta.setSelectionRange(selected ? start + inserted.length - 1 : start + open.length, selected ? start + inserted.length - 1 : start + open.length);
        this.#queueUpdate(card.id, { [ta === qTa ? "question" : "answer"]: ta.value });
        refreshCount();
        if (ta === qTa) qArea.sync();
        else aArea.sync();
      });

      const splitBtn = document.createElement("button");
      splitBtn.type = "button";
      splitBtn.className = "mm-btn mm-btn-sm mm-split-card-btn";
      splitBtn.dataset.role = "split-card";
      splitBtn.textContent = "拆成多卡";
      splitBtn.title = "把一题多问拆成几张单考点小卡（先出预览，可改再确认；一步撤销）";
      splitBtn.addEventListener("click", () => void this.#openCardSplitDialog(card.id, qTa.value));

      // 桌面端用选区旁浮出的「标记」，这里只留给手机；计数两边都留。
      // 下拉选标成哪一类：关键词【】（盯住的词）或 隐藏〖〗（遮罩时才收成 ▢、点一下揭晓）。
      const markKind = document.createElement("select");
      markKind.className = "mm-btn mm-btn-sm mm-kw-bottom-mark";
      markKind.title = "先选中文字，再选包成哪类标记";
      const optKw = document.createElement("option");
      optKw.value = "kw";
      optKw.textContent = "标为得分词（翻面高亮）";
      const optHide = document.createElement("option");
      optHide.value = "hide";
      optHide.textContent = "隐藏短口诀（点按揭晓）";
      markKind.append(optKw, optHide);

      const kwCount = document.createElement("span");
      kwCount.className = "mm-cloze-count";
      refreshCount = (): void => {
        const n = countMarks(qTa.value) + countMarks(aTa.value);
        const st = selfTestLabel(aTa.value);
        const parts: string[] = [];
        if (n > 0) parts.push(`${n} 处得分词`);
        if (st > 0) parts.push(`${st} 个自测点`);
        kwCount.textContent = parts.length > 0 ? parts.join(" · ") : "未加自测点（选中文字点「遮住考一考」）";
      };

      const insertMark = (kind: "kw" | "hide"): void => {
        const ta = target;
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        const selected = ta.value.slice(start, end);
        const [open, close] = kind === "hide" ? ["〖", "〗"] : ["【", "】"];
        const inserted = selected ? `${open}${selected}${close}` : `${open}${close}`;
        ta.setRangeText(inserted, start, end, "end");
        const caret = selected ? start + inserted.length - 1 : start + 1;
        ta.focus();
        ta.setSelectionRange(caret, caret);
        const field = ta === qTa ? "question" : "answer";
        this.#queueUpdate(card.id, { [field]: ta.value });
        refreshCount();
        if (field === "question") qArea.sync();
        else aArea.sync();
      };

      // 用 mousedown 阻止默认，别让下拉抢走 textarea 的选区
      markKind.addEventListener("mousedown", (e) => e.preventDefault());
      // 手机下拉菜单里点回「当前已选中」的项不会触发 change，所以连 click 一起听；
      // 一次选择里两者可能先后都到，用时间戳去重，保证只标一次
      let lastApplyAt = 0;
      const applyKind = (): void => {
        const now = Date.now();
        if (now - lastApplyAt < 80) return;
        lastApplyAt = now;
        insertMark(markKind.value === "hide" ? "hide" : "kw");
      };
      markKind.addEventListener("change", applyKind);
      markKind.addEventListener("click", applyKind);

      const draftLayerBtn = document.createElement("button");
      draftLayerBtn.type = "button";
      draftLayerBtn.className = "mm-btn mm-btn-sm mm-layer-draft-btn";
      draftLayerBtn.textContent = "整理分层草稿";
      draftLayerBtn.title = "把「一句话 / ①编号 / 补充」整理成总纲、得分点与补充三层，预览确认后才写入";
      draftLayerBtn.addEventListener("click", () => void this.#openLayerDraftPreview(card.id));
      const toLayerBtn = document.createElement("button");
      toLayerBtn.type = "button";
      toLayerBtn.className = "mm-btn mm-btn-sm";
      toLayerBtn.textContent = "切到分层框";
      toLayerBtn.title = "切到「总纲 + 得分点」分区输入框；不改已有文字格式";
      // mousedown 先拦住默认抢焦点：否则先触发 row focusout 保存并重建行，本按钮在 click 前被换掉导致第一次点不动
      toLayerBtn.addEventListener("mousedown", (e) => e.preventDefault());
      toLayerBtn.addEventListener("click", () => {
        this.#flushCard(card.id);
        this.#structuredEditCards.set(card.id, true);
        this.#renderLibraryListNow();
      });

      tools.append(draftLayerBtn, toLayerBtn, selfTestBtn, selfToggleLabel, markKind, kwCount, splitBtn);
      fields.append(tools);
      qTa.addEventListener("input", refreshCount);
      aTa.addEventListener("input", refreshCount);
      refreshCount();
      }
    } else {
      const qInput = this.#textInput(card, "question", "这张卡在问什么？不填也行");
      fields.append(
        this.#fieldLabel("出处 / 语境提示（可空）"),
        qInput,
        this.#fieldLabel("挖空原文"),
        this.#textArea(
          card,
          "answer",
          7,
          "贴要背的原文，例如：\n第一，用（和平赎买）的方法改造资本主义工商业。\n第二，采取（国家资本主义）的过渡形式。",
        ),
      );

      const tools = document.createElement("div");
      tools.className = "mm-cloze-tools";

      const wrapBtn = document.createElement("button");
      wrapBtn.type = "button";
      wrapBtn.className = "mm-btn mm-btn-sm";
      wrapBtn.dataset.role = "cloze-wrap-toggle";
      wrapBtn.textContent = "挖空 / 取消";
      wrapBtn.title = "选中文字包上（），已包括号的再点一次去掉括号；不选插入空白挖空（快捷键 Alt+C）";

      const unwrapCurBtn = document.createElement("button");
      unwrapCurBtn.type = "button";
      unwrapCurBtn.className = "mm-btn mm-btn-sm";
      unwrapCurBtn.dataset.role = "cloze-unwrap-here";
      unwrapCurBtn.textContent = "去当前洞括号";
      unwrapCurBtn.title = "光标停在哪处（）里，就剥掉哪处的括号、保留文字（快捷键 Alt+X）";

      const suggestBtn = document.createElement("button");
      suggestBtn.type = "button";
      suggestBtn.className = "mm-btn mm-btn-sm";
      suggestBtn.textContent = "分点辅助挖空";
      suggestBtn.title = "按①②/标签：内容等结构建议挖空，弹出预览改完括号再确认";

      const toBasicBtn = document.createElement("button");
      toBasicBtn.type = "button";
      toBasicBtn.className = "mm-btn mm-btn-sm";
      toBasicBtn.textContent = "转为问答卡";
      toBasicBtn.title = "正面看问题、翻面看答案（没洞的挖空卡建议这样背，原文不动）";

      const splitClozeBtn = document.createElement("button");
      splitClozeBtn.type = "button";
      splitClozeBtn.className = "mm-btn mm-btn-sm";
      splitClozeBtn.dataset.role = "cloze-split";
      splitClozeBtn.textContent = "拆成多卡";
      splitClozeBtn.title = "按①②编号行或句子把多考点挖空卡拆成小挖空卡（预览确认后才执行，可 Ctrl+Z 撤销）";

      const countEl = document.createElement("span");
      countEl.className = "mm-cloze-count";

      const answerTa = fields.querySelector<HTMLTextAreaElement>("textarea")!;
      const applyTextEdit = (res: { text: string; selStart: number; selEnd: number }): void => {
        answerTa.value = res.text;
        answerTa.focus();
        answerTa.setSelectionRange(res.selStart, res.selEnd);
        this.#scheduleGrow(answerTa);
        refreshCount();
        this.#queueUpdate(card.id, { answer: answerTa.value });
      };
      const applyWrapToggle = (): void => {
        applyTextEdit(
          wrapOrUnwrapSelection(answerTa.value, answerTa.selectionStart ?? 0, answerTa.selectionEnd ?? 0),
        );
      };
      const applyUnwrapHere = (): void => {
        const res = unwrapHoleAt(answerTa.value, answerTa.selectionStart ?? 0);
        if (res) applyTextEdit(res);
      };

      // 括号清单：展开列出当前所有洞，误挖的序号/注释括号可一键去括号（只改文本，可撤销）
      const holeList = document.createElement("details");
      holeList.className = "mm-hole-list";
      const holeSummary = document.createElement("summary");
      const holeItems = document.createElement("div");
      holeItems.className = "mm-hole-list-items";
      holeList.append(holeSummary, holeItems);
      const renderHoleList = (): void => {
        const entries = listHoleEntries(answerTa.value);
        holeSummary.textContent = `括号清单（${entries.length} 处洞）${entries.some((e) => e.suspectHint) ? " · 有疑似序号/注释括号，展开可一键去括号" : " · 展开可逐个去括号"}`;
        holeItems.style.display = holeList.open ? "" : "none";
        replaceChildren(holeItems);
        if (!holeList.open) return;
        for (const entry of entries) {
          const chip = document.createElement("span");
          chip.className = "mm-hole-list-item" + (entry.suspectHint ? " suspect" : "");
          const txt = document.createElement("span");
          txt.className = "mm-hole-list-txt";
          txt.textContent = `${entry.index + 1}. ${entry.answer.trim() || "（空）"}`;
          txt.title = entry.answer;
          chip.append(txt);
          if (entry.suspectHint) {
            const tag = document.createElement("span");
            tag.className = "mm-hole-list-suspect";
            tag.textContent = entry.suspectHint;
            chip.append(tag);
          }
          const unBtn = document.createElement("button");
          unBtn.type = "button";
          unBtn.className = "mm-btn mm-btn-sm";
          unBtn.dataset.role = "hole-unwrap-item";
          unBtn.textContent = "去括号";
          unBtn.title = "把这处括号还原成普通正文（文字保留，Ctrl+Z 可撤销）";
          unBtn.addEventListener("mousedown", (e) => e.preventDefault());
          unBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const fresh = listHoleEntries(answerTa.value)[entry.index];
            if (!fresh) return;
            const inner = fresh.answer.replace(/[\s　]/g, "").length === 0 ? "" : fresh.answer;
            const nextText = answerTa.value.slice(0, fresh.start) + inner + answerTa.value.slice(fresh.end);
            const caret = fresh.start + inner.length;
            applyTextEdit({ text: nextText, selStart: caret, selEnd: caret });
            holeList.open = true;
          });
          chip.append(unBtn);
          holeItems.append(chip);
        }
      };
      holeList.addEventListener("toggle", renderHoleList);

      const refreshCount = (): void => {
        const n = countHoles(answerTa.value);
        countEl.textContent = n > 0 ? `${n} 处挖空` : "0 处挖空（背诵将按问答卡遮住答案）";
        toBasicBtn.style.display = n === 0 ? "" : "none";
        renderHoleList();
      };

      // 用 mousedown 阻止默认，别让按钮抢走 textarea 的选区/光标
      wrapBtn.addEventListener("mousedown", (e) => e.preventDefault());
      wrapBtn.addEventListener("click", applyWrapToggle);
      unwrapCurBtn.addEventListener("mousedown", (e) => e.preventDefault());
      unwrapCurBtn.addEventListener("click", applyUnwrapHere);
      answerTa.addEventListener("keydown", (e) => {
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
          const k = (e.key || "").toLowerCase();
          if (k === "c" || e.code === "KeyC") {
            e.preventDefault();
            applyWrapToggle();
          } else if (k === "x" || e.code === "KeyX") {
            e.preventDefault();
            applyUnwrapHere();
          }
        }
      });

      suggestBtn.addEventListener("click", () => {
        this.#dropPending(card.id);
        void this.#openClozeSuggestDialog(card.id, answerTa.value);
      });

      splitClozeBtn.addEventListener("click", () => {
        void this.#openCardSplitDialog(card.id, qInput.value);
      });

      toBasicBtn.addEventListener("click", () => {
        this.#dropPending(card.id);
        const patch = toBasicPatch({ question: qInput.value, answer: answerTa.value });
        this.#cb.onRepairCards?.(
          [{ cardId: card.id, type: patch.type, question: patch.question, answer: patch.answer }],
          this.#owningSid(),
        );
      });

      answerTa.addEventListener("input", refreshCount);
      tools.append(wrapBtn, unwrapCurBtn, suggestBtn, toBasicBtn, splitClozeBtn, countEl);
      fields.append(tools, holeList);
      refreshCount();
    }

    row.append(head, fields);

    row.addEventListener("focusout", () => this.#flushCard(card.id));

    return row;
  }

  /** 多选模式下的一行：不摆输入框，只留勾选、类型、现属章节和一行预览 */
  #renderPickRow(card: Card, index: number): HTMLElement {
    const row = document.createElement("article");
    const on = this.#selected.has(card.id);
    row.className = "mm-note-card mm-pick-card" + (on ? " selected" : "");
    row.dataset.cardId = card.id;
    row.setAttribute("role", "checkbox");
    row.setAttribute("aria-checked", on ? "true" : "false");
    row.tabIndex = 0;

    const head = document.createElement("div");
    head.className = "mm-pick-head";

    const box = document.createElement("span");
    box.className = "mm-select-box";
    box.textContent = on ? "✓" : "";

    const num = document.createElement("span");
    num.className = "mm-pick-num";
    num.textContent = `第 ${index + 1} 张`;

    const type = cardType(card);
    const badge = document.createElement("span");
    badge.className = "mm-type-badge" + (type === "cloze" ? " cloze" : "");
    badge.textContent = type === "cloze" ? "挖空" : "问答";

    head.append(box, num, badge);

    // 已经在别的章里：挑卡时先看见，免得建章后才发现卡被挪走了
    const book = this.#notebook();
    const chapter = book && card.chapterId
      ? chaptersOf(book).find((ch) => ch.id === card.chapterId)
      : undefined;
    if (chapter) {
      const tag = document.createElement("span");
      tag.className = "mm-pick-chapter";
      tag.textContent = chapter.name;
      head.append(tag);
    }

    const text = document.createElement("div");
    text.className = "mm-pick-text";
    text.textContent = plainPreview(card.question || card.answer) || "（空卡）";

    row.append(head, text);
    const toggle = (): void => this.#togglePicked(card.id, row);
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      toggle();
    });
    return row;
  }

  // ─────────────────────────── 卡片拖拽排序 ───────────────────────────

  #cardRows(list: HTMLElement): HTMLElement[] {
    return [...list.children].filter(
      (el): el is HTMLElement => el.classList.contains("mm-note-card"),
    );
  }

  /** 这张卡在库里的第几张（屏上只有筛出来那几行时，DOM 行号不等于库下标） */
  /** 这张卡属于哪一科：回调要带上，别让 main 在写库那一刻回头去猜「当下是哪科」 */
  #owningSid(): string {
    return this.#currentSid ?? "";
  }

  #realIndexOf(cardId: string): number {
    return this.#notebook()?.cards.findIndex((c) => c.id === cardId) ?? -1;
  }

  /**
   * 拖完之后的落位下标：屏上的行号不是库里的行号
   *
   * 换算细节见 dropIndexForFilteredRow —— 可见位置没动就直接回原位。
   */
  #dropIndexOf(list: HTMLElement, row: HTMLElement, startPos: number): number {
    const cards = this.#notebook()?.cards ?? [];
    const rows = this.#cardRows(list);
    return dropIndexForFilteredRow(
      cards.map((card) => card.id),
      rows.map((el) => el.dataset.cardId ?? ""),
      row.dataset.cardId ?? "",
      rows.indexOf(row),
      startPos,
    );
  }

  #startCardDrag(e: PointerEvent, cardId: string, row: HTMLElement): void {
    if (this.#cardDrag || !e.isPrimary) return;
    const list = row.parentElement;
    const handle = e.currentTarget;
    if (!list || !(handle instanceof HTMLElement)) return;
    // 手柄上拦掉默认行为：不抢焦点、不开拖选；触摸滚动由 touch-action: none 压住
    e.preventDefault();
    // 拖动会换位置，先把压着的改动落库；文本改动不进结构签名，这里不会触发重绘
    this.flush();

    // 真指针必有活跃 pointer，capture 不会失败；合成事件（自动化走查）没有。
    // 下面的 move / up 都挂在 window 上，capture 成不成功都不影响收尾
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // 没有 capture 也能收到：window 上的监听不依赖事件落在手柄上
    }

    const drag: CardDrag = {
      cardId,
      row,
      list,
      originalNext: row.nextElementSibling,
      startIndex: this.#realIndexOf(cardId),
      startPos: this.#cardRows(list).indexOf(row),
      pointerId: e.pointerId,
      lastY: e.clientY,
      edge: 0,
      frame: 0,
      moveRaf: 0,
      mids: [],
      rowRefs: [],
      contentBox: null,
      cleanup: () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("blur", onBlur);
        document.removeEventListener("keydown", onKey, true);
        if (drag.frame) cancelAnimationFrame(drag.frame);
        if (drag.moveRaf) cancelAnimationFrame(drag.moveRaf);
        drag.frame = 0;
        drag.moveRaf = 0;
        row.classList.remove("dragging");
        list.classList.remove("drag-active");
      },
    };
    this.#cardDrag = drag;
    row.classList.add("dragging");
    list.classList.add("drag-active");
    this.#refreshDragCache(drag);

    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };
    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      drag.lastY = ev.clientY;
      this.#updateDragEdge();
      // 合到下一帧算一次落点：120Hz 鼠标一帧发 2 个事件也只量/换位最多一次
      if (!drag.moveRaf) {
        drag.moveRaf = requestAnimationFrame(() => {
          drag.moveRaf = 0;
          if (this.#cardDrag !== drag) return;
          if (!drag.row.isConnected) {
            this.#abortDrag();
            return;
          }
          this.#placeDraggedCard();
        });
      }
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      // 松手前若还有没跑的合帧 rAF，先按最后的 lastY 同步结算落点，防快速甩手落在上一帧的位置
      if (drag.moveRaf) {
        cancelAnimationFrame(drag.moveRaf);
        drag.moveRaf = 0;
        this.#placeDraggedCard();
      }
      finish(true);
    };
    // 系统把手势抢走（来电、通知）等价于松手前被打断：当作取消
    const onCancel = (ev: PointerEvent): void => {
      if (ev.pointerId !== drag.pointerId) return;
      finish(false);
    };
    // 切走应用 / 弹系统框时 up 不会再来：不复位的话这张列表就一直卡在拖动态
    const onBlur = (): void => finish(false);

    const finish = (commit: boolean): void => {
      drag.cleanup();
      this.#cardDrag = null;

      if (!commit) {
        // 列表已经被换成一批新行时，originalNext 早不在 list 里了，硬插会抛 NotFoundError
        if (row.parentElement !== list || drag.originalNext?.parentElement !== list) return;
        list.insertBefore(row, drag.originalNext);
        return;
      }
      const index = this.#dropIndexOf(list, row, drag.startPos);
      if (index >= 0 && index !== drag.startIndex) {
        this.#cb.onReorderCard?.(drag.cardId, index, this.#owningSid());
      }
    };

    // 只留手柄上的 pointerdown；move / up / cancel 全挂 window：
    // 指针划出列表、划出屏幕、合成事件没有 pointer capture 时都不会把拖动永远挂住
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onBlur);
    document.addEventListener("keydown", onKey, true);
  }

  /**
   * 列表被重建（搜索防抖到点、加卡清筛）时，正在拖的那一行连同手柄一起离开 DOM：
   * 指针捕获失效，pointerup 永远不会再来，finish 也就永远不跑。不主动收场的代价是
   * #cardDrag 一直挂着挡死之后每一次拖拽，而贴在边缘起动的逐帧自动滚动会拿着冻住的
   * edge 一路自己滚下去。原位不动，交给下一次重绘出来的行。
   */
  #abortDrag(): void {
    const drag = this.#cardDrag;
    if (!drag) return;
    drag.cleanup();
    this.#cardDrag = null;
  }

  /** 批量重读一次各行的中点与滚动区边界（只在拖动开始、或 DOM 真换位之后调用） */
  #refreshDragCache(drag: CardDrag): void {
    const box = this.#content.getBoundingClientRect();
    drag.contentBox = { top: box.top, bottom: box.bottom };
    const rows = this.#cardRows(drag.list).filter((r) => r !== drag.row);
    drag.rowRefs = rows;
    drag.mids = rows.map((r) => {
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2;
    });
  }

  /** 指针贴近内容区上下边缘时每帧滚动列表：长列表要能把卡拖到屏幕外去的位置 */
  #updateDragEdge(): void {
    const drag = this.#cardDrag;
    if (!drag) return;
    const box = drag.contentBox;
    if (!box) return;
    const zone = 48;
    drag.edge =
      drag.lastY < box.top + zone
        ? -Math.ceil((box.top + zone - drag.lastY) / 6)
        : drag.lastY > box.bottom - zone
          ? Math.ceil((drag.lastY - (box.bottom - zone)) / 6)
          : 0;
    if (drag.edge === 0 || drag.frame) return;
    const step = (): void => {
      const d = this.#cardDrag;
      if (!d || d.edge === 0) {
        if (d) d.frame = 0;
        return;
      }
      // 行被重绘换掉了：onMove 再也收不到，edge 会冻在这儿这个非零值，不收场就一路自己滚
      if (!d.row.isConnected) {
        this.#abortDrag();
        return;
      }
      const before = this.#content.scrollTop;
      this.#content.scrollTop += d.edge;
      const delta = this.#content.scrollTop - before;
      // 已经滚到顶 / 底：停掉这一轮。指针再挪一下会重新起帧；
      // 万一 up 彻底丢了，也不会留下一个永远空转的逐帧循环
      if (delta === 0) {
        d.frame = 0;
        return;
      }
      // 纯滚动没有重排：缓存中点整体上移 delta 像素即可，不用重读 N 个 rect
      for (let i = 0; i < d.mids.length; i++) d.mids[i]! -= delta;
      this.#placeDraggedCard();
      d.frame = requestAnimationFrame(step);
    };
    drag.frame = requestAnimationFrame(step);
  }

  /** 按缓存的指针落点换位：只在真正跨过半张卡换 DOM 顺序后重读一次中点，其余时刻零 getBoundingClientRect */
  #placeDraggedCard(): void {
    const drag = this.#cardDrag;
    if (!drag || !drag.row.isConnected || drag.row.parentElement !== drag.list) return;
    const target = dropPosFromMids(drag.mids, drag.lastY);
    // 「抽出来之后」的第 target 位 == 自己现在占的位，就不用动 DOM
    const cardsNow = this.#cardRows(drag.list);
    if (target === cardsNow.indexOf(drag.row)) return;
    // 兜底：如果中途 DOM 被外部插删过导致缓存行数对不上，先重刷一次缓存再算，防插错元素
    if (drag.mids.length !== cardsNow.length - 1) {
      this.#refreshDragCache(drag);
      return;
    }
    const ref = target < drag.rowRefs.length ? drag.rowRefs[target]! : null;
    drag.list.insertBefore(drag.row, ref);
    this.#refreshDragCache(drag);
  }

  #renderLibraryListNow(): void {
    const book = this.#notebook();
    if (!book) return;
    this.#renderList(book);
    this.#growEditingCards();
    this.#syncKeywordGeometry();
  }

  async #confirmRemoveCard(card: Card): Promise<void> {
    const preview = plainPreview(card.question || card.answer).slice(0, 24);
    const ok = await confirmDialog({
      title: "删除卡片",
      message: preview ? `删除「${preview}」这张卡？` : "删除这张卡？",
      okText: "删除",
      danger: true,
    });
    if (!ok) return;
    this.#dropPending(card.id);
    this.#cb.onRemoveCard?.(card.id, this.#owningSid());
  }

  #openCardEditor(cardId: string): void {
    this.#editingCards.add(cardId);
    this.#renderLibraryListNow();
    const row = this.#libList?.querySelector<HTMLElement>(`.mm-note-card[data-card-id="${cardId}"]`);
    const first = row?.querySelector<HTMLElement>("textarea.mm-kw-input, .mm-layer-label-input, textarea.mm-layer-grow, input.mm-field-input");
    first?.focus();
  }

  /** 桌面卡库默认阅读卡：层级排版直接看全内容；只常驻星标、编辑与轻量上下/删除，双击也能进编辑 */
  #renderLibraryReader(card: Card, index: number, total: number, visibleIds?: string[]): HTMLElement {
    const type = cardType(card);
    const row = document.createElement("article");
    row.className = "mm-note-card mm-lib-reader";
    row.dataset.cardId = card.id;
    row.dataset.rowMode = "reader";

    const head = document.createElement("div");
    head.className = "mm-note-card-head";

    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "mm-card-icon-btn mm-card-grip";
    grip.textContent = "⠿";
    grip.title = "按住拖动，调整这张卡的顺序";
    grip.setAttribute("aria-label", "拖动排序");
    grip.addEventListener("pointerdown", (e) => this.#startCardDrag(e, card.id, row));

    const num = document.createElement("span");
    num.className = "mm-note-card-num";
    num.textContent = String(index + 1);

    const badge = document.createElement("span");
    badge.className = "mm-type-badge " + type;
    badge.textContent = type === "cloze" ? "挖空卡" : "问答卡";
    head.append(grip, num, badge);
    if (type === "cloze") {
      const holes = countHoles(card.answer);
      const holeTag = document.createElement("span");
      holeTag.className = "mm-layer-tag mm-cloze-num-tag";
      holeTag.textContent = holes > 0 ? `${holes} 空` : "0 空 · 按问答背";
      holeTag.title = holes > 0 ? `本卡共 ${holes} 处（）挖空` : "这张卡没有可背的洞，背诵时会按问答卡处理";
      head.append(holeTag);
    }

    const layers = type === "basic" && isLayeredAnswerText(card.answer) ? parseLayeredAnswer(card.answer) : null;
    if (layers) {
      const tag = document.createElement("span");
      tag.className = "mm-layer-tag";
      tag.textContent = `${layers.points.length} 点分层`;
      head.append(tag);
    }

    const spacer = document.createElement("span");
    spacer.className = "mm-spacer";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "mm-btn mm-btn-sm mm-lib-edit-btn";
    editBtn.dataset.role = "lib-edit";
    editBtn.textContent = "编辑";
    editBtn.title = "改这张卡（双击卡片空白处也可以）";
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#openCardEditor(card.id);
    });

    const initialPos = visibleIds ? visibleIds.indexOf(card.id) : index;
    const initialLen = visibleIds ? visibleIds.length : total;
    const makeMove = (dir: -1 | 1): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "mm-card-icon-btn updown";
      b.textContent = dir < 0 ? "↑" : "↓";
      b.title = dir < 0 ? "上移" : "下移";
      b.setAttribute("aria-label", b.title);
      b.disabled = dir < 0 ? initialPos <= 0 : initialPos < 0 || initialPos >= initialLen - 1;
      b.addEventListener("click", () => {
        const nb = this.#visibleNeighbors(card.id);
        const neighbor = dir < 0 ? nb.prev : nb.next;
        if (neighbor) {
          const target = this.#realIndexOf(neighbor);
          if (target >= 0) this.#cb.onReorderCard?.(card.id, target, this.#owningSid());
        } else {
          this.#cb.onMoveCard?.(card.id, dir, this.#owningSid());
        }
      });
      return b;
    };
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "mm-card-icon-btn danger";
    delBtn.textContent = "✕";
    delBtn.title = "删除这张卡";
    delBtn.setAttribute("aria-label", "删除这张卡");
    delBtn.addEventListener("click", () => void this.#confirmRemoveCard(card));

    head.append(spacer, editBtn, this.#starButton(card), makeMove(-1), makeMove(1), delBtn);

    const body = document.createElement("div");
    body.className = "mm-lib-reader-body";
    if (type === "basic" && card.question.trim()) {
      const q = document.createElement("div");
      q.className = "mm-lib-reader-q";
      this.#appendMarks(q, card, "question", { maskKw: false, maskHide: false, holes: false, keyPrefix: "rq" });
      body.append(q);
    }

    if (type === "basic") {
      if (layers) {
        this.#appendLayeredView(body, card, layers, false, false);
      } else {
        const a = document.createElement("div");
        a.className = "mm-lib-reader-a";
        // 阅读卡把【】和〖〗的外壳收掉，正文原样显示，不把答案藏成洞
        appendKeywordText(a, stripHiddenMarks(card.answer));
        body.append(a);
      }
    } else {
      this.#appendClozeReaderSection(body, card, "mm-lib-reader-a mm-lib-cloze-text");
    }

    row.append(head, body);
    row.addEventListener("dblclick", (e) => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim()) return;
      const target = e.target as HTMLElement;
      if (target.closest("button, select, input, textarea")) return;
      this.#openCardEditor(card.id);
    });
    return row;
  }

  /** 分层结构视图（阅读卡全展开、背诵骨架/全展共用一套版式类名） */
  #appendLayeredView(container: HTMLElement, card: Card, layers: LayeredAnswer, study: boolean, skeleton: boolean): void {
    const maskKw = study ? Boolean(this.#study?.kwHidden) : false;
    const maskHide = study ? Boolean(this.#study?.hideMasked) : false;
    const appendBlockText = (parent: HTMLElement, text: string, holes: boolean, keyPrefix: string): void => {
      this.#appendMarks(parent, { ...card, answer: text }, "answer", { maskKw, maskHide, holes, keyPrefix });
    };

    if (layers.summary.trim()) {
      const box = document.createElement("div");
      box.className = "mm-layer-summary";
      const cap = document.createElement("span");
      cap.className = "mm-layer-cap";
      cap.textContent = "一句话总纲";
      const body = document.createElement("span");
      body.className = "mm-layer-body";
      appendBlockText(body, layers.summary, study && !card.parenOpen, "sum");
      box.append(cap, body);
      container.append(box);
    }

    const list = document.createElement("div");
    list.className = "mm-layer-points";
    layers.points.forEach((point, i) => {
      const item = document.createElement("div");
      item.className = "mm-layer-point";
      item.dataset.pointIdx = String(i);
      const head = document.createElement("div");
      head.className = "mm-layer-point-head";
      const no = document.createElement("span");
      no.className = "mm-layer-point-no";
      no.textContent = String(i + 1);
      const main = document.createElement("div");
      main.className = "mm-layer-point-main";
      if (point.label.trim()) {
        const label = document.createElement("strong");
        label.className = "mm-layer-point-label";
        label.textContent = point.label;
        main.append(label);
      }
      const core = document.createElement("span");
      core.className = "mm-layer-point-core";
      appendBlockText(core, point.core, study && !card.parenOpen, `p${i}core`);
      main.append(core);
      head.append(no, main);
      item.append(head);

      if (point.detail.trim()) {
        const detailBox = document.createElement("div");
        detailBox.className = "mm-layer-point-detail";
        appendBlockText(detailBox, point.detail, study && !card.parenOpen, `p${i}detail`);
        if (skeleton) {
          detailBox.style.display = "none";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "mm-btn mm-btn-sm mm-layer-detail-toggle";
          btn.dataset.role = "layer-detail-toggle";
          btn.textContent = "展开本点";
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const willShow = detailBox.style.display === "none";
            detailBox.style.display = willShow ? "block" : "none";
            btn.textContent = willShow ? "收起本点" : "展开本点";
          });
          item.append(btn);
        }
        item.append(detailBox);
      }
      list.append(item);
    });
    container.append(list);

    if (layers.extra.trim()) {
      const wrap = document.createElement("div");
      wrap.className = "mm-layer-extra-wrap";
      const box = document.createElement("div");
      box.className = "mm-layer-extra";
      const cap = document.createElement("span");
      cap.className = "mm-layer-cap";
      cap.textContent = "补充";
      const body = document.createElement("span");
      body.className = "mm-layer-body";
      appendBlockText(body, layers.extra, study && !card.parenOpen, "extra");
      box.append(cap, body);
      if (skeleton) {
        box.style.display = "none";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mm-btn mm-btn-sm mm-layer-extra-toggle";
        btn.dataset.role = "layer-extra-toggle";
        btn.textContent = "查看补充（不计必踩点）";
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willShow = box.style.display === "none";
          box.style.display = willShow ? "block" : "none";
          btn.textContent = willShow ? "收起补充" : "查看补充（不计必踩点）";
        });
        wrap.append(btn);
      }
      wrap.append(box);
      container.append(wrap);
    }
  }

  #buildLayeredAnswerEditor(card: Card, row: HTMLElement, fields: HTMLElement): void {
    row.dataset.answerMode = "layered";
    const initial = parseLayeredAnswer(card.answer) ?? suggestLayeredDraft(card.answer).draft;
    let working: LayeredAnswer = {
      summary: initial.summary,
      points: initial.points.map((p) => ({ ...p })),
      extra: initial.extra,
    };

    // 题干继续用带【得分词】高亮的输入框
    const qArea = this.#keywordArea(card, "question", 2, "输入一个核心考点问题（题型用右上角下拉选，不用手打【填空】）", () => {});
    fields.append(this.#fieldLabel("正面 · 题干"), qArea.wrap);

    const bar = document.createElement("div");
    bar.className = "mm-layer-editor-bar";
    const cap = document.createElement("span");
    cap.className = "mm-field-label";
    cap.textContent = "背面 · 分层要点";
    const modeBtns = document.createElement("div");
    modeBtns.className = "mm-layer-mode-btns";
    const layeredOn = document.createElement("button");
    layeredOn.type = "button";
    layeredOn.className = "mm-btn mm-btn-sm on";
    layeredOn.textContent = "分层框";
    // 不用 disabled 标当前态：通用 :disabled 会把透明度压到 0.4，看着像「不可用/坏了」
    layeredOn.setAttribute("aria-pressed", "true");
    layeredOn.title = "当前正在使用分层框（总纲 + 得分点分区编辑）";
    const plainBtn = document.createElement("button");
    plainBtn.type = "button";
    plainBtn.className = "mm-btn mm-btn-sm";
    plainBtn.setAttribute("aria-pressed", "false");
    plainBtn.dataset.role = "to-plain-editor";
    plainBtn.textContent = "原文框";
    plainBtn.title = "回到一个大文本框编辑（已写入的分层文字原样保留）";
    // 同上：阻止 mousedown 抢焦点触发 focusout 重绘把按钮换掉
    plainBtn.addEventListener("mousedown", (e) => e.preventDefault());
    plainBtn.addEventListener("click", () => {
      this.#flushCard(card.id);
      this.#structuredEditCards.set(card.id, false);
      this.#renderLibraryListNow();
    });
    modeBtns.append(layeredOn, plainBtn);
    bar.append(cap, modeBtns);
    fields.append(bar);

    const host = document.createElement("div");
    host.className = "mm-layer-editor";
    host.dataset.layerEditorHost = "1";

    const summaryCap = document.createElement("div");
    summaryCap.className = "mm-layer-field-cap";
    summaryCap.textContent = "一句话总纲（可选，骨架层最先露出）";
    const summaryTa = document.createElement("textarea");
    summaryTa.className = "mm-field-input mm-grow-ta mm-layer-grow";
    summaryTa.dataset.layerField = "summary";
    summaryTa.rows = 1;
    summaryTa.value = working.summary;
    summaryTa.placeholder = "一句话定性，例如：人民是阅卷人，党的工作只能由人民评判";

    const pointsHost = document.createElement("div");
    pointsHost.className = "mm-layer-points-edit";

    const addPointBtn = document.createElement("button");
    addPointBtn.type = "button";
    addPointBtn.className = "mm-btn mm-btn-sm mm-layer-add-point";
    addPointBtn.dataset.role = "add-layer-point";
    addPointBtn.textContent = "＋ 加一个得分点（核心句里按 Enter 也能加下一点）";

    const extraBox = document.createElement("details");
    extraBox.className = "mm-layer-extra-box";
    extraBox.open = Boolean(working.extra.trim());
    const extraSummary = document.createElement("summary");
    const extraTa = document.createElement("textarea");
    extraTa.className = "mm-field-input mm-grow-ta mm-layer-grow";
    extraTa.dataset.layerField = "extra";
    extraTa.rows = 2;
    extraTa.value = working.extra;
    extraTa.placeholder = "补充例子、易混提示或答题模板（完整展开时最后显示，忘了不判卡壳）";
    const syncExtraCap = (): void => {
      extraSummary.textContent = working.extra.trim() ? "补充 / 易混旁注（已填 · 不计必踩点）" : "补充 / 易混旁注（可选，不计必踩点）";
    };
    extraTa.addEventListener("input", () => {
      working.extra = extraTa.value;
      emit();
      syncExtraCap();
      this.#scheduleGrow(extraTa);
    });
    syncExtraCap();
    extraBox.append(extraSummary, extraTa);

    host.append(summaryCap, summaryTa, pointsHost, addPointBtn, extraBox);

    const tools = document.createElement("div");
    tools.className = "mm-cloze-tools mm-layer-tools";
    let parenOpenNow = Boolean(card.parenOpen);
    const holeBtn = document.createElement("button");
    holeBtn.type = "button";
    holeBtn.className = "mm-btn mm-btn-sm mm-self-test-btn";
    holeBtn.textContent = "遮住考一考";
    holeBtn.title = "把选中的词标成自测遮词（背诵时默认遮住、点一下揭晓）";
    const parenLabel = document.createElement("label");
    parenLabel.className = "mm-paren-open-toggle";
    parenLabel.title = "开启后普通中文括号（）保持原文露出；开启时点「遮住考一考」会自动用自测遮词标记而不是普通括号";
    const parenCb = document.createElement("input");
    parenCb.type = "checkbox";
    parenCb.checked = parenOpenNow;
    parenCb.dataset.role = "paren-open-cb";
    parenCb.addEventListener("change", () => {
      parenOpenNow = parenCb.checked;
      this.#cb.onSetParenOpen?.(card.id, parenOpenNow, this.#owningSid());
      updateStatus();
    });
    parenLabel.append(parenCb, document.createTextNode("普通（）不自动遮"));

    const kwBtn = document.createElement("button");
    kwBtn.type = "button";
    kwBtn.className = "mm-btn mm-btn-sm";
    kwBtn.textContent = "标为得分词";
    kwBtn.title = "选中要盯住的词标成【得分词】，翻面后高亮显示，方便核对踩分点";
    const splitBtn = document.createElement("button");
    splitBtn.type = "button";
    splitBtn.className = "mm-btn mm-btn-sm mm-split-card-btn";
    splitBtn.dataset.role = "split-card";
    splitBtn.textContent = "拆成多卡";
    splitBtn.title = "把一题多问拆成几张单考点小卡（先出预览，可改再确认；一步撤销）";
    splitBtn.addEventListener("click", () => void this.#openCardSplitDialog(card.id, qArea.ta.value));

    const statusEl = document.createElement("span");
    statusEl.className = "mm-cloze-count";
    tools.append(holeBtn, parenLabel, kwBtn, statusEl, splitBtn);

    fields.append(host, tools);

    let lastTa: HTMLInputElement | HTMLTextAreaElement = qArea.ta;
    qArea.ta.addEventListener("focus", () => {
      lastTa = qArea.ta;
    });
    summaryTa.addEventListener("focus", () => {
      lastTa = summaryTa;
    });
    extraTa.addEventListener("focus", () => {
      lastTa = extraTa;
    });

    const updateStatus = (): void => {
      const text = serializeLayeredAnswer(working);
      statusEl.textContent = layeredSummaryText(working, selfTestCountOf(text, parenOpenNow));
    };
    const emit = (): void => {
      const text = serializeLayeredAnswer(working);
      this.#queueUpdate(card.id, { answer: text });
      updateStatus();
    };

    const syncWorkingFromControl = (el: HTMLInputElement | HTMLTextAreaElement): void => {
      const field = el.dataset.layerField;
      const idx = Number(el.dataset.idx ?? -1);
      if (field === "summary") working.summary = el.value;
      else if (field === "extra") working.extra = el.value;
      else if (field === "label" && working.points[idx]) working.points[idx]!.label = el.value;
      else if (field === "core" && working.points[idx]) working.points[idx]!.core = el.value;
      else if (field === "detail" && working.points[idx]) working.points[idx]!.detail = el.value;
    };

    const renderPointsDom = (focusTarget?: { kind: "label" | "core"; idx: number }): void => {
      const nodes = working.points.map((point, i) => {
        const box = document.createElement("div");
        box.className = "mm-layer-point-edit";
        box.dataset.pointEdit = String(i);

        const head = document.createElement("div");
        head.className = "mm-layer-point-edit-head";
        const no = document.createElement("span");
        no.className = "mm-layer-point-no";
        no.textContent = String(i + 1);
        const labelInput = document.createElement("input");
        labelInput.type = "text";
        labelInput.className = "mm-field-input mm-layer-label-input";
        labelInput.dataset.layerField = "label";
        labelInput.dataset.idx = String(i);
        labelInput.value = point.label;
        labelInput.placeholder = "要点标签（如：根本标准）";
        labelInput.setAttribute("aria-label", `第 ${i + 1} 点标签`);
        labelInput.addEventListener("focus", () => {
          lastTa = labelInput;
        });
        labelInput.addEventListener("input", () => {
          syncWorkingFromControl(labelInput);
          emit();
        });

        const spacer = document.createElement("span");
        spacer.className = "mm-spacer";
        const smallBtn = (txt: string, title: string, fn: () => void): HTMLButtonElement => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "mm-card-icon-btn";
          b.textContent = txt;
          b.title = title;
          b.setAttribute("aria-label", title);
          b.addEventListener("click", fn);
          return b;
        };
        const upB = smallBtn("↑", `上移第 ${i + 1} 个要点`, () => {
          if (i === 0) return;
          this.#flushCard(card.id);
          const arr = working.points;
          const [p] = arr.splice(i, 1);
          arr.splice(i - 1, 0, p!);
          emit();
          renderPointsDom({ kind: "label", idx: i - 1 });
        });
        const downB = smallBtn("↓", `下移第 ${i + 1} 个要点`, () => {
          if (i >= working.points.length - 1) return;
          this.#flushCard(card.id);
          const arr = working.points;
          const [p] = arr.splice(i, 1);
          arr.splice(i + 1, 0, p!);
          emit();
          renderPointsDom({ kind: "label", idx: i + 1 });
        });
        const delB = smallBtn("✕", `删除第 ${i + 1} 个要点（可 Ctrl+Z 撤销）`, () => {
          this.#flushCard(card.id);
          working.points.splice(i, 1);
          emit();
          renderPointsDom();
        });
        head.append(no, labelInput, spacer, upB, downB, delB);

        const coreTa = document.createElement("textarea");
        coreTa.className = "mm-field-input mm-grow-ta mm-layer-grow mm-layer-core";
        coreTa.dataset.layerField = "core";
        coreTa.dataset.idx = String(i);
        coreTa.rows = 1;
        coreTa.value = point.core;
        coreTa.placeholder = "核心得分句（骨架层露出的内容；选词点下方「遮选中为洞」）";
        coreTa.setAttribute("aria-label", `第 ${i + 1} 点核心句`);
        coreTa.addEventListener("focus", () => {
          lastTa = coreTa;
        });
        coreTa.addEventListener("input", () => {
          syncWorkingFromControl(coreTa);
          emit();
          this.#scheduleGrow(coreTa);
        });
        coreTa.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
          e.preventDefault();
          working.points.splice(i + 1, 0, { label: "", core: "", detail: "" });
          emit();
          renderPointsDom({ kind: "label", idx: i + 1 });
        });

        const detBox = document.createElement("details");
        detBox.className = "mm-layer-detail-box";
        detBox.open = Boolean(point.detail.trim());
        const detSum = document.createElement("summary");
        detSum.textContent = point.detail.trim() ? "展开说明（已填，全展开时显示）" : "展开说明（可选，骨架层收起）";
        const detTa = document.createElement("textarea");
        detTa.className = "mm-field-input mm-grow-ta mm-layer-grow mm-layer-detail";
        detTa.dataset.layerField = "detail";
        detTa.dataset.idx = String(i);
        detTa.rows = 2;
        detTa.value = point.detail;
        detTa.placeholder = "这一点的长论证、原文依据或解释写在这里（不用包 〖〗）";
        detTa.addEventListener("focus", () => {
          lastTa = detTa;
        });
        detTa.addEventListener("input", () => {
          syncWorkingFromControl(detTa);
          detSum.textContent = detTa.value.trim() ? "展开说明（已填，全展开时显示）" : "展开说明（可选，骨架层收起）";
          emit();
          this.#scheduleGrow(detTa);
        });
        detBox.append(detSum, detTa);
        box.append(head, coreTa, detBox);
        return box;
      });
      replaceChildren(pointsHost, ...nodes);
      for (const ta of pointsHost.querySelectorAll<HTMLTextAreaElement>("textarea.mm-grow-ta")) this.#scheduleGrow(ta);

      if (focusTarget) {
        const sel =
          focusTarget.kind === "label"
            ? `input.mm-layer-label-input[data-idx="${focusTarget.idx}"]`
            : `textarea.mm-layer-core[data-idx="${focusTarget.idx}"]`;
        pointsHost.querySelector<HTMLElement>(sel)?.focus();
      }
    };

    summaryTa.addEventListener("input", () => {
      working.summary = summaryTa.value;
      emit();
      this.#scheduleGrow(summaryTa);
    });

    addPointBtn.addEventListener("click", () => {
      working.points.push({ label: "", core: "", detail: "" });
      emit();
      renderPointsDom({ kind: "label", idx: working.points.length - 1 });
    });

    for (const btn of [holeBtn, kwBtn]) btn.addEventListener("mousedown", (e) => e.preventDefault());
    const wrapLayerSelection = (open: string, close: string): void => {
      const ta = lastTa.isConnected ? lastTa : summaryTa;
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? start;
      const selected = ta.value.slice(start, end);
      const inserted = selected ? `${open}${selected}${close}` : `${open}${close}`;
      ta.setRangeText(inserted, start, end, "end");
      ta.focus();
      ta.setSelectionRange(selected ? start + inserted.length - 1 : start + open.length, selected ? start + inserted.length - 1 : start + open.length);
      syncWorkingFromControl(ta);
      emit();
      if (ta instanceof HTMLTextAreaElement) this.#scheduleGrow(ta);
    };
    holeBtn.addEventListener("click", () =>
      parenOpenNow ? wrapLayerSelection("〖", "〗") : wrapLayerSelection("（", "）"),
    );
    kwBtn.addEventListener("click", () => wrapLayerSelection("【", "】"));

    // 外部撤销 / 导入改动时把最新 answer 同步回各分区框。
    // ★ 220ms 自动保存回写 store 时也会触发 setSubjects → #syncFields；若内容与本地一致必须原样不动，
    //   否则每停笔 220ms 就重建一遍要点 DOM，正在打字的输入框焦点会被抽走。
    this.#layerSyncers.set(row, (answerText: string) => {
      if (answerText === serializeLayeredAnswer(working)) {
        updateStatus();
        return;
      }
      const parsed = parseLayeredAnswer(answerText) ?? suggestLayeredDraft(answerText).draft;
      working = { summary: parsed.summary, points: parsed.points.map((p) => ({ ...p })), extra: parsed.extra };
      summaryTa.value = working.summary;
      extraTa.value = working.extra;
      extraBox.open = Boolean(working.extra.trim());
      syncExtraCap();
      renderPointsDom();
      this.#scheduleGrow(summaryTa);
      this.#scheduleGrow(extraTa);
      updateStatus();
    });

    renderPointsDom();
    this.#scheduleGrow(summaryTa);
    updateStatus();
  }

  /** 「整理分层草稿」弹窗：展示结构化预览 + 可微调的规范文本框，确认后才写进卡 */
  async #openLayerDraftPreview(cardId: string): Promise<void> {
    this.#flushCard(cardId);
    const fresh = this.#notebook()?.cards.find((c) => c.id === cardId);
    if (!fresh) return;
    const suggestion = suggestLayeredDraft(fresh.answer);
    const initialText = serializeLayeredAnswer(suggestion.draft);
    if (!initialText) {
      await alertDialog("这张卡还是空的，先在正面或背面写点内容再整理分层。", "没内容可整理");
      return;
    }

    const body = document.createElement("div");
    body.className = "mm-layer-draft-preview";
    const p = document.createElement("p");
    p.style.lineHeight = "1.6";
    p.style.margin = "0 0 8px";
    p.textContent = suggestion.fromPlain
      ? "已按原文里的编号和「一句话 / 展开 / 补充」习惯整理成三层。原文的实质句子都保留；你可以在下面框里直接改标签、挪动句子，确认后才会写入这张卡（可用 Ctrl+Z 撤销）。"
      : "这张卡已经是规范分层文本了。你可以在下方微调后确认；打开「分层框」按钮还能按小框编辑。";
    body.append(p);

    const summaryBox = document.createElement("div");
    summaryBox.className = "mm-layer-draft-summary";
    const ta = document.createElement("textarea");
    ta.className = "mm-field-input mm-prompt-textarea";
    ta.value = initialText;
    ta.rows = 10;
    ta.setAttribute("aria-label", "分层整理预览文本（可直接修改）");

    const refreshSummaryBox = (): void => {
      const parsed = parseLayeredAnswer(ta.value) ?? suggestLayeredDraft(ta.value).draft;
      summaryBox.textContent = `将保存为：${parsed.summary.trim() ? "有总纲 · " : "无总纲 · "}${layeredSummaryText(parsed, countHoles(ta.value))}`;
    };
    ta.addEventListener("input", refreshSummaryBox);
    refreshSummaryBox();
    body.append(summaryBox, ta);

    const ok = await panelDialog({
      title: "分层整理预览",
      body,
      okText: "采用这份分层",
      cancelText: "取消",
      focus: "ok",
      panelClass: "mm-modal-dedupe",
    });
    if (!ok) return;
    const parsed = parseLayeredAnswer(ta.value) ?? suggestLayeredDraft(ta.value).draft;
    const finalText = serializeLayeredAnswer(parsed);
    if (!finalText) return;
    this.#cb.onUpdateCard?.(cardId, { answer: finalText }, this.#owningSid());
    this.#structuredEditCards.set(cardId, true);
    this.#editingCards.add(cardId);
    this.#renderLibraryListNow();
  }

  /** 「拆成多卡」预览：每张子卡都能改题干和答案，确认后一次写库（Ctrl+Z 一步退回） */
  async #openCardSplitDialog(cardId: string, currentQuestion?: string): Promise<void> {
    this.#flushCard(cardId);
    const fresh = this.#notebook()?.cards.find((c) => c.id === cardId);
    if (!fresh) return;
    const qText = currentQuestion !== undefined ? currentQuestion : fresh.question;
    const isCloze = cardType(fresh) === "cloze";
    const many = detectMultiQuestions(qText);
    if (!isCloze && many.length < 2) {
      await alertDialog("这张卡的题干里只有一个问句（或未用「？」分开多问题），不需要拆卡。若确认要拆，先把各问句之间用问号「？」隔开。", "没有检测到多问");
      return;
    }
    const withLatestQ: Card = { ...fresh, question: qText };
    const specs: SplitChildSpec[] = suggestCardSplit(withLatestQ);
    if (specs.length < 2) {
      await alertDialog("这张卡按现在的行/句还拆不出 2 段有内容的部分；可以先按①②分行，或改成多句后再拆。", "拆不出多段");
      return;
    }

    const body = document.createElement("div");
    body.className = "mm-split-preview";
    const intro = document.createElement("p");
    intro.style.margin = "0 0 10px";
    intro.style.lineHeight = "1.6";
    intro.textContent = isCloze
      ? `按编号行/句把这张挖空卡拆成 ${specs.length} 张小挖空卡：子卡全部保持「挖空卡」，「（）」里的洞原样保留；第 1 行是每张子卡的语境提示、第 2 框是挖空原文，确认前都能改。`
      : `检测到题干里有 ${specs.length} 个问题，建议拆成单考点小卡。可在下面直接改每张的题干与对应答案；对不上的地方改好再点确认。`;
    body.append(intro);

    const listHost = document.createElement("div");
    listHost.className = "mm-split-rows";
    const rowRefs: Array<{ q: HTMLTextAreaElement; a: HTMLTextAreaElement }> = [];
    specs.forEach((spec, i) => {
      const row = document.createElement("div");
      row.className = "mm-split-row";
      const cap = document.createElement("div");
      cap.className = "mm-layer-field-cap";
      cap.textContent =
        i === 0
          ? `子卡 ${i + 1}（保留原卡编号与原有回炉排期；星标与章节照旧）`
          : `子卡 ${i + 1}（新卡，继承星标、章节与遮词设置）`;
      const qTa = document.createElement("textarea");
      qTa.className = "mm-field-input mm-grow-ta mm-layer-grow mm-split-q";
      qTa.rows = 2;
      qTa.value = spec.question;
      qTa.placeholder = isCloze ? `子卡 ${i + 1} 的语境提示（可空）` : `子卡 ${i + 1} 的问题`;
      qTa.dataset.role = "split-q";
      const aTa = document.createElement("textarea");
      aTa.className = "mm-field-input mm-grow-ta mm-layer-grow mm-split-a";
      aTa.rows = 4;
      aTa.value = spec.answer;
      aTa.placeholder = isCloze ? "挖空原文（保留（答案）括号）" : "这张子卡背哪些要点（直接粘贴或删减）";
      aTa.dataset.role = "split-a";
      row.append(cap, qTa, aTa);
      listHost.append(row);
      rowRefs.push({ q: qTa, a: aTa });
      this.#scheduleGrow(qTa);
      this.#scheduleGrow(aTa);
    });
    body.append(listHost);

    const tip = document.createElement("div");
    tip.className = "mm-layer-draft-summary";
    tip.style.fontWeight = "400";
    tip.style.color = "var(--dim)";
    tip.textContent = "提示：导图上原本挂着这张卡的位置会自动把这几张子卡都挂上。拆错了按 Ctrl+Z 或点「撤销」一步退回原来的整卡。";
    body.append(tip);

    const ok = await panelDialog({
      title: isCloze ? "拆成多张小挖空卡（预览确认）" : "拆成一题一卡（预览确认）",
      body,
      okText: `拆成 ${specs.length} 张卡`,
      cancelText: "不拆了",
      focus: "cancel",
      panelClass: "mm-modal-dedupe",
    });
    if (!ok) return;

    const children: SplitChildSpec[] = rowRefs
      .map(({ q, a }) => ({
        question: q.value.trim(),
        answer: a.value,
        type: cardType(fresh),
      }))
      .filter((c) => c.question || c.answer.trim());
    if (children.length < 2) {
      await alertDialog("至少要保留 2 张有内容的子卡才会执行拆分。", "没拆成");
      return;
    }

    const newIds = this.#cb.onSplitCard?.(cardId, children, this.#owningSid()) ?? [];
    this.#editingCards.delete(cardId);
    this.#renderLibraryListNow();
    if (newIds.length > 0) {
      const firstRow = this.#libList?.querySelector<HTMLElement>(`.mm-note-card[data-card-id="${newIds[0]}"]`);
      firstRow?.scrollIntoView({ block: "center", behavior: "auto" });
      for (const id of newIds) {
        const el = this.#libList?.querySelector<HTMLElement>(`.mm-note-card[data-card-id="${id}"]`);
        if (!el) continue;
        el.classList.add("flash");
        setTimeout(() => el.classList.remove("flash"), 1200);
      }
    }
  }

  #fieldLabel(text: string): HTMLElement {
    const label = document.createElement("label");
    label.className = "mm-field-label";
    label.textContent = text;
    return label;
  }

  #textArea(card: Card, field: "question" | "answer", rows: number, placeholder: string): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = `mm-field-input ${field} mm-grow-ta`;
    ta.dataset.field = field;
    ta.rows = rows;
    ta.value = card[field];
    ta.placeholder = placeholder;
    ta.addEventListener("input", () => {
      this.#queueUpdate(card.id, { [field]: ta.value });
      if (field === "answer") {
        const countEl = ta.closest(".mm-note-card")?.querySelector(".mm-cloze-count");
        if (countEl) countEl.textContent = `${countHoles(ta.value)} 处挖空`;
      }
      // 挖空原文同样自适应高度（手机端一屏放不下时整页滚）
      if (ta.classList.contains("mm-grow-ta")) this.#scheduleGrow(ta);
    });
    return ta;
  }

  #textInput(card: Card, field: "question", placeholder: string): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "mm-field-input";
    input.dataset.field = field;
    input.value = card[field];
    input.placeholder = placeholder;
    input.addEventListener("input", () => this.#queueUpdate(card.id, { [field]: input.value }));
    return input;
  }

  /**
   * 问答卡的输入框（桌面端关键词划线标记）
   *
   * textarea 的文字是透明的，下面垫一层排版完全同步的显示层：
   * 那里把合法【关键词】的括号藏起来、只留高亮。存储格式不变。
   * 手机端由 CSS 关掉显示层、恢复 textarea 自己的正文，交互和原来一样。
   */
  #keywordArea(
    card: Card,
    field: "question" | "answer",
    rows: number,
    placeholder: string,
    refresh: () => void,
  ): { wrap: HTMLElement; ta: HTMLTextAreaElement; sync: () => void } {
    const wrap = document.createElement("div");
    wrap.className = "mm-kw-wrap";

    const display = document.createElement("div");
    display.className = `mm-kw-highlight${field === "question" ? " question" : ""}`;
    display.setAttribute("aria-hidden", "true");

    const ta = document.createElement("textarea");
    ta.className = `mm-field-input ${field} mm-kw-input mm-grow-ta`;
    ta.dataset.field = field;
    ta.rows = rows;
    ta.value = card[field];
    ta.placeholder = placeholder;

    // 显示层的正文要跟字立刻变（它就是用户看见的那行字），但「让出滚动条宽度」
    // 要读布局：放到下一帧合一次，别让每一下敲字都同步拉一次重排（老机型打字发黏）
    const layer = new KwLayer();
    let syncFrame = 0;
    let area!: KeywordArea;

    /** 量一次让位宽度（纯读）：右边框 + 纵向滚动条占掉的那条 */
    const measureInset = (): number => {
      // 手机端 .mm-kw-highlight 被 CSS 整个 display:none 掉，算出来的几何没人看得见；
      // 而这里要 getComputedStyle + 读 offsetWidth/clientWidth，是强制同步布局，白烧
      if (isPhone()) return -1;
      const cs = getComputedStyle(ta);
      const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
      const borderRight = parseFloat(cs.borderRightWidth) || 0;
      // 出现纵向滚动条后正文变窄，显示层也要让出同样的宽度，否则折行错位
      return insetPx(borderLeft, borderRight, ta.offsetWidth, ta.clientWidth);
    };

    /** 把量到的让位宽度写回显示层（纯写，值没变就不动 DOM） */
    const applyInset = (px: number): void => {
      const next = layer.insetToWrite(px);
      if (next !== null) display.style.right = next;
    };

    /** 排进几何合批：正文变了就排（下一帧统一量一次） */
    const queueGeometry = (): void => {
      // 正文变了 → 折行变了 → 纵向滚动条出没可能变了 → 这一张的让位宽度得重量
      area.geoStamp = -1;
      this.#queueKeywordGeometry(area);
    };

    const paint = (): void => {
      if (isPhone()) return;
      // 正文没变：只同步滚动，不重建显示层。每张卡各有一层高亮，
      // 重建一次就是一次 HTML 解析 + 一次布局 —— 只重建被改的那一张，别的卡一块都不碰
      if (!layer.commit(ta.value)) {
        display.scrollTop = ta.scrollTop;
        display.scrollLeft = ta.scrollLeft;
        return;
      }
      const next = layer.htmlToWrite(keywordMarkup(ta.value, hideMarkup));
      if (next !== null) display.innerHTML = next;
      display.scrollTop = ta.scrollTop;
      display.scrollLeft = ta.scrollLeft;
      // 正文变了：折行变了，滚动条出没可能变了 → 这一张的让位宽度要重量。
      // 排进合批（下一帧统一量），不在这里同步读布局
      queueGeometry();
    };

    const sync = (): void => {
      // 手机端镜像层不可见（CSS display:none），重建它等于每敲一个字白做一次
      // innerHTML 解析 + 强制布局。早退放在方法内部，这样 #syncFields 等所有调用点
      // 都一起受益。跨回桌面时由构造函数里 PHONE_MEDIA 的 change 监听补一次。
      if (isPhone()) return;
      // 同一帧里连续输入 / 外部同步合并成一次；内容没变直接跳过
      if (syncFrame) return;
      syncFrame = requestAnimationFrame(() => {
        syncFrame = 0;
        paint();
      });
    };

    area = { ta, cardId: card.id, field, refresh, sync, measureInset, applyInset, geoStamp: -1 };
    this.#kwAreas.set(ta, area);

    ta.addEventListener("input", () => {
      this.#queueUpdate(card.id, { [field]: ta.value });
      sync();
      refresh();
      this.#hideMarkFloat();
      // 编辑卡随内容自适应高度：长卡一屏放不下时整页滚，不再只在框里滚
      if (ta.classList.contains("mm-grow-ta")) this.#scheduleGrow(ta);
    });
    ta.addEventListener("scroll", () => {
      display.scrollTop = ta.scrollTop;
      display.scrollLeft = ta.scrollLeft;
    });
    ta.addEventListener("select", () => {
      if (ta.selectionStart === ta.selectionEnd) this.#hideMarkFloat();
    });
    ta.addEventListener("focus", sync);
    ta.addEventListener("blur", () => this.#hideMarkFloat());

    sync();
    wrap.append(display, ta);
    return { wrap, ta, sync };
  }

  /**
   * 整屏重扫几何：卡库重画、窗口尺寸变了之后用
   *
   * 口径：一次量完整屏 —— 先把整屏的让位宽度都量出来，再统一写回去。
   * 原来是一张一张「量→写」：写会让布局失效，下一张的读就被逼成一次强制回流，
   * 200 张卡就是 200 次强制布局，整屏滚动会明显发涩。
   * 这里只量几何，不碰高亮正文：重建正文是另一件事（见 paint）。
   */
  #syncKeywordGeometry(): void {
    // 手机端整层镜像被 CSS 藏掉，几何算出来没有任何人用；而这里每个 textarea 都要
    // 强制同步布局，100 张问答卡 = 200 次查询挤在同一帧。跨回桌面由构造函数里
    // PHONE_MEDIA 的 change 监听逐个补 sync()（sync 内部会重排几何）。
    if (isPhone()) return;
    // 合到下一帧再量：列表刚建完就同步读布局会把整趟渲染卡在强制回流上
    if (this.#kwScanFrame) return;
    this.#kwScanFrame = requestAnimationFrame(() => {
      this.#kwScanFrame = 0;
      if (isPhone()) return;
      const areas: KeywordArea[] = [];
      for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
        const area = this.#kwAreas.get(ta);
        if (area) areas.push(area);
      }
      this.#measureKeywordAreas(areas);
    });
  }

  /** 把这一张排进几何合批：下一帧统一量一次 */
  #queueKeywordGeometry(area: KeywordArea): void {
    this.#kwGeoPending.set(area.ta, area);
    this.#scheduleKeywordGeometry();
  }

  /** 排合批那一帧：同一批里已经排过的就不再重复排 */
  #scheduleKeywordGeometry(): void {
    if (this.#kwGeoFrame) return;
    this.#kwGeoFrame = requestAnimationFrame(() => {
      this.#kwGeoFrame = 0;
      this.#flushKeywordGeometry();
    });
  }

  /** 合批那一帧：把排队的那些量一遍 */
  #flushKeywordGeometry(): void {
    if (isPhone()) return;
    const pending = [...this.#kwGeoPending.values()];
    this.#kwGeoPending.clear();
    this.#measureKeywordAreas(pending);
  }

  /**
   * 量这一批的让位宽度：缓存作数的直接跳过，剩下的先全量再全写
   *
   * 口径：
   *   - 布局代号没变的（缓存还有效）不读布局，也就不强制重排
   *   - 要量的先全部量完再统一写：N 张卡只强制一次布局，不是一张卡一次
   */
  #measureKeywordAreas(areas: KeywordArea[]): void {
    const epoch = this.#kwGeoEpoch.current;
    const stale = staleAreas(areas, (a) => a.geoStamp, epoch).filter((a) => a.ta.isConnected);
    measureThenApply(
      stale,
      (area) => area.measureInset(),
      (area, px) => {
        area.geoStamp = epoch;
        area.applyInset(px);
      },
    );
  }

  /**
   * 布局变了：几何缓存一律作废
   *
   * 什么算布局变了：换主题 / 换字号 / 字体加载完 / 窗口尺寸变了 / 筛选换了。
   * 代号 +1 之后，之前量过的让位宽度就不作数了；屏上还挂着的那些排进合批，
   * 下一帧重量一遍（一批一次强制布局，不是一张卡一次）。
   */
  #invalidateKeywordGeometry(): void {
    this.#kwGeoEpoch.invalidate();
    for (const ta of this.#content.querySelectorAll<HTMLTextAreaElement>("textarea.mm-kw-input")) {
      const area = this.#kwAreas.get(ta);
      if (!area) continue;
      area.geoStamp = -1;
      this.#queueKeywordGeometry(area);
    }
  }

  // ─────────────────────────── 划线标记关键词 ───────────────────────────

  #syncMarkFloat(): void {
    const ta = document.activeElement;
    if (!(ta instanceof HTMLTextAreaElement)) {
      this.#hideMarkFloat();
      return;
    }
    const ctx = this.#kwAreas.get(ta);
    if (!ctx || isPhone() || !ta.isConnected) {
      this.#hideMarkFloat();
      return;
    }
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start) {
      this.#hideMarkFloat();
      return;
    }
    this.#showMarkFloat(ctx);
  }

  #showMarkFloat(ctx: KeywordArea): void {
    const ta = ctx.ta;
    const point = caretPoint(ta, ta.selectionEnd ?? 0);
    this.#markCtx = ctx;
    this.#markFloat.classList.add("on");

    const gap = 8;
    const w = this.#markFloat.offsetWidth;
    const h = this.#markFloat.offsetHeight;
    let left = point.left + 12;
    // 选区上方放不下就落到这一行下面
    let top = point.top - h - gap;
    if (top < gap) top = point.top + point.height + gap;
    left = Math.min(Math.max(gap, left), window.innerWidth - w - gap);
    top = Math.min(Math.max(gap, top), window.innerHeight - h - gap);

    this.#markFloat.style.left = `${Math.round(left)}px`;
    this.#markFloat.style.top = `${Math.round(top)}px`;
  }

  #hideMarkFloat(): void {
    if (!this.#markCtx && !this.#markFloat.classList.contains("on")) return;
    this.#markCtx = null;
    this.#markFloat.classList.remove("on");
  }

  #markSelection(kind: "kw" | "hide"): void {
    const ctx = this.#markCtx;
    if (!ctx) return;
    const ta = ctx.ta;
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? 0;
    if (end <= start) {
      this.#hideMarkFloat();
      return;
    }
    const selected = ta.value.slice(start, end);
    const [open, close] = kind === "hide" ? ["〖", "〗"] : ["【", "】"];
    const inserted = `${open}${selected}${close}`;
    ta.setRangeText(inserted, start, end, "end");
    const caret = start + inserted.length - 1;
    ta.focus();
    ta.setSelectionRange(caret, caret);
    this.#queueUpdate(ctx.cardId, { [ctx.field]: ta.value });
    ctx.sync();
    ctx.refresh();
    this.#hideMarkFloat();
  }

  // ─────────────────────────── 延迟保存 ───────────────────────────

  #queueUpdate(cardId: string, patch: { question?: string; answer?: string }): void {
    let item = this.#pending.get(cardId);
    if (!item) {
      item = { patch: {}, timer: null, subjectId: this.#owningSid() };
      this.#pending.set(cardId, item);
    }
    Object.assign(item.patch, patch);
    if (item.timer) clearTimeout(item.timer);
    // 220ms（不是 200）：多出来的这点让连续打字更容易并成一次写库
    item.timer = setTimeout(() => this.#flushCard(cardId), 220);
  }

  #flushCard(cardId: string): void {
    const item = this.#pending.get(cardId);
    if (!item) return;
    if (item.timer) clearTimeout(item.timer);
    this.#pending.delete(cardId);
    if (Object.keys(item.patch).length === 0) return;
    this.#cb.onUpdateCard?.(cardId, item.patch, item.subjectId);
  }

  #flushAll(): void {
    for (const id of [...this.#pending.keys()]) this.#flushCard(id);
  }

  #dropPending(cardId: string): void {
    const item = this.#pending.get(cardId);
    if (item?.timer) clearTimeout(item.timer);
    this.#pending.delete(cardId);
  }

  // ─────────────────────────── 背诵视图 ───────────────────────────

  async #startStudy(note: Note, chapterId: string | null = null): Promise<void> {
    this.flush();
    const cards = studyCards(note, { chapterId });
    if (cards.length === 0) {
      await alertDialog(
        chapterId
          ? "这一章还没有卡片。回卡库勾几张进来，再来背。"
          : "这个卡库还没有卡片。回造卡台做几张再来背。",
        "没法开始背诵",
      );
      return;
    }
    this.#study = {
      ids: cards.map((c) => c.id),
      index: 0,
      flipped: false,
      revealed: new Set(),
      allRevealed: false,
      backHolesRevealed: new Set(),
      backAllHoles: false,
      kwHidden: false,
      hideMasked: true,
      kwRevealed: new Set(),
      hideRevealed: new Set(),
      starOnly: false,
      doubleStarOnly: false,
      shuffle: false,
      chapterId,
      reviewQ: null,
      reviewKind: null,
      layerStage: 0,
      backHidesAll: false,
    };
    this.#renderContent();
  }

  #renderStudy(note: Note): void {
    const s = this.#study;
    if (!s) {
      this.#renderContent();
      return;
    }

    // 背诵中数据变化不重绘（setSubjects 早退），闭包里的 note 可能过期；一律以最新库为准
    note = this.#notebook() ?? note;

    const byId = new Map(note.cards.map((c) => [c.id, c]));
    let cards: Card[];
    if (s.reviewQ) {
      // 回炉队列若含中途被删/撤销掉的卡，先从队列里剔除（连同已答前缀里的），
      // 保证 s.index 指向的原 id 与画面这张卡一致，绝不出现「看 C 判 B」。
      const alive = new Set(byId.keys());
      s.reviewQ = pruneReviewQueue(s.reviewQ, alive);
      s.ids = [...s.reviewQ.ids];
      s.index = s.reviewQ.index;
      if (isQueueFinished(s.reviewQ)) {
        this.#renderReviewRoundDone(note);
        return;
      }
      cards = s.ids.map((id) => byId.get(id) as Card);
    } else {
      // 每翻一页都会整屏重画，按 id 线性找会把大卡库翻成 O(m·n)
      cards = s.ids.map((id) => byId.get(id)).filter((c): c is Card => Boolean(c));
      const aliveIds = cards.map((c) => c.id);
      if (aliveIds.length !== s.ids.length) {
        const curId = s.ids[s.index];
        const nextIndex = curId ? aliveIds.indexOf(curId) : -1;
        s.ids = aliveIds;
        s.index = nextIndex >= 0 ? nextIndex : Math.min(s.index, Math.max(0, cards.length - 1));
      }
      if (cards.length === 0) {
        this.#study = null;
        this.#resetReviewUndo();
        this.#renderContent();
        return;
      }
      if (s.index >= cards.length) s.index = cards.length - 1;
    }

    const card = cards[s.index] ?? cards[cards.length - 1]!;
    const subject = this.#currentSubject();

    const wrap = document.createElement("div");
    wrap.className = "mm-study";

    // 顶栏
    const bar = document.createElement("div");
    bar.className = "mm-study-bar";

    const exitBtn = document.createElement("button");
    exitBtn.className = "mm-btn";
    exitBtn.textContent = "‹ 返回";
    exitBtn.addEventListener("click", () => this.#exitStudy());

    const title = document.createElement("div");
    title.className = "mm-study-title";
    title.textContent = subject ? subject.name : "卡库";
    if (s.reviewQ) {
      title.textContent = `${reviewKindTitle(s.reviewKind, s.reviewLabel)} · ${title.textContent}`;
    }
    if (s.chapterId) {
      const chapterName = chaptersOf(note).find((ch) => ch.id === s.chapterId)?.name;
      if (chapterName) title.textContent += ` · ${chapterName}`;
    }

    const filters = document.createElement("div");
    filters.className = "mm-study-filters";

    const shuffleBtn = document.createElement("button");
    shuffleBtn.className = "mm-btn mm-btn-sm" + (s.shuffle ? " on" : "");
    shuffleBtn.textContent = "打乱";
    shuffleBtn.title = "重新洗牌";
    shuffleBtn.addEventListener("click", () =>
      void this.#rebuildStudy(note, s.starOnly, !s.shuffle, s.doubleStarOnly),
    );

    const starOnlyBtn = document.createElement("button");
    starOnlyBtn.className = "mm-btn mm-btn-sm" + (s.starOnly ? " on" : "");
    starOnlyBtn.textContent = "只看星标";
    starOnlyBtn.title = "只背加了星（含双星标）的卡";
    starOnlyBtn.addEventListener("click", () =>
      void this.#rebuildStudy(note, !s.starOnly, s.shuffle, false),
    );

    const doubleStarBtn = document.createElement("button");
    doubleStarBtn.className = "mm-btn mm-btn-sm" + (s.doubleStarOnly ? " on" : "");
    doubleStarBtn.textContent = "只看双星";
    doubleStarBtn.title = "只背双星标的卡（比星标更重要）";
    doubleStarBtn.addEventListener("click", () =>
      void this.#rebuildStudy(note, false, s.shuffle, !s.doubleStarOnly),
    );

    const restartBtn = document.createElement("button");
    restartBtn.className = "mm-btn mm-btn-sm";
    restartBtn.textContent = "重新开始";
    restartBtn.addEventListener("click", () => {
      s.index = 0;
      s.flipped = false;
      this.#resetReveal();
      this.#renderStudy(note);
    });

    const progress = document.createElement("div");
    progress.className = "mm-study-progress";
    let gapWrap: HTMLElement | null = null;
    const retryGap = s.reviewRetryGap ?? -1;
    if (s.reviewQ) {
      progress.textContent = `剩余 ${Math.max(0, s.reviewQ.ids.length - s.reviewQ.index)} 张`;
      progress.title = `剩余数含本轮要重考的卡；想起来了才减，卡壳了会${retryGapText(retryGap)}`;

      const label = document.createElement("label");
      label.className = "mm-review-gap";
      label.title = "卡壳后在这轮什么时候重考（自动记忆，不影响跨天排期阶梯）";
      const cap = document.createElement("span");
      cap.textContent = "卡壳重考";
      const sel = document.createElement("select");
      sel.className = "mm-review-gap-sel";
      sel.dataset.role = "review-retry-gap";
      sel.setAttribute("aria-label", "卡壳重考间隔");
      for (const [val, text] of [
        [-1, "回队尾"],
        [0, "下一张"],
        [1, "隔 1 张"],
        [2, "隔 2 张"],
        [3, "隔 3 张"],
      ] as const) {
        const opt = document.createElement("option");
        opt.value = String(val);
        opt.textContent = text;
        sel.append(opt);
      }
      sel.value = String(retryGap);
      sel.addEventListener("change", () => {
        const v = Number(sel.value);
        const nextGap = Number.isFinite(v) ? v : -1;
        s.reviewRetryGap = nextGap;
        this.#cb.onSetReviewRetryGap?.(nextGap);
        progress.title = `剩余数含本轮要重考的卡；想起来了才减，卡壳了会${retryGapText(nextGap)}`;
        const hintEl = wrap.querySelector<HTMLElement>('[data-role="study-hint"]');
        const curCard = this.#studyCard();
        const isClozeNow = curCard ? studyCardType(curCard) === "cloze" : false;
        if (hintEl) hintEl.textContent = reviewFootHint(isClozeNow, nextGap);
        const stuckBtnEl = wrap.querySelector<HTMLButtonElement>('[data-role="review-stuck"]');
        if (stuckBtnEl) stuckBtnEl.title = `没想起来或漏要点：明天再来，并在本轮${retryGapText(nextGap)}`;
      });
      label.append(cap, sel);
      gapWrap = label;
    } else {
      progress.textContent = `${s.index + 1} / ${cards.length}`;
    }
    filters.style.display = s.reviewQ ? "none" : "";

    filters.append(shuffleBtn, starOnlyBtn, doubleStarBtn, restartBtn);
    if (gapWrap) bar.append(exitBtn, title, filters, gapWrap, progress);
    else bar.append(exitBtn, title, filters, progress);

    // 舞台
    const stage = document.createElement("div");
    stage.className = "mm-study-stage";

    const prev = document.createElement("button");
    prev.className = "mm-card-nav prev";
    prev.textContent = "‹";
    prev.title = "上一张（←）";
    prev.disabled = s.index === 0 || Boolean(s.reviewQ);
    prev.style.display = s.reviewQ ? "none" : "";
    prev.addEventListener("click", () => this.#navStudy(-1));

    const flipCard = this.#renderStudyCard(card);

    const next = document.createElement("button");
    next.className = "mm-card-nav next";
    next.textContent = "›";
    next.title = "下一张（→）";
    next.disabled = s.index >= cards.length - 1 || Boolean(s.reviewQ);
    next.style.display = s.reviewQ ? "none" : "";
    next.addEventListener("click", () => this.#navStudy(1));

    stage.append(prev, flipCard, next);

    // 底栏
    const foot = document.createElement("div");
    foot.className = "mm-study-foot";

    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = "mm-btn mm-btn-sm";
    let footStar = starLevel(card);
    const paintFootStar = (level: 0 | 1 | 2): void => {
      starBtn.classList.toggle("on", level > 0);
      starBtn.textContent = starFootText(level);
    };
    paintFootStar(footStar);
    starBtn.addEventListener("click", () => {
      footStar = nextStarLevel(footStar);
      paintFootStar(footStar);
      this.#cb.onToggleStar?.(card.id, this.#owningSid());
      // 主应用同步后数据会更新，按钮文字以数据为准
      setTimeout(() => {
        const latest = this.#notebook()?.cards.find((c) => c.id === card.id);
        if (!latest) return;
        footStar = starLevel(latest);
        paintFootStar(footStar);
      }, 0);
    });

    const type = studyCardType(card);
    const holes = countHoles(card.answer);
    const eyeBtn = document.createElement("button");
    eyeBtn.className = "mm-btn mm-btn-sm";
    eyeBtn.dataset.role = "eye";
    const selfTestCount = card.parenOpen ? countHides(card.answer) : holes;
    eyeBtn.textContent =
      type === "cloze"
        ? s.allRevealed ? "👁 收起" : "👁 全部揭示"
        : card.parenOpen
          ? s.backHidesAll ? "👁 收起自测" : "👁 揭示自测"
          : s.backAllHoles ? "👁 收起括号" : "👁 揭示括号";
    eyeBtn.style.display =
      type === "cloze" ? (holes > 0 ? "" : "none") : s.flipped && selfTestCount > 0 ? "" : "none";
    eyeBtn.addEventListener("click", () => {
      if (studyCardType(card) === "cloze") this.#toggleRevealAll();
      else this.#toggleBasicEyeAll(card);
    });

    const flipBtn = document.createElement("button");
    flipBtn.className = "mm-btn mm-btn-sm primary";
    flipBtn.dataset.role = "flip";
    flipBtn.textContent = s.flipped ? "翻回正面" : "翻面";
    flipBtn.classList.toggle("primary", !s.reviewQ);
    flipBtn.style.display = type === "cloze" ? "none" : "";
    flipBtn.addEventListener("click", () => this.#toggleFlip());

    const kwCount = type === "basic" ? countMarks(card.answer) : 0;
    const hideCount = type === "basic" ? countHides(card.question) + countHides(card.answer) : 0;
    const kwBtn = document.createElement("button");
    kwBtn.className = "mm-btn mm-btn-sm";
    kwBtn.dataset.role = "kw";
    kwBtn.textContent = s.kwHidden ? "📌 放出标记" : "📌 遮住标记";
    kwBtn.title = "背的时候把【关键词】和〖隐藏〗收成 ▢，想不起来再点开";
    kwBtn.style.display = (kwCount + hideCount > 0 && s.flipped) ? "" : "none";
    kwBtn.addEventListener("click", () => this.#toggleKwHidden());

    const hint = document.createElement("span");
    hint.className = "mm-study-hint";
    hint.dataset.role = "study-hint";
    if (s.reviewQ) {
      const knownBtn = document.createElement("button");
      knownBtn.type = "button";
      knownBtn.className = "mm-btn mm-btn-sm primary mm-review-known";
      knownBtn.dataset.role = "review-known";
      knownBtn.textContent = "✓ 想起来了 (1)";
      knownBtn.title = "不看答案能说出来：推进到下一间隔（1天→3天→7天→15天）";
      knownBtn.addEventListener("click", () => this.#answerCurrentReview("known"));

      const stuckBtn = document.createElement("button");
      stuckBtn.type = "button";
      stuckBtn.className = "mm-btn mm-btn-sm mm-review-stuck";
      stuckBtn.dataset.role = "review-stuck";
      stuckBtn.textContent = "✗ 卡壳了 (2)";
      const curGap = s.reviewRetryGap ?? -1;
      stuckBtn.title = `没想起来或漏要点：明天再来，并在本轮${retryGapText(curGap)}`;
      stuckBtn.addEventListener("click", () => this.#answerCurrentReview("stuck"));

      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "mm-btn mm-btn-sm mm-review-undo";
      undoBtn.dataset.role = "review-undo";
      undoBtn.textContent = "↩ 撤销 (Z)";
      undoBtn.title = "误点判分时回退上一题并恢复排期（Z 或 Ctrl+Z）";
      undoBtn.disabled = this.#reviewUndo.length === 0;
      undoBtn.addEventListener("click", () => this.undoReviewJudgment());

      hint.textContent = reviewFootHint(type === "cloze", curGap);
      foot.append(knownBtn, stuckBtn, undoBtn, flipBtn, eyeBtn, kwBtn, starBtn, hint);
    } else {
      hint.textContent =
        type === "cloze"
          ? "点空位逐个揭示 · 空格 全部揭示 · ← → 切换 · Esc 退出"
          : card.parenOpen
            ? "空格 / 点卡片翻面 · 自测遮词点一下单揭 · ← → 换卡"
            : holes > 0
              ? "空格 / 点卡片翻面 · 背面（▢）点一下单揭 · ← → 换卡"
              : "空格 / 点击卡片 翻面 · ← → 切换 · Esc 退出";
      if (type === "cloze") {
        const firstCharBtn = document.createElement("button");
        firstCharBtn.type = "button";
        firstCharBtn.className = "mm-btn mm-btn-sm";
        firstCharBtn.dataset.role = "cloze-first-char";
        firstCharBtn.textContent = "首字提示";
        firstCharBtn.title = "遮住时每个空只露第一个字当线索，想不起再点开整词";
        firstCharBtn.style.display = holes > 0 ? "" : "none";
        firstCharBtn.classList.toggle("on", Boolean(s.clozeFirstChar));
        firstCharBtn.addEventListener("click", () => {
          s.clozeFirstChar = !s.clozeFirstChar;
          firstCharBtn.classList.toggle("on", Boolean(s.clozeFirstChar));
          this.#refreshFrontCloze();
        });

        const nextBtn = document.createElement("button");
        nextBtn.type = "button";
        nextBtn.className = "mm-btn mm-btn-sm primary mm-cloze-next";
        nextBtn.dataset.role = "cloze-next";
        nextBtn.textContent = "下一张 →";
        nextBtn.title = "背完这张切到下一张（→ 方向键同效）";
        nextBtn.disabled = s.index >= cards.length - 1;
        nextBtn.addEventListener("click", () => this.#navStudy(1));
        foot.append(starBtn, eyeBtn, firstCharBtn, flipBtn, nextBtn, hint);
      } else {
        foot.append(starBtn, eyeBtn, kwBtn, flipBtn, hint);
      }
    }

    wrap.append(bar, stage, foot);
    replaceChildren(this.#content, wrap);
    this.#content.scrollTop = 0;
    this.#syncStudyControls();
  }

  #renderStudyCard(card: Card): HTMLElement {
    const s = this.#study!;
    const type = studyCardType(card);

    const holder = document.createElement("div");
    holder.className = "mm-study-card";

    if (type === "cloze") {
      // 单面卡：没有 inner / 背面，点空白处一次性揭示
      holder.classList.add("single");

      const face = document.createElement("div");
      face.className = "mm-flip-face mm-flip-front";

      const body = document.createElement("div");
      body.className = "mm-flip-body";
      this.#fillFrontBody(body, card, type);

      const faceHint = document.createElement("div");
      faceHint.className = "mm-study-face-hint";
      faceHint.textContent = "点空位只揭那一处 · 点卡片空白全部揭示 / 收起";

      face.append(body, faceHint);
      face.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".mm-cloze, button, a, input, textarea")) return;
        const sel = window.getSelection();
        if (sel && sel.toString().trim()) return;
        this.#toggleRevealAll();
      });

      holder.append(face);
      return holder;
    }

    const inner = document.createElement("div");
    inner.className = "mm-flip-inner" + (s.flipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "mm-flip-face mm-flip-front";

    const back = document.createElement("div");
    back.className = "mm-flip-face mm-flip-back";

    const frontBody = document.createElement("div");
    frontBody.className = "mm-flip-body";
    this.#fillFrontBody(frontBody, card, type);

    const frontHint = document.createElement("div");
    frontHint.className = "mm-study-face-hint";
    // 键盘那半截单独成 span：手机上没有空格键，藏掉比留着好读
    frontHint.append(document.createTextNode("点击卡片"));
    const kbdHint = document.createElement("span");
    kbdHint.className = "mm-hint-kbd";
    kbdHint.textContent = " / 空格";
    frontHint.append(kbdHint, document.createTextNode(" 查看答案"));

    front.append(frontBody, frontHint);
    front.addEventListener("click", () => this.#toggleFlip());

    const backBody = document.createElement("div");
    backBody.className = "mm-flip-body";
    this.#fillBackBody(backBody, card);

    const backHint = document.createElement("button");
    backHint.className = "mm-btn mm-btn-sm mm-flip-back-btn";
    backHint.textContent = "翻回正面";
    backHint.addEventListener("click", (e) => {
      e.stopPropagation();
      this.#toggleFlip();
    });

    back.append(backBody, backHint);
    back.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button")) return;
      this.#toggleFlip();
    });

    inner.append(front, back);
    holder.append(inner);
    return holder;
  }

  #fillFrontBody(body: HTMLElement, card: Card, type: CardType): void {
    const s = this.#study;
    replaceChildren(body);

    const badge = document.createElement("span");
    badge.className = "mm-type-badge " + type;
    badge.textContent = type === "cloze" ? "挖空卡" : "问答卡";
    body.append(badge);

    if (type === "basic") {
      const q = document.createElement("div");
      q.className = "mm-study-question";
      if (card.question.trim()) {
        // 正面：〖隐藏〗默认收成 ▢（点 ▢ 单独揭晓）；【关键词】照常高亮，按「遮住标记」才收
        this.#appendMarks(q, card, "question", {
          maskKw: Boolean(s?.kwHidden),
          maskHide: Boolean(s?.hideMasked),
          holes: false,
        });
      } else {
        q.textContent = "（未填写问题）";
      }
      body.append(q);
      return;
    }

    if (card.question.trim()) {
      const context = document.createElement("div");
      context.className = "mm-study-context";
      this.#appendMarks(context, card, "question", {
        maskKw: false,
        maskHide: false,
        holes: false,
        keyPrefix: "ctx",
      });
      body.append(context);
    }

    const text = document.createElement("div");
    text.className = "mm-study-text";
    this.#appendClozeView(text, card, { mode: "study" });
    body.append(text);
  }

  /** 背面只服务问答卡 —— 挖空卡是单面的 */
  #fillBackBody(body: HTMLElement, card: Card): void {
    const s = this.#study;
    const layeredBack = cardType(card) === "basic" && isLayeredAnswerText(card.answer) ? parseLayeredAnswer(card.answer) : null;
    replaceChildren(body);

    const badge = document.createElement("span");
    badge.className = "mm-type-badge basic";
    if (layeredBack && s && s.layerStage > 0) {
      badge.textContent = s.layerStage === 1 ? "骨架层 · 得分点" : "问答卡 · 完整答案";
      body.append(badge);
      if (card.question.trim()) {
        const context = document.createElement("div");
        context.className = "mm-study-context";
        this.#appendMarks(context, card, "question", {
          maskKw: false,
          maskHide: Boolean(s.hideMasked),
          holes: false,
          keyPrefix: "ctx",
        });
        body.append(context);
      }
      this.#appendLayeredView(body, card, layeredBack, true, s.layerStage === 1);
      return;
    }

    badge.textContent = cardType(card) === "cloze" ? "问答卡 · 答案（本卡未标挖空）" : "问答卡 · 答案";
    body.append(badge);

    if (card.question.trim()) {
      const context = document.createElement("div");
      context.className = "mm-study-context";
      this.#appendMarks(context, card, "question", {
        maskKw: false,
        maskHide: Boolean(s?.hideMasked),
        holes: false,
      });
      body.append(context);
    }

    const answer = document.createElement("div");
    answer.className = "mm-study-text";
    if (!card.answer.trim()) {
      answer.textContent = "（这张卡还没有写答案）";
      answer.classList.add("muted");
    } else {
      this.#appendMarks(answer, card, "answer", {
        maskKw: Boolean(s?.kwHidden),
        maskHide: Boolean(s?.hideMasked),
        holes: !card.parenOpen,
        keyPrefix: "legacyBack",
      });
    }
    body.append(answer);
  }

  /**
   * 统一挖空视图渲染：「（）」挖空胶囊（去外壳揭示 / 编号遮罩）+【关键词】/〖隐藏〗 + 行首短标签加粗。
   * 洞键按「洞在 card.answer 中的全局序号」生成，即使被【】切成多段也不会重号连坐。
   */
  #appendClozeView(
    parent: HTMLElement,
    card: Card,
    opts: {
      mode: "reader" | "selftest" | "study";
      opened?: Set<number>;
      onToggleSelftest?: (globalIdx: number) => void;
    },
  ): void {
    const isStudy = opts.mode === "study";
    const s = isStudy ? this.#study : null;
    const allHoles = findHoles(card.answer);
    const globalIndexOf = (absOffset: number): number => {
      for (let k = 0; k < allHoles.length; k++) {
        if (allHoles[k]!.start === absOffset) return k;
      }
      return -1;
    };
    const leadRanges = findLeadLabelRanges(card.answer);
    const keyPrefix = `${card.id}:cm`;
    const refreshStudy = (): void => this.#refreshFrontCloze();

    appendMarkText(parent, card.answer, {
      shown: (i) => (isStudy ? !s?.kwHidden || Boolean(s.kwRevealed.has(`${keyPrefix}:${i}`)) : true),
      interactive: isStudy ? Boolean(s?.kwHidden) : false,
      onToggle: (i) => {
        if (!s) return;
        const k = `${keyPrefix}:${i}`;
        if (s.kwRevealed.has(k)) s.kwRevealed.delete(k);
        else s.kwRevealed.add(k);
        refreshStudy();
      },
      hideShown: (i) =>
        isStudy ? !s?.hideMasked || Boolean(s.hideRevealed.has(`${keyPrefix}:h${i}`)) : true,
      hideInteractive: isStudy ? Boolean(s?.hideMasked) : false,
      onToggleHide: (i) => {
        if (!s) return;
        const k = `${keyPrefix}:h${i}`;
        if (s.hideRevealed.has(k)) s.hideRevealed.delete(k);
        else s.hideRevealed.add(k);
        refreshStudy();
      },
      plain: (p, t, offset = 0) => {
        const localLeads = leadRanges
          .filter((r) => r.start >= offset && r.end <= offset + t.length)
          .map((r) => ({ start: r.start - offset, end: r.end - offset }));
        const chunkHoles = findHoles(t);
        appendClozeText(p, t, {
          cleanReveal: true,
          leadRanges: localLeads,
          revealed: (ci) => {
            const h = chunkHoles[ci];
            const gi = h ? globalIndexOf(offset + h.start) : ci;
            if (opts.mode === "reader") return true;
            if (opts.mode === "selftest") return Boolean(opts.opened?.has(gi));
            return Boolean(s && (s.allRevealed || s.revealed.has(`${card.id}:${gi}`)));
          },
          maskText: (ci, ans) => {
            const h = chunkHoles[ci];
            const gi = h ? globalIndexOf(offset + h.start) : ci;
            if (isStudy && s?.clozeFirstChar && ans.trim()) {
              return `${[...ans.trim()][0]!}＿＿`;
            }
            return String((gi >= 0 ? gi : ci) + 1);
          },
          interactive: opts.mode !== "reader",
          onToggle: (ci) => {
            const h = chunkHoles[ci];
            const gi = h ? globalIndexOf(offset + h.start) : ci;
            const g = gi >= 0 ? gi : ci;
            if (opts.mode === "selftest") opts.onToggleSelftest?.(g);
            else if (isStudy) this.#toggleHole(card, `${card.id}:${g}`);
          },
          title: (rev) =>
            opts.mode === "reader"
              ? "考点（原文由（）标出）"
              : opts.mode === "selftest"
                ? rev ? "点击遮住这一空" : "点击揭示这一空"
                : rev ? "点击遮住" : "点击揭示",
        });
      },
    });
  }

  /**
   * 挖空卡阅读区块（桌面阅读卡与手机翻页阅读卡共用）：
   * 语境条 + 就地「遮住自测」按钮（不进背诵页、不记排期、默认仍是摊开原文）+ 正文胶囊。
   * 自测开关只局部重绘本区块 DOM，不触发整列表重建，因此不闪屏也不影响滚动位置。
   */
  #appendClozeReaderSection(container: HTMLElement, card: Card, textClass: string): void {
    if (card.question.trim()) {
      const bar = document.createElement("div");
      bar.className = "mm-cloze-context-bar";
      const cap = document.createElement("span");
      cap.className = "mm-cloze-context-cap";
      cap.textContent = "语境";
      const txt = document.createElement("span");
      txt.className = "mm-cloze-context-text";
      this.#appendMarks(txt, card, "question", {
        maskKw: false,
        maskHide: false,
        holes: false,
        keyPrefix: "ctx",
      });
      bar.append(cap, txt);
      container.append(bar);
    }

    const barRow = document.createElement("div");
    barRow.className = "mm-cloze-selftest-bar";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "mm-btn mm-btn-sm mm-cloze-selftest-btn";
    toggleBtn.dataset.role = "cloze-selftest";
    const status = document.createElement("span");
    status.className = "mm-cloze-count";
    barRow.append(toggleBtn, status);

    const textEl = document.createElement("div");
    textEl.className = textClass;
    container.append(barRow, textEl);

    const renderLocal = (): void => {
      const holes = countHoles(card.answer);
      const selfTest = this.#clozeReaderSelfTest.has(card.id) && holes > 0;
      const article = container.closest<HTMLElement>(".mm-note-card");
      if (article) article.dataset.clozeSelftest = selfTest ? "1" : "0";
      barRow.style.display = holes > 0 ? "" : "none";
      toggleBtn.textContent = selfTest ? "显示原文" : "遮住自测";
      toggleBtn.classList.toggle("on", selfTest);
      toggleBtn.title = selfTest
        ? "退出本卡就地自测、恢复原文显示（不影响正式背诵与回炉）"
        : "不进入背诵页，把这张卡的洞就地遮住考自己；点单个空可单独揭晓";
      const opened = this.#clozeReaderOpened.get(card.id) ?? new Set<number>();
      status.textContent = selfTest ? `已揭开 ${opened.size} / ${holes} 空 · 点空位单独揭晓` : "";
      textEl.classList.toggle("selftest", selfTest);
      replaceChildren(textEl);
      if (card.answer.trim()) {
        this.#appendClozeView(textEl, card, {
          mode: selfTest ? "selftest" : "reader",
          opened,
          onToggleSelftest: (gi) => {
            let set = this.#clozeReaderOpened.get(card.id);
            if (!set) {
              set = new Set<number>();
              this.#clozeReaderOpened.set(card.id, set);
            }
            if (set.has(gi)) set.delete(gi);
            else set.add(gi);
            renderLocal();
          },
        });
      } else {
        textEl.textContent = "（这张卡还没有写原文）";
        textEl.classList.add("mm-feed-empty");
      }
    };

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.#clozeReaderSelfTest.has(card.id)) {
        this.#clozeReaderSelfTest.delete(card.id);
        this.#clozeReaderOpened.delete(card.id);
      } else {
        this.#clozeReaderSelfTest.add(card.id);
        this.#clozeReaderOpened.set(card.id, new Set<number>());
      }
      renderLocal();
    });
    renderLocal();
  }

  /**
   * 渲染带【关键词】/〖隐藏〗的文本
   *
   * maskKw = 【关键词】收成 ▢；maskHide = 隐藏段（〖〗）收成 ▢。两者分开：
   * 隐藏段背诵默认遮住，关键词默认高亮。被遮住的 span 可点，点一个放一个；
   * 此时点击必须被 span 吃掉，否则会冒到背面上去触发「翻回正面」。
   * holes = 普通文本段里还可能夹着（）挖空（答案有，问题没有）。
   */
  #appendMarks(
    parent: HTMLElement,
    card: Card,
    field: "question" | "answer",
    opts: { maskKw: boolean; maskHide: boolean; holes: boolean; keyPrefix?: string },
  ): void {
    // 点开/收起之后重建的是「当前渲染的这面」：正面（问答卡问题）or 背面
    const refresh =
      field === "question" && !this.#study?.flipped
        ? () => this.#refreshFrontCloze()
        : () => this.#refreshBackBody();
    // 序号的「已揭示」键必须带上字段（问题/答案）：cardMarkup 的序号是每段文本各自从 0 数的，
    // 不带字段时问题第 1 个标记和答案第 1 个标记共用一个键，点开一个会连带揭晓另一个
    const prefix = opts.keyPrefix
      ? `${card.id}:${opts.keyPrefix}`
      : `${card.id}:${field === "question" ? "q" : "a"}`;
    appendMarkText(parent, card[field], {
      shown: (i) => !opts.maskKw || Boolean(this.#study?.kwRevealed.has(`${prefix}:${i}`)),
      interactive: opts.maskKw,
      onToggle: (i) => {
        const st = this.#study;
        if (!st) return;
        const key = `${prefix}:${i}`;
        if (st.kwRevealed.has(key)) st.kwRevealed.delete(key);
        else st.kwRevealed.add(key);
        refresh();
      },
      hideShown: (i) =>
        !opts.maskHide || Boolean(this.#study?.backHidesAll || this.#study?.hideRevealed.has(`${prefix}:h${i}`)),
      hideInteractive: opts.maskHide,
      onToggleHide: (i) => {
        const st = this.#study;
        if (!st) return;
        const key = `${prefix}:h${i}`;
        if (st.hideRevealed.has(key)) st.hideRevealed.delete(key);
        else st.hideRevealed.add(key);
        refresh();
      },
      plain: (p, t, offset) =>
        this.#appendPlain(p, t, opts.holes, card, field, offset ?? 0, opts.keyPrefix),
    });
  }

  /**
   * 普通文本段里的（）洞：问答卡背面 / 兜底问答卡背面默认遮住，点一个洞揭一个，
   * 「👁 揭示括号」一键全开。key 用「字段@洞在原文里的起始下标」：答案被【】切成多段时序号不会撞车。
   */
  #appendPlain(
    parent: HTMLElement,
    text: string,
    maskHoles: boolean,
    card: Card,
    field: "question" | "answer",
    offset: number,
    keyTag?: string,
  ): void {
    const tag = keyTag ?? field;
    if (!maskHoles) {
      parent.append(document.createTextNode(text));
      return;
    }
    const holes = findHoles(text);
    if (holes.length === 0) {
      parent.append(document.createTextNode(text));
      return;
    }
    const keyOf = (i: number): string => {
      const h = holes[i];
      return `${card.id}:${tag}@${offset + (h ? h.start : i)}`;
    };
    appendClozeText(parent, text, {
      revealed: (i) => {
        const s = this.#study;
        return Boolean(s && (s.backAllHoles || s.backHolesRevealed.has(keyOf(i))));
      },
      interactive: true,
      onToggle: (i) => {
        const s = this.#study;
        if (!s) return;
        const key = keyOf(i);
        if (s.backHolesRevealed.has(key)) s.backHolesRevealed.delete(key);
        else s.backHolesRevealed.add(key);
        this.#refreshBackBody();
        this.#syncStudyControls();
      },
    });
  }

  #toggleHole(card: Pick<Card, "id" | "answer">, key: string): void {
    const s = this.#study;
    if (!s) return;

    if (s.allRevealed) {
      // 「全部揭示」状态下点某一处：收起它，其余保持揭示
      s.allRevealed = false;
      s.revealed.clear();
      findHoles(card.answer).forEach((_, i) => {
        const k = `${card.id}:${i}`;
        if (k !== key) s.revealed.add(k);
      });
    } else if (s.revealed.has(key)) {
      s.revealed.delete(key);
    } else {
      s.revealed.add(key);
    }

    this.#refreshFrontCloze();
    this.#syncStudyControls();
  }

  /** 换卡 / 翻回正面 / 重新开始：揭示状态一律归零 */
  #resetReveal(): void {
    const s = this.#study;
    if (!s) return;
    s.revealed.clear();
    s.allRevealed = false;
    s.backHolesRevealed.clear();
    s.backAllHoles = false;
    s.kwHidden = false;
    s.hideMasked = true;
    s.kwRevealed.clear();
    s.hideRevealed.clear();
    s.layerStage = 0;
    s.backHidesAll = false;
    s.clozeFirstChar = false;
  }

  /** 当前正在背的那张卡：回炉模式严格按队列游标取 id，与 #renderStudy 的显示口径一致 */
  #studyCard(): Card | null {
    const s = this.#study;
    if (!s) return null;
    const id = s.reviewQ ? currentReviewCardId(s.reviewQ) : s.ids[s.index];
    if (!id) return null;
    return this.#notebook()?.cards.find((c) => c.id === id) ?? null;
  }

  /** 挖空卡用这个代替翻面：全部揭示 / 收起。收起时保留先前手动单揭的洞，不一把清空 */
  #toggleRevealAll(): void {
    const s = this.#study;
    if (!s) return;
    s.allRevealed = !s.allRevealed;
    this.#refreshFrontCloze();
    this.#syncStudyControls();
  }

  /** 问答卡：遮住 / 放出【关键词】和〖隐藏〗（正面问题、背面答案一起）；隐藏段默认就是遮住的 */
  #toggleKwHidden(): void {
    const s = this.#study;
    if (!s) return;
    s.kwHidden = !s.kwHidden;
    // 遮住标记：关键词和隐藏段一起收；放出标记：一起放
    s.hideMasked = s.kwHidden;
    s.kwRevealed.clear();
    s.hideRevealed.clear();
    this.#refreshFrontCloze();
    this.#refreshBackBody();
    this.#syncStudyControls();
  }

  /** 只重建背面的文本区（翻面动画由 CSS 类负责，这里不动它） */
  #refreshBackBody(): void {
    const card = this.#studyCard();
    if (!card) return;
    const body = this.#content.querySelector<HTMLElement>(
      ".mm-study-card .mm-flip-back .mm-flip-body",
    );
    if (!body) return;
    // 骨架态下单点展开过的细节 / 补充：重渲背面（例如点开一个洞）时保留它们的展开状态与滚动位置
    const scrollHosts = [
      body,
      body.closest<HTMLElement>(".mm-flip-back"),
      body.closest<HTMLElement>(".mm-study-card"),
    ].filter((el): el is HTMLElement => Boolean(el));
    const tops = scrollHosts.map((el) => el.scrollTop);
    const openDetails = new Set<number>();
    let extraOpen = false;
    for (const item of body.querySelectorAll<HTMLElement>(".mm-layer-point[data-point-idx]")) {
      const detail = item.querySelector<HTMLElement>(".mm-layer-point-detail");
      if (detail && detail.style.display !== "none" && item.querySelector(".mm-layer-detail-toggle")) {
        openDetails.add(Number(item.dataset.pointIdx));
      }
    }
    const extraDetail = body.querySelector<HTMLElement>(".mm-layer-extra");
    if (extraDetail && extraDetail.style.display !== "none" && body.querySelector(".mm-layer-extra-toggle")) extraOpen = true;

    this.#fillBackBody(body, card);
    for (const idx of openDetails) {
      const item = body.querySelector<HTMLElement>(`.mm-layer-point[data-point-idx="${idx}"]`);
      const detail = item?.querySelector<HTMLElement>(".mm-layer-point-detail");
      const btn = item?.querySelector<HTMLElement>(".mm-layer-detail-toggle");
      if (detail && btn) {
        detail.style.display = "block";
        btn.textContent = "收起本点";
      }
    }
    if (extraOpen) {
      const box = body.querySelector<HTMLElement>(".mm-layer-extra");
      const btn = body.querySelector<HTMLElement>(".mm-layer-extra-toggle");
      if (box && btn) {
        box.style.display = "block";
        btn.textContent = "收起补充";
      }
    }
    for (let i = 0; i < scrollHosts.length; i++) scrollHosts[i]!.scrollTop = tops[i]!;
  }

  /** 只重建正面（挖空卡唯一的那一面）的文本区 */
  #refreshFrontCloze(): void {
    const card = this.#studyCard();
    if (!card) return;
    const body = this.#content.querySelector<HTMLElement>(
      ".mm-study-card .mm-flip-front .mm-flip-body",
    );
    if (!body) return;
    this.#fillFrontBody(body, card, studyCardType(card));
  }

  /** 问答卡背面一键揭示自测内容：parenOpen 卡揭〖自测遮词〗，普通卡揭（）洞 */
  #toggleBasicEyeAll(card: Card): void {
    if (card.parenOpen) {
      const s = this.#study;
      if (!s) return;
      s.backHidesAll = !s.backHidesAll;
      s.hideRevealed.clear();
      this.#refreshBackBody();
      this.#syncStudyControls();
      return;
    }
    this.#toggleBackHolesAll();
  }

  /** 问答卡背面（）洞一键全揭 / 全收 */
  #toggleBackHolesAll(): void {
    const s = this.#study;
    if (!s) return;
    s.backAllHoles = !s.backAllHoles;
    s.backHolesRevealed.clear();
    this.#refreshBackBody();
    this.#syncStudyControls();
  }

  /** 同步翻面 / 全部揭示按钮的显示与文字 */
  #syncStudyControls(): void {
    const s = this.#study;
    const card = this.#studyCard();
    if (!s) return;
    const isCloze = card !== null && studyCardType(card) === "cloze";

    const eyeBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="eye"]');
    if (eyeBtn) {
      const holes = card ? countHoles(card.answer) : 0;
      const selfTestCount = card && card.parenOpen ? countHides(card.answer) : holes;
      eyeBtn.style.display = isCloze ? (holes > 0 ? "" : "none") : s.flipped && selfTestCount > 0 ? "" : "none";
      eyeBtn.textContent = isCloze
        ? s.allRevealed ? "👁 收起" : "👁 全部揭示"
        : card && card.parenOpen
          ? s.backHidesAll ? "👁 收起自测" : "👁 揭示自测"
          : s.backAllHoles ? "👁 收起括号" : "👁 揭示括号";
    }

    const isLayeredBasic = Boolean(card && studyCardType(card) === "basic" && isLayeredAnswerText(card.answer));
    const flipBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="flip"]');
    if (flipBtn) {
      flipBtn.style.display = isCloze ? "none" : "";
      flipBtn.textContent =
        isLayeredBasic && s.layerStage === 1 ? "展开细节" : s.flipped ? "翻回正面" : "翻面";
    }
    const hint = this.#content.querySelector<HTMLElement>('[data-role="study-hint"]');
    if (hint && isLayeredBasic) {
      hint.textContent = s.reviewQ
        ? "空格：骨架→全展 · 1 想起 · 2 卡壳 · Z 撤销"
        : s.layerStage === 0
          ? "空格看骨架得分点 · 点卡片也可"
          : s.layerStage === 1
            ? "空格展开全部 · 点「展开本点」单揭 · 点 ▢ 看洞"
            : "已全展开 · 空格翻回正面 · ← → 换卡 · Esc 退出";
    }

    const kwBtn = this.#content.querySelector<HTMLButtonElement>('[data-role="kw"]');
    if (kwBtn) {
      const kwCount = card && !isCloze ? countMarks(card.answer) : 0;
      const hideCount =
        card && !isCloze ? countHides(card.question) + countHides(card.answer) : 0;
      kwBtn.style.display = (kwCount + hideCount > 0 && s.flipped) ? "" : "none";
      kwBtn.textContent = s.kwHidden ? "📌 放出标记" : "📌 遮住标记";
    }

    const inner = this.#content.querySelector(".mm-flip-inner");
    inner?.classList.toggle("flipped", s.flipped);
  }

  async #rebuildStudy(
    note: Note,
    starOnly: boolean,
    shuffle: boolean,
    doubleStarOnly = false,
  ): Promise<void> {
    // 同 #renderStudy：背诵中刚加的星还没进闭包，筛选必须按最新库算
    note = this.#notebook() ?? note;
    const chapterId = this.#study?.chapterId ?? null;
    const cards = studyCards(note, { starOnly, doubleStarOnly, shuffle, chapterId });
    if (cards.length === 0) {
      await alertDialog(
        doubleStarOnly
          ? chapterId
            ? "这一章还没有双星标卡。"
            : "这个卡库还没有双星标卡。"
          : starOnly
            ? chapterId
              ? "这一章还没有星标卡。"
              : "这个卡库还没有星标卡。"
            : chapterId
              ? "这一章还没有卡片。"
              : "这个卡库还没有卡片。",
        "没得背",
      );
      return;
    }
    this.#study = {
      ids: cards.map((c) => c.id),
      index: 0,
      flipped: false,
      revealed: new Set(),
      allRevealed: false,
      backHolesRevealed: new Set(),
      backAllHoles: false,
      kwHidden: false,
      hideMasked: true,
      kwRevealed: new Set(),
      hideRevealed: new Set(),
      starOnly,
      doubleStarOnly,
      shuffle,
      chapterId,
      reviewQ: null,
      reviewKind: null,
      layerStage: 0,
      backHidesAll: false,
    };
    this.#renderStudy(note);
  }

  #toggleFlip(): void {
    const s = this.#study;
    if (!s) return;
    const card = this.#studyCard();
    if (card && studyCardType(card) === "basic" && isLayeredAnswerText(card.answer)) {
      if (s.layerStage === 0) {
        this.#resetReveal();
        s.layerStage = 1;
        s.flipped = true;
        this.#refreshBackBody();
        this.#syncStudyControls();
        return;
      }
      if (s.layerStage === 1) {
        s.layerStage = 2;
        s.flipped = true;
        this.#refreshBackBody();
        this.#syncStudyControls();
        return;
      }
      s.flipped = false;
      this.#resetReveal();
      this.#syncStudyControls();
      return;
    }
    s.flipped = !s.flipped;
    if (!s.flipped) {
      this.#resetReveal();
      this.#refreshFrontCloze();
      this.#refreshBackBody();
    }
    this.#syncStudyControls();
  }

  #navStudy(delta: number): void {
    const s = this.#study;
    const note = this.#notebook();
    if (!s || !note) return;
    const next = Math.max(0, Math.min(s.ids.length - 1, s.index + delta));
    if (next === s.index) return;
    s.index = next;
    s.flipped = false;
    this.#resetReveal();
    this.#renderStudy(note);
  }

  #exitStudy(): void {
    this.#study = null;
    this.#resetReviewUndo();
    this.#renderContent();
  }

  /** 是否正处于回炉队列模式（回炉中 Ctrl+Z 不允许去改背后的内容库） */
  isReviewing(): boolean {
    return Boolean(this.#study?.reviewQ);
  }

  /** 返回键用：正在背诵就退回卡库页（手机上底部操作条此时是隐藏的，没别的出口） */
  closeStudy(): boolean {
    if (!this.#study) return false;
    this.#exitStudy();
    return true;
  }

  #onKeyDown(e: KeyboardEvent): void {
    // 科目弹层盖在最上面：Esc 先收它，别一路顺手把背诵也退了（它只有点遮罩这一条关法）
    // （浮层栈已经先收它了，这里是兜底）
    if (e.key === "Escape" && !this.#sheetWrap.hidden) {
      e.preventDefault();
      this.#closeSubjectSheet();
      return;
    }
    if (e.defaultPrevented) return;
    if (e.isComposing || e.key === "Process") return;
    // 长按连发：翻面 / 切换揭示不值得连发，下一张卡会瞬间跳过去
    if (e.repeat) return;
    // 模态框 / 菜单 / 浮层盖在背卡片上：左右键 / 空格不该穿透去翻背后的卡
    if (document.querySelector(".mm-modal-mask, .mm-context-menu, .mm-card-peek")) return;
    // 卡片正上方如果压着一块可见的帘子（抽屉遮罩、手机「＋」弹层），也不该翻
    for (const veil of document.querySelectorAll<HTMLElement>(
      ".mm-rail-scrim, .mm-sheet-mask, .mm-menu-scrim",
    )) {
      // display:none 的帘子（桌面上抽屉遮罩常驻 DOM）没有盒子，不算「压在上面」
      if (
        veil.isConnected &&
        veil.getClientRects().length > 0 &&
        getComputedStyle(veil).pointerEvents !== "none"
      ) {
        return;
      }
    }
    const s = this.#study;
    if (!s) {
      // 手机卡库的翻页容器里：上下键 = 上一张 / 下一张（桌面没这块，自然走不到）
      if (this.pane.classList.contains("feeding") && this.#feedScroller?.isConnected) {
        // 科目弹层开着时别穿透去翻背后的卡（它的遮罩不在上面那串 veil 里）
        if (!this.#sheetWrap.hidden) return;
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
        if (e.key === "ArrowDown" || e.key === "PageDown") {
          e.preventDefault();
          this.#pageFeed(1);
          return;
        }
        if (e.key === "ArrowUp" || e.key === "PageUp") {
          e.preventDefault();
          this.#pageFeed(-1);
          return;
        }
      }
      return;
    }
    if (this.pane.style.display === "none") return;
    if (!this.pane.isConnected) return;

    const target = e.target instanceof HTMLElement ? e.target : null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if (
      (e.key === " " || e.key === "Enter") &&
      target?.closest(
        "button, a, summary, [role='button'], [role='tab'], [role='menuitem'], [role='option'], [role='radio'], [role='switch'], [role='checkbox']",
      )
    ) {
      return;
    }

    if (e.key === "Escape") {
      e.preventDefault();
      this.#exitStudy();
      return;
    }
    // 回炉模式：禁掉左右键跳题（进度必须靠判断得来，不能刷）；1 = 想起来了，2 = 卡壳了，Z / Ctrl+Z 撤销判分
    if (s.reviewQ) {
      const keyLower = e.key.toLowerCase();
      if (
        (e.ctrlKey || e.metaKey) && keyLower === "z" && !e.shiftKey ||
        !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && keyLower === "z"
      ) {
        e.preventDefault();
        e.stopPropagation();
        this.undoReviewJudgment();
        return;
      }
      if (isQueueFinished(s.reviewQ)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        return;
      }
      if (e.key === "1") {
        e.preventDefault();
        this.#answerCurrentReview("known");
        return;
      }
      if (e.key === "2") {
        e.preventDefault();
        this.#answerCurrentReview("stuck");
        return;
      }
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      this.#navStudy(-1);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      this.#navStudy(1);
      return;
    }
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      const card = this.#studyCard();
      if (card && studyCardType(card) === "cloze") this.#toggleRevealAll();
      else this.#toggleFlip();
    }
  }
}
