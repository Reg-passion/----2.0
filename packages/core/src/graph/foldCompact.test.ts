import { compactSiblingsAfterFold } from "./layout.ts";
import type { MapDoc } from "../model/db.ts";

function sizes(map: MapDoc): Map<string, { w: number; h: number }> {
  return new Map(map.nodes.map((n) => [n.id, { w: 100, h: 40 }]));
}

function base(): MapDoc {
  return {
    nodes: [
      { id: "root", text: "中心", x: 0, y: 0, raw: 1 },
      { id: "a", text: "要点一", x: 300, y: 0 },
      { id: "a1", text: "展开一", x: 600, y: 0 },
      { id: "a2", text: "展开二", x: 600, y: 100 },
      { id: "b", text: "要点二", x: 300, y: 300 },
      { id: "c", text: "要点三", x: 300, y: 500 },
      { id: "d", text: "左侧要点", x: -300, y: 300 },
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

describe("折叠后合拢同侧兄弟", () => {
  it("同一侧排在下方的兄弟整组上移，贴到折叠卡下沿 + 缝", () => {
    const map = base();
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a: true },
      sizes: sizes(map),
    });
    // 折叠卡下沿 40，留 26 的缝 → b 落到 66；c 跟 b 的相对间距不变
    expect(moved.get("b")).toEqual({ x: 300, y: 66 });
    expect(moved.get("c")).toEqual({ x: 300, y: 266 });
    expect(moved.size).toBe(2);
  });

  it("父卡、收起卡自己、另一侧兄弟和横向坐标都不动", () => {
    const map = base();
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a: true },
      sizes: sizes(map),
    });
    expect(moved.has("root")).toBe(false);
    expect(moved.has("a")).toBe(false);
    expect(moved.has("d")).toBe(false);
    expect(moved.get("b")?.x).toBe(300);
  });

  it("兄弟落在旧子树占过的空档里也照样收上来", () => {
    const map = base();
    map.nodes.find((n) => n.id === "b")!.y = 100;
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a: true },
      sizes: sizes(map),
    });
    // 旧子树的空档（a1/a2 占过的 0~140）收起来就没了，b 贴着折叠卡往上收
    expect(moved.get("b")).toEqual({ x: 300, y: 66 });
    expect(moved.get("c")).toEqual({ x: 300, y: 466 });
  });

  it("和折叠卡本身咬在一起的兄弟不硬拆", () => {
    const map = base();
    map.nodes.find((n) => n.id === "b")!.y = 10;
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a: true },
      sizes: sizes(map),
    });
    expect(moved.has("b")).toBe(false);
    // c 被这张没动的 b 挡住，只收到 b 下面
    expect(moved.get("c")).toEqual({ x: 300, y: 76 });
  });

  it("上方有卡挡路时宁可少收，也不压卡", () => {
    const map = base();
    map.nodes.push({ id: "o", text: "挡路卡", x: 300, y: 160 });
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a: true },
      sizes: sizes(map),
    });
    // 挡路卡下沿 200 + 26 的缝 → b 最多上移到 226
    expect(moved.get("b")).toEqual({ x: 300, y: 226 });
    expect(moved.get("c")).toEqual({ x: 300, y: 426 });
  });

  it("嵌套收起藏起来的后代不挡收拢", () => {
    const map = base();
    map.nodes.find((n) => n.id === "a1")!.y = 100;
    map.nodes.find((n) => n.id === "a2")!.y = 500;
    // a2 挂到 a1 下面，收起的 a1 会把它一起藏掉
    map.links.find((l) => l.to === "a2")!.from = "a1";
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { a1: true, a: true },
      sizes: sizes(map),
    });
    expect(moved.get("b")).toEqual({ x: 300, y: 66 });
  });

  it("兄弟自己藏着的后代跟着整支一起挪", () => {
    const map = base();
    map.nodes.push({ id: "b1", text: "二之一", x: 600, y: 300 });
    map.nodes.push({ id: "b2", text: "二之二", x: 900, y: 300 });
    map.links.push({ from: "b", to: "b1" }, { from: "b1", to: "b2" });
    const moved = compactSiblingsAfterFold(map, "a", {
      after: { b1: true, a: true },
      sizes: sizes(map),
    });
    expect(moved.get("b")).toEqual({ x: 300, y: 66 });
    expect(moved.get("b1")).toEqual({ x: 600, y: 66 });
    expect(moved.get("b2")).toEqual({ x: 900, y: 66 });
  });

  it("收起最后一张兄弟时下面没东西可收", () => {
    const map = base();
    const moved = compactSiblingsAfterFold(map, "c", {
      after: { c: true },
      sizes: sizes(map),
    });
    expect(moved.size).toBe(0);
  });

  it("没有父卡的根卡收起时不动别人", () => {
    const map = base();
    const moved = compactSiblingsAfterFold(map, "root", {
      after: { root: true },
      sizes: sizes(map),
    });
    expect(moved.size).toBe(0);
  });
});
