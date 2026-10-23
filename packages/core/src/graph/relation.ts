/**
 * 关系连线 —— 跨分支的语义串联
 *
 * 和父子连线共用 Link 结构，靠 kind 区分：
 *   - kind 缺省：父子线，决定层级、折叠、排版
 *   - kind = "relation"：关系线，只表示「A 和 B 有关系」，不改变树结构
 *
 * ★ 为什么必须区分：
 *   如果关系线也进 buildAdjacency，「A 关系到 B」会让 B 多一个父节点。
 *   折叠 A 时 B 会被一起藏掉，整理排版也会把 B 挪到 A 下面——
 *   用户只是想串一条线，树结构却被改坏了。
 */

import type { Link, MapDoc } from "../model/db.ts";

/** 这条关系线能不能加（不重复、不自连、两端都存在） */
export function canAddRelationLink(map: MapDoc, from: string, to: string): boolean {
  if (from === to) return false;
  if (!map.nodes.some((n) => n.id === from)) return false;
  if (!map.nodes.some((n) => n.id === to)) return false;
  // 同一方向只留一条：父子线和关系线也不叠加，避免两条线完全重合
  return !map.links.some((l) => l.from === from && l.to === to);
}

/** 加一条关系线；加不了返回 null。原地修改 map.links。 */
export function addRelationLink(map: MapDoc, from: string, to: string): Link | null {
  if (!canAddRelationLink(map, from, to)) return null;
  const link: Link = { from, to, kind: "relation" };
  map.links.push(link);
  return link;
}
