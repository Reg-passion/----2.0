/** 落位建议：展开找空位、新卡落位、同级落位 */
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

  it("父卡比独子高时，独子在块内居中：避让障碍按居中后的 y 算（B1）", () => {
    // 父卡高 116、独子高 36：居中后子卡上沿在父卡中线 −18 处
    const sizes = { root: { w: 120, h: 116 }, k1: { w: 120, h: 36 } };
    const H = 36;
    const ox = 500 + 120 + 48; // 子列左沿
    const block = H * 2 + 26;
    const idealY = 300 + 116 / 2 - block / 2;
    const top = idealY + H / 2; // 父卡块顶到根卡 y 的差
    const y = top + (116 - H) / 2; // 居中后的 k1 上沿
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 500, y: 300, raw: 1 },
        { id: "k1", text: "一", x: ox, y: 40 },
        { id: "k2", text: "二", x: ox, y: 620 },
        // 这张卡正好压在「居中后」k1 的位子上；按旧版「顶对齐」算出来的位子差 40 像素，
        // 旧版会以为这里空着，把 k1 放到这张卡身上
        { id: "bk", text: "挡", x: ox, y },
      ],
      links: [{ from: "root", to: "k1" }, { from: "root", to: "k2" }],
    };
    const pos = placeRevealedBranch(
      map,
      "root",
      new Set(["k1", "k2"]),
      new Set(),
      sizes,
    );
    // 不管落到哪，至少不能压住看得见的 bk
    const k1 = pos.get("k1")!;
    const overlapsBk = k1.y < y + 36 && k1.y + H > y;
    expect(overlapsBk).toBe(false);
  });
});

describe("suggestChildPosition 新卡落位", () => {
  it("放在父卡右边，第一张子卡不压父卡", () => {
    const map: MapDoc = {
      nodes: [{ id: "p", text: "父卡", x: 60, y: 100 }],
      links: [],
    };
    const pos = suggestChildPosition(map, "p");
    // 列口径跟 tidyLayout 一样：父卡那一列右沿 60+52=112，
    // 缝 = max(columnGap 320 - 新卡列宽 120, MIN_COL_GAP 70) = 200 → 312
    expect(pos.x).toBe(312);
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
    // 父卡已经有子卡：新卡跟已有子卡同一列（列内齐左沿）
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
    expect(suggestChildPosition(map, "r", { mode: "radial" }).x).toBe(652);
    // 不传档位 = 放射档（跟 tidyLayout 不传 mode 同一档）：左支的子卡继续往左
    expect(suggestChildPosition(map, "l").x).toBe(-720);
  });

  it("放射档：列宽只数同侧兄弟，左列的宽卡不把右列的落位撑宽（C11）", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "l", text: "左支", x: -600, y: 0 },
        { id: "r", text: "右支", x: 400, y: 0 },
      ],
      links: [
        { from: "root", to: "l" },
        { from: "root", to: "r" },
      ],
    };
    const sizes = { l: { w: 300, h: 36 }, r: { w: 120, h: 36 } };
    // 父卡 r 自己占一列：列宽 = r 的宽 120（不数不在同侧的 l 的 300），
    // r 的新子卡落在 r 右边 = 400 + 120 + 缝 max(320-120,70)=200 → 720
    // 旧写法把左支宽 300 也算进 columnWidthOf，新子卡会被推到 400+300+70=770
    const r = suggestChildPosition(map, "r", { mode: "radial", sizes });
    expect(r.x).toBe(720);
  });

  it("放射档：不在中心卡树里的散卡新子卡往右长（整理排版把它排到右边），C11", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "stray", text: "散卡", x: -800, y: 500 },
      ],
      links: [],
    };
    // 散卡在中心线左边，但不在中心卡的子卡树里：整理排版 placeStray 从 originX 往右排
    const pos = suggestChildPosition(map, "stray", { mode: "radial" });
    expect(pos.x).toBeGreaterThan(-800);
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
    // 左列整列右对齐：l 估宽 52（左沿 -400，右沿 -348），新卡默认宽 120 → -348 - 120 = -468
    expect(pos.x).toBe(-468);
    expect(pos.y).toBeGreaterThan(0 + estimateNodeHeight(map.nodes[1]!));
  });

  it("放射档：左支兄弟卡宽窄不一时右对齐，跟整理排版的左列口径一致（C11）", () => {
    const map: MapDoc = {
      nodes: [
        { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
        { id: "l", text: "左支", x: -500, y: 0 },
      ],
      links: [{ from: "root", to: "l" }],
    };
    // l 实测宽 200（左沿 -500，右沿 -300）；新兄弟默认宽 120，右沿贴 -300 → 左沿 -420
    const pos = suggestSiblingPosition(map, "l", { mode: "radial", sizes: { l: { w: 200, h: 36 } } });
    expect(pos.x).toBe(-420);
  });

  it("折叠藏起来的子卡不算障碍（B2）", () => {
    // p 的另一个子卡 h 被 p 自己折起来藏住了：它停在 p 下方，看得见的话
    // 新子卡会被它挤到很下面；带上折叠态后应落回紧挨着 p 的位置
    const H = estimateNodeHeight({ text: "子卡" });
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "父卡", x: 60, y: 100 },
        { id: "h", text: "子卡", x: 380, y: 100 + H + 26 },
      ],
      links: [{ from: "p", to: "h" }],
    };
    const withHidden = suggestChildPosition(map, "p", { collapsed: { p: true } });
    expect(withHidden.y).toBeLessThan(100 + H + 26);
    // 不传折叠态时那张藏起来的子卡（x=380，跟新卡同列）也是障碍：新卡得挪到它下面
    expect(suggestChildPosition(map, "p").y).toBeGreaterThanOrEqual(100 + H + 26 + H + 26);
  });

  it("多个父节点时落在自己这一列，不挑第一个父的别的子列", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p1", text: "父一", x: 60, y: 0 },
        { id: "p2", text: "父二", x: 60, y: 400 },
        { id: "c1", text: "兄弟一", x: 380, y: 0 },
        { id: "c", text: "多父子卡", x: 700, y: 0 },
      ],
      links: [
        { from: "p1", to: "c1" },
        { from: "p1", to: "c" },
        { from: "p2", to: "c" },
      ],
    };
    const pos = suggestSiblingPosition(map, "c");
    // 跟「自己这一列」走：不落到第一个父的另一张子卡那一列
    expect(pos.x).toBe(700);
    expect(pos.y > 0).toBe(true);
  });
});
