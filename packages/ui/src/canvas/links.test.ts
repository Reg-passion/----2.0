import { linkEnds, linkPathD, linkPathDOrEmpty, type NodeBox } from "./links.ts";

// ─────────────────────────── 连线几何 ───────────────────────────

describe("linkEnds", () => {
  const a: NodeBox = { x: 0, y: 0, w: 100, h: 40 };
  const b: NodeBox = { x: 300, y: 0, w: 100, h: 40 };

  it("两端都停在卡片边缘（不穿进卡片里）", () => {
    const { p1, p2 } = linkEnds(a, b);
    expect(p1.x).toBe(100);
    expect(p2.x).toBe(300);
    expect(p1.y).toBe(20);
    expect(p2.y).toBe(20);
  });

  it("上下排的时候停在上下的边", () => {
    const top: NodeBox = { x: 0, y: 0, w: 100, h: 40 };
    const bottom: NodeBox = { x: 20, y: 200, w: 100, h: 40 };
    const { p1, p2 } = linkEnds(top, bottom);
    expect(p1.y).toBe(40);
    expect(p2.y).toBe(200);
  });
});

describe("linkPathD", () => {
  const a: NodeBox = { x: 0, y: 0, w: 100, h: 40 };
  const b: NodeBox = { x: 300, y: 0, w: 100, h: 40 };

  it("是一条 M + C 的贝塞尔路径", () => {
    const d = linkPathD(a, b);
    expect(d.startsWith("M")).toBe(true);
    expect(d).toContain("C");
  });

  it("两卡重合时不会算出 NaN", () => {
    const d = linkPathD(a, { ...a });
    expect(d).not.toContain("NaN");
  });
});

// ─────────────────────────── 缺盒子时的连线 ───────────────────────────

describe("linkPathDOrEmpty", () => {
  const a: NodeBox = { x: 0, y: 0, w: 100, h: 40 };
  const b: NodeBox = { x: 300, y: 0, w: 100, h: 40 };

  it("两端都在：和 linkPathD 一样", () => {
    expect(linkPathDOrEmpty(a, b)).toBe(linkPathD(a, b));
  });

  it("缺起点：空 d（这根线不画，不沿用上一帧的）", () => {
    expect(linkPathDOrEmpty(undefined, b)).toBe("");
  });

  it("缺终点：空 d", () => {
    expect(linkPathDOrEmpty(a, undefined)).toBe("");
  });

  it("两端都缺：空 d", () => {
    expect(linkPathDOrEmpty(undefined, undefined)).toBe("");
  });
});
