import type { MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";
import { countRevealable, hiddenByCollapse, revealCounts, summarizeCollapse } from "./collapse.ts";
import { findAllDescendants } from "./descendants.ts";
import { filterByLevel, levelsOf, rootIdOf, UNREACHABLE_LEVEL } from "./levels.ts";

// ─────────────────────────── 测试用图构造 ───────────────────────────

function node(id: string, x: number, y: number, extra: Partial<Node> = {}): Node {
  return { id, text: id, x, y, ...extra } as Node;
}

/**
 * 一棵简单的树：
 *   root(0,0)
 *     ├─ a(100, 0)
 *     │    ├─ a1(200, 0)
 *     │    └─ a2(200, 50)
 *     └─ b(100, 100)
 */
function simpleTree(): MapDoc {
  return {
    nodes: [
      node("root", 0, 0, { raw: 1 }),
      node("a", 100, 0),
      node("a1", 200, 0),
      node("a2", 200, 50),
      node("b", 100, 100),
    ],
    links: [
      { from: "root", to: "a" },
      { from: "a", to: "a1" },
      { from: "a", to: "a2" },
      { from: "root", to: "b" },
    ],
  };
}

// ─────────────────────────── adjacency ───────────────────────────

describe("buildAdjacency", () => {
  it("建立 children / parents 表", () => {
    const adj = buildAdjacency(simpleTree());
    expect(adj.children.get("root")).toEqual(["a", "b"]);
    expect(adj.children.get("a")).toEqual(["a1", "a2"]);
    expect(adj.parents.get("a")).toEqual(["root"]);
  });

  it("忽略自环", () => {
    const map: MapDoc = {
      nodes: [node("x", 0, 0)],
      links: [{ from: "x", to: "x" }],
    };
    const adj = buildAdjacency(map);
    expect(adj.links).toHaveLength(0);
  });

  it("忽略悬空引用", () => {
    const map: MapDoc = {
      nodes: [node("x", 0, 0)],
      links: [{ from: "x", to: "ghost" }, { from: "ghost", to: "x" }],
    };
    expect(buildAdjacency(map).links).toHaveLength(0);
  });
});

// ─────────────────────────── levels ───────────────────────────

describe("levelsOf", () => {
  it("中心卡第 0 层，子级第 1 层", () => {
    const lv = levelsOf(simpleTree());
    expect(lv.get("root")).toBe(0);
    expect(lv.get("a")).toBe(1);
    expect(lv.get("b")).toBe(1);
    expect(lv.get("a1")).toBe(2);
  });

  it("优先用 raw 标记找根", () => {
    const map: MapDoc = {
      nodes: [node("first", 0, 0), node("root", 100, 0, { raw: 1 })],
      links: [{ from: "root", to: "first" }],
    };
    expect(rootIdOf(map)).toBe("root");
    expect(levelsOf(map).get("first")).toBe(1);
  });

  it("没有 raw 时用无父节点的节点当根", () => {
    const map = simpleTree();
    // 去掉 raw 标记
    map.nodes = map.nodes.map((n) => ({ ...n, raw: undefined }));
    expect(rootIdOf(map)).toBe("root");
  });

  it("多棵独立树没有 raw 时，取子孙最多的那棵当根", () => {
    const map: MapDoc = {
      nodes: [
        // 小树排在数组前面：旧逻辑会拿它当根，把大树搬走
        node("small", 1000, 1000),
        node("s1", 1200, 1000),
        node("big", 0, 0),
        node("b1", 200, 0),
        node("b1a", 400, 0),
        node("b2", 200, 100),
      ],
      links: [
        { from: "small", to: "s1" },
        { from: "big", to: "b1" },
        { from: "b1", to: "b1a" },
        { from: "big", to: "b2" },
      ],
    };
    expect(rootIdOf(map)).toBe("big");
    const lv = levelsOf(map);
    expect(lv.get("big")).toBe(0);
    expect(lv.get("b1a")).toBe(2);
    // 小树走不到，仍然按不可达处理
    expect(lv.get("small")).toBe(UNREACHABLE_LEVEL);
  });

  it("走不到的节点给很大的层号", () => {
    const map: MapDoc = {
      nodes: [node("root", 0, 0, { raw: 1 }), node("orphan", 500, 500)],
      links: [],
    };
    expect(levelsOf(map).get("orphan")).toBe(UNREACHABLE_LEVEL);
  });

  it("成环不死循环", () => {
    const map: MapDoc = {
      nodes: [node("root", 0, 0, { raw: 1 }), node("x", 100, 0), node("y", 200, 0)],
      links: [
        { from: "root", to: "x" },
        { from: "x", to: "y" },
        { from: "y", to: "x" },
      ],
    };
    const lv = levelsOf(map);
    expect(lv.get("x")).toBe(1);
    expect(lv.get("y")).toBe(2);
  });
});

describe("filterByLevel", () => {
  it("maxLevel=0 只剩中心卡", () => {
    const r = filterByLevel(simpleTree(), 0);
    expect(r.nodes.map((n) => n.id)).toEqual(["root"]);
  });

  it("maxLevel=1 留两层", () => {
    const r = filterByLevel(simpleTree(), 1);
    expect(r.nodes.map((n) => n.id)).toEqual(["root", "a", "b"]);
  });

  it("过滤后连线也一起过滤", () => {
    const r = filterByLevel(simpleTree(), 0);
    expect(r.links).toHaveLength(0);
  });
});

// ─────────────────────────── descendants ───────────────────────────

describe("findAllDescendants", () => {
  it("返回整支后代", () => {
    const d = findAllDescendants(simpleTree(), "a");
    expect(d.sort()).toEqual(["a1", "a2"]);
  });

  it("根节点的后代 = 其它所有", () => {
    expect(findAllDescendants(simpleTree(), "root").length).toBe(4);
  });

  it("叶子没有后代", () => {
    expect(findAllDescendants(simpleTree(), "a1")).toEqual([]);
  });

  it("成环不死循环", () => {
    const map: MapDoc = {
      nodes: [node("x", 0, 0), node("y", 100, 0)],
      links: [
        { from: "x", to: "y" },
        { from: "y", to: "x" },
      ],
    };
    const d = findAllDescendants(map, "x");
    expect(d).toEqual(["y"]);
  });
});

// ─────────────────────────── collapse ───────────────────────────

describe("hiddenByCollapse", () => {
  it("没有折叠点时返回空集合", () => {
    expect(hiddenByCollapse(simpleTree()).size).toBe(0);
  });

  it("折叠点收起 → 整支被藏", () => {
    const map = simpleTree();
    map.nodes = map.nodes.map((n) =>
      n.id === "a" ? { ...n, foldable: 1, isCollapsed: true } : n,
    );
    const hide = hiddenByCollapse(map);
    expect(hide.has("a1")).toBe(true);
    expect(hide.has("a2")).toBe(true);
    expect(hide.has("a")).toBe(false); // 折叠点自己留着
    expect(hide.has("b")).toBe(false); // 兄弟支不受影响
  });

  it("嵌套折叠点：子折叠点排在祖先前也能正确标记", () => {
    // nodes 顺序故意把子折叠点 a 放在父折叠点 root 前面
    const map: MapDoc = {
      nodes: [
        node("a", 100, 0, { foldable: 1, isCollapsed: true }),
        node("root", 0, 0, { raw: 1, foldable: 1, isCollapsed: true }),
        node("a1", 200, 0),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "a1" },
      ],
    };
    const hide = hiddenByCollapse(map);
    // a1 必须被藏（无论是被 a 藏还是被 root 藏）
    expect(hide.has("a1")).toBe(true);
    // 根折叠点自己不能被藏（它是「点谁收谁」的那个谁）
    expect(hide.has("root")).toBe(false);
    // a 作为 root 的子代会被藏 —— 这是对的；
    // ★ 真正要防的 bug 是「a 因为自己折叠而把自己藏掉」。
    //   验证方式：只折叠 a（root 不折叠），a 自己必须留着。
  });

  it("嵌套折叠点：子折叠点不能因自己的折叠藏掉自己（原版鬼卡 bug）", () => {
    // 只折叠内层 a，外层 root 不收
    const map: MapDoc = {
      nodes: [
        node("a", 100, 0, { foldable: 1, isCollapsed: true }),
        node("root", 0, 0, { raw: 1 }),
        node("a1", 200, 0),
        node("a2", 200, 50),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "a1" },
        { from: "a", to: "a2" },
      ],
    };
    const hide = hiddenByCollapse(map);
    expect(hide.has("a")).toBe(false); // 折叠点自己留着
    expect(hide.has("a1")).toBe(true);
    expect(hide.has("a2")).toBe(true);
  });

  it("折叠点没子节点 → 藏不到东西", () => {
    const map: MapDoc = {
      nodes: [node("x", 0, 0, { foldable: 1, isCollapsed: true })],
      links: [],
    };
    expect(hiddenByCollapse(map).size).toBe(0);
  });

  it("环上多个折叠点：藏谁跟节点遍历顺序无关（老实现会飘）", () => {
    // root → a → b → a（自由连线连成圈），a、b 都收起
    const links = [
      { from: "root", to: "a" },
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];
    const mk = (order: string[]): MapDoc => ({
      nodes: order.map((id) =>
        node(id, 0, 0, id === "root" ? { raw: 1 } : { foldable: 1, isCollapsed: true }),
      ),
      links,
    });
    // 同一张图，只换 nodes 数组顺序：藏起来的卡必须一模一样
    const h1 = hiddenByCollapse(mk(["root", "a", "b"]));
    const h2 = hiddenByCollapse(mk(["root", "b", "a"]));
    expect([...h1].sort()).toEqual([...h2].sort());
    // 折叠树上 b 是 a 的后代 → 被 a 收掉；a 自己留着（点谁收谁，它得留着）
    expect(h1.has("a")).toBe(false);
    expect(h1.has("b")).toBe(true);
    expect(h1.has("root")).toBe(false);
  });
});

describe("countRevealable", () => {
  it("展开 a 能露出 2 张", () => {
    const map = simpleTree();
    map.nodes = map.nodes.map((n) =>
      n.id === "a" ? { ...n, foldable: 1, isCollapsed: true } : n,
    );
    expect(countRevealable(map, "a")).toBe(2);
  });

  it("其它折叠点已藏的卡不重复计数", () => {
    const map: MapDoc = {
      nodes: [
        node("root", 0, 0, { raw: 1, foldable: 1, isCollapsed: true }),
        node("x", 100, 0, { foldable: 1, isCollapsed: true }),
        node("y", 200, 0),
      ],
      links: [
        { from: "root", to: "x" },
        { from: "x", to: "y" },
      ],
    };
    // 展开 root 时：x 能露（root 自己的支），但 y 已被 x 藏起来 → 只算 x
    expect(countRevealable(map, "root")).toBe(1);
  });

  it("成环时展开不会把自己算进 [+N]", () => {
    const map: MapDoc = {
      nodes: [
        node("root", 0, 0, { raw: 1 }),
        node("a", 100, 0, { foldable: 1, isCollapsed: true }),
        node("b", 200, 0),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "b" },
        // b 绕回 a：从 b 往下走会重新走到展开起点
        { from: "b", to: "a" },
      ],
    };
    expect(countRevealable(map, "a")).toBe(1);
  });
});

describe("revealCounts", () => {
  it("一次算多张折叠卡，各自的口径与单张一致", () => {
    const map: MapDoc = {
      nodes: [
        node("root", 0, 0, { raw: 1 }),
        node("a", 100, 0, { foldable: 1, isCollapsed: true }),
        node("a1", 200, 0),
        node("a2", 300, 0),
        node("b", 100, 100, { foldable: 1, isCollapsed: true }),
        node("b1", 200, 100),
        node("c", 100, 200),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "a1" },
        { from: "a1", to: "a2" },
        { from: "root", to: "b" },
        { from: "b", to: "b1" },
        { from: "root", to: "c" },
      ],
    };
    const counts = revealCounts(map);
    expect(counts.get("a")).toBe(2);
    expect(counts.get("b")).toBe(1);
  });

  it("嵌套折叠：外层只算到内层折叠卡，内层被外层藏着时为 0", () => {
    const map: MapDoc = {
      nodes: [
        node("root", 0, 0, { raw: 1, foldable: 1, isCollapsed: true }),
        node("x", 100, 0, { foldable: 1, isCollapsed: true }),
        node("y", 200, 0),
        node("z", 300, 0),
      ],
      links: [
        { from: "root", to: "x" },
        { from: "x", to: "y" },
        { from: "y", to: "z" },
      ],
    };
    const counts = revealCounts(map);
    expect(counts.get("root")).toBe(1);
    expect(counts.get("x")).toBe(0);
  });

  it("成环时退回逐点算法，结果与 countRevealable 一致", () => {
    const map: MapDoc = {
      nodes: [
        node("root", 0, 0, { raw: 1 }),
        node("a", 100, 0, { foldable: 1, isCollapsed: true }),
        node("b", 200, 0),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    };
    expect(revealCounts(map).get("a")).toBe(countRevealable(map, "a"));
    expect(revealCounts(map).get("a")).toBe(1);
  });

  it("多父结构退回逐点算法，不崩", () => {
    const map: MapDoc = {
      nodes: [
        node("p1", 0, 0),
        node("p2", 0, 100),
        node("x", 200, 0, { foldable: 1, isCollapsed: true }),
        node("k", 400, 0),
      ],
      links: [
        { from: "p1", to: "x" },
        { from: "p2", to: "x" },
        { from: "x", to: "k" },
      ],
    };
    expect(revealCounts(map).get("x")).toBe(countRevealable(map, "x"));
    expect(revealCounts(map).get("x")).toBe(1);
  });

  it("环上多个折叠点：[+N] 与单张口径一致，且与节点顺序无关", () => {
    const links = [
      { from: "root", to: "a" },
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ];
    const mk = (order: string[]): MapDoc => ({
      nodes: order.map((id) =>
        node(id, 0, 0, id === "root" ? { raw: 1 } : { foldable: 1, isCollapsed: true }),
      ),
      links,
    });
    const map = mk(["root", "a", "b"]);
    const counts = revealCounts(map);
    expect(counts.get("a")).toBe(countRevealable(map, "a"));
    expect(counts.get("b")).toBe(countRevealable(map, "b"));
    const other = mk(["root", "b", "a"]);
    expect([...revealCounts(other)].sort()).toEqual([...counts].sort());
  });
});

describe("summarizeCollapse 一趟共用折叠树与邻接表", () => {
  it("与分别调用 hiddenByCollapse / revealCounts 结果完全一致；传预建 adj 也一致；无折叠时为空", () => {
    const map = simpleTree();
    // 嵌套折叠：a 收起且子折叠 a1 也收起（或让 b 单独收起）+ 视图态覆盖
    const viewCollapsed = { a: true, b: true };
    const one = summarizeCollapse(map, viewCollapsed);
    expect([...one.hidden].sort()).toEqual([...hiddenByCollapse(map, viewCollapsed)].sort());
    expect([...one.revealCounts.entries()].sort()).toEqual([...revealCounts(map, viewCollapsed)].sort());

    const adj = buildAdjacency(map);
    const two = summarizeCollapse(map, viewCollapsed, adj);
    expect([...two.hidden].sort()).toEqual([...one.hidden].sort());
    expect([...two.revealCounts.entries()].sort()).toEqual([...one.revealCounts.entries()].sort());

    const none = summarizeCollapse(map);
    expect(none.hidden.size).toBe(0);
    expect(none.revealCounts.size).toBe(0);
  });
});
