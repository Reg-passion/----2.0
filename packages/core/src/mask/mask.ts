/**
 * 导图遮字
 *
 * 复习模式下把导图上的节点文字遮住，逼用户回忆结构。
 * 这是「导图是记忆线索」这个定位的核心交互。
 *
 * ★ 与原版的差异：
 *   原版的遮字（遮字抽背）很复杂：有 quizOn / masked / maskByFile / maskKey 一堆状态，
 *   还要按图（subj|cur|curFile）分别记录进度。
 *   2.0 的用户明确说「不要进度记录」，所以这里只保留最核心的：
 *     - 哪些节点被揭示
 *     - 一键全遮 / 全显
 *   不持久化（每次进复习模式都是全新的开始）。
 */

import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "../graph/adjacency.ts";
import { findAllDescendants } from "../graph/descendants.ts";
import { findRootId, levelsOf } from "../graph/levels.ts";

/** 复习遮罩方式：maskAll = 全遮抽背；outline1 = 露出一级目录骨架，遮住下面的要点 */
export type MaskMode = "maskAll" | "outline1";

/** 遮字状态 */
export interface MaskState {
  /** 用户手动点开的节点 id（一级目录提示词不靠这里，靠 mode 规则常亮） */
  revealed: Set<string>;
  /** 是否全部遮住（总开关） */
  active: boolean;
  /** 复习遮罩方式 */
  mode: MaskMode;
}

export function createMaskState(): MaskState {
  return { revealed: new Set(), active: false, mode: "maskAll" };
}

/** 切换复习遮罩方式：切换时清空已翻开记录，避免跨模式残留半截揭示 */
export function setMaskMode(state: MaskState, mode: MaskMode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  state.revealed.clear();
}

/** 打开遮字：清空揭示记录 */
export function activateMask(state: MaskState): void {
  state.active = true;
  state.revealed.clear();
}

/** 关闭遮字：全部显示 */
export function deactivateMask(state: MaskState): void {
  state.active = false;
  state.revealed.clear();
}

/** 揭示单个节点 */
export function revealNode(state: MaskState, nodeId: string): void {
  state.revealed.add(nodeId);
}

/** 隐藏单个节点（重新遮住） */
// 只给测试用：生产入口走 toggleNode / setNodeVisibility
export function hideNode(state: MaskState, nodeId: string): void {
  state.revealed.delete(nodeId);
}

/** 切换单个节点 */
// 只给测试用：生产入口走 setNodeVisibility
export function toggleNode(state: MaskState, nodeId: string): void {
  if (state.revealed.has(nodeId)) state.revealed.delete(nodeId);
  else state.revealed.add(nodeId);
}

/**
 * 揭示某个节点的整支（含自己）
 *
 * 用于「长按揭示整支」——用户想不起某一支的时候，一次看全。
 */
export function revealBranch(state: MaskState, map: MapDoc, nodeId: string): void {
  state.revealed.add(nodeId);
  for (const id of findAllDescendants(map, nodeId)) {
    state.revealed.add(id);
  }
}

/** 全部揭示 */
export function revealAll(state: MaskState, map: MapDoc): void {
  for (const n of map.nodes) state.revealed.add(n.id);
}

/** 全部遮住 */
export function hideAll(state: MaskState): void {
  state.revealed.clear();
}

/**
 * 判断某个节点现在是否可见（未被遮）
 *
 * 规则：
 *   - 遮字没开启 → 永远可见
 *   - 中心卡（raw）→ 永远可见（原版规则：中心主题永远露着，它是「题干」）
 *   - 时间轴上的时期卡（axis）→ 永远可见：它是题干的时间坐标，不是要背的内容
 *   - 其它 → 看 revealed 集合
 */
function alwaysVisible(node: Node, centerId: string | null): boolean {
  return node.raw === 1 || node.axis === 1 || (centerId !== null && node.id === centerId);
}

export function isNodeVisible(
  state: MaskState,
  node: Node,
  centerId: string | null = null,
): boolean {
  if (!state.active) return true;
  if (alwaysVisible(node, centerId)) return true;
  return state.revealed.has(node.id);
}

/**
 * 计算每个节点的显示状态
 *
 * 返回 Map<nodeId, 'visible' | 'masked'>，供渲染层使用。
 */
export function computeMaskMap(state: MaskState, map: MapDoc, centerId: string | null): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const prompts = state.mode === "outline1" ? outlinePromptsOf(map) : null;
  for (const n of map.nodes) {
    const vis =
      isNodeVisible(state, n, centerId) || (prompts !== null && prompts.has(n.id));
    out.set(n.id, vis);
  }
  return out;
}

/**
 * 骨架目录提示词的节点集合：从中心根出发 BFS 层号恰好为 1 的父子节点。
 * 排除：中心卡、时期卡（它们本来就一直露着），以及走不到的孤立卡/环卡/关系线挂的卡
 * （levelsOf 给不可达节点 999 层，只放真正的第 1 层，绝不把散落内容误当目录提示词放出来）。
 */
export function outlinePromptIdSet(map: MapDoc): Set<string> {
  return new Set(outlinePromptsOf(map));
}

function outlineInfo(map: MapDoc): { prompts: Set<string>; levels: Map<string, number> } {
  const hit = outlineCache.get(map);
  if (hit && hit.nodes === map.nodes.length && hit.links === map.links.length) return hit;
  const levels = levelsOf(map, buildAdjacency(map));
  const prompts = new Set<string>();
  for (const n of map.nodes) {
    if (n.raw === 1 || n.axis === 1) continue;
    if (levels.get(n.id) === 1) prompts.add(n.id);
  }
  const entry = { prompts, levels, nodes: map.nodes.length, links: map.links.length };
  outlineCache.set(map, entry);
  return entry;
}

function outlinePromptsOf(map: MapDoc): Set<string> {
  return outlineInfo(map).prompts;
}

const outlineCache = new WeakMap<
  MapDoc,
  { prompts: Set<string>; levels: Map<string, number>; nodes: number; links: number }
>();

/**
 * 点一级目录提示卡：展开 / 收起它的「直接子节点（下一层要点）」，返回切换后的状态。
 *   - 只开关直接子节点，不把三、四级扩展句一口气全摊开 —— 正适合练「看目录说出下面几个要点」；
 *   - 更深细节想看哪条再单点那张遮卡，或长按揭示整支；
 *   - 若直接子节点已全部展开 → 再点收起（从 revealed 摘掉，不碰其它支）；
 *   - 部分展开 → 视为没看全，补全展开。
 */
export function toggleDirectChildrenReveal(
  state: MaskState,
  map: MapDoc,
  promptId: string,
): "revealed" | "hidden" | "none" {
  const adj = buildAdjacency(map);
  const rawKids = adj.children.get(promptId) ?? [];
  const kids = rawKids.filter((id) => {
    const n = adj.byId.get(id);
    return Boolean(n && n.raw !== 1 && n.axis !== 1);
  });
  if (kids.length === 0) return "none";
  const allOpen = kids.every((id) => state.revealed.has(id));
  for (const id of kids) {
    if (allOpen) state.revealed.delete(id);
    else state.revealed.add(id);
  }
  return allOpen ? "hidden" : "revealed";
}

/**
 * 统计遮字进度（多少个已揭示 / 总数）
 *
 * 用于界面上显示「已揭示 3 / 7」。
 * centerId 由调用方给：渲染那一趟已经算过一次，别再为了一张邻接表走第二遍。
 */
export function maskProgress(
  state: MaskState,
  map: MapDoc,
  centerId: string | null = findCenterId(map),
): { revealed: number; total: number } {
  let total = 0;
  let revealed = 0;
  // 露一级目录时，一级提示词是题干骨架不是答案，跟中心卡一样不计入分母
  const prompts = state.mode === "outline1" ? outlinePromptsOf(map) : null;

  for (const n of map.nodes) {
    if (alwaysVisible(n, centerId)) continue;
    if (prompts && prompts.has(n.id)) continue;
    total++;
    if (state.revealed.has(n.id)) revealed++;
  }

  return { revealed, total };
}

/**
 * 找中心卡 id
 *
 * 与画布、整理排版共用同一套判定（findRootId）：raw 标记优先，
 * 多棵独立树没有中心卡时取子孙最多的那棵树。
 * 复习时露出的「题干」必须和画布认定的中心卡是同一张。
 */
export function findCenterId(map: MapDoc): string | null {
  const hit = centerIdCache.get(map);
  if (hit && hit.nodes === map.nodes.length && hit.links === map.links.length) return hit.id;
  const id = findRootId(map, buildAdjacency(map));
  centerIdCache.set(map, { nodes: map.nodes.length, links: map.links.length, id });
  return id;
}

/**
 * 中心卡 id 缓存
 *
 * findCenterId 每次都要建一遍邻接表（扫全图）。写库是写时复制（整库克隆），
 * map 换了引用缓存自然作废；同一张 map 就地增删节点/连线时（数组还是同一个），
 * 盯住两个数组的长度，任何一处动了就重建 —— 少一遍全图扫描，判定跟从前一致。
 */
const centerIdCache = new WeakMap<MapDoc, { nodes: number; links: number; id: string | null }>();
