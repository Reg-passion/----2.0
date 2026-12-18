import { KwGeometryEpoch, KwLayer, insetPx, measureThenApply, staleAreas } from "./kwHighlight.ts";

describe("高亮层的正文：只重算被改的那一块", () => {
  it("正文变了：这一块要重建", () => {
    const layer = new KwLayer();
    expect(layer.commit("你好")).toBe(true);
  });

  it("正文没变：不重建（别的卡一块都不碰）", () => {
    const layer = new KwLayer();
    layer.commit("你好");
    expect(layer.commit("你好")).toBe(false);
  });

  it("html 没变就不写：省一次解析 + 一次布局", () => {
    const layer = new KwLayer();
    expect(layer.htmlToWrite("<b>甲</b>")).toBe("<b>甲</b>");
    expect(layer.htmlToWrite("<b>甲</b>")).toBe(null);
  });

  it("让位宽度没变就不写：省一次重排", () => {
    const layer = new KwLayer();
    expect(layer.insetToWrite(16)).toBe("16px");
    expect(layer.insetToWrite(16)).toBe(null);
  });

  it("量不出来（手机端）：不写", () => {
    const layer = new KwLayer();
    expect(layer.insetToWrite(-1)).toBe(null);
  });
});

describe("让位宽度：边框 + 纵向滚动条", () => {
  it("没有滚动条：只让出右边框", () => {
    // 框宽 302 / 正文宽 300：左右边框各 1px，滚动条没占
    expect(insetPx(1, 1, 302, 300)).toBe(1);
  });

  it("有滚动条：边框 + 滚动条那条一起让", () => {
    // 滚动条占 15px：框宽比正文宽多 15 + 左右边框
    expect(insetPx(1, 1, 317, 300)).toBe(16);
  });

  it("量出来的框比正文还窄（脏数据）：按边框算，不倒扣", () => {
    expect(insetPx(1, 1, 299, 300)).toBe(1);
  });
});

describe("几何合批：先量后写", () => {
  it("所有的读都排在写前面：N 张卡只强制一次布局", () => {
    const order: string[] = [];
    measureThenApply(
      [1, 2, 3, 4],
      (n) => {
        order.push(`量${n}`);
        return n * 10;
      },
      (n, px) => {
        order.push(`写${n}:${px}`);
      },
    );
    expect(order).toEqual(["量1", "量2", "量3", "量4", "写1:10", "写2:20", "写3:30", "写4:40"]);
  });

  it("量与写一一对应：不多量也不漏写", () => {
    const measured: string[] = [];
    const applied: number[] = [];
    measureThenApply(
      ["a", "bb", "ccc"],
      (s) => {
        measured.push(s);
        return s.length;
      },
      (_s, px) => {
        applied.push(px);
      },
    );
    expect(measured).toEqual(["a", "bb", "ccc"]);
    expect(applied).toEqual([1, 2, 3]);
  });

  it("空的批次：什么都不做", () => {
    let called = 0;
    measureThenApply(
      [],
      () => {
        called += 1;
        return 0;
      },
      () => {
        called += 1;
      },
    );
    expect(called).toBe(0);
  });
});

describe("几何缓存的代号", () => {
  it("代号没变：上次的量还能用，全部跳过", () => {
    const epoch = new KwGeometryEpoch();
    const areas = [{ stamp: epoch.current }, { stamp: epoch.current }];
    expect(staleAreas(areas, (a) => a.stamp, epoch.current)).toHaveLength(0);
  });

  it("代号一变（换主题/字号/字体/尺寸/筛选）：全部重量", () => {
    const epoch = new KwGeometryEpoch();
    const areas = [{ stamp: epoch.current }, { stamp: epoch.current }];
    epoch.invalidate();
    expect(staleAreas(areas, (a) => a.stamp, epoch.current)).toHaveLength(2);
  });

  it("内容变过的那张（stamp 记成 -1）：代号没变也得重量", () => {
    const epoch = new KwGeometryEpoch();
    const areas = [{ stamp: epoch.current }, { stamp: -1 }];
    expect(staleAreas(areas, (a) => a.stamp, epoch.current)).toHaveLength(1);
  });

  it("代号只往前加：不会撞回旧值", () => {
    const epoch = new KwGeometryEpoch();
    const before = epoch.current;
    epoch.invalidate();
    epoch.invalidate();
    expect(epoch.current).toBeGreaterThan(before);
  });
});
