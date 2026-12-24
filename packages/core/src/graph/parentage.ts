/**
 * 父子连线的手上操作 —— 收编一张卡、把线换成另一种
 *
 * 关系线和父子线共用 Link，靠 kind 区分（见 relation.ts）：
 *   - kind 缺省 = 父子线，决定层级 / 折叠 / 排版
 *   - kind = "relation" = 关系线，只表示「A 和 B 有关系」
 *
 * ★ 用户手上的父子操作按「单父树」算：收编时旧的父子连线全部摘掉，
 *   折叠和层级只认这唯一一条。导入 / 手改的数据可能带多条父边，buildAdjacency
 *   会如实保留，但这里的判断按「任意一条既存父边」算，act 完统一收敛为单父。
 * ★ 同向已有关系线时就地转正，不新增一条完全重合的线。
 * ★ 判断和落库分开：UI 先问 canAttachAsChild 拿理由提示用户，通过了再调
 *   attachAsChild —— 否则失败的那一次会在撤销栈里留下一条空改动。
 */

import type { Link, MapDoc } from "../model/db.ts";
import { descendantSet } from "./descendants.ts";

/** 缺省画法和 kind 一致时不写 dashed：父子线实线、关系线虚线 */
function normalizeDashed(link: Link): void {
  if (link.dashed === undefined) return;
  if (link.dashed === (link.kind === "relation")) delete link.dashed;
}

/** childId 是不是已经挂在 parentId 下面（只看父子线；关系线不算父） */
function hasParent(map: MapDoc, parentId: string, childId: string): boolean {
  return map.links.some((l) => l.to === childId && l.from === parentId && l.kind !== "relation");
}

/**
 * 能不能把 childId 收编成 parentId 的子卡
 *
 * 可以返回 null；不行返回一句能直接给用户看的话。
 */
export function canAttachAsChild(
  map: MapDoc,
  parentId: string,
  childId: string,
): string | null {
  if (parentId === childId) return "不能把卡片挂到自己下面";

  const parent = map.nodes.find((n) => n.id === parentId);
  const child = map.nodes.find((n) => n.id === childId);
  if (!parent || !child) return "这张卡已经不在了";

  // 中心卡是整张图的根：让它当子卡会让层级没有起点
  if (child.raw) return "中心卡不能挂到别的卡下面";

  if (descendantSet(map, childId).has(parentId)) {
    return "这两张卡本来就上下相连，挂过去会绕成环";
  }
  if (hasParent(map, parentId, childId)) return "这两张卡已经是父子关系了";

  return null;
}

/**
 * 把 childId 收编成 parentId 的子卡（原地改 map.links）
 *
 * 调用前先过 canAttachAsChild。坐标一律不动：拖到哪儿、卡片就留在哪儿。
 */
export function attachAsChild(map: MapDoc, parentId: string, childId: string): void {
  for (let i = map.links.length - 1; i >= 0; i--) {
    const l = map.links[i]!;
    if (l.to === childId && l.kind !== "relation") map.links.splice(i, 1);
  }

  // 剩下的同向线只可能是关系线 —— 就地转正
  const existing = map.links.find((l) => l.from === parentId && l.to === childId);
  if (existing) {
    delete existing.kind;
    normalizeDashed(existing);
    return;
  }

  map.links.push({ from: parentId, to: childId });
}

/** 批量收编的结果：谁挂上了、谁本来就是子卡（没动）、谁挂不上及理由 */
export interface AttachChildrenResult {
  /** 这次新挂上的子卡 id（按传入顺序） */
  attached: string[];
  /** 已经是 parentId 的子卡，原样跳过 */
  skipped: string[];
  /** 挂不上的（成环 / 中心卡 / 卡不在了）及给用户看的理由 */
  rejected: { id: string; reason: string }[];
}

/**
 * 把多张卡一起收编成 parentId 的子卡（原地改 map.links）
 *
 * Ctrl 批量挂子卡用：一次写完、一次撤销。按传入顺序逐张判断，
 * 前一张挂上会改树（比如把某张卡从原来的父卡下面挪走），后一张的
 * 成环判断按改到这一步的树算；已经是子卡的静默跳过，挂不上的记下理由
 * 接着处理后面的，不因为其中一张失败就整批作废。
 */
export function attachAsChildren(
  map: MapDoc,
  parentId: string,
  childIds: string[],
): AttachChildrenResult {
  const result: AttachChildrenResult = { attached: [], skipped: [], rejected: [] };
  for (const childId of childIds) {
    // 先看是不是已经是子卡：canAttachAsChild 对这种情况也返回理由，
    // 但「本来就挂着」不是错误，不该弹提示
    if (parentId !== childId && hasParent(map, parentId, childId)) {
      result.skipped.push(childId);
      continue;
    }
    const reason = canAttachAsChild(map, parentId, childId);
    if (reason !== null) {
      result.rejected.push({ id: childId, reason });
      continue;
    }
    attachAsChild(map, parentId, childId);
    result.attached.push(childId);
  }
  return result;
}

/**
 * 把一条父子连线降级成关系线（原地改）
 *
 * 子卡连同它下面整支就此脱离主树：折叠、层级、整理排版都不再管它们，
 * 位置归用户自己摆。找不到这条线返回 false。
 */
export function detachToRelation(
  map: MapDoc,
  parentId: string,
  childId: string,
): boolean {
  const link = map.links.find(
    (l) => l.from === parentId && l.to === childId && l.kind !== "relation",
  );
  if (!link) return false;

  link.kind = "relation";
  normalizeDashed(link);
  return true;
}
