import type { Link, MapDoc, Node } from "../model/db.ts";
import { buildAdjacency } from "./adjacency.ts";
import { hiddenByCollapse, withCollapsedView } from "./collapse.ts";
import { levelsOf } from "./levels.ts";
import { tidyLayout } from "./layout.ts";
import { attachAsChild, attachAsChildren, canAttachAsChild, detachToRelation } from "./parentage.ts";

function node(id: string, x: number, y: number, extra: Partial<Node> = {}): Node {
  return { id, text: id, x, y, ...extra } as Node;
}

/** root(raw) → a → a1；root → b；b --关系线--> a1 */
function sample(): MapDoc {
  return {
    nodes: [
      node("root", 0, 0, { raw: 1 }),
      node("a", 300, 0),
      node("a1", 600, 0),
      node("b", 300, 200),
    ],
    links: [
      { from: "root", to: "a" },
      { from: "a", to: "a1" },
      { from: "root", to: "b" },
      { from: "b", to: "a1", kind: "relation" },
    ],
  };
}

const linkOf = (map: MapDoc, from: string, to: string): Link | undefined =>
  map.links.find((l) => l.from === from && l.to === to);

describe("canAttachAsChild 收编校验", () => {
  it("正常情况放行", () => {
    expect(canAttachAsChild(sample(), "b", "a")).toBe(null);
  });

  it("拒绝自连和悬空卡", () => {
    const map = sample();
    expect(canAttachAsChild(map, "a", "a")).toBe("不能把卡片挂到自己下面");
    expect(canAttachAsChild(map, "a", "gone")).toBe("这张卡已经不在了");
    expect(canAttachAsChild(map, "gone", "a")).toBe("这张卡已经不在了");
  });

  it("中心卡不能当子卡，但可以当父卡", () => {
    const map = sample();
    expect(canAttachAsChild(map, "a", "root")).toBe("中心卡不能挂到别的卡下面");
    expect(canAttachAsChild(map, "root", "a1")).toBe(null);
  });

  it("挂到自己孙子下面会成环 → 拒绝", () => {
    const map = sample();
    expect(canAttachAsChild(map, "a1", "a")).toBe(
      "这两张卡本来就上下相连，挂过去会绕成环",
    );
    // 往自己当前的父卡上再拖一次：同样该拒绝，别白记一步撤销
    expect(canAttachAsChild(map, "a", "a1")).toBe("这两张卡已经是父子关系了");
  });

  it("已经是父子 → 拒绝", () => {
    expect(canAttachAsChild(sample(), "root", "a")).toBe("这两张卡已经是父子关系了");
  });
});

describe("attachAsChild 收编", () => {
  it("挂上后只有一条父子线，坐标一个字都不动", () => {
    const map = sample();
    attachAsChild(map, "b", "a");

    expect(linkOf(map, "b", "a")).toEqual({ from: "b", to: "a" });
    expect(map.links.filter((l) => l.to === "a")).toHaveLength(1);
    expect(map.nodes.find((n) => n.id === "a")).toEqual(node("a", 300, 0));
    // a 下面那一支跟着一起走
    expect(linkOf(map, "a", "a1")).toBeTruthy();
  });

  it("同向已有关系线 → 就地转正，不重合画两条", () => {
    const map = sample();
    attachAsChild(map, "b", "a1");

    expect(map.links.filter((l) => l.to === "a1")).toHaveLength(1);
    expect(linkOf(map, "b", "a1")).toEqual({ from: "b", to: "a1" });
  });

  it("转正时：和缺省画法一致的 dashed 删掉，用户显式改过的留着", () => {
    const dashedRelation: MapDoc = {
      nodes: [node("root", 0, 0, { raw: 1 }), node("p", 300, 0), node("c", 300, 200)],
      links: [{ from: "p", to: "c", kind: "relation", dashed: true }],
    };
    attachAsChild(dashedRelation, "p", "c");
    // 父子线缺省实线，dashed:true 是用户的意思 → 保留
    expect(dashedRelation.links[0]).toEqual({ from: "p", to: "c", dashed: true });

    const solidRelation: MapDoc = {
      nodes: [node("root", 0, 0, { raw: 1 }), node("p", 300, 0), node("c", 300, 200)],
      links: [{ from: "p", to: "c", kind: "relation", dashed: false }],
    };
    attachAsChild(solidRelation, "p", "c");
    // 转正后 dashed:false 就是缺省样子 → 不留冗余字段
    expect(solidRelation.links[0]).toEqual({ from: "p", to: "c" });
  });

  it("收编之后折叠真的生效", () => {
    const map = sample();
    attachAsChild(map, "root", "a1");

    const adj = buildAdjacency(map);
    expect(adj.children.get("root")).toContain("a1");
    expect(levelsOf(map).get("a1")).toBe(1);

    const hidden = hiddenByCollapse(withCollapsedView(map, { root: true }));
    expect([...hidden].sort()).toEqual(["a", "a1", "b"]);
  });
});

describe("attachAsChildren 批量挂子卡", () => {
  it("多张卡一次挂上：按顺序收编，同向关系线就地转正", () => {
    const map = sample();
    const result = attachAsChildren(map, "b", ["a", "a1"]);

    expect(result).toEqual({ attached: ["a", "a1"], skipped: [], rejected: [] });
    // a 从 root 下面挪到 b 下面
    expect(linkOf(map, "root", "a")).toBeUndefined();
    expect(linkOf(map, "b", "a")).toEqual({ from: "b", to: "a" });
    // a1 从 a 下面挪到 b 下面；原来那条 b --关系线--> a1 就地转正，不重合画两条
    expect(linkOf(map, "a", "a1")).toBeUndefined();
    expect(linkOf(map, "b", "a1")).toEqual({ from: "b", to: "a1" });
    expect(map.links.filter((l) => l.to === "a1")).toHaveLength(1);
    // 坐标一律不动
    expect(map.nodes.find((n) => n.id === "a")).toEqual(node("a", 300, 0));
    expect(map.nodes.find((n) => n.id === "a1")).toEqual(node("a1", 600, 0));
  });

  it("挂不上的记理由、已是子卡的静默跳过，其余照挂", () => {
    const map = sample();
    const result = attachAsChildren(map, "b", ["root", "a", "gone", "a"]);

    expect(result).toEqual({
      attached: ["a"],
      skipped: ["a"],
      rejected: [
        { id: "root", reason: "中心卡不能挂到别的卡下面" },
        { id: "gone", reason: "这张卡已经不在了" },
      ],
    });
    // 没挂上的那张卡原样留在原地
    expect(linkOf(map, "root", "b")).toEqual({ from: "root", to: "b" });
    expect(linkOf(map, "b", "a")).toEqual({ from: "b", to: "a" });
  });

  it("已经是子卡 → 跳过，不算失败，也不改图", () => {
    const map = sample();
    const before = JSON.stringify(map);
    const result = attachAsChildren(map, "a", ["a1"]);

    expect(result).toEqual({ attached: [], skipped: ["a1"], rejected: [] });
    expect(JSON.stringify(map)).toBe(before);
  });

  it("先挂上的会改变后面的判断：孙子先挂走，原来的子卡就成了已是子卡", () => {
    const map = sample();
    const result = attachAsChildren(map, "root", ["a1", "a"]);

    expect(result).toEqual({ attached: ["a1"], skipped: ["a"], rejected: [] });
    expect(linkOf(map, "root", "a1")).toEqual({ from: "root", to: "a1" });
    expect(linkOf(map, "a", "a1")).toBeUndefined();
  });

  it("父卡挂到自己下面 / 自己的后代下面 → 拒绝", () => {
    const map = sample();
    const result = attachAsChildren(map, "a1", ["a1", "a"]);

    expect(result.attached).toEqual([]);
    expect(result.rejected).toEqual([
      { id: "a1", reason: "不能把卡片挂到自己下面" },
      { id: "a", reason: "这两张卡本来就上下相连，挂过去会绕成环" },
    ]);
  });

  it("空列表 → 什么都不做", () => {
    const map = sample();
    expect(attachAsChildren(map, "b", [])).toEqual({
      attached: [],
      skipped: [],
      rejected: [],
    });
    expect(map).toEqual(sample());
  });
});

describe("detachToRelation 降级", () => {
  it("父子线转成关系线：这一支就此脱离主树，被搬到主图下面", () => {
    const map = sample();
    expect(detachToRelation(map, "root", "a")).toBe(true);

    expect(linkOf(map, "root", "a")).toEqual({ from: "root", to: "a", kind: "relation" });
    expect(buildAdjacency(map).children.get("root")).toEqual(["b"]);

    const pos = tidyLayout(map);
    expect(pos.get("root")!.x).toBe(0); // 中心卡钉在原地
    expect(pos.get("a")!.x).toBe(60); // 脱离的那一支挪到主图下面，从 originX 起排
    expect(pos.get("a1")!.x).toBeGreaterThan(pos.get("a")!.x);
  });

  it("dashed 跟着缺省走：原本显式画成实线的保留", () => {
    const plain: MapDoc = {
      nodes: [node("p", 0, 0, { raw: 1 }), node("c", 300, 0)],
      links: [{ from: "p", to: "c" }],
    };
    detachToRelation(plain, "p", "c");
    expect(plain.links[0]).toEqual({ from: "p", to: "c", kind: "relation" });

    const solid: MapDoc = {
      nodes: [node("p", 0, 0, { raw: 1 }), node("c", 300, 0)],
      links: [{ from: "p", to: "c", dashed: false }],
    };
    detachToRelation(solid, "p", "c");
    expect(solid.links[0]!.kind).toBe("relation");
    expect(solid.links[0]!.dashed).toBe(false);
  });

  it("那条线不是父子线 → 不动它", () => {
    const map = sample();
    expect(detachToRelation(map, "b", "a1")).toBe(false);
    expect(linkOf(map, "b", "a1")).toEqual({ from: "b", to: "a1", kind: "relation" });
  });
});
