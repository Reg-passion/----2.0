import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";
import { findRootId, levelsOf, rootIdOf, UNREACHABLE_LEVEL } from "./levels.ts";

function node(id: string, extra: Partial<Node> = {}): Node {
  return { id, text: id, x: 0, y: 0, ...extra } as Node;
}

describe("findRootId", () => {
  it("raw 标记优先", () => {
    const map: MapDoc = {
      nodes: [node("a", { raw: 1 }), node("b")],
      links: [{ from: "a", to: "b" }],
    };
    expect(findRootId(map, buildAdjacency(map))).toBe("a");
  });

  it("只有一个根就是它自己", () => {
    const map: MapDoc = {
      nodes: [node("root"), node("kid")],
      links: [{ from: "root", to: "kid" }],
    };
    expect(findRootId(map, buildAdjacency(map))).toBe("root");
  });

  it("一图多棵树时挑子孙最多的那棵", () => {
    // a 这棵 2 个节点，b 这棵 4 个 → 中心卡是 b
    const map: MapDoc = {
      nodes: [node("a"), node("a1"), node("b"), node("b1"), node("b2"), node("b3")],
      links: [
        { from: "a", to: "a1" },
        { from: "b", to: "b1" },
        { from: "b1", to: "b2" },
        { from: "b2", to: "b3" },
      ],
    };
    expect(findRootId(map, buildAdjacency(map))).toBe("b");
  });

  it("同样的图算两次结果一样（子树大小按邻接表缓存，不能算串）", () => {
    const map: MapDoc = {
      nodes: [node("a"), node("a1"), node("b"), node("b1"), node("b2"), node("b3")],
      links: [
        { from: "a", to: "a1" },
        { from: "b", to: "b1" },
        { from: "b1", to: "b2" },
        { from: "b2", to: "b3" },
      ],
    };
    const adj = buildAdjacency(map);
    expect(findRootId(map, adj)).toBe("b");
    expect(findRootId(map, adj)).toBe("b");
    // 图换了（邻接表也换了）→ 重算，别拿上一张图的结果
    const other: MapDoc = {
      nodes: [node("a"), node("a1"), node("a2"), node("b"), node("b1")],
      links: [
        { from: "a", to: "a1" },
        { from: "a1", to: "a2" },
        { from: "b", to: "b1" },
      ],
    };
    expect(findRootId(other, buildAdjacency(other))).toBe("a");
  });

  it("成环时退回逐根 BFS：两个根一样大时先遇到的赢", () => {
    // a、b 都够得着 x、y → 两边一样大 → 按数组顺序 a 赢
    const map: MapDoc = {
      nodes: [node("a"), node("b"), node("x"), node("y")],
      links: [
        { from: "a", to: "x" },
        { from: "b", to: "x" },
        { from: "x", to: "y" },
      ],
    };
    expect(findRootId(map, buildAdjacency(map))).toBe("a");
  });

  it("整张图都是环时兜底拿第一个节点", () => {
    const map: MapDoc = {
      nodes: [node("a"), node("b")],
      links: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    };
    expect(findRootId(map, buildAdjacency(map))).toBe("a");
  });

  it("rootIdOf：直接传 map 也能拿中心卡", () => {
    const map: MapDoc = {
      nodes: [node("a"), node("a1"), node("b"), node("b1"), node("b2"), node("b3")],
      links: [
        { from: "a", to: "a1" },
        { from: "b", to: "b1" },
        { from: "b1", to: "b2" },
        { from: "b2", to: "b3" },
      ],
    };
    expect(rootIdOf(map)).toBe("b");
  });
});

describe("levelsOf", () => {
  it("中心卡第 0 层，子节点第 1 层", () => {
    const map: MapDoc = {
      nodes: [node("root"), node("a"), node("a1")],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "a1" },
      ],
    };
    const levels = levelsOf(map);
    expect(levels.get("root")).toBe(0);
    expect(levels.get("a")).toBe(1);
    expect(levels.get("a1")).toBe(2);
  });

  it("走不到的节点给 999", () => {
    const map: MapDoc = {
      nodes: [node("root"), node("lonely")],
      links: [{ from: "root", to: "root2" }],
    };
    const levels = levelsOf(map);
    expect(levels.get("lonely")).toBe(UNREACHABLE_LEVEL);
  });
});
