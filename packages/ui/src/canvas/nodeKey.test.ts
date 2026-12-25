import type { Node } from "../../../core/src/model/db.ts";
import { computeNodeKey } from "./nodeKey.ts";
import { detailKeyOf } from "./nodeDom.ts";

const baseNode = (extra: Partial<Node> = {}): Node => ({
  id: "n1",
  text: "标题",
  x: 0,
  y: 0,
  ...extra,
});

const baseCtx = () => ({
  collapsed: {} as Record<string, boolean>,
  revealCounts: new Map<string, number>(),
  selectedId: null as string | null,
  mask: null as ReadonlyMap<string, boolean> | null,
  detailOpenCount: (_n: Node) => 0,
});

describe("computeNodeKey 节点 DOM 复用指纹（原 CanvasView.#nodeKey）", () => {
  it("改文字不改指纹（走就地改文本分支，不推倒重建 DOM）；位置也不进指纹", () => {
    const k1 = computeNodeKey(baseNode({ text: "甲" }), 0, 0, undefined, baseCtx());
    const k2 = computeNodeKey(baseNode({ text: "完全不同的标题", x: 500, y: 800 }), 0, 0, undefined, baseCtx());
    expect(k1).toBe(k2);
  });

  it("结构/展示变化（sides、挂卡、层级、分支色、选中、遮罩可见、展开块数、引用目标）都会改变指纹", () => {
    const k0 = computeNodeKey(baseNode(), 1, 2, 0, baseCtx());
    const changed = [
      computeNodeKey(baseNode({ sides: ["答案块"] }), 1, 2, 0, baseCtx()),
      computeNodeKey(baseNode({ cards: ["c1"] }), 1, 2, 0, baseCtx()),
      computeNodeKey(baseNode(), 2, 2, 0, baseCtx()),
      computeNodeKey(baseNode(), 1, 3, 0, baseCtx()),
      computeNodeKey(baseNode(), 1, 2, 1, baseCtx()),
      computeNodeKey(baseNode(), 1, 2, 0, { ...baseCtx(), selectedId: "n1" }),
      computeNodeKey(baseNode(), 1, 2, 0, { ...baseCtx(), mask: new Map([["n1", false]]) }),
      computeNodeKey(baseNode(), 1, 2, 0, { ...baseCtx(), detailOpenCount: () => 1 }),
      computeNodeKey(baseNode({ ref: { chapterId: "c1", nodeId: "src" } }), 1, 2, 0, baseCtx()),
    ];
    for (const k of changed) expect(k).not.toBe(k0);
  });

  it("视图态折叠覆盖与 revealCount 联动：收起时才带上 revealCount", () => {
    const c = baseCtx();
    c.collapsed = { n1: true };
    c.revealCounts = new Map([["n1", 3]]);
    const folded = computeNodeKey(baseNode(), 0, 1, undefined, c);
    const folded5 = computeNodeKey(baseNode(), 0, 1, undefined, { ...c, revealCounts: new Map([["n1", 5]]) });
    expect(folded).not.toBe(folded5);
    // 未收起时 revealCount 变化不影响指纹
    const openA = computeNodeKey(baseNode(), 0, 1, undefined, baseCtx());
    const openB = computeNodeKey(baseNode(), 0, 1, undefined, { ...baseCtx(), revealCounts: new Map([["n1", 99]]) });
    expect(openA).toBe(openB);
  });
});

describe("detailKeyOf 详情块键", () => {
  it("同 id 不同序号用 NUL 分隔不撞键", () => {
    expect(detailKeyOf("a", 0)).not.toBe(detailKeyOf("a", 1));
    expect(detailKeyOf("a\u00001", 2)).not.toBe(detailKeyOf("a", 12));
  });
});
