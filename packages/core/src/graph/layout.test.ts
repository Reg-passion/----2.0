import {
  collidesOnReveal,
  estimateNodeHeight,
  suggestChildPosition,
  suggestSiblingPosition,
  tidyLayout,
} from "./layout.ts";
import { hiddenByCollapse, withCollapsedView } from "./collapse.ts";
import type { MapDoc } from "../model/db.ts";

function tree(): MapDoc {
  return {
    nodes: [
      { id: "root", text: "中心题干", x: 0, y: 0, raw: 1 },
      { id: "a", text: "要点一", x: 300, y: 0 },
      { id: "b", text: "要点二", x: 300, y: 100 },
      { id: "a1", text: "扩展句一", x: 600, y: 0 },
      { id: "b1", text: "扩展句二", x: 600, y: 100 },
    ],
    links: [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "a", to: "a1" },
      { from: "b", to: "b1" },
    ],
  };
}

function overlap(
  a: { x: number; y: number },
  ah: number,
  b: { x: number; y: number },
  bh: number,
): boolean {
  return a.x === b.x && a.y < b.y + bh && b.y < a.y + ah;
}

describe("tidyLayout 整图排版", () => {
  it("按层级分列，父子不重叠", () => {
    const map = tree();
    const pos = tidyLayout(map);
    expect(pos.size).toBe(5);

    const root = pos.get("root")!;
    const a = pos.get("a")!;
    const b = pos.get("b")!;
    const a1 = pos.get("a1")!;
    const b1 = pos.get("b1")!;

    expect(root.x).toBe(60);
    expect(a.x).toBe(380);
    expect(a1.x).toBe(700);
    expect(a.y).not.toBe(b.y);
    expect(a1.y).not.toBe(b1.y);
    expect(a.y < b.y).toBe(true);
    expect(a1.y < b1.y).toBe(true);
  });

  it("父卡垂直居中于整棵子树", () => {
    const map = tree();
    const pos = tidyLayout(map);
    const root = pos.get("root")!;
    const a = pos.get("a")!;
    const b = pos.get("b")!;
    const heights = new Map(map.nodes.map((n) => [n.id, estimateNodeHeight(n)] as const));

    expect(root.y > a.y).toBe(true);
    expect(root.y + heights.get("root")! < b.y + heights.get("b")!).toBe(true);
  });

  it("同列子树不重叠", () => {
    const map = tree();
    const pos = tidyLayout(map);
    const a = pos.get("a")!;
    const b = pos.get("b")!;
    const a1 = pos.get("a1")!;
    const b1 = pos.get("b1")!;
    expect(overlap(a, estimateNodeHeight(map.nodes[1]!), b, estimateNodeHeight(map.nodes[2]!))).toBe(false);
    expect(overlap(a1, estimateNodeHeight(map.nodes[3]!), b1, estimateNodeHeight(map.nodes[4]!))).toBe(false);
  });

  it("打乱原坐标也按连线重新排", () => {
    const map = tree();
    for (const n of map.nodes) {
      n.x = 999;
      n.y = 888;
    }
    const pos = tidyLayout(map);
    expect(pos.get("root")!.x).toBe(60);
    expect(pos.get("a")!.x).toBe(380);
    expect(pos.get("a")!.y < pos.get("b")!.y).toBe(true);
  });

  it("成环图也能结束，且每张卡都有位置", () => {
    const map: MapDoc = {
      nodes: [
        { id: "a", text: "A", x: 0, y: 0 },
        { id: "b", text: "B", x: 0, y: 100 },
        { id: "c", text: "C", x: 0, y: 200 },
      ],
      links: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
        { from: "c", to: "c" },
      ],
    };
    const pos = tidyLayout(map);
    expect(pos.size).toBe(3);
    expect(pos.get("a")!.x).toBe(60);
  });

  it("空图返回空 Map", () => {
    expect(tidyLayout({ nodes: [], links: [] }).size).toBe(0);
  });

  it("多根节点从上到下排开", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "根一", x: 0, y: 0 },
        { id: "r2", text: "根二", x: 0, y: 100 },
      ],
      links: [],
    };
    const pos = tidyLayout(map);
    expect(pos.get("r1")!.y < pos.get("r2")!.y).toBe(true);
  });
});

describe("estimateNodeHeight", () => {
  it("长文本比短文本高", () => {
    const short = estimateNodeHeight({ text: "短" });
    const long = estimateNodeHeight({ text: "很长".repeat(60) });
    expect(long > short).toBe(true);
  });

  it("补充文字框计入高度", () => {
    const plain = estimateNodeHeight({ text: "卡片" });
    const withSide = estimateNodeHeight({ text: "卡片", side: "补充说明" });
    expect(withSide > plain).toBe(true);
  });
});

describe("tidyLayout 折叠感知", () => {
  /** root → a / b / c；b 收着两支，c  optionally 带一支展开的孙卡 */
  function foldedTree(withGrandKid = false): MapDoc {
    const nodes: MapDoc["nodes"] = [
      { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
      { id: "a", text: "要点一", x: 300, y: 0 },
      { id: "b", text: "要点二", x: 300, y: 400, foldable: 1 },
      { id: "c", text: "要点三", x: 300, y: 800 },
      { id: "b1", text: "展开句一", x: 600, y: 400 },
      { id: "b2", text: "展开句二", x: 600, y: 500 },
    ];
    const links: MapDoc["links"] = [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "root", to: "c" },
      { from: "b", to: "b1" },
      { from: "b", to: "b2" },
    ];
    if (withGrandKid) {
      nodes.push({ id: "c1", text: "要点三的展开句", x: 600, y: 800 });
      links.push({ from: "c", to: "c1" });
    }
    return { nodes, links };
  }

  const own = (id: string, map: MapDoc) =>
    Math.round(estimateNodeHeight(map.nodes.find((n) => n.id === id)!));

  it("收起的分支不再把下面的兄弟顶开", () => {
    const map = foldedTree();
    const spread = tidyLayout(map);
    const tight = tidyLayout(map, { collapsed: { b: true } });
    // 展开态：b 那一整支（两张孙卡）的高度都算进 b 的位置里
    expect(spread.get("c")!.y - (spread.get("b")!.y + own("b", map))).toBeGreaterThan(26);
    // 收起态：b 只按自己那一行占位，留白回到 rowGap
    expect(tight.get("c")!.y - (tight.get("b")!.y + own("b", map))).toBe(26);
    expect(tight.get("b")!.y - (tight.get("a")!.y + own("a", map))).toBe(26);
  });

  it("收起的那一支停靠在父卡右边一列，不飞远", () => {
    const map = foldedTree();
    const pos = tidyLayout(map, { collapsed: { b: true } });
    const b = pos.get("b")!;
    const b1 = pos.get("b1")!;
    const b2 = pos.get("b2")!;

    expect(b1.x).toBe(700); // 父卡列 + 320
    expect(b1.y).toBeGreaterThanOrEqual(pos.get("a")!.y);
    expect(b2.y + own("b2", map)).toBeLessThanOrEqual(pos.get("c")!.y + own("c", map));
    // 停靠块整支以父卡为中心
    expect(Math.abs((b1.y + b2.y + own("b2", map)) / 2 - (b.y + own("b", map) / 2))).toBeLessThan(1);
  });

  it("视图态展开覆盖旧数据上的收起标记", () => {
    const map = foldedTree();
    map.nodes.find((n) => n.id === "b")!.isCollapsed = true;
    const folded = tidyLayout(map);
    const forced = tidyLayout(map, { collapsed: { b: false } });
    expect(forced.get("c")!.y > folded.get("c")!.y).toBe(true);
  });

  it("收起标记走节点上的旧数据", () => {
    const map = foldedTree();
    map.nodes.find((n) => n.id === "b")!.isCollapsed = true;
    const pos = tidyLayout(map);
    expect(pos.get("c")!.y - (pos.get("b")!.y + own("b", map))).toBe(26);
  });

  it("有实测尺寸就按实测排，留白不吃估算误差", () => {
    const map = foldedTree();
    const pos = tidyLayout(map, {
      collapsed: { b: true },
      sizes: { a: { w: 200, h: 80 }, b: { w: 200, h: 80 } },
    });
    expect(pos.get("b")!.y - (pos.get("a")!.y + 80)).toBe(26);
    expect(pos.get("c")!.y - (pos.get("b")!.y + 80)).toBe(26);
    // 没量到的卡（折叠藏起来的）退回估算，不影响可见那一列的节奏
    expect(pos.get("b1")!.y).toBeGreaterThan(pos.get("a")!.y);
  });
});

describe("collidesOnReveal 展开补位判定", () => {
  function parked(withGrandKid: boolean) {
    const nodes: MapDoc["nodes"] = [
      { id: "root", text: "中心", x: 60, y: 147, raw: 1 },
      { id: "a", text: "要点一", x: 380, y: 60 },
      { id: "b", text: "要点二", x: 380, y: 122, foldable: 1 },
      { id: "c", text: "要点三", x: 380, y: 215 },
      // b 收起时停靠在这一列的两张卡
      { id: "b1", text: "展开句一", x: 700, y: 91 },
      { id: "b2", text: "展开句二", x: 700, y: 153 },
    ];
    const links: MapDoc["links"] = [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "root", to: "c" },
      { from: "b", to: "b1" },
      { from: "b", to: "b2" },
    ];
    if (withGrandKid) {
      nodes.push({ id: "c1", text: "要点三的展开句", x: 700, y: 184 });
      links.push({ from: "c", to: "c1" });
    }
    return { nodes, links };
  }

  const collapsed = { b: true };

  it("这一支展开后下面还有地方就不碰撞", () => {
    const map = parked(false);
    const merged = withCollapsedView(map, collapsed);
    const hidden = hiddenByCollapse(merged);
    expect([...hidden].sort()).toEqual(["b1", "b2"]);
    expect(collidesOnReveal(merged, hidden, new Set(["b1", "b2"]))).toBe(false);
  });

  it("展开会压到仍可见的卡时报碰撞", () => {
    const map = parked(true);
    const merged = withCollapsedView(map, collapsed);
    const hidden = hiddenByCollapse(merged);
    // b2（153~189）与仍可见的 c1（184~220）同一列且首尾交叠
    expect(collidesOnReveal(merged, hidden, new Set(["b1", "b2"]))).toBe(true);
    // 同一次判定里，被别的折叠点藏起来的卡不算挡路
    expect(collidesOnReveal(merged, hidden, new Set(["b1"]))).toBe(false);
  });
});

describe("suggestChildPosition 新卡落位", () => {
  it("放在父卡右边，第一张子卡不压父卡", () => {
    const map: MapDoc = {
      nodes: [{ id: "p", text: "父卡", x: 60, y: 100 }],
      links: [],
    };
    const pos = suggestChildPosition(map, "p");
    expect(pos.x).toBe(380);
    expect(pos.y).toBeGreaterThanOrEqual(100);
  });

  it("排到已有子卡下面", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "父卡", x: 60, y: 100 },
        { id: "c1", text: "子卡一", x: 380, y: 100 },
      ],
      links: [{ from: "p", to: "c1" }],
    };
    const pos = suggestChildPosition(map, "p");
    expect(pos.x).toBe(380);
    expect(pos.y > 100 + estimateNodeHeight(map.nodes[1]!)).toBe(true);
  });

  it("避开该列已有的无关卡片", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "父卡", x: 60, y: 100 },
        { id: "x", text: "挡路卡", x: 380, y: 120 },
      ],
      links: [],
    };
    const pos = suggestChildPosition(map, "p");
    expect(pos.y >= 120 + estimateNodeHeight(map.nodes[1]!)).toBe(true);
  });

  it("父卡不存在返回 0,0", () => {
    expect(suggestChildPosition({ nodes: [], links: [] }, "ghost")).toEqual({ x: 0, y: 0 });
  });
});

describe("suggestSiblingPosition 同级落位", () => {
  it("有父节点时跟着父节点的子列", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "父卡", x: 60, y: 100 },
        { id: "c1", text: "子卡一", x: 380, y: 100 },
      ],
      links: [{ from: "p", to: "c1" }],
    };
    const pos = suggestSiblingPosition(map, "c1");
    expect(pos.x).toBe(380);
    expect(pos.y > 100).toBe(true);
  });

  it("没有父节点时放在自己下方同列", () => {
    const map: MapDoc = {
      nodes: [{ id: "r", text: "独立卡", x: 60, y: 100 }],
      links: [],
    };
    const pos = suggestSiblingPosition(map, "r");
    expect(pos.x).toBe(60);
    expect(pos.y > 100 + estimateNodeHeight(map.nodes[0]!)).toBe(true);
  });
});
