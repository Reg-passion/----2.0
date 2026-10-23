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
export type LinkId = string;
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

  /** 补充文字框：卡片正下方竖线 + 居中小框 */
  side?: string;

  /** 不限宽：表格 / 对齐图不折行（旧版 wide 卡迁移而来） */
  wide?: 1;

  /** 关联笔记（可解除；多节点可指向同一份，见 Note 库） */
  note?: NoteId;

  /** 关联子图文件 id（原「专属导图」） */
  child?: FileId;

  /** 内容性质，可选。影响笔记区默认渲染样式 */
  kind?: NodeKind;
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
 *   │  本身发展的内在要求。   │      可以随便写，可带（）挖空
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
  /** 重点卡 */
  star?: 1;
}

/**
 * 笔记（总笔记）—— 一个章节下的知识点卡片集合
 *
 * 两级结构：
 *   总笔记（如「第三章 社会主义改造理论」）
 *     └─ 多张单问题卡（每张一道简答题 / 一个知识点）
 *
 * 笔记是**独立功能**，不依附节点：
 *  - 可以完全不用思维导图，独立使用
 *  - 节点通过 note 字段「关联」到笔记（可选，只是快捷入口）
 *  - 删节点不连带删笔记
 */
export interface Note {
  id: NoteId;
  /** 总笔记标题（通常 = 章名） */
  title: string;
  /** 单问题卡列表 */
  cards: Card[];
  createdAt: number;
  updatedAt: number;
  tags?: string[];
}

/** @deprecated 旧结构，保留类型用于迁移 */
export interface LegacyBlock {
  id: BlockId;
  text: string;
  kind?: NodeKind;
  star?: 1;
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

export interface Subject {
  id: SubjectId;
  name: string;
  /** 章顺序 */
  order: ChapterId[];
  chapters: Record<string, Chapter>;
  /** ★ 笔记库在学科级 —— 整科共用，不受章节限制 */
  notes: Record<string, Note>;
  /** 阅读器页面（一页文本 = 若干文本块），整科共用 */
  readerPages: Record<string, ReaderPage>;
}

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
  };
  /** 折叠状态：nodeId -> 是否收起 */
  collapsed: Record<string, boolean>;
  /** 显示层级：0 = 全部, 2 = 只看第1层, 3 = 看到第2层... */
  depthLevel: number;
  /** 选中节点 */
  selectedNodeId: NodeId | null;
  /** 笔记模块当前打开的笔记 */
  noteId: NoteId | null;
  /** 电脑端分割线位置（0-1，图的占比） */
  splitRatio: number;
  /** 缩放 */
  zoom: number;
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
}

export interface Settings {
  theme: "light" | "dark";
  fontSize: "sm" | "md" | "lg";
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
  return { schemaVersion: 2, subjects: {}, subjectOrder: [] };
}

export function defaultViewState(): ViewState {
  return {
    current: { subjectId: null, chapterId: null, subMapId: null },
    collapsed: {},
    depthLevel: 0,
    selectedNodeId: null,
    noteId: null,
    splitRatio: 0.6,
    zoom: 1,
    mode: "edit",
    pane: "map",
    railOpen: true,
  };
}

export function defaultSettings(): Settings {
  return { theme: "light", fontSize: "md" };
}

