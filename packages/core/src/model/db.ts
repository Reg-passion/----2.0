/**
 * 数据模型 —— 思维导图 2.0
 *
 * 设计原则：
 *  1. 导图（图）= 回忆线索，只放结构：题干 / 要点 / 扩展句
 *  2. 笔记 = 要背的内容，独立文件库，不依附节点
 *  3. 节点通过 note 字段「关联」笔记，可解除、可一对多
 *  4. 视图态（折叠、当前章、分割线位置）不进内容库
 */

import type { ReaderPage } from "../reader/model.ts";

// ────────────────────────────── ID 类型 ──────────────────────────────
// 用普通 string 而不是 branded type：
//   branded type 每处字面量都要 as 转换，成本高、收益低；
//   真正的坑（「文件 id 当卡片 id 用」）靠命名约定 + 注释 + 测试防，不靠类型。
//
// 命名约定：
//   节点 n_xxx / 笔记 nt_xxx / 块 b_xxx / 子图 f_xxx / 学科 s_xxx / 章 c_xxx
export type NodeId = string;
export type NoteId = string;
export type BlockId = string;
export type SubjectId = string;
export type ChapterId = string;
export type FileId = string;

// ────────────────────────────── 图 ──────────────────────────────

/**
 * 内容坐标（像素）
 *
 * 可以为负：画布是无限的，往左上照样摆卡。
 * 视图层按内容包围盒居中（computeSpace），坐标只管摆位，不决定画面位置。
 */
export interface Point {
  x: number;
  y: number;
}

/**
 * 节点
 *
 * 结构角色（来自用户实际用法）：
 *   - 中心节点（raw）= 题干，如「为什么要马克思主义中国化时代化」
 *   - 一级子节点 = 答案要点，如「…是内在要求」
 *   - 二级子节点 = 展开/扩展句
 */
export interface Node {
  id: NodeId;
  text: string;
  x: number;
  y: number;

  /** 中心卡（题干）。一张图最多一个 */
  raw?: 1;

  /** 折叠点标记：只有标了的节点才长 [–]/[+] 按钮 */
  foldable?: 1;

  /**
   * 是否收起。
   *
   * ★ 2.0 起折叠态主要存在**视图态**（ViewState.collapsed），这里是兼容字段：
   *   旧数据可能带来它；图算法（hiddenByCollapse）需要从节点上读，
   *   视图层会把视图态合并进来再算。
   */
  isCollapsed?: boolean;

  /** 答案 / 补充文字框（可多块）：每块默认折叠在卡片下方，各自展开 */
  sides?: string[];

  /** 不限宽：表格 / 对齐图不折行（旧版 wide 卡迁移而来） */
  wide?: 1;

  /** 手工加粗：这张卡的文字比同层默认更重，用来标重点 */
  bold?: 1;

  /** 关联笔记（可解除；多节点可指向同一份，见 Note 库） */
  note?: NoteId;

  /**
   * 关联的随身记卡片（多对多：一张卡可被多个节点共用）
   *
   * 只存卡 id，内容仍在随身记里；删卡时由 dropCardRefs 扫图摘掉引用。
   */
  cards?: BlockId[];

  /** 关联子图文件 id（原「专属导图」） */
  child?: FileId;

  /** 内容性质，可选。影响笔记区默认渲染样式 */
  kind?: NodeKind;

  /**
   * 时间轴节点（只在学科级关联总图上有意义）
   *
   * 标了的卡横排成一条主轴（一个时期 / 一个阶段），各自的子树垂在自己下面。
   * 轴的顺序按 x 从左到右，连线由画布照位置画，不占 links。
   */
  axis?: 1;

  /**
   * 跨章引用：这张卡的内容来自另一章的某个节点
   *
   * text 存的是加入时的文字快照，只作兜底；显示时一律读源节点的当前文字，
   * 所以源章改了字，总图跟着变。源节点被删时由 sweepOverviewRefs 摘掉 ref，
   * 快照留成一张普通卡，内容不丢。
   */
  ref?: NodeRef;

  /**
   * 跳转目标：这张卡讲的东西，细节记在那一章的某张卡上
   *
   * 和 ref 正相反：ref 是把源卡内容搬过来显示（只读），goto 是这张卡写自己的话，
   * 点卡上的跳转签才过去。目标可以是同一章，也可以是别的章。
   * 目标被删时不清字段，改成显示「目标已删除」，用户自己决定要不要重指。
   */
  goto?: NodeRef;

  /**
   * 栏目标签：这条时间线上横着串起来的东西（矛盾 / 国情 / 任务 / 考点…）
   *
   * 每段导图里同一条栏目铺一张卡，画布按同名标签把卡横着连成一条虚线带。
   * 标签只决定「跟谁连」，不管顺序：带的先后由卡自己的 x 决定。
   */
  tags?: string[];
}

/** 引用指向的源节点位置（subjectId 缺省 = 本学科；subMapId 缺省 = 章主图） */
export interface NodeRef {
  /** 源卡所在的学科；不写 = 引用方自己这一科（老数据全是这个形状） */
  subjectId?: SubjectId;
  chapterId: ChapterId;
  nodeId: NodeId;
  subMapId?: FileId;
}

export type NodeKind = "mem" | "rec";

export interface Link {
  from: NodeId;
  to: NodeId;
  /** 连线上的标签（可选） */
  label?: string;

  /**
   * 连线性质：
   *   - 缺省 = 父子连线（决定层级、折叠、排版）
   *   - "relation" = 跨分支的语义关系线（只用来串联，不参与层级 / 折叠 / 排版）
   */
  kind?: "relation";

  /**
   * 虚实线，只影响画法，不影响结构。
   *
   * 缺省按 kind 走：关系线虚线、父子线实线。
   * 右键菜单切换后显式写 true / false，这样就两种线都能自由换。
   */
  dashed?: boolean;
}

/** 一张图（章主图 或 子图） */
export interface MapDoc {
  nodes: Node[];
  links: Link[];
}

/** 子图（原「专属导图」） */
export interface SubMap extends MapDoc {
  id: FileId;
  name: string;
  /** 上层文件 id；null = 直接挂在章上 */
  owner: FileId | null;
}

// ────────────────────────────── 笔记 ──────────────────────────────

/**
 * 卡片类型
 *
 *   basic：问答卡，正面问题、背面答案
 *   cloze：挖空卡，正面是遮住关键词的原文，背面全部揭示
 */
export type CardType = "basic" | "cloze";

/**
 * 单卡 —— 笔记的最小单元
 *
 * 为「简答题」设计：正面是问题，背面是要点。
 *
 *   ┌──────────────────────┐
 *   │  为什么要马克思主义    │   ← question（正面）
 *   │  中国化时代化？        │
 *   │     点击查看要点       │
 *   └──────────────────────┘
 *            ↓ 翻面
 *   ┌──────────────────────┐
 *   │  第一，是马克思主义理论 │   ← answer（背面，白板）
 *   │  本身发展的内在要求。   │      可以随便写；（）在背面也默认遮住
 *   │  第二，是解决中国实际…  │
 *   └──────────────────────┘
 *
 * 挖空卡把 answer 当原文：question 只作语境提示（可空）。
 */
export interface Card {
  id: BlockId;
  /** 正面：问题（问答卡）/ 语境提示（挖空卡，可空） */
  question: string;
  /** 背面：要点（问答卡）/ 带（）挖空的原文（挖空卡） */
  answer: string;
  /** 卡片类型；旧数据没有这个字段 → basic */
  type?: CardType;
  /** 重点卡：1 = 星标，2 = 双星标（比星标更重要） */
  star?: 1 | 2;
  /** 归在哪一章（随身记章节 id）；没有 = 还没分章。一张卡最多归一 章 */
  chapterId?: string;
  /**
   * 开启后（=1），问答卡背面的普通中文括号（）保持原文不自动当挖空遮；
   * 自测遮词用按钮「遮住考一考」写成〖〗（默认遮、点一下揭晓）。
   * 缺省 / undefined 保持旧行为（（）自动当洞遮）。
   */
  parenOpen?: 1;
}

/**
 * 随身记章节 —— 总卡库之上的一个分组名
 *
 * 用户 2026-10-30 定的模型：总卡库不变，需要细分时从总库里挑几张卡、起个章节名。
 * 章节只装名字，卡上的 chapterId 才是归属；删章节只摘标记，卡一张不少。
 * 旧卡不强制分章（跳过），「未分章」永远能筛出来。
 */
export interface NoteChapter {
  id: string;
  name: string;
}

/**
 * 随身记 —— 一个科目下的卡片流（2026-10-26 起每科恰好一本）
 *
 * 卡片连续排列，不分份：
 *   科目（如「政治」）
 *     └─ 一本随身记 = 多张单问题卡（问答卡 / 挖空卡混排）
 *
 * 旧数据的多份笔记由 normalizeDB 按 createdAt 升序并成一本，卡一张不丢。
 *
 * 随身记是**独立功能**，不依附节点：
 *  - 可以完全不用思维导图，独立使用
 *  - 节点通过 note 字段「关联」到随身记（可选，只是快捷入口）
 *  - 删节点不连带删随身记
 */
export interface Note {
  id: NoteId;
  /** 旧版曾是笔记标题；现在是随身记，界面上不显示（留字段兼容旧数据） */
  title: string;
  /** 单问题卡列表 */
  cards: Card[];
  /** 章节（可空数组/缺省 = 还没分过章）；顺序就是卡库芯片上的顺序 */
  chapters?: NoteChapter[];
  createdAt: number;
  updatedAt: number;
  tags?: string[];
  /**
   * 每张小导图（背骨架助记图）：key 是 Card.id，值复用导图 MapDoc（节点+父子线）。
   * 跟着问答卡走、不进导图章 subMaps；删卡/去重合并时随卡清理或迁移。
   */
  cardMaps?: Record<string, MapDoc>;
}

// ────────────────────────────── 章节 / 学科 ──────────────────────────────

export interface Chapter {
  id: ChapterId;
  name: string;
  /** 章主图 */
  map: MapDoc;
  /** 章内的子图 */
  subMaps: Record<string, SubMap>;
  /** 子图显示顺序 */
  subMapOrder: FileId[];
}

/**
 * 学科 —— 章之上还有一张跨章关联总图
 *
 * 章主图管「这一章内部怎么长」，总图管「跨章之间怎么连」：
 * 一条时间线当主轴，各章的知识点以引用节点挂在轴上，章与章的关系用关系线连。
 */
export interface Subject {
  id: SubjectId;
  name: string;
  /** 章顺序 */
  order: ChapterId[];
  chapters: Record<string, Chapter>;
  /** 关联总图（惰性建：没画过就缺省，旧存档一个字节都不用改） */
  overview?: MapDoc;
  /** ★ 随身记在学科级 —— 每科恰好一本（多份旧笔记由 normalizeDB 并成一本） */
  notes: Record<string, Note>;
  /** 阅读器页面（一页文本 = 若干文本块），整科共用 */
  readerPages: Record<string, ReaderPage>;
}

/** 当前 app 认得的存档结构版本；比它高的存档不许静默降级（见 normalize.ts 的 isFutureVersion） */
export const SCHEMA_VERSION = 2 as const;

export interface DB {
  schemaVersion: 2;
  subjects: Record<string, Subject>;
  /** 学科显示顺序 */
  subjectOrder: SubjectId[];
}

// ────────────────────────────── 视图态（不进内容库） ──────────────────────────────

/**
 * 视图状态 —— 与内容分离
 *
 * 原版把 isCollapsed 存进内容数据，导出备份会带着折叠状态走。
 * 折叠是「看见的样子」，不是「内容的属性」，所以放这里。
 */
export interface ViewState {
  /** 当前打开：学科 + 章 + 子图 */
  current: {
    subjectId: SubjectId | null;
    chapterId: ChapterId | null;
    subMapId: FileId | null;
    /** 1 = 正在看学科级关联总图（chapterId 仍记着来路，退出时回那一章） */
    overview?: 1;
  };
  /** 折叠状态：nodeId -> 是否收起 */
  collapsed: Record<string, boolean>;
  /** 选中节点 */
  selectedNodeId: NodeId | null;
  /**
   * 笔记页面的层级：造卡台 / 某科的卡库
   * 手机上两级页面来回切；桌面侧栏常开，恒为 book
   */
  notesView: "home" | "book";
  /**
   * 卡库 / 造卡台当前选中的章节 id（卡本的章，不是导图的章）
   *
   * 造卡台必须先选章才能造卡：选中哪章，新卡就落哪章；null = 还没选。
   * 存在视图态里，不进库内容、不进结构签名。
   */
  noteChapter?: string | null;
  /** 编辑 / 复习 */
  mode: "edit" | "review";
  /**
   * 当前显示哪个模块：导图 / 文字笔记
   *
   * ★ 两个模块彼此独立，先各做各的；怎么互相引用以后再谈。
   */
  pane: "map" | "note";
  /** 左侧学科导轨是展开还是收起 */
  railOpen: boolean;
  /**
   * 整理排版按哪种形状排：从左到右（默认）/ 放射 / 从上到下 / 时间线
   *
   * 长句卡多的图放射会画成一条横带，手机上没法读，所以形状让用户挑。
   * timeline 只在关联总图里给挑：轴节点横排成主轴，子树垂在下面。
   */
  layoutMode: "radial" | "right" | "down" | "timeline";
}

export interface Settings {
  theme: "light" | "dark";
  fontSize: "sm" | "md" | "lg";
  /** 卡库阅读卡的答案是否直接露出〖隐藏段〗原文；默认 false（收成「……」，点一下才展开） */
  libShowHidden: boolean;
}

// ────────────────────────────── 默认值 ──────────────────────────────

export function emptyMapDoc(): MapDoc {
  return { nodes: [], links: [] };
}

export function emptyChapter(id: ChapterId, name: string): Chapter {
  return { id, name, map: emptyMapDoc(), subMaps: {}, subMapOrder: [] };
}

export function emptySubject(id: SubjectId, name: string): Subject {
  return { id, name, order: [], chapters: {}, notes: {}, readerPages: {} };
}

export function emptyDB(): DB {
  return { schemaVersion: SCHEMA_VERSION, subjects: {}, subjectOrder: [] };
}

export function defaultViewState(): ViewState {
  return {
    current: { subjectId: null, chapterId: null, subMapId: null },
    collapsed: {},
    selectedNodeId: null,
    notesView: "home",
    noteChapter: null,
    mode: "edit",
    pane: "map",
    railOpen: true,
    layoutMode: "right",
  };
}

export function defaultSettings(): Settings {
  return { theme: "light", fontSize: "md", libShowHidden: false };
}
