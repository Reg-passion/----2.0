import {
  activateMask,
  computeMaskMap,
  createMaskState,
  deactivateMask,
  findCenterId,
  hideAll,
  hideNode,
  isNodeVisible,
  maskProgress,
  outlinePromptIdSet,
  revealAll,
  revealBranch,
  revealNode,
  setMaskMode,
  toggleDirectChildrenReveal,
  toggleNode,
  type MaskState,
} from "./mask.ts";
import type { MapDoc, Node } from "../model/db.ts";

function node(id: string, extra: Partial<Node> = {}): Node {
  return { id, text: id, x: 0, y: 0, ...extra };
}

/** root ├─ a ├─ a1, a2
 *        └─ b */
function makeMap(): MapDoc {
  return {
    nodes: [
      node("root", { raw: 1 }),
      node("a"),
      node("a1"),
      node("a2"),
      node("b"),
    ],
    links: [
      { from: "root", to: "a" },
      { from: "a", to: "a1" },
      { from: "a", to: "a2" },
      { from: "root", to: "b" },
    ],
  };
}

describe("遮字状态基础", () => {
  it("初始状态：未激活、无揭示", () => {
    const s = createMaskState();
    expect(s.active).toBe(false);
    expect(s.revealed.size).toBe(0);
  });

  it("激活后清空揭示记录", () => {
    const s = createMaskState();
    revealNode(s, "a");
    activateMask(s);
    expect(s.active).toBe(true);
    expect(s.revealed.size).toBe(0);
  });

  it("取消激活后全部可见", () => {
    const s = createMaskState();
    activateMask(s);
    deactivateMask(s);
    expect(s.active).toBe(false);
  });
});

describe("isNodeVisible", () => {
  it("遮字未开启时全部可见", () => {
    const s = createMaskState();
    expect(isNodeVisible(s, node("a"))).toBe(true);
  });

  it("遮字开启后默认不可见", () => {
    const s = createMaskState();
    activateMask(s);
    expect(isNodeVisible(s, node("a"))).toBe(false);
  });

  it("揭示后可见", () => {
    const s = createMaskState();
    activateMask(s);
    revealNode(s, "a");
    expect(isNodeVisible(s, node("a"))).toBe(true);
  });

  it("中心卡永远可见", () => {
    const s = createMaskState();
    activateMask(s);
    expect(isNodeVisible(s, node("root", { raw: 1 }))).toBe(true);
  });
});

describe("揭示单个 / 整支", () => {
  it("revealBranch 揭示整支", () => {
    const s = createMaskState();
    activateMask(s);
    const map = makeMap();
    revealBranch(s, map, "a");

    expect(s.revealed.has("a")).toBe(true);
    expect(s.revealed.has("a1")).toBe(true);
    expect(s.revealed.has("a2")).toBe(true);
    // 兄弟支不受影响
    expect(s.revealed.has("b")).toBe(false);
  });

  it("揭示根节点 = 揭示全部", () => {
    const s = createMaskState();
    activateMask(s);
    revealBranch(s, makeMap(), "root");
    // root 自己 + 4 个后代 = 5
    expect(s.revealed.size).toBe(5);
  });

  it("hideNode 重新遮住", () => {
    const s = createMaskState();
    activateMask(s);
    revealNode(s, "a");
    hideNode(s, "a");
    expect(s.revealed.has("a")).toBe(false);
  });

  it("toggleNode 切换", () => {
    const s = createMaskState();
    activateMask(s);
    toggleNode(s, "a");
    expect(s.revealed.has("a")).toBe(true);
    toggleNode(s, "a");
    expect(s.revealed.has("a")).toBe(false);
  });
});

describe("全部揭示 / 全部遮住", () => {
  it("revealAll 揭示所有节点", () => {
    const s = createMaskState();
    activateMask(s);
    revealAll(s, makeMap());
    expect(s.revealed.size).toBe(5);
  });

  it("hideAll 清空揭示集合", () => {
    const s = createMaskState();
    activateMask(s);
    revealAll(s, makeMap());
    hideAll(s);
    expect(s.revealed.size).toBe(0);
  });
});

describe("computeMaskMap", () => {
  it("未激活时全部可见", () => {
    const s = createMaskState();
    const m = computeMaskMap(s, makeMap(), "root");
    expect([...m.values()].every((v) => v === true)).toBe(true);
  });

  it("激活后中心卡可见、其它不可见", () => {
    const s = createMaskState();
    activateMask(s);
    const m = computeMaskMap(s, makeMap(), "root");
    expect(m.get("root")).toBe(true);
    expect(m.get("a")).toBe(false);
    expect(m.get("b")).toBe(false);
  });

  it("揭示后对应节点可见", () => {
    const s = createMaskState();
    activateMask(s);
    revealNode(s, "a");
    const m = computeMaskMap(s, makeMap(), "root");
    expect(m.get("a")).toBe(true);
    expect(m.get("b")).toBe(false);
  });
});

describe("maskProgress", () => {
  it("统计不含中心卡", () => {
    const s = createMaskState();
    activateMask(s);
    const p = maskProgress(s, makeMap());
    expect(p.total).toBe(4); // a, a1, a2, b
    expect(p.revealed).toBe(0);
  });

  it("揭示后进度增加", () => {
    const s = createMaskState();
    activateMask(s);
    revealNode(s, "a");
    revealNode(s, "b");
    expect(maskProgress(s, makeMap())).toEqual({ revealed: 2, total: 4 });
  });

  it("调用方给了 centerId 就用人家的", () => {
    const s = createMaskState();
    activateMask(s);
    // 排除的是 a（root 仍因 raw 跳过）：证明这个数没再自己走一遍图去找中心卡
    expect(maskProgress(s, makeMap(), "a")).toEqual({ revealed: 0, total: 3 });
  });
});

describe("时间轴上的时期卡", () => {
  /** 关联总图：两段时期，各挂一个知识点 */
  function timeline(): MapDoc {
    return {
      nodes: [node("t1", { axis: 1 }), node("k1"), node("t2", { axis: 1 }), node("k2")],
      links: [
        { from: "t1", to: "k1" },
        { from: "t2", to: "k2" },
      ],
    };
  }

  it("时期名永远露着：它是题干的时间坐标，不是要背的内容", () => {
    const s = createMaskState();
    activateMask(s);
    const map = timeline();
    expect(isNodeVisible(s, map.nodes[0]!)).toBe(true);
    const vis = computeMaskMap(s, map, null);
    expect(vis.get("t1")).toBe(true);
    expect(vis.get("t2")).toBe(true);
    expect(vis.get("k1")).toBe(false);
    expect(vis.get("k2")).toBe(false);
  });

  it("进度只数知识点，不数时期", () => {
    const s = createMaskState();
    activateMask(s);
    const map = timeline();
    expect(maskProgress(s, map, null)).toEqual({ revealed: 0, total: 2 });
    revealBranch(s, map, "t1");
    expect(maskProgress(s, map, null)).toEqual({ revealed: 1, total: 2 });
  });
});

describe("findCenterId", () => {
  it("优先 raw 标记", () => {
    expect(findCenterId(makeMap())).toBe("root");
  });

  it("没有 raw 时取无父节点", () => {
    const map: MapDoc = {
      nodes: [node("x"), node("y")],
      links: [{ from: "x", to: "y" }],
    };
    expect(findCenterId(map)).toBe("x");
  });

  it("空图返回 null", () => {
    expect(findCenterId({ nodes: [], links: [] })).toBe(null);
  });

  it("多棵独立树：中心取最大的一棵，不按数组靠前", () => {
    const map: MapDoc = {
      nodes: [node("small"), node("big"), node("big1"), node("big2")],
      links: [
        { from: "big", to: "big1" },
        { from: "big1", to: "big2" },
      ],
    };
    expect(findCenterId(map)).toBe("big");
  });

  it("raw 标记优先于更大的树", () => {
    const map: MapDoc = {
      nodes: [node("small", { raw: 1 }), node("big"), node("big1"), node("big2")],
      links: [
        { from: "big", to: "big1" },
        { from: "big1", to: "big2" },
      ],
    };
    expect(findCenterId(map)).toBe("small");
  });

  it("同一张图就地改了：中心跟着变，不吃上一趟的缓存", () => {
    const map: MapDoc = {
      nodes: [node("x"), node("y")],
      links: [{ from: "x", to: "y" }],
    };
    expect(findCenterId(map)).toBe("x");

    // 就地加一棵更大的树：中心该换人
    map.nodes.push(node("big"), node("big1"), node("big2"));
    map.links.push({ from: "big", to: "big1" }, { from: "big1", to: "big2" });
    expect(findCenterId(map)).toBe("big");
  });
});

describe("边界情况", () => {
  it("空图不崩", () => {
    const s = createMaskState();
    activateMask(s);
    const p = maskProgress(s, { nodes: [], links: [] });
    expect(p.total).toBe(0);
  });

  it("成环图不崩", () => {
    const map: MapDoc = {
      nodes: [node("x"), node("y")],
      links: [
        { from: "x", to: "y" },
        { from: "y", to: "x" },
      ],
    };
    const s = createMaskState();
    activateMask(s);
    revealBranch(s, map, "x");
    expect(s.revealed.has("y")).toBe(true);
  });
});

describe("露一级目录骨架模式（outline1）", () => {
  function deepMap(): MapDoc {
    return {
      nodes: [
        node("root", { raw: 1 }),
        node("a"), // 一级目录
        node("a1"), // 二级要点
        node("a2"),
        node("a11"), // 三级扩展句
        node("b"), // 一级目录
        node("b1"), // 二级要点
        node("relOnly"), // 只靠关系线连 root，不算目录层
        node("orphan"), // 孤立卡
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "a1" },
        { from: "a", to: "a2" },
        { from: "a1", to: "a11" },
        { from: "root", to: "b" },
        { from: "b", to: "b1" },
        { from: "root", to: "relOnly", kind: "relation" },
      ],
    };
  }

  it("默认是 maskAll；切换模式会清空手动翻开记录", () => {
    const s = createMaskState();
    expect(s.mode).toBe("maskAll");
    activateMask(s);
    revealNode(s, "a1");
    setMaskMode(s, "outline1");
    expect(s.mode).toBe("outline1");
    expect(s.revealed.size).toBe(0);
  });

  it("中心卡与第1层目录提示词常亮；二级要点、三级扩展句、孤立卡、关系线挂的卡都遮住", () => {
    const s = createMaskState();
    activateMask(s);
    setMaskMode(s, "outline1");
    const map = deepMap();
    const vis = computeMaskMap(s, map, "root");
    expect(vis.get("root")).toBe(true);
    expect(vis.get("a")).toBe(true);
    expect(vis.get("b")).toBe(true);
    expect(vis.get("a1")).toBe(false);
    expect(vis.get("a2")).toBe(false);
    expect(vis.get("a11")).toBe(false);
    expect(vis.get("b1")).toBe(false);
    expect(vis.get("relOnly")).toBe(false);
    expect(vis.get("orphan")).toBe(false);
    expect([...outlinePromptIdSet(map)].sort()).toEqual(["a", "b"]);
  });

  it("点目录提示卡只展开/收起它的直接子要点，三级扩展句不自动摊开", () => {
    const s = createMaskState();
    activateMask(s);
    setMaskMode(s, "outline1");
    const map = deepMap();
    expect(toggleDirectChildrenReveal(s, map, "a")).toBe("revealed");
    expect(s.revealed.has("a1")).toBe(true);
    expect(s.revealed.has("a2")).toBe(true);
    expect(s.revealed.has("a11")).toBe(false); // 三级仍遮
    expect(s.revealed.has("b1")).toBe(false); // 别的支不受影响

    expect(toggleDirectChildrenReveal(s, map, "a")).toBe("hidden");
    expect(s.revealed.size).toBe(0);
  });

  it("目录支只展开了一部分时再点：补全展开；再点一次全收起", () => {
    const s = createMaskState();
    activateMask(s);
    setMaskMode(s, "outline1");
    const map = deepMap();
    revealNode(s, "a1"); // 手动点了 a1，a2 还没开
    expect(toggleDirectChildrenReveal(s, map, "a")).toBe("revealed");
    expect(s.revealed.has("a1") && s.revealed.has("a2")).toBe(true);
    expect(toggleDirectChildrenReveal(s, map, "a")).toBe("hidden");
  });

  it("进度分母只数要背的要点卡：不计中心卡与一级提示词；hideAll 收起后回到纯骨架", () => {
    const s = createMaskState();
    activateMask(s);
    setMaskMode(s, "outline1");
    const map = deepMap();
    // 非提示词卡：a1, a2, a11, b1, relOnly, orphan 共 6 张（中心 root 与提示词 a,b 不算分母）
    expect(maskProgress(s, map, "root")).toEqual({ revealed: 0, total: 6 });
    toggleDirectChildrenReveal(s, map, "a");
    toggleDirectChildrenReveal(s, map, "b");
    expect(maskProgress(s, map, "root").revealed).toBe(3);
    hideAll(s);
    expect(maskProgress(s, map, "root").revealed).toBe(0);
    // 收起后一级目录提示词依旧露着，二级要点重新遮住
    const vis = computeMaskMap(s, map, "root");
    expect(vis.get("a") && vis.get("b")).toBe(true);
    expect(vis.get("a1") && vis.get("b1")).toBe(false);
  });
});
