/**
 * 后代收集
 *
 * 原版同名函数在 data.js / 脑图台.html 各有一份（连同 hiddenByCollapse 里的内联版本共三处）。
 * 2.0 只此一份。
 */

import type { MapDoc } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";

/**
 * 收集某个节点的全部后代 id（不含自己）
 *
 * 用 seen 防环：自由连线可能连成圈，不防就会死循环。
 */
export function findAllDescendants(map: MapDoc, rootId: string): string[] {
  const adj = buildAdjacency(map);
  if (!adj.byId.has(rootId)) return [];

  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const stack = [rootId];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const kid of adj.children.get(cur) ?? []) {
      if (seen.has(kid)) continue;
      seen.add(kid);
      out.push(kid);
      stack.push(kid);
    }
  }

  return out;
}

/** 后代集合（Set 版，便于查表） */
export function descendantSet(map: MapDoc, rootId: string): Set<string> {
  return new Set(findAllDescendants(map, rootId));
}
