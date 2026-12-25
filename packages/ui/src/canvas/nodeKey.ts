import { type Node } from "../../../core/src/model/db.ts";
import { isFoldedIn } from "../../../core/src/graph/collapse.ts";

/** 计算节点 DOM 指纹所需的只读状态（抽出便于脱离组件做单测） */
export interface NodeKeyContext {
  collapsed: Record<string, boolean>;
  revealCounts: ReadonlyMap<string, number>;
  selectedId: string | null;
  mask: ReadonlyMap<string, boolean> | null;
  detailOpenCount: (n: Node) => number;
}

/** 一张卡的 DOM 指纹：只有它变了才重建这张卡的 DOM（函数体原样从 CanvasView 搬出） */
export function computeNodeKey(n: Node, level: number, kids: number, branch: number | undefined, ctx: NodeKeyContext): string {
    const collapsed = isFoldedIn(n, ctx.collapsed);
    const ref = n.ref;
    const goto = n.goto;
    // ★ 文字不进指纹：指纹一变就整张卡推倒重建（DOM 摘了重挂、尺寸重量、
    //   ResizeObserver 重新挂上），提交一次编辑代价太大。
    //   改字走「就地改文本」那条路：见 #renderNodes 里的 textChanged 分支。
    return [
      (n.sides ?? []).join("\u0001"),
      n.raw ?? 0,
      n.wide ?? 0,
      n.bold ?? 0,
      n.foldable ?? 0,
      n.isCollapsed ? 1 : 0,
      n.note ?? "",
      n.child ?? "",
      n.kind ?? "",
      n.axis ?? 0,
      (n.cards ?? []).join(","),
      (n.tags ?? []).join(","),
      ref ? `${ref.subjectId ?? ""}:${ref.chapterId}:${ref.nodeId}:${ref.subMapId ?? ""}` : "",
      goto ? `${goto.subjectId ?? ""}:${goto.chapterId}:${goto.nodeId}:${goto.subMapId ?? ""}` : "",
      level,
      kids,
      branch ?? "",
      collapsed ? 1 : 0,
      collapsed ? ctx.revealCounts.get(n.id) ?? 0 : 0,
      ctx.selectedId === n.id ? 1 : 0,
      (ctx.mask?.get(n.id) ?? true) ? 1 : 0,
      ctx.detailOpenCount(n),
    ].join("\u0000");
}
