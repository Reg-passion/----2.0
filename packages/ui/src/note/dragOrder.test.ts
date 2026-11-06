import { dropIndexForFilteredRow } from "./dragOrder.ts";

const MODEL = ["A", "B", "C", "D", "E"];

describe("筛选列表的拖拽落点", () => {
  it("可见位置没动：轻点手柄回原位，不跨过隐藏卡", () => {
    // 屏上只有 [B, D]，B 在库里的下标是 1；旧算法会返回 2，把 B 挪到看不见的 C 后面
    expect(dropIndexForFilteredRow(MODEL, ["B", "D"], "B", 0, 0)).toBe(1);
    expect(dropIndexForFilteredRow(MODEL, ["B", "D"], "D", 1, 1)).toBe(3);
  });

  it("无筛选时原位也是原位", () => {
    expect(dropIndexForFilteredRow(MODEL, MODEL, "C", 2, 2)).toBe(2);
  });

  it("筛选下往下拖：落点按摘掉自己之后算", () => {
    // [B, D] 拖成 [D, B]
    expect(dropIndexForFilteredRow(MODEL, ["D", "B"], "B", 1, 0)).toBe(3);
  });

  it("筛选下往上拖：只越过可见的那张", () => {
    // [B, D] 拖成 [D, B]，D 落到 B 前
    expect(dropIndexForFilteredRow(MODEL, ["D", "B"], "D", 0, 1)).toBe(1);
  });

  it("筛选下拖到最前", () => {
    // [C, A] 拖成 [A, C]
    expect(dropIndexForFilteredRow(["A", "B", "C"], ["A", "C"], "A", 0, 1)).toBe(1);
  });

  it("无筛选往下拖一位", () => {
    // [A, B, C] 拖成 [B, A, C]
    expect(dropIndexForFilteredRow(["A", "B", "C"], ["B", "A", "C"], "A", 1, 0)).toBe(1);
  });

  it("筛到只剩一张：原位不动", () => {
    expect(dropIndexForFilteredRow(MODEL, ["B"], "B", 0, 0)).toBe(1);
  });

  it("找不到卡 / 行不在列表里：不挪", () => {
    expect(dropIndexForFilteredRow(MODEL, ["B"], "Z", 0, 0)).toBe(-1);
    expect(dropIndexForFilteredRow(MODEL, [], "B", -1, 0)).toBe(1);
  });
});
