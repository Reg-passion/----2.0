import {
  addCardMapChild,
  cloneCardMap,
  createEmptyCardMap,
  layoutCardMap,
  removeCardMapSubtree,
  renameCardMapNode,
} from "./cardMapTree.ts";

describe("每卡小导图树建模与布局", () => {
  it("增删改节点、删根保护、克隆互不影响", () => {
    const m = createEmptyCardMap("社会主义本质");
    const h1 = addCardMapChild(m, "root", "生产力")!;
    const l1 = addCardMapChild(m, h1, "解放生产力")!;
    expect(m.nodes).toHaveLength(3);
    expect(removeCardMapSubtree(m, "root")).toBe(false);
    const copy = cloneCardMap(m);
    renameCardMapNode(copy, h1, "生产关系");
    expect(m.nodes.find((n) => n.id === h1)!.text).toBe("生产力");
    expect(removeCardMapSubtree(copy, h1)).toBe(true);
    expect(copy.nodes.map((n) => n.id)).toEqual(["root"]);
    expect(copy.nodes.find((n) => n.id === l1)).toBeUndefined();
  });

  it("布局只露展开的钩子与小枝；折叠后小枝消失；遮助记只遮二级小枝不遮钩子", () => {
    const m = createEmptyCardMap("主题");
    const h1 = addCardMapChild(m, "root", "钩子一")!;
    const h2 = addCardMapChild(m, "root", "钩子二")!;
    addCardMapChild(m, h1, "口诀A");
    addCardMapChild(m, h2, "联想B");

    const full = layoutCardMap(m);
    expect(full.boxes).toHaveLength(5);
    expect(full.edges).toHaveLength(4);
    // 兄弟节点互不重叠
    const boxes = full.boxes.filter((b) => b.kind === "leaf");
    expect(boxes[0]!.y + boxes[0]!.h <= boxes[1]!.y).toBe(true);

    const masked = layoutCardMap(m, { maskedMnemonic: true });
    expect(masked.boxes.find((b) => b.kind === "hook")!.masked).toBe(true);
    const hookId = masked.boxes.find((b) => b.kind === "hook")!.id;
    const afterOneReveal = layoutCardMap(m, { maskedMnemonic: true, revealedIds: new Set([hookId]) });
    expect(afterOneReveal.boxes.find((b) => b.id === hookId)!.masked).toBe(false);
    expect(masked.boxes.filter((b) => b.kind === "leaf").every((b) => b.masked)).toBe(true);

    const collapsed = layoutCardMap(m, { collapsedIds: new Set([h1]) });
    expect(collapsed.boxes).toHaveLength(4);
    expect(collapsed.boxes.find((b) => b.id === h1)!.collapsed).toBe(true);
  });

  it("菱形/回环结构里每个节点只出现一次，不会生成重复框", () => {
    const m = createEmptyCardMap("根");
    const a = addCardMapChild(m, "root", "甲")!;
    const b = addCardMapChild(m, "root", "乙")!;
    const shared = addCardMapChild(m, a, "共用")!;
    m.links.push({ from: b, to: shared });
    m.links.push({ from: shared, to: "root" }); // 回环
    const layout = layoutCardMap(m);
    const ids = layout.boxes.map((x) => x.id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    expect(layout.edges).toHaveLength(3);
    expect(new Set(layout.edges.map((e) => e.to)).size).toBe(3);
  });
});
