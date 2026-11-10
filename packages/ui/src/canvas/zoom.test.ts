import { edgePoint, linkAngle, linkEnds, linkMid, linkPathD, labelPlacement, type NodeBox } from "./links.ts";
import {
  CONTENT_PADDING,
  DEFAULT_SPACE_H,
  DEFAULT_SPACE_W,
  clampZoom,
  computeContentBox,
  computeSpace,
  panShift,
  pinchShift,
  screenToContent,
  scrollToAnchor,
  scrollToCenter,
  ZOOM_MAX,
  ZOOM_MIN,
} from "./zoom.ts";

const box = (x: number, y: number, w: number, h: number): NodeBox => ({ x, y, w, h });

// ─────────────────────────── 连线几何 ───────────────────────────

describe("edgePoint", () => {
  it("目标在正右方：交点落在右边缘", () => {
    const p = edgePoint(100, 100, 100, 40, 300, 100);
    expect(p.x).toBe(150);
    expect(p.y).toBe(100);
  });

  it("目标在正下方：交点落在下边缘", () => {
    const p = edgePoint(100, 100, 100, 40, 100, 400);
    expect(p.x).toBe(100);
    expect(p.y).toBe(120);
  });

  it("目标与中心重合：返回中心", () => {
    const p = edgePoint(100, 100, 100, 40, 100, 100);
    expect(p.x).toBe(100);
    expect(p.y).toBe(100);
  });
});

describe("linkEnds", () => {
  it("两端都停在卡片边缘（不穿进卡片）", () => {
    const a = box(0, 0, 100, 40);
    const b = box(200, 0, 100, 40);
    const { p1, p2 } = linkEnds(a, b);
    expect(p1.x).toBe(100);
    expect(p2.x).toBe(200);
  });
});

describe("linkPathD", () => {
  it("生成合法的 SVG path", () => {
    const d = linkPathD(box(0, 0, 100, 40), box(200, 50, 100, 40));
    expect(d.startsWith("M")).toBe(true);
    expect(d.includes(" C")).toBe(true);
  });

  it("控制点在水平中点", () => {
    const a = box(0, 0, 100, 40);
    const b = box(200, 0, 100, 40);
    expect(linkPathD(a, b)).toContain("C150.0");
  });

  it("子卡挂在正下方时控制点改成上下出入", () => {
    const a = box(0, 0, 100, 40);
    const b = box(20, 120, 100, 40);
    const d = linkPathD(a, b);
    // 纵向占主导：线从 a 底边出、b 顶边进，控制点落在纵向中点
    expect(d).toBe("M53.3 40.0 C53.3 80.0 66.7 80.0 66.7 120.0");
  });
});

describe("linkMid / linkAngle", () => {
  it("中点在两个端点中间", () => {
    const m = linkMid(box(0, 0, 100, 40), box(200, 0, 100, 40));
    expect(m.x).toBe(150);
    expect(m.y).toBe(20);
  });

  it("水平线角度为 0", () => {
    expect(linkAngle({ x: 0, y: 0 }, { x: 100, y: 0 })).toBe(0);
  });

  it("角度超过 90 时翻转（字不倒着写）", () => {
    const deg = linkAngle({ x: 100, y: 0 }, { x: 0, y: 100 });
    expect(Math.abs(deg) <= 90).toBeTruthy();
  });
});

describe("labelPlacement", () => {
  it("标签被推到线的上方", () => {
    const p = labelPlacement(box(0, 0, 100, 40), box(200, 0, 100, 40), 20);
    expect(p.y).toBeLessThan(20);
  });
});

// ─────────────────────────── 缩放空间 ───────────────────────────

describe("clampZoom", () => {
  it("夹在 0.2 ~ 1.5", () => {
    expect(clampZoom(0.01)).toBe(ZOOM_MIN);
    expect(clampZoom(10)).toBe(ZOOM_MAX);
    expect(clampZoom(1)).toBe(1);
  });

  it("NaN 退回 1，Infinity 夹到上限", () => {
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom(Infinity)).toBe(ZOOM_MAX);
    expect(clampZoom(-Infinity)).toBe(ZOOM_MIN);
  });
});

describe("computeSpace", () => {
  it("空画布：使用默认空间，中心在空间正中", () => {
    const s = computeSpace(null, { width: 800, height: 600 }, 1);
    expect(s.width).toBe(DEFAULT_SPACE_W);
    expect(s.height).toBe(DEFAULT_SPACE_H);
    expect(s.offsetX).toBe(0);
    expect(s.offsetY).toBe(0);
  });

  it("内容比默认空间小：仍用默认空间，内容居中", () => {
    const s = computeSpace({ minX: 100, minY: 100, maxX: 300, maxY: 200 }, { width: 800, height: 600 }, 1);
    expect(s.width).toBe(DEFAULT_SPACE_W);
    expect(s.offsetX).toBe(DEFAULT_SPACE_W / 2 - 200);
  });

  it("内容很大：空间随内容增长（含呼吸缝）", () => {
    const s = computeSpace({ minX: -5000, minY: 0, maxX: 5000, maxY: 100 }, { width: 800, height: 600 }, 1);
    expect(s.width).toBe(10000 + CONTENT_PADDING);
  });

  it("低倍缩放：空间至少是 视口/缩放", () => {
    const s = computeSpace(null, { width: 2000, height: 1500 }, 0.5);
    expect(s.width >= 4000).toBeTruthy();
    expect(s.height >= 3000).toBeTruthy();
  });

  it("空画布 + 上次空间：中心跟随上次空间", () => {
    const prev = computeSpace({ minX: 0, minY: 0, maxX: 4000, maxY: 3000 }, { width: 800, height: 600 }, 1);
    const s = computeSpace(null, { width: 800, height: 600 }, 1, prev);
    expect(s.centerX).toBe(prev.width / 2);
  });
});

describe("scrollToCenter", () => {
  it("内容中心居中时滚动位置正确", () => {
    const space = computeSpace(null, { width: 800, height: 600 }, 1);
    const pos = scrollToCenter(1300, 900, space, { width: 800, height: 600 }, 1);
    expect(pos.left).toBe(900);
    expect(pos.top).toBe(600);
  });

  it("内容靠近空间左上角时滚动位置为负（调用方用负 margin 补偿）", () => {
    // 内容在 (0,0) 附近 → centerX 很小 → offsetX 很大，但滚动位置仍可能为负
    const space = computeSpace({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, { width: 800, height: 600 }, 1);
    // 内容中心 (50,50)，offsetX = 2600/2 - 50 = 1250
    // scrollLeft = (50 + 1250) * 1 - 400 = 900 → 正数
    // 想得到负数需要 offset 很小而视口很大，这里验证公式本身：
    const pos = scrollToCenter(50, 50, space, { width: 800, height: 600 }, 1);
    expect(pos.left).toBe(900);
  });
});

describe("scrollToAnchor", () => {
  it("缩放前后光标底下的内容点不动", () => {
    const vp = { width: 800, height: 600 };
    const box = { minX: 0, minY: 0, maxX: 1200, maxY: 800 };
    const spaceBefore = computeSpace(box, vp, 1);
    const content = screenToContent(
      250,
      180,
      { left: 0, top: 0 },
      { left: 120, top: 80 },
      spaceBefore,
      1,
    );

    const spaceAfter = computeSpace(box, vp, 1.25);
    const pos = scrollToAnchor(content.x, content.y, spaceAfter, 1.25, 250, 180);
    const after = screenToContent(250, 180, { left: 0, top: 0 }, pos, spaceAfter, 1.25);

    expect(Math.round(after.x)).toBe(Math.round(content.x));
    expect(Math.round(after.y)).toBe(Math.round(content.y));
  });
});

describe("screenToContent", () => {
  it("屏幕中心对应内容中心", () => {
    const space = computeSpace(null, { width: 800, height: 600 }, 1);
    const pos = scrollToCenter(1300, 900, space, { width: 800, height: 600 }, 1);
    const content = screenToContent(
      400,
      300,
      { left: 0, top: 0 },
      { left: pos.left, top: pos.top },
      space,
      1,
    );
    expect(Math.round(content.x)).toBe(1300);
    expect(Math.round(content.y)).toBe(900);
  });

  it("同一缩放下往返换算一致", () => {
    const zoom = 1.25;
    const space = computeSpace({ minX: 0, minY: 0, maxX: 400, maxY: 300 }, { width: 800, height: 600 }, zoom);
    const content = screenToContent(250, 180, { left: 10, top: 20 }, { left: 120, top: 80 }, space, zoom);
    // 反过来验算回屏幕坐标
    const screenX = (content.x + space.offsetX) * zoom - 120 + 10;
    const screenY = (content.y + space.offsetY) * zoom - 80 + 20;
    expect(Math.round(screenX)).toBe(250);
    expect(Math.round(screenY)).toBe(180);
  });
});

// ─────────────────────── 捏合期间的焦点跟手 ───────────────────────

describe("pinchShift", () => {
  // 手机竖屏：视口 390×760，内容 1200×900，起手势缩放 0.6
  const vp = { width: 390, height: 760 };
  const space = computeSpace({ minX: 0, minY: 0, maxX: 1200, maxY: 900 }, vp, 0.6);
  const wrapRect = { left: 0, top: 96 };
  const z0 = 0.6;
  const scroll = scrollToCenter(600, 450, space, vp, z0);
  const midX = 140;
  const midY = 300;
  const focus = screenToContent(
    wrapRect.left + midX,
    wrapRect.top + midY,
    wrapRect,
    scroll,
    space,
    z0,
  );
  const base = { left: scroll.left, top: scroll.top, offsetX: space.offsetX, offsetY: space.offsetY };

  it("按下那一刻位移为 0（画面不跳）", () => {
    const s = pinchShift(base, focus.x, focus.y, midX, midY, z0);
    expect(Math.round(s.x)).toBe(0);
    expect(Math.round(s.y)).toBe(0);
  });

  it("换了缩放倍数，起点内容点仍压在中点底下", () => {
    const z = 1.1;
    const s = pinchShift(base, focus.x, focus.y, midX, midY, z);
    const back = screenToContent(
      wrapRect.left + midX,
      wrapRect.top + midY,
      wrapRect,
      scroll,
      space,
      z,
      s,
    );
    expect(Math.round(back.x)).toBe(Math.round(focus.x));
    expect(Math.round(back.y)).toBe(Math.round(focus.y));
  });

  it("两指一起平移时内容 1:1 跟手", () => {
    const s = pinchShift(base, focus.x, focus.y, midX + 37, midY - 21, z0);
    expect(Math.round(s.x)).toBe(37);
    expect(Math.round(s.y)).toBe(-21);
  });

  it("指距不变只挪中点也要有位移（跟手全靠它，别按「缩放进没进」早退）", () => {
    const s = pinchShift(base, focus.x, focus.y, midX + 1, midY, z0);
    expect(Math.round(s.x)).toBe(1);
    expect(Math.round(s.y)).toBe(0);
  });

  it("屏幕位置 = −滚动 + (内容+偏移)*缩放 + 位移", () => {
    const z = 0.45;
    const s = pinchShift(base, focus.x, focus.y, midX, midY, z);
    const screenX = -base.left + (focus.x + base.offsetX) * z + s.x;
    const screenY = -base.top + (focus.y + base.offsetY) * z + s.y;
    expect(Math.round(screenX)).toBe(midX);
    expect(Math.round(screenY)).toBe(midY);
  });

  it("缩放倍数一样被夹在 0.2~1.5", () => {
    const s = pinchShift(base, focus.x, focus.y, midX, midY, 99);
    const clamped = pinchShift(base, focus.x, focus.y, midX, midY, ZOOM_MAX);
    expect(s).toEqual(clamped);
  });
});

describe("panShift", () => {
  const base = { left: 420, top: -80, offsetX: 999, offsetY: 999 };

  it("没动就返回按下时的滚动位置（位移 = 真实滚动，屏幕上不跳）", () => {
    expect(panShift(base, 0, 0)).toEqual({ x: 420, y: -80 });
  });

  it("内容 1:1 跟手：手指走多少，位移就变多少", () => {
    expect(panShift(base, 37, -21)).toEqual({ x: 457, y: -101 });
  });

  it("只借用 left/top，offsetX/offsetY 不参与（平移不改缩放）", () => {
    const a = panShift({ left: 10, top: 10, offsetX: 0, offsetY: 0 }, 5, 5);
    expect(a).toEqual({ x: 15, y: 15 });
    expect(panShift(base, 5, 5)).toEqual({ x: 425, y: -75 });
  });

  it("跟手量 = 手指位移，与滚动基准无关（折回只是换个地方记同一笔账）", () => {
    // 屏幕上看到的内容位移 = 位移之差，滚动项在折回时被换掉、位移同时清零，
    // 所以只要「位移 = base + 手指位移」，折回前后看到的东西就一致。
    const fromOrigin = panShift({ left: 0, top: 0, offsetX: 999, offsetY: 999 }, 40, -15);
    const fromScrolled = panShift(base, 40, -15);
    expect(fromScrolled.x - base.left).toBe(fromOrigin.x);
    expect(fromScrolled.y - base.top).toBe(fromOrigin.y);
    expect(fromOrigin).toEqual({ x: 40, y: -15 });
    expect(fromScrolled).toEqual({ x: 460, y: -95 });
  });
});

describe("computeContentBox", () => {
  it("空数组返回 null", () => {
    expect(computeContentBox([])).toBe(null);
  });

  it("单节点包围盒 = 它自己", () => {
    expect(computeContentBox([box(10, 20, 100, 40)])).toEqual({
      minX: 10,
      minY: 20,
      maxX: 110,
      maxY: 60,
    });
  });

  it("多节点取并集", () => {
    expect(computeContentBox([box(0, 0, 100, 40), box(200, 100, 100, 40)])).toEqual({
      minX: 0,
      minY: 0,
      maxX: 300,
      maxY: 140,
    });
  });
});
