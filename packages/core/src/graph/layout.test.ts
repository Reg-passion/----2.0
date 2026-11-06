import {
  estimateNodeHeight,
  estimateNodeWidth,
  placeRevealedBranch,
  suggestChildPosition,
  suggestSiblingPosition,
  tidyLayout,
  type TidyMode,
} from "./layout.ts";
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

  it("没有中心卡时，最大的一棵留在原地，小树搬到下面", () => {
    const map: MapDoc = {
      nodes: [
        // 小树排在数组前面：旧逻辑会把它当主图，反倒把大树搬下去
        { id: "small", text: "小树根", x: 1000, y: 1000 },
        { id: "s1", text: "小树子", x: 1300, y: 1000 },
        { id: "big", text: "大树根", x: 0, y: 0 },
        { id: "b1", text: "大树子", x: 300, y: 0 },
        { id: "b1a", text: "大树孙", x: 600, y: 0 },
      ],
      links: [
        { from: "small", to: "s1" },
        { from: "big", to: "b1" },
        { from: "b1", to: "b1a" },
      ],
    };
    const pos = tidyLayout(map);
    expect(pos.get("big")).toEqual({ x: 0, y: 0 });
    expect(pos.get("small")!.x).toBe(60);
    expect(pos.get("small")!.y).toBeGreaterThan(pos.get("big")!.y);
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

/**
 * 一条四层的长句链 + 一张同级短卡
 *
 * 长句卡串成链，正是放射档画成横带、手机上没法读的那个形状。
 */
function chain(): MapDoc {
  const long = (tag: string, n: number) =>
    `${tag}${"、社会主义革命和建设理论与革命军队建设理论".slice(0, n * 6)}`;
  return {
    nodes: [
      { id: "root", text: "中心题干", x: 0, y: 0, raw: 1 },
      { id: "a", text: long("要点一", 4), x: 300, y: 0 },
      { id: "a1", text: long("展开句一", 4), x: 600, y: 0 },
      { id: "a11", text: long("再展开一句", 4), x: 900, y: 0 },
      { id: "b", text: "要点二", x: 300, y: 400 },
    ],
    links: [
      { from: "root", to: "a" },
      { from: "root", to: "b" },
      { from: "a", to: "a1" },
      { from: "a1", to: "a11" },
    ],
  };
}

/** 用户已经手工把一级分支摆到中心卡两边的图 */
function spreadOut(): MapDoc {
  return {
    nodes: [
      { id: "root", text: "中心题干", x: 0, y: 0, raw: 1 },
      { id: "l", text: "左边的支", x: -320, y: -40 },
      { id: "l1", text: "左边支的展开句", x: -640, y: -40 },
      { id: "r", text: "右边的支", x: 320, y: 120 },
      { id: "r1", text: "右边支的展开句", x: 640, y: 120 },
    ],
    links: [
      { from: "root", to: "l" },
      { from: "l", to: "l1" },
      { from: "root", to: "r" },
      { from: "r", to: "r1" },
    ],
  };
}

/** 整张图占多大一块（按估算尺寸，排版自己也是这么量的） */
function extent(map: MapDoc, mode: TidyMode): { w: number; h: number } {
  const pos = tidyLayout(map, { mode });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of map.nodes) {
    const p = pos.get(n.id)!;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + estimateNodeWidth(n));
    maxY = Math.max(maxY, p.y + estimateNodeHeight(n));
  }
  return { w: maxX - minX, h: maxY - minY };
}

describe("tidyLayout 三档形状", () => {
  it("纵向档：子卡在父卡下面，每深一层往右缩进一格", () => {
    const pos = tidyLayout(chain(), { mode: "down" });
    expect(pos.get("root")).toEqual({ x: 0, y: 0 });
    expect(pos.get("a")!.x).toBe(pos.get("root")!.x + 56);
    expect(pos.get("a1")!.x).toBe(pos.get("a")!.x + 56);
    expect(pos.get("a11")!.x).toBe(pos.get("a1")!.x + 56);
    expect(pos.get("a")!.y).toBeGreaterThan(pos.get("root")!.y);
    expect(pos.get("a1")!.y).toBeGreaterThan(pos.get("a")!.y);
  });

  it("纵向档：兄弟整支排完才轮到下一张，不并排挤", () => {
    const pos = tidyLayout(chain(), { mode: "down" });
    // b 是 root 的第二个孩子，要等 a 那一整支（含三层子孙）排完
    expect(pos.get("b")!.x).toBe(pos.get("a")!.x);
    expect(pos.get("b")!.y).toBeGreaterThan(pos.get("a11")!.y);
  });

  it("纵向档把长句链压回竖幅，不再是一条横带", () => {
    const map = chain();
    const wide = extent(map, "radial");
    const tall = extent(map, "down");
    expect(tall.w * 2 < wide.w).toBe(true);
    expect(tall.h > wide.h).toBe(true);
  });

  it("纵向档：收起的卡只占自己那一行，藏起来的一支停在它下面", () => {
    const map = radialFold();
    const pos = tidyLayout(map, { mode: "down", collapsed: { a: true } });
    expect(pos.get("a1")!.x).toBe(pos.get("a")!.x + 56);
    expect(pos.get("a1")!.y).toBeGreaterThan(pos.get("a")!.y);
    // b 紧跟在 a 那一行下面，只留兄弟缝；a 展开时才被整支顶开
    const foldedGap = pos.get("b")!.y - (pos.get("a")!.y + estimateNodeHeight(map.nodes[1]!));
    expect(foldedGap).toBe(26);
    const open = tidyLayout(map, { mode: "down" });
    expect(open.get("b")!.y - (open.get("a")!.y + estimateNodeHeight(map.nodes[1]!))).toBeGreaterThan(
      foldedGap,
    );
  });

  it("纵向档：连点两次整理排版，位置一个都不再动", () => {
    const map = chain();
    const once = tidyLayout(map, { mode: "down" });
    const moved: MapDoc = {
      nodes: map.nodes.map((n) => ({ ...n, ...once.get(n.id) })),
      links: map.links,
    };
    const twice = tidyLayout(moved, { mode: "down" });
    for (const [id, p] of once) {
      expect(`${id}:${p.x},${p.y}`).toEqual(`${id}:${twice.get(id)!.x},${twice.get(id)!.y}`);
    }
  });

  it("纵向档：游离小支搬到主图下面，从 originX 起排", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r1", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "k", text: "中心的孩子", x: 300, y: 0 },
        { id: "free", text: "游离卡", x: 900, y: 700 },
        { id: "free1", text: "游离卡的孩子", x: 950, y: 700 },
      ],
      links: [
        { from: "r1", to: "k" },
        { from: "r1", to: "free", kind: "relation" },
        { from: "free", to: "free1" },
      ],
    };
    const pos = tidyLayout(map, { mode: "down" });
    expect(pos.get("free")!.x).toBe(60); // originX：游离支从这一列起排
    expect(pos.get("free")!.y).toBeGreaterThan(pos.get("k")!.y); // 搬到主图下面
    expect(pos.get("free1")!.x).toBe(pos.get("free")!.x + 56);
    expect(pos.get("free1")!.y).toBeGreaterThan(pos.get("free")!.y);
  });

  it("从左到右档：一级分支全挂在中心卡右边", () => {
    const pos = tidyLayout(radialFold(), { mode: "right" });
    for (const id of ["a", "b", "c", "d"]) {
      expect(pos.get(id)!.x).toBeGreaterThan(pos.get("root")!.x);
    }
    // 纵向节奏还在：四支按上下顺序排
    expect(pos.get("a")!.y).toBeLessThan(pos.get("b")!.y);
    expect(pos.get("b")!.y).toBeLessThan(pos.get("c")!.y);
    expect(pos.get("c")!.y).toBeLessThan(pos.get("d")!.y);
  });

  it("从左到右档：分支已经摊在两边时，切档把左边那一支搬到右边", () => {
    const pos = tidyLayout(spreadOut(), { mode: "right" });
    expect(pos.get("l")!.x).toBeGreaterThan(pos.get("root")!.x);
    expect(pos.get("r")!.x).toBeGreaterThan(pos.get("root")!.x);
    // 搬过来的那一支，子卡也跟着往右长，不再镜像成左列
    expect(pos.get("l1")!.x).toBeGreaterThan(pos.get("l")!.x);
    // keepSides 仍是逃生口：只取 y 的调用不该被切档牵着改边
    const forced = tidyLayout(spreadOut(), { mode: "right", keepSides: true });
    expect(forced.get("l")!.x).toBeLessThan(forced.get("root")!.x);
  });

  it("放射档仍护着原有两侧，切档前后不是同一张图", () => {
    const radial = tidyLayout(spreadOut());
    expect(radial.get("l")!.x).toBeLessThan(radial.get("root")!.x);
    expect(radial.get("r")!.x).toBeGreaterThan(radial.get("root")!.x);
    // 两边都摊开的图，放射和从左到右必须排出不同形状，否则菜单按下去没反应
    const right = tidyLayout(spreadOut(), { mode: "right" });
    expect(right.get("l")!.x).toBeGreaterThan(radial.get("l")!.x);
  });

  it("不传 mode 仍是放射：一级分支会摊到左右两边", () => {
    const pos = tidyLayout(radialFold());
    const xs = ["a", "b", "c", "d"].map((id) => Math.sign(pos.get(id)!.x - pos.get("root")!.x));
    expect(xs.filter((s) => s > 0).length).toBeGreaterThan(0);
    expect(xs.filter((s) => s < 0).length).toBeGreaterThan(0);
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

describe("placeRevealedBranch 展开找空位", () => {
  /** 父卡手工摆在 (500,300)，两张藏着的子卡散在远处；可选一张压在理想位上的卡 */
  function parked(withBlocker: "none" | "visible" | "hidden") {
    const H = estimateNodeHeight({ text: "一" });
    const nodes: MapDoc["nodes"] = [
      { id: "root", text: "中", x: 500, y: 300, raw: 1 },
      { id: "k1", text: "一", x: 900, y: 40 },
      { id: "k2", text: "二", x: 900, y: 620 },
    ];
    const links: MapDoc["links"] = [
      { from: "root", to: "k1" },
      { from: "root", to: "k2" },
    ];
    const rw = estimateNodeWidth(nodes[0]!);
    const block = H * 2 + 26; // 两张叶子卡摞起来的块高
    const idealY = 300 + H / 2 - block / 2;
    const idealX = 500 + rw + 48;
    if (withBlocker !== "none") nodes.push({ id: "bk", text: "挡", x: idealX, y: idealY });
    return {
      nodes,
      links,
      revealed: new Set(["k1", "k2"]),
      hidden: withBlocker === "hidden" ? new Set<string>(["bk"]) : new Set<string>(),
      idealX,
      idealY,
      H,
    };
  }
  const run = (f: ReturnType<typeof parked>) =>
    placeRevealedBranch({ nodes: f.nodes, links: f.links }, "root", f.revealed, f.hidden);

  it("父卡不动，子级贴它右侧排成一列，按原来 y 的上下顺序", () => {
    const f = parked("none");
    const pos = run(f);
    expect(pos.has("root")).toBe(false);
    expect(pos.get("k1")!.x).toBe(f.idealX);
    expect(pos.get("k2")!.x).toBe(f.idealX);
    expect(pos.get("k1")!.y).toBe(f.idealY);
    expect(pos.get("k2")!.y).toBe(f.idealY + f.H + 26);
    expect(pos.get("k1")!.y).toBeLessThan(300); // 一张在父卡行上方、一张在下方
    expect(pos.get("k2")!.y).toBeGreaterThan(300);
  });

  it("理想位被看得见的卡压着：上下就近挪，让到刚好不压", () => {
    const f = parked("visible");
    const pos = run(f);
    // 先试上两步都会让 k2 撞上障碍，往下两步放下了
    expect(pos.get("k1")!.y).toBe(f.idealY + 68);
    expect(pos.get("k1")!.y).toBeGreaterThan(f.idealY + 36); // 整支到了障碍卡下面
  });

  it("压着的是藏着的卡就不算障碍，照旧落理想位", () => {
    const f = parked("hidden");
    expect(run(f).get("k1")!.y).toBe(f.idealY);
  });

  it("孙卡跟着往右一列，同一行不叠", () => {
    const f = parked("none");
    f.nodes.push({ id: "k11", text: "展开句", x: 1300, y: 100 });
    f.links.push({ from: "k1", to: "k11" });
    f.revealed.add("k11");
    const pos = run(f);
    const w1 = estimateNodeWidth(f.nodes[1]!);
    expect(pos.get("k11")!.x).toBe(pos.get("k1")!.x + w1 + 48);
    expect(pos.get("k11")!.y).toBe(pos.get("k1")!.y);
  });

  it("给了实测尺寸就按实测排：块高、居中、行缝全认量出来的，不认文字估的", () => {
    const f = parked("none");
    // 实测和估算差得远（真卡一行 30、长卡三行 71，估算一律 +16 的皮），
    // 只认估算的话缝会多出几像素、整支还会从父卡中线飘开——展开时看着就是「留白忽大忽小」
    const sizes = { root: { w: 100, h: 40 }, k1: { w: 120, h: 20 }, k2: { w: 120, h: 80 } };
    const pos = placeRevealedBranch(
      { nodes: f.nodes, links: f.links },
      "root",
      f.revealed,
      f.hidden,
      sizes,
    );
    expect(pos.get("k1")!.x).toBe(648); // 500 + 实测宽 100 + 列缝 48
    expect(pos.get("k1")!.y).toBe(257); // 父卡中线 320 − 实测块高 126 的一半
    expect(pos.get("k2")!.y).toBe(303); // 257 + 实测 20 + 行缝 26
    expect(pos.get("k2")!.y - (pos.get("k1")!.y + sizes.k1.h)).toBe(26);
  });

  it("放射档：左侧分支展开往左排，不再翻到中心右边", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "l", text: "左支", x: -400, y: 0 },
        { id: "k1", text: "藏一", x: -700, y: 0 },
        { id: "k2", text: "藏二", x: -700, y: 100 },
      ],
      links: [
        { from: "root", to: "l" },
        { from: "l", to: "k1" },
        { from: "l", to: "k2" },
      ],
    };
    const pos = placeRevealedBranch(
      map,
      "l",
      new Set(["k1", "k2"]),
      new Set(),
      undefined,
      "radial",
    );
    // 子列整列右对齐着往左排：右沿贴父卡左侧 48 像素缝
    const w1 = estimateNodeWidth(map.nodes[2]!);
    const w2 = estimateNodeWidth(map.nodes[3]!);
    expect(pos.get("k1")!.x).toBe(-400 - 48 - w1);
    expect(pos.get("k2")!.x).toBe(-400 - 48 - w2);
    expect(pos.get("k2")!.y).toBeGreaterThan(pos.get("k1")!.y);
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

  it("给实测尺寸就按实测避让：矮胖卡估出来薄，落位不能压在它身上", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "父", x: 0, y: 0 },
        { id: "k", text: "看着短", x: 300, y: 0 },
      ],
      links: [{ from: "p", to: "k" }],
    };
    const estimated = suggestChildPosition(map, "p");
    const measured = suggestChildPosition(map, "p", { sizes: { k: { w: 120, h: 260 } } });
    // 量出来 260 高的那张，底边在 260；估算只当它一行
    expect(measured.y).toBeGreaterThanOrEqual(260 + 24);
    expect(measured.y - estimated.y).toBeGreaterThan(100);
  });

  it("纵向档：新子卡落在父卡下方、缩进一列", () => {
    const map: MapDoc = {
      nodes: [{ id: "p", text: "父卡", x: 60, y: 100 }],
      links: [],
    };
    const pos = suggestChildPosition(map, "p", { mode: "down" });
    expect(pos.x).toBe(116); // 60 + 缩进 56
    expect(pos.y).toBe(100 + estimateNodeHeight(map.nodes[0]!) + 52); // 父卡下沿 + 下缝
  });

  it("放射档：左支的新子卡继续往左，右支仍在右边", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "l", text: "左支", x: -400, y: 0 },
        { id: "r", text: "右支", x: 400, y: 0 },
      ],
      links: [
        { from: "root", to: "l" },
        { from: "root", to: "r" },
      ],
    };
    expect(suggestChildPosition(map, "l", { mode: "radial" }).x).toBe(-720);
    expect(suggestChildPosition(map, "r", { mode: "radial" }).x).toBe(720);
    // 默认（从左到右）保持旧行为：左支的子卡也放右边
    expect(suggestChildPosition(map, "l").x).toBe(-80);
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

  it("放射档：左支加兄弟卡留在左列，不甩到右边", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "l", text: "左支", x: -400, y: 0 },
      ],
      links: [{ from: "root", to: "l" }],
    };
    const pos = suggestSiblingPosition(map, "l", { mode: "radial" });
    expect(pos.x).toBe(-400);
    expect(pos.y).toBeGreaterThan(0 + estimateNodeHeight(map.nodes[1]!));
  });
});
