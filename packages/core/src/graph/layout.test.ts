import {
  estimateNodeHeight,
  roomForReveal,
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

/**
 * 四支一级分支，a 那支最沉（两张孙卡）
 *
 * 分侧按「哪边轻放哪边」：a、d 在右，b、c 在左 —— 同侧才有上下节奏可测。
 */
function radialFold(): MapDoc {
  return {
    nodes: [
      { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
      { id: "a", text: "要点一", x: 300, y: 0, foldable: 1 },
      { id: "b", text: "要点二", x: 300, y: 400 },
      { id: "c", text: "要点三", x: 300, y: 800 },
      { id: "d", text: "要点四", x: 300, y: 1200 },
      { id: "a1", text: "展开句一", x: 600, y: 0 },
      { id: "a2", text: "展开句二", x: 600, y: 100 },
    ],
    links: [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "root", to: "c" },
      { from: "root", to: "d" },
      { from: "a", to: "a1" },
      { from: "a", to: "a2" },
    ],
  };
}

describe("tidyLayout 整图排版（放射）", () => {
  it("根卡钉在原地，一级分支左右分侧", () => {
    const map = tree();
    const pos = tidyLayout(map);
    expect(pos.size).toBe(5);

    const root = pos.get("root")!;
    const a = pos.get("a")!;
    const b = pos.get("b")!;
    const a1 = pos.get("a1")!;
    const b1 = pos.get("b1")!;

    expect(root).toEqual({ x: 0, y: 0 });
    expect(a.x).toBeGreaterThan(root.x); // 轻的那支在右
    expect(b.x).toBeLessThan(root.x); // 另一支翻到左边，图不会堆成一摞
    expect(a1.x).toBeGreaterThan(a.x);
    expect(b1.x).toBeLessThan(b.x);
  });

  it("只有一支的侧面，父子在同一水平线上", () => {
    const map = tree();
    const pos = tidyLayout(map);
    expect(pos.get("a")!.y).toBe(pos.get("root")!.y);
    expect(pos.get("a1")!.y).toBe(pos.get("root")!.y);
  });

  it("父卡垂直居中于整棵子树", () => {
    const map = radialFold();
    const pos = tidyLayout(map);
    const heights = new Map(map.nodes.map((n) => [n.id, estimateNodeHeight(n)] as const));
    const a = pos.get("a")!;
    const a1 = pos.get("a1")!;
    const a2 = pos.get("a2")!;
    const mid = (a1.y + a2.y + heights.get("a2")!) / 2;

    expect(Math.abs(mid - (a.y + heights.get("a")! / 2))).toBeLessThan(1);
  });

  it("同列子树不重叠", () => {
    const map = radialFold();
    const pos = tidyLayout(map);
    const own = (id: string) => estimateNodeHeight(map.nodes.find((n) => n.id === id)!);
    // a 与 d 同在右侧一列
    expect(pos.get("d")!.y).toBeGreaterThanOrEqual(pos.get("a")!.y + own("a"));
    // b 与 c 同在左侧一列
    expect(pos.get("c")!.y).toBeGreaterThanOrEqual(pos.get("b")!.y + own("b"));
  });

  it("打乱原坐标也按连线重新排", () => {
    const map = tree();
    for (const n of map.nodes) {
      n.x = 999;
      n.y = 888;
    }
    const pos = tidyLayout(map);
    const root = pos.get("root")!;
    expect(root).toEqual({ x: 999, y: 888 });
    expect(pos.get("a")!.x).toBeGreaterThan(root.x);
    expect(pos.get("b")!.x).toBeLessThan(root.x);
    expect(pos.get("a1")!.x).toBeGreaterThan(pos.get("a")!.x);
    expect(pos.get("b1")!.x).toBeLessThan(pos.get("b")!.x);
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

  it("散卡不再留在四周：搬到主图下面，从 originX 起排", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "r2", text: "手工摆的卡", x: 900, y: 700 },
      ],
      links: [],
    };
    const pos = tidyLayout(map);
    expect([...pos.keys()].sort()).toEqual(["r1", "r2"]);
    expect(pos.get("r1")).toEqual({ x: 0, y: 0 });
    expect(pos.get("r2")).toEqual({ x: 60, y: 92 });
  });

  it("游离支整支搬到主图下面，按列排开", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "k", text: "中心的孩子", x: 300, y: 0 },
        { id: "free", text: "游离卡", x: 900, y: 700 },
        { id: "free1", text: "游离卡的孩子", x: 1200, y: 700 },
        { id: "free2", text: "游离卡的孙子", x: 1500, y: 700 },
      ],
      links: [
        { from: "r1", to: "k" },
        { from: "r1", to: "free", kind: "relation" },
        { from: "free", to: "free1" },
        { from: "free1", to: "free2" },
      ],
    };
    const pos = tidyLayout(map);
    expect(pos.get("free")).toEqual({ x: 60, y: 92 });
    expect(pos.get("free1")!.x).toBeGreaterThan(pos.get("free")!.x);
    expect(pos.get("free2")!.x).toBeGreaterThan(pos.get("free1")!.x);
  });

  it("游离支里堆在同一处的子卡被排开，不再叠成一坨", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "free", text: "游离卡", x: 1200, y: 300 },
        { id: "a", text: "挤在一起的卡一", x: 1210, y: 306 },
        { id: "b", text: "挤在一起的卡二", x: 1205, y: 312 },
      ],
      links: [
        { from: "r1", to: "free", kind: "relation" },
        { from: "free", to: "a" },
        { from: "free", to: "b" },
      ],
    };
    const pos = tidyLayout(map);
    expect(pos.get("a")!.y).not.toBe(pos.get("b")!.y);
    expect(pos.get("a")!.y).toBeLessThan(pos.get("b")!.y);
    expect(pos.get("a")!.x).toBe(pos.get("b")!.x);
  });

  it("游离支撞上主树时，撞上那张仍按主树排", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "k", text: "中心的孩子", x: 300, y: 0 },
        { id: "free", text: "游离卡", x: 900, y: 700 },
        { id: "shared", text: "两张卡共同的孩子", x: 1200, y: 700 },
      ],
      links: [
        { from: "r1", to: "k" },
        { from: "k", to: "shared" },
        { from: "free", to: "shared" },
      ],
    };
    const pos = tidyLayout(map);
    expect(pos.get("k")!.x).toBe(278);
    expect(pos.get("shared")!.x).toBe(556);
    // 游离支自己搬到主图下面，不再钉在 900,700
    expect(pos.get("free")).toEqual({ x: 60, y: 92 });
  });

  it("游离支里比根卡还高的子卡，不自己当一根", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "s", text: "游离根", x: 1200, y: 60 },
        { id: "s1", text: "摆得比根还高", x: 1200, y: 40 },
        { id: "s2", text: "另一张子卡", x: 1200, y: 100 },
      ],
      links: [
        { from: "s", to: "s1" },
        { from: "s", to: "s2" },
      ],
    };
    const pos = tidyLayout(map);
    // 按上下顺序 s1 排在最前，但它有爹：跟着爹走，不能自己当一根挤到根卡那一列
    expect(pos.get("s")!.x).toBe(60);
    expect(pos.get("s1")!.x).toBe(pos.get("s2")!.x);
    expect(pos.get("s1")!.x).toBeGreaterThan(pos.get("s")!.x);
    expect(pos.get("s1")!.y).toBeLessThan(pos.get("s")!.y);
    expect(pos.get("s")!.y).toBeLessThan(pos.get("s2")!.y);
  });

  it("连点两次整理排版，画面不再左右手互换", () => {
    const map = radialFold();
    const once = tidyLayout(map);
    const moved: MapDoc = {
      nodes: map.nodes.map((n) => ({ ...n, ...once.get(n.id) })),
      links: map.links,
    };
    const twice = tidyLayout(moved);
    for (const [id, p] of once) {
      expect(`${id}:${p.x},${p.y}`).toEqual(`${id}:${twice.get(id)!.x},${twice.get(id)!.y}`);
    }
  });

  it("分支已经摆在两边，整理排版不把谁甩到对面", () => {
    const nodes: MapDoc["nodes"] = [{ id: "root", text: "中心", x: 0, y: 0, raw: 1 }];
    const links: MapDoc["links"] = [];
    const branch = (tag: string, text: string, x: number, y: number, deep: boolean) => {
      nodes.push({ id: tag, text, x, y, ...(deep ? { foldable: 1 } : {}) });
      links.push({ from: "root", to: tag });
      if (!deep) return;
      for (let i = 1; i <= 3; i++) {
        nodes.push({ id: `${tag}${i}`, text: `${text}的展开句${i}`, x: x + (x < 0 ? -320 : 320), y: y + i * 60 });
        links.push({ from: tag, to: `${tag}${i}` });
      }
    };
    // 左边两沉支、右边一张轻卡：按重量摊会把 l1 甩到右边去
    branch("l1", "左支一", -300, 0, true);
    branch("l2", "左支二", -300, 300, true);
    branch("r1", "右支一", 300, 600, false);
    const pos = tidyLayout({ nodes, links });

    expect(pos.get("l1")!.x).toBeLessThan(pos.get("root")!.x);
    expect(pos.get("l2")!.x).toBeLessThan(pos.get("root")!.x);
    expect(pos.get("r1")!.x).toBeGreaterThan(pos.get("root")!.x);
    // 同侧还是按上下顺序排
    expect(pos.get("l1")!.y).toBeLessThan(pos.get("l2")!.y);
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
  /** 四支一级分支：a（两张孙卡）与 d 同在右侧，b、c 在左侧 */
  function foldedMap(collapseA: boolean): MapDoc {
    const map = radialFold();
    if (collapseA) map.nodes.find((n) => n.id === "a")!.isCollapsed = true;
    return map;
  }

  const own = (id: string, map: MapDoc) =>
    Math.round(estimateNodeHeight(map.nodes.find((n) => n.id === id)!));

  it("收起的分支不再把同侧的兄弟顶开", () => {
    const map = foldedMap(false);
    const spread = tidyLayout(map);
    const tight = tidyLayout(map, { collapsed: { a: true } });
    // 展开态：a 那一整支（两张孙卡）的高度都算进 a 的位置里
    expect(spread.get("d")!.y - (spread.get("a")!.y + own("a", map))).toBeGreaterThan(26);
    // 收起态：a 只按自己那一行占位，留白回到 rowGap
    expect(tight.get("d")!.y - (tight.get("a")!.y + own("a", map))).toBe(26);
    expect(tight.get("a")!.y).toBeLessThan(tight.get("d")!.y);
  });

  it("收起的那一支停靠在父卡外侧一列，不飞远", () => {
    const map = foldedMap(true);
    const pos = tidyLayout(map);
    const a = pos.get("a")!;
    const a1 = pos.get("a1")!;
    const a2 = pos.get("a2")!;

    // 右侧支：子卡仍在父卡右边那一列，且两孙子同列
    expect(a1.x).toBeGreaterThan(a.x);
    expect(a1.x).toBeLessThan(a.x + 400);
    expect(a2.x).toBe(a1.x);
    // 停靠块整支以父卡为中心
    expect(Math.abs((a1.y + a2.y + own("a2", map)) / 2 - (a.y + own("a", map) / 2))).toBeLessThan(1);
  });

  it("左侧那一支，收起的子卡往左停靠", () => {
    const map = tree();
    const pos = tidyLayout(map, { collapsed: { b: true } });
    const root = pos.get("root")!;
    const b = pos.get("b")!;
    const b1 = pos.get("b1")!;
    expect(b.x).toBeLessThan(root.x);
    // 藏起来的那一支跟着往左，不会跑到父卡右边
    expect(b1.x).toBeLessThan(b.x);
  });

  it("视图态展开覆盖旧数据上的收起标记", () => {
    const map = foldedMap(true);
    const folded = tidyLayout(map);
    const forced = tidyLayout(map, { collapsed: { a: false } });
    expect(forced.get("d")!.y > folded.get("d")!.y).toBe(true);
  });

  it("收起标记走节点上的旧数据", () => {
    const map = foldedMap(true);
    const pos = tidyLayout(map);
    expect(pos.get("d")!.y - (pos.get("a")!.y + own("a", map))).toBe(26);
  });

  it("有实测尺寸就按实测排，留白不吃估算误差", () => {
    const map = foldedMap(true);
    const pos = tidyLayout(map, {
      collapsed: { a: true },
      sizes: { a: { w: 200, h: 80 }, d: { w: 200, h: 80 } },
    });
    expect(pos.get("d")!.y - (pos.get("a")!.y + 80)).toBe(26);
    // 没量到的卡（折叠藏起来的）退回估算，不影响可见那一列的节奏
    expect(pos.get("a1")!.y).toBeGreaterThan(pos.get("a")!.y - 80);
  });
});

describe("roomForReveal 展开补位", () => {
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

  function reveal(withGrandKid: boolean, ids: string[]) {
    const map = parked(withGrandKid);
    const merged = withCollapsedView(map, collapsed);
    const hidden = hiddenByCollapse(merged);
    return {
      map: merged,
      hidden,
      moved: roomForReveal(merged, hidden, new Set(ids)),
    };
  }

  it("下面还有地方就不挪", () => {
    const { hidden, moved } = reveal(false, ["b1", "b2"]);
    expect([...hidden].sort()).toEqual(["b1", "b2"]);
    expect(moved.size).toBe(0);
  });

  it("压到仍可见的卡时，整支下移到它下面", () => {
    const { moved } = reveal(true, ["b1", "b2"]);
    // b2（153~189）与仍可见的 c1（184~220）同一列且首尾交叠
    expect(moved.get("b1")).toEqual({ x: 700, y: 246 }); // c1 下沿 220 + rowGap 26
    expect(moved.get("b2")).toEqual({ x: 700, y: 308 });
  });

  it("只挪刚露出来的这批，仍可见的一张都不动", () => {
    const { moved } = reveal(true, ["b1", "b2"]);
    expect([...moved.keys()].sort()).toEqual(["b1", "b2"]);
  });

  it("被别的折叠点藏起来的卡不算挡路", () => {
    const { moved } = reveal(true, ["b1"]);
    expect(moved.size).toBe(0);
  });

  it("一路压着好几张时逐张让开，不会只躲第一张", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 60, y: 0, raw: 1 },
        { id: "b", text: "收起的卡", x: 380, y: 0, foldable: 1 },
        { id: "b1", text: "露出来", x: 700, y: 0 },
        { id: "s1", text: "挡路一", x: 700, y: 20 },
        { id: "s2", text: "挡路二", x: 700, y: 60 },
        { id: "s3", text: "挡路三", x: 700, y: 100 },
      ],
      links: [
        { from: "root", to: "b" },
        { from: "b", to: "b1" },
      ],
    };
    const merged = withCollapsedView(map, { b: false });
    const moved = roomForReveal(merged, new Set(), new Set(["b1"]));
    // 三张挡路卡各 36 高，最后一张下沿 136 + rowGap 26
    expect(moved.get("b1")).toEqual({ x: 700, y: 162 });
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
