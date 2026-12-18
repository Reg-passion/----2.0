import {
  expandRect,
  parseRadius,
  parseRadii,
  pickHit,
  rectContains,
  shapeContains,
  shapeCornerCut,
  sticksOut,
  uniformRadii,
  unionRect,
  type HitCandidate,
  type HitShape,
  type ScreenRect,
} from "./hit.ts";

// ─────────────────────────── 圆角与矩形 ───────────────────────────

describe("parseRadius", () => {
  it("px 直接用", () => {
    expect(parseRadius("6px", 100, 40)).toEqual({ rx: 6, ry: 6 });
  });

  it("百分比按盒子宽高算", () => {
    expect(parseRadius("50%", 100, 40)).toEqual({ rx: 50, ry: 20 });
  });

  it("两个值分别给水平与垂直半径", () => {
    expect(parseRadius("6px 10px", 100, 40)).toEqual({ rx: 6, ry: 10 });
  });

  it("写坏的值退回 0（当直角处理）", () => {
    expect(parseRadius("", 100, 40)).toEqual({ rx: 0, ry: 0 });
  });
});

describe("parseRadii", () => {
  it("一个值：四角一样", () => {
    expect(parseRadii("6px", 100, 40)).toEqual([
      { rx: 6, ry: 6 },
      { rx: 6, ry: 6 },
      { rx: 6, ry: 6 },
      { rx: 6, ry: 6 },
    ]);
  });

  it("百分比按盒宽盒高算", () => {
    expect(parseRadii("50%", 100, 40)).toEqual([
      { rx: 50, ry: 20 },
      { rx: 50, ry: 20 },
      { rx: 50, ry: 20 },
      { rx: 50, ry: 20 },
    ]);
  });

  it("两个值：水平半径 / 垂直半径，四角一样", () => {
    expect(parseRadii("6px 10px", 100, 40)).toEqual([
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
    ]);
  });

  it("三个值：左上 / 右上 / 右下，左下跟右上一样", () => {
    expect(parseRadii("6px 8px 10px", 100, 40)).toEqual([
      { rx: 6, ry: 6 },
      { rx: 8, ry: 8 },
      { rx: 10, ry: 10 },
      { rx: 8, ry: 8 },
    ]);
  });

  it("四个值：左上 / 右上 / 右下 / 左下", () => {
    expect(parseRadii("1px 2px 3px 4px", 100, 40)).toEqual([
      { rx: 1, ry: 1 },
      { rx: 2, ry: 2 },
      { rx: 3, ry: 3 },
      { rx: 4, ry: 4 },
    ]);
  });

  it("斜杠写法：水平 / 垂直分开给", () => {
    expect(parseRadii("6px / 10px", 100, 40)).toEqual([
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
      { rx: 6, ry: 10 },
    ]);
  });

  it("写坏的值退回直角", () => {
    expect(parseRadii("", 100, 40)).toEqual([
      { rx: 0, ry: 0 },
      { rx: 0, ry: 0 },
      { rx: 0, ry: 0 },
      { rx: 0, ry: 0 },
    ]);
  });
});

describe("rectContains", () => {
  const rect: ScreenRect = { left: 10, top: 20, right: 110, bottom: 60 };

  it("里面算命中", () => {
    expect(rectContains(rect, 50, 30)).toBe(true);
  });

  it("边上算命中（浏览器把边界算在里面）", () => {
    expect(rectContains(rect, 10, 20)).toBe(true);
  });

  it("外面不算命中", () => {
    expect(rectContains(rect, 9, 30)).toBe(false);
  });
});

describe("expandRect / unionRect", () => {
  it("向外扩一圈", () => {
    expect(expandRect({ left: 0, top: 0, right: 10, bottom: 10 }, 5)).toEqual({
      left: -5,
      top: -5,
      right: 15,
      bottom: 15,
    });
  });

  it("并集取四个边的极值", () => {
    const a: ScreenRect = { left: 0, top: 0, right: 10, bottom: 10 };
    const b: ScreenRect = { left: 20, top: -5, right: 30, bottom: 4 };
    expect(unionRect(a, b)).toEqual({ left: 0, top: -5, right: 30, bottom: 10 });
  });

  it("并集接 null 时返回自己", () => {
    const a: ScreenRect = { left: 1, top: 2, right: 3, bottom: 4 };
    expect(unionRect(null, a)).toEqual(a);
  });
});

describe("sticksOut", () => {
  const box: ScreenRect = { left: 0, top: 0, right: 100, bottom: 40 };

  it("完全在卡里面：不算外挂", () => {
    expect(sticksOut({ left: 10, top: 10, right: 50, bottom: 30 }, box)).toBe(false);
  });

  it("跟卡盒子一样大：也不算外挂", () => {
    expect(sticksOut({ ...box }, box)).toBe(false);
  });

  it("伸到卡右边外（折叠签那种）：算外挂", () => {
    expect(sticksOut({ left: 100, top: 30, right: 122, bottom: 44 }, box)).toBe(true);
  });

  it("伸到卡左边外（子图签那种）：算外挂", () => {
    expect(sticksOut({ left: -40, top: -1, right: 0, bottom: 13 }, box)).toBe(true);
  });
});

// ─────────────────────────── 圆角矩形命中 ───────────────────────────

describe("shapeContains", () => {
  const shape: HitShape = {
    rect: { left: 0, top: 0, right: 100, bottom: 40 },
    radii: uniformRadii({ rx: 8, ry: 8 }),
  };

  it("中间命中", () => {
    expect(shapeContains(shape, 50, 20)).toBe(true);
  });

  it("圆角缺口里不命中（浏览器那儿也是空的）", () => {
    expect(shapeContains(shape, 1, 1)).toBe(false);
  });

  it("圆角弧线内侧命中", () => {
    expect(shapeContains(shape, 8, 2)).toBe(true);
  });

  it("矩形外面不命中", () => {
    expect(shapeContains(shape, 120, 20)).toBe(false);
  });

  it("直角矩形没有缺口", () => {
    const square: HitShape = {
      rect: { left: 0, top: 0, right: 10, bottom: 10 },
      radii: uniformRadii({ rx: 0, ry: 0 }),
    };
    expect(shapeContains(square, 0, 0)).toBe(true);
  });
});

describe("shapeCornerCut", () => {
  const shape: HitShape = {
    rect: { left: 0, top: 0, right: 100, bottom: 40 },
    radii: uniformRadii({ rx: 8, ry: 8 }),
  };

  it("角上的缺口算缺口", () => {
    expect(shapeCornerCut(shape, 1, 1)).toBe(true);
  });

  it("边上不算缺口", () => {
    expect(shapeCornerCut(shape, 1, 20)).toBe(false);
  });

  it("中间不算缺口", () => {
    expect(shapeCornerCut(shape, 50, 20)).toBe(false);
  });
});

// ─────────────────────────── 落点选择 ───────────────────────────

describe("pickHit", () => {
  const card = (id: string, x: number, y: number, skip = false): HitCandidate => {
    const rect: ScreenRect = { left: x, top: y, right: x + 100, bottom: y + 40 };
    return {
      id,
      skip,
      shapes: [{ rect, radii: uniformRadii({ rx: 0, ry: 0 }) }],
      near: expandRect(rect, 12),
    };
  };

  it("唯一一张卡落住：直接给答案", () => {
    const out = pickHit([card("a", 0, 0), card("b", 300, 0)], 50, 20);
    expect(out.id).toBe("a");
    expect(out.uncertain).toBe(false);
  });

  it("附近没有卡：确定没落上", () => {
    const out = pickHit([card("a", 0, 0)], 500, 500);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(false);
  });

  it("附近有卡却没落进去：算不准，要问浏览器", () => {
    // 卡片底边在 40，附近范围到 52：(0,45) 在附近但没落进卡里
    const out = pickHit([card("a", 0, 0)], 0, 45);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(true);
  });

  it("两张卡叠着：算不准，要问浏览器", () => {
    const out = pickHit([card("a", 0, 0), card("b", 50, 0)], 60, 20);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(true);
  });

  it("临时卡 / 编辑中的卡不算落点，但要问浏览器（可能挡着别的卡）", () => {
    const out = pickHit([card("a", 0, 0, true)], 50, 20);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(true);
  });

  it("圆角缺口：算不准，要问浏览器", () => {
    const rounded: HitCandidate = {
      id: "a",
      skip: false,
      shapes: [
        {
          rect: { left: 0, top: 0, right: 100, bottom: 40 },
          radii: uniformRadii({ rx: 8, ry: 8 }),
        },
      ],
      near: expandRect({ left: 0, top: 0, right: 100, bottom: 40 }, 12),
    };
    const out = pickHit([rounded], 1, 1);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(true);
  });

  it("一张卡都没有：确定没落上", () => {
    const out = pickHit([], 10, 10);
    expect(out.id).toBe(null);
    expect(out.uncertain).toBe(false);
  });
});
