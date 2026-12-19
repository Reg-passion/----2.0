/**
 * 学科级关联总图 —— 跨章知识点的串联
 *
 * 章主图回答「这一章内部怎么长」，总图回答「这一科各章之间怎么连」。
 * 以毛概为例：一条时间线当主轴（建党 / 建国 / 改造 / 改革开放 / 新时代），
 * 各章的知识点以**引用节点**挂在对应的时期下面，跨章的关系用关系线连。
 *
 * ★ 为什么是引用而不是复制：
 *   复制一份到总图，源章改了字两边就分叉，越用越对不上。引用只记「指向谁」，
 *   文字每次显示时现读源节点，改一处两边同步。节点自己的 text 存加入时的快照，
 *   只在源节点被删后当兜底 —— 那时 sweepOverviewRefs 摘掉 ref，快照留成普通卡。
 *
 * 总图仍然是一份普通 MapDoc：折叠、关系线、复习遮罩、撤销、导出全都照旧能用。
 */

import type { Chapter, DB, MapDoc, Node, NodeRef, Subject, SubMap } from "../model/db.ts";
import { makeNodeId } from "../model/ids.ts";
import { estimateNodeWidth } from "./layout.ts";
import { buildAdjacency } from "./adjacency.ts";
import { collectAliveNotes } from "../model/traverse.ts";

/** 总图（还没有就建一份空的挂到学科上） */
export function ensureOverview(subject: Subject): MapDoc {
  // 不用 ??=（Chrome 85+）：旧 WebView 上这是整个模块的语法错误（A5）
  if (!subject.overview) subject.overview = { nodes: [], links: [] };
  return subject.overview;
}

/**
 * 引用实际指向的学科
 *
 * ref 不写 subjectId = 本学科（老数据全是这个形状）；写着别的学科 id 时必须是
 * 手上还有全库（db）才查得到 —— 查不到返回 null，绝不拿引用方自己的章表去套。
 */
function ownerOf(subject: Subject, ref: NodeRef, db?: DB): Subject | null {
  if (ref.subjectId && ref.subjectId !== subject.id) {
    // 只认自有键："toString" / "constructor" 这类外部 JSON 键不能命中原型链
    return (db && ownGet(db.subjects, ref.subjectId)) ?? null;
  }
  return subject;
}

/**
 * 记录表只认自有键，挡住 "toString" 等原型链键被当成章节 / 子图
 *
 * 不用 Object.hasOwn（Chrome 93+）：老 Android WebView 上读档直接白屏（A5）。
 */
function ownGet<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

interface ResolvedRef {
  owner: Subject;
  chapter: Chapter;
  sub: SubMap | null;
  node: Node;
}

/** 一趟批量解析共用的节点索引缓存：每个源学科只建一次全量索引 */
export type RefIndexCache = Map<Subject, Map<string, ResolvedRef>>;

/**
 * 找到引用真正指向的源卡和它现在的位置
 *
 * 先按 ref 记的章节 / 子图找；那个位置没这张节点（用户把源节点拖去了别的章 / 子图），
 * 再按全局唯一的节点 id 在源学科里找一遍 —— 引用不该因为源节点搬家就变死引用。
 */
function resolveRef(
  subject: Subject,
  ref: NodeRef,
  db?: DB,
  indexCache?: RefIndexCache,
): ResolvedRef | null {
  const owner = ownerOf(subject, ref, db);
  if (!owner) return null;

  if (indexCache) {
    let index = indexCache.get(owner);
    if (!index) {
      index = new Map();
      for (const c of Object.values(owner.chapters)) {
        for (const n of c.map.nodes) if (!index.has(n.id)) index.set(n.id, { owner, chapter: c, sub: null, node: n });
        for (const s of Object.values(c.subMaps)) {
          for (const n of s.nodes) if (!index.has(n.id)) index.set(n.id, { owner, chapter: c, sub: s, node: n });
        }
      }
      indexCache.set(owner, index);
    }
    const hit = index.get(ref.nodeId);
    if (!hit) return null;
    // 位置优先：ref 记的位置上真有这张卡就用它（同 id 重复时保持旧口径）
    if (hit.chapter.id === ref.chapterId && (hit.sub?.id ?? null) === (ref.subMapId ?? null)) return hit;
    const chapter = ownGet(owner.chapters, ref.chapterId);
    if (chapter) {
      const sub = ref.subMapId ? ownGet(chapter.subMaps, ref.subMapId) ?? null : null;
      const map = ref.subMapId ? sub : chapter.map;
      const node = map?.nodes.find((n) => n.id === ref.nodeId);
      if (node) return { owner, chapter, sub, node };
    }
    return hit;
  }

  const chapter = ownGet(owner.chapters, ref.chapterId);
  if (chapter) {
    const sub = ref.subMapId ? ownGet(chapter.subMaps, ref.subMapId) ?? null : null;
    const map = ref.subMapId ? sub : chapter.map;
    const node = map?.nodes.find((n) => n.id === ref.nodeId);
    if (node) return { owner, chapter, sub, node };
  }
  const index = new Map<string, ResolvedRef>();
  for (const c of Object.values(owner.chapters)) {
    for (const n of c.map.nodes) if (!index.has(n.id)) index.set(n.id, { owner, chapter: c, sub: null, node: n });
    for (const s of Object.values(c.subMaps)) {
      for (const n of s.nodes) if (!index.has(n.id)) index.set(n.id, { owner, chapter: c, sub: s, node: n });
    }
  }
  return index.get(ref.nodeId) ?? null;
}

/** 引用指向的那张源卡；位置失效但源节点还在时按节点 id 兜底找到它 */
export function refSource(subject: Subject, ref: NodeRef, db?: DB, indexCache?: RefIndexCache): Node | null {
  return resolveRef(subject, ref, db, indexCache)?.node ?? null;
}

/**
 * 严格按 ref 记录的位置找源卡（不看别的章节 / 子图）
 *
 * 新增引用时用这个：ref 的章节 / 子图必须真的存在且那张节点就在里面，
 * 别把写错章节的 ref 靠全局 id 兜底放进来。已存在的引用在解析时仍用 resolveRef
 * 的全局兜底，这样源节点搬家后引用不会平白变死。
 */
function refSourceStrict(subject: Subject, ref: NodeRef, db?: DB): Node | null {
  const owner = ownerOf(subject, ref, db);
  const chapter = owner ? ownGet(owner.chapters, ref.chapterId) : undefined;
  if (!chapter) return null;
  if (ref.subMapId) {
    const sub = ownGet(chapter.subMaps, ref.subMapId);
    return sub?.nodes.find((n) => n.id === ref.nodeId) ?? null;
  }
  return chapter.map.nodes.find((n) => n.id === ref.nodeId) ?? null;
}

/**
 * 跳转目标没了的时候，卡上那枚签写什么
 *
 * 和 ref 的「来源已删除」同一个口径：不静默、不猜，让用户自己决定重指还是摘掉。
 * 签的文字由界面拼，常量放在这里是为了挑目标 / 拼签 / 点签报错三处用同一个串。
 */
export const JUMP_DEAD = "（目标已删除）";

/** 引用来源的人话地址（角签与跳转用）；来源不在 = null */
export interface RefSite {
  /** 源卡所在的学科 */
  subjectId: string;
  subjectName: string;
  chapterId: string;
  chapterName: string;
  subMapId: string | null;
  fileName: string;
}

export function refSite(
  subject: Subject,
  ref: NodeRef,
  db?: DB,
): RefSite | null {
  const hit = resolveRef(subject, ref, db);
  if (!hit) return null;
  const { owner, chapter, sub } = hit;
  return {
    subjectId: owner.id,
    subjectName: owner.name,
    chapterId: chapter.id,
    chapterName: chapter.name,
    subMapId: sub?.id ?? null,
    fileName: sub?.name ?? "章主图",
  };
}

/**
 * 两个引用是不是指向同一张源卡
 *
 * ★ selfId = 「本学科 id」，用来把「没写 subjectId」和「写了本学科 id」当成同一件事：
 *   ref 不写 subjectId 的约定是「本学科」（ownerOf 就是这么读的），
 *   但总图节点落库时 addRefNode 会把本学科的 subjectId 剥掉，
 *   规范化（normalize.ts:174）却会原样留着 —— 同一个源卡因此有两种 ref 形状。
 *   不归一的话：导入的档里已有的引用节点认不出来 → 同一张卡被重复插进总图，
 *   挑卡器也把它显示成「不在图里」。
 */
export function sameRef(a: NodeRef, b: NodeRef, selfId?: string): boolean {
  return refKey(a, selfId) === refKey(b, selfId);
}

/**
 * 引用归一后的键（拿来比、拿来建集合）
 *
 * selfId 把「没写 subjectId」当成本学科 —— 理由见 sameRef。
 */
export function refKey(ref: NodeRef, selfId?: string): string {
  return `${ref.subjectId ?? selfId ?? ""}\u0000${ref.chapterId}\u0000${ref.subMapId ?? ""}\u0000${ref.nodeId}`;
}

/** 总图里已经指向这张源卡的那个节点（同一张卡不重复入图） */
export function findRefNode(map: MapDoc, ref: NodeRef, selfId?: string): Node | null {
  return map.nodes.find((n) => n.ref && sameRef(n.ref, ref, selfId)) ?? null;
}

/**
 * 轴上的节点，按 x 从左到右（同 x 再按 y）
 *
 * 主轴的顺序就是画面上的左右顺序：拖动一张时期卡到别处，时间线跟着换序，
 * 不必另存一份顺序表。一个轴节点都没有时退回空数组，画布就不画主轴。
 */
export function axisNodes(map: MapDoc): Node[] {
  return map.nodes
    .filter((n) => n.axis === 1)
    .sort((a, b) => a.x - b.x || a.y - b.y);
}

/** 引用节点的来源签：写什么字、按哪一章配色 */
export interface RefLabel {
  chapterName: string;
  /** 章在学科里的序号（画布取模用）；来源已删 = -1 */
  tone: number;
  /** 源卡在别的学科的时候才写（角签上加学科名，不写就是本学科） */
  subjectName?: string;
}

/** 章里那张卡的反向签：它在总图上挂在哪一段 */
export interface RefBack {
  /** 总图上那张引用卡的 id（点反向签就跳过去） */
  overviewNodeId: string;
  /** 它在轴上那一段的文字；顺着连线找不到轴时为空串 */
  where: string;
  /** 挂它的总图在别的学科的时候才写（点反向签要先切学科） */
  subjectId?: string;
  subjectName?: string;
}

/**
 * 一章里的节点 id 集合（含子图）
 *
 * 章里那张卡要能在总图上挂上反向签，前提是「总图上的那张引用卡指向的节点
 * 就在这一章里」。这张表就是用来提前问这句话的：id 不在里面就别去解析，
 * 省掉为别的学科建一遍全量节点索引那笔开销。
 */
function chapterNodeIds(subject: Subject, chapterId: string): Set<string> {
  const ids = new Set<string>();
  const chapter = ownGet(subject.chapters, chapterId);
  if (!chapter) return ids;
  for (const n of chapter.map.nodes) ids.add(n.id);
  for (const s of Object.values(chapter.subMaps)) for (const n of s.nodes) ids.add(n.id);
  return ids;
}

/**
 * 章里 → 总图的反向索引
 *
 * 总图上的引用卡记着「指向哪张源卡」，反过来在章里看，要知道这张卡在总图上
 * 挂在哪一段得把整份总图扫一遍。不落盘：总图一改，下一次现算就是新的。
 * 只认同一章；子图里的卡也一并给出（id 全局唯一，落在哪张图上都认得出）。
 * 别的学科的总图也可能引用了这一章的卡：传了全库（db）就把那些学科的总图也扫一遍，
 * 反向签上带学科名，点它先切过去。
 */
export function refBackLabels(
  subject: Subject,
  chapterId: string,
  db?: DB,
  indexCache: RefIndexCache = new Map(),
): Map<string, RefBack> {
  const out = new Map<string, RefBack>();
  // 只有「指到本章」的引用才算数：本章节点的 id 先收成一张表，
  // 别的总图上 id 不在这张表里的引用直接跳过 —— 少解析一次就少建一次全量索引。
  const targetIds = chapterNodeIds(subject, chapterId);
  const owners: Subject[] = [subject];
  if (db) {
    for (const sid of db.subjectOrder) {
      const s = db.subjects[sid];
      if (s && s.id !== subject.id) owners.push(s);
    }
  }

  // 本学科的先扫：同一张源卡被两份总图同时引用时，章里看到的是自己这份
  for (const owner of owners) {
    const overview = owner.overview;
    if (!overview) continue;

    // 往上找最近的轴卡：引用卡一般直接挂在轴下面，但用户也可能挂到别处；
    // 多父结构时不能只走第一条父链，要把所有父链都走完。
    // 邻接表按需只建一次，再从所有轴卡同时向下 BFS 一次算完整张图，
    // 不必每张引用卡各走一趟。
    let adjCache: ReturnType<typeof buildAdjacency> | null = null;
    let whereByNode: Map<string, string> | null = null;
    const whereOf = (id: string): string => {
      if (!whereByNode) {
        whereByNode = new Map();
        if (!adjCache) adjCache = buildAdjacency(overview);
        const adj = adjCache;
        const queue: string[] = [];
        for (const n of overview.nodes) {
          if (n.axis === 1) {
            whereByNode.set(n.id, n.text);
            queue.push(n.id);
          }
        }
        for (let head = 0; head < queue.length; head++) {
          const cur = queue[head]!;
          const text = whereByNode.get(cur)!;
          for (const kid of adj.children.get(cur) ?? []) {
            if (whereByNode.has(kid)) continue;
            whereByNode.set(kid, text);
            queue.push(kid);
          }
        }
      }
      return whereByNode.get(id) ?? "";
    };

    for (const n of overview.nodes) {
      if (!n.ref) continue;
      // 指向的节点不在本章 → 不可能是本章那张卡的后续（resolveRef 的命中节点
      // 必然在章里或子图里），早一步掐掉
      if (!targetIds.has(n.ref.nodeId)) continue;
      const hit = resolveRef(owner, n.ref, db, indexCache);
      if (!hit || hit.owner.id !== subject.id || hit.chapter.id !== chapterId) continue;
      if (out.has(n.ref.nodeId)) continue;
      const back: RefBack = { overviewNodeId: n.id, where: whereOf(n.id) };
      if (owner.id !== subject.id) {
        back.subjectId = owner.id;
        back.subjectName = owner.name;
      }
      out.set(n.ref.nodeId, back);
    }
  }
  return out;
}

export interface ResolvedOverview {
  /** 喂给画布的图：引用节点的文字已换成源节点的当前文字 */
  map: MapDoc;
  /** 节点 id → 来源签（画布上的角签与配色） */
  labels: Map<string, RefLabel>;
}

/**
 * 解析总图上的引用，产出「显示用的图」
 *
 * 引用卡的内容（文字 / 答案 / 加粗 / 挂的笔记卡）一律现读源卡 —— 总图只管它
 * 摆在哪、挂在哪一段。坐标 / 连线 / 折叠全用总图自己的。
 * 非引用节点原样透传（同一个对象），引用节点内容没变也返回同一个对象，
 * 画布的形状比对因此仍然有效（D3：原来还顺手算过一份「指纹」，全仓没人读）。
 */
export function resolveOverview(
  subject: Subject,
  map: MapDoc,
  db?: DB,
  indexCache: RefIndexCache = new Map(),
): ResolvedOverview {
  const labels = new Map<string, RefLabel>();
  let changed = false;

  const nodes = map.nodes.map((n) => {
    if (!n.ref) return n;
    const hit = resolveRef(subject, n.ref, db, indexCache);
    const source = hit?.node ?? null;
    const owner = hit?.owner ?? null;
    const siteSubjectId = hit?.owner.id ?? "";
    const siteChapterId = hit?.chapter.id ?? "";
    const siteChapterName = hit?.chapter.name ?? "";
    const label: RefLabel = {
      chapterName: hit ? siteChapterName : "来源已删除",
      tone: hit && owner ? chapterIndexOf(owner, siteChapterId) : -1,
    };
    if (hit && siteSubjectId !== subject.id) label.subjectName = hit.owner.name;
    labels.set(n.id, label);

    // 源卡没了就用快照：这张卡此刻已经是总图上的普通卡（sweep 会摘掉 ref）
    const text = source?.text ?? n.text;
    const side = source ? source.side : n.side;
    const bold = source ? source.bold : n.bold;
    const cards = source ? source.cards : n.cards;
    if (text === n.text && side === n.side && bold === n.bold && sameIds(cards, n.cards)) return n;

    changed = true;
    const out: Node = { ...n, text };
    if (side) out.side = side;
    else delete out.side;
    if (bold) out.bold = 1;
    else delete out.bold;
    if (cards?.length) out.cards = [...cards];
    else delete out.cards;
    return out;
  });

  return {
    map: changed ? { nodes, links: map.links } : map,
    labels,
  };
}

/** 挂卡列表按顺序比 */
function sameIds(a: string[] | undefined, b: string[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * 把源卡的内容抄成引用卡的本地快照
 *
 * 快照只在源卡被删后当兜底，所以每次内容写入都要跟着刷 —— 否则用户在源章
 * 改完字，哪天删掉源卡，总图上留下的会是加入那天的旧字。
 */
function copySnapshot(node: Node, source: Node): void {
  node.text = source.text;
  if (source.side) node.side = source.side;
  else delete node.side;
  if (source.bold) node.bold = 1;
  else delete node.bold;
  if (source.cards?.length) node.cards = [...source.cards];
  else delete node.cards;
}

/**
 * 把一张源卡加入总图，挂在 parentId 下面
 *
 * 已经在图里就返回既有那张（不重复入图）；源卡不存在返回 null。
 * 文字快照同步更新成源卡当前的文字。
 */
export function addRefNode(
  subject: Subject,
  ref: NodeRef,
  parentId: string | null,
  at: { x: number; y: number },
  db?: DB,
): { node: Node; created: boolean } | null {
  const source = refSourceStrict(subject, ref, db);
  if (!source) return null;
  const map = ensureOverview(subject);

  const existing = findRefNode(map, ref, subject.id);
  if (existing) {
    copySnapshot(existing, source);
    return { node: existing, created: false };
  }

  const stored: NodeRef = { chapterId: ref.chapterId, nodeId: ref.nodeId };
  if (ref.subMapId) stored.subMapId = ref.subMapId;
  // 本学科不写 subjectId：老数据、老断言里的 ref 形状保持不变
  if (ref.subjectId && ref.subjectId !== subject.id) stored.subjectId = ref.subjectId;

  const node: Node = {
    id: makeNodeId(),
    text: source.text,
    x: Math.round(at.x),
    y: Math.round(at.y),
    ref: stored,
  };
  // 源卡挂着的答案 / 卡 / 加粗一并带过来：总图上抽背时这些正是要看的东西
  copySnapshot(node, source);
  map.nodes.push(node);
  if (parentId && map.nodes.some((n) => n.id === parentId)) {
    map.links.push({ from: parentId, to: node.id });
  }
  return { node, created: true };
}

/**
 * 把总图上所有引用的本地快照刷成源卡的当前内容
 *
 * 显示层每次都现读源卡，快照平时用不上；但源卡一旦被删，留下的就是快照。
 * 所以内容写入的收口处（mutateDB）跟一趟，保证兜底永远是最后一稿。
 * 只动内容，不动坐标 / 连线 / 折叠。返回刷了几张。
 */
export function syncOverviewSnapshots(subject: Subject, db?: DB, indexCache?: RefIndexCache): number {
  const map = subject.overview;
  if (!map) return 0;
  let touched = 0;
  for (const n of map.nodes) {
    if (!n.ref) continue;
    const source = refSource(subject, n.ref, db, indexCache);
    if (!source) continue;
    if (
      n.text === source.text &&
      n.side === source.side &&
      n.bold === source.bold &&
      sameIds(n.cards, source.cards)
    ) {
      continue;
    }
    copySnapshot(n, source);
    touched++;
  }
  return touched;
}

/**
 * 摘掉指向已删源节点的引用
 *
 * 源章 / 源子图 / 源节点任一没了，ref 就是死引用：摘掉它，文字快照留成一张普通卡。
 * 与 sweepChapter 同一套口径 —— 清引用不清内容。返回摘了几处。
 */
export function sweepOverviewRefs(subject: Subject, db?: DB, indexCache?: RefIndexCache): number {
  const map = subject.overview;
  if (!map) return 0;
  let dropped = 0;
  for (const n of map.nodes) {
    if (!n.ref) continue;
    if (refSource(subject, n.ref, db, indexCache)) continue;
    // 跨学科引用而这次拿不到全库（db 没传）：无从判断源学科还在不在，宁可留着也不静悄悄地摘
    if (!db && n.ref.subjectId && n.ref.subjectId !== subject.id) continue;
    delete n.ref;
    dropped++;
  }
  // 总图节点也可能挂着随身记 / 卡片（引用快照会抄 cards）：和 sweepChapter 同一口径清死引用
  const books = db
    ? Object.values(db.subjects).flatMap((s) => Object.values(s.notes))
    : Object.values(subject.notes);
  const { noteIds: aliveNotes, cardIds: aliveCards } = collectAliveNotes(books);
  for (const n of map.nodes) {
    if (n.note != null && !aliveNotes.has(n.note)) delete n.note;
    if (n.cards) {
      const kept = n.cards.filter((id) => aliveCards.has(id));
      if (kept.length === 0) delete n.cards;
      else n.cards = kept;
    }
  }
  return dropped;
}

/** 章在学科里的序号（总图按章配色用）；不在 = -1 */
export function chapterIndexOf(subject: Subject, chapterId: string): number {
  return subject.order.indexOf(chapterId);
}

/**
 * 按章节铺一条时间线：一章一个轴节点，章的中心卡挂在它下面
 *
 * 这是总图的空态动作 —— 先有一根能看的轴，用户再把时期名改成
 * 「1949 新中国成立」这类真正的阶段，然后往各段下面挑知识点。
 * 已经有轴节点时不重复铺；返回新建的轴节点数。
 */
export function seedChapterAxis(subject: Subject): number {
  const map = ensureOverview(subject);
  if (map.nodes.some((n) => n.axis === 1)) return 0;

  let cursor = 60;
  let made = 0;
  for (const cid of subject.order) {
    const chapter = subject.chapters[cid];
    if (!chapter) continue;
    const axis: Node = {
      id: makeNodeId(),
      text: chapter.name,
      x: Math.round(cursor),
      y: 60,
      axis: 1,
      bold: 1,
    };
    map.nodes.push(axis);
    made++;
    cursor += Math.max(estimateNodeWidth(axis), 160) + 120;

    // 章的中心卡（题干）当这一段的第一个知识点：铺完就有真内容，不是空壳
    // ★ 不重复入图（C12）：这些卡可能已经被「从章节挑知识点」加进总图了。
    //   走 findRefNode 找既有引用卡，挂到轴下面，不再新造第二张
    const center = chapter.map.nodes.find((n) => n.raw === 1) ?? chapter.map.nodes[0];
    if (!center) continue;
    const ref = { chapterId: cid, nodeId: center.id };
    const existing = findRefNode(map, ref, subject.id);
    if (existing) {
      if (!map.links.some((l) => l.from === axis.id && l.to === existing.id)) {
        map.links.push({ from: axis.id, to: existing.id });
      }
      continue;
    }
    const child: Node = {
      id: makeNodeId(),
      text: center.text,
      x: Math.round(axis.x),
      y: 160,
      ref,
    };
    copySnapshot(child, center);
    map.nodes.push(child);
    map.links.push({ from: axis.id, to: child.id });
  }
  return made;
}
