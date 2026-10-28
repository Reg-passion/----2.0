import type { MapDoc, Node } from "../model/db.ts";
import { normalizeDB } from "../model/normalize.ts";
import { buildAdjacency } from "./adjacency.ts";
import { hiddenByCollapse } from "./collapse.ts";
import { descendantSet } from "./descendants.ts";
import { levelsOf } from "./levels.ts";
import { tidyLayout } from "./layout.ts";
import { addRelationLink, canAddRelationLink } from "./relation.ts";

function node(id: string, x: number, y: number, extra: Partial<Node> = {}): Node {
  return { id, text: id, x, y, ...extra } as Node;
}

/**
 *   root(raw)
 *     ├─ a(foldable, collapsed)
 *     └─ b
 *          └─ c
 *   a --关系线--> b
 */
function crossTree(): MapDoc {
  return {
    nodes: [
      node("root", 0, 0, { raw: 1 }),
      node("a", 300, 0, { foldable: 1, isCollapsed: true }),
      node("b", 300, 100),
      node("c", 600, 100),
    ],
    links: [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "b", to: "c" },
      { from: "a", to: "b", kind: "relation", label: "导致" },
    ],
  };
}

describe("关系连线：增删校验", () => {
  it("正常添加，带上 kind 与方向", () => {
    const map: MapDoc = { nodes: [node("a", 0, 0), node("b", 100, 0)], links: [] };
    const link = addRelationLink(map, "a", "b");
    expect(link).toEqual({ from: "a", to: "b", kind: "relation" });
    expect(map.links).toHaveLength(1);
  });

  it("拒绝自连、悬空、重复", () => {
    const map: MapDoc = {
      nodes: [node("a", 0, 0), node("b", 100, 0)],
      links: [{ from: "a", to: "b" }],
    };
    expect(canAddRelationLink(map, "a", "a")).toBe(false);
    expect(canAddRelationLink(map, "a", "ghost")).toBe(false);
    // 已有父子线时也不叠加一条同方向的关系线
    expect(canAddRelationLink(map, "a", "b")).toBe(false);
    expect(addRelationLink(map, "a", "b")).toBe(null);
    expect(map.links).toHaveLength(1);
  });

  it("反向关系线允许（方向不同，语义不同）", () => {
    const map: MapDoc = {
      nodes: [node("a", 0, 0), node("b", 100, 0)],
      links: [{ from: "a", to: "b" }],
    };
    expect(canAddRelationLink(map, "b", "a")).toBe(true);
  });
});

describe("关系连线不进树结构", () => {
  it("buildAdjacency 忽略关系线", () => {
    const adj = buildAdjacency(crossTree());
    expect(adj.children.get("a")).toBeUndefined();
    expect(adj.parents.get("b")).toEqual(["root"]);
    expect(adj.links).toHaveLength(3);
  });

  it("层级不受关系线影响", () => {
    const lv = levelsOf(crossTree());
    expect(lv.get("a")).toBe(1);
    expect(lv.get("b")).toBe(1);
    expect(lv.get("c")).toBe(2);
  });

  it("折叠 a 不会藏掉关系线另一端的 b / c", () => {
    const hidden = hiddenByCollapse(crossTree());
    expect(hidden.has("b")).toBe(false);
    expect(hidden.has("c")).toBe(false);
  });

  it("后代集合不沿关系线扩散", () => {
    expect(descendantSet(crossTree(), "a").size).toBe(0);
  });

  it("整理排版按父子树排，关系线不把 c 拽到 a 那一列", () => {
    const pos = tidyLayout(crossTree());
    const root = pos.get("root")!;
    const a = pos.get("a")!;
    const b = pos.get("b")!;
    const c = pos.get("c")!;

    // 两支一级分支分列两侧
    expect(a.x).toBeGreaterThan(root.x);
    expect(b.x).toBeLessThan(root.x);
    // c 跟着它真正的父卡 b 往外走，关系线 a→b 不参与
    expect(c.x).toBeLessThan(b.x);
    expect(c.x).not.toBe(a.x);
  });
});

describe("normalize 保留关系线", () => {
  it("kind=relation 与标签一起保留", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0 }, { id: "n2", text: "b", x: 100, y: 0 }],
                links: [{ from: "n1", to: "n2", kind: "relation", label: "前提" }],
              },
            },
          },
        },
      },
    });
    const link = db.subjects["s1"]!.chapters["c1"]!.map.links[0]!;
    expect(link.kind).toBe("relation");
    expect(link.label).toBe("前提");
  });

  it("未知 kind 不保留", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0 }, { id: "n2", text: "b", x: 100, y: 0 }],
                links: [{ from: "n1", to: "n2", kind: "garbage" }],
              },
            },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.links[0]!.kind).toBeUndefined();
  });
});
