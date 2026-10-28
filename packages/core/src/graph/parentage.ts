/**
 * 父子连线的手上操作 —— 收编一张卡、把线换成另一种
 *
 * 关系线和父子线共用 Link，靠 kind 区分（见 relation.ts）：
 *   - kind 缺省 = 父子线，决定层级 / 折叠 / 排版
 *   - kind = "relation" = 关系线，只表示「A 和 B 有关系」
 *
 * ★ 一张卡在树上只能有一个父：收编时旧的父子连线必须摘掉，留着会让折叠
 *   和层级同时认两个说法（buildAdjacency 只取第一条，第二条形同幽灵）。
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

/** childId 现在挂在谁下面（只认父子线；关系线不算父） */
function currentParent(map: MapDoc, childId: string): string | null {
  for (const l of map.links) {
    if (l.to === childId && l.kind !== "relation") return l.from;
  }
  return null;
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
  if (currentParent(map, childId) === parentId) return "这两张卡已经是父子关系了";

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
