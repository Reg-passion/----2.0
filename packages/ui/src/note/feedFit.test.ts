import { nearestPageIndex, shrinkScaleToFit } from "./feedFit.ts";

describe("手机翻页自适应缩字号与滚动定位", () => {
  it("放得下时原样返回 1 且不测样式", () => {
    let calls = 0;
    expect(
      shrinkScaleToFit(400, 320, 0.65, () => {
        calls++;
        return 0;
      }),
    ).toBe(1);
    expect(calls).toBe(0);
  });

  it("二分收敛：结果能放进一屏、不超过 8 次测量，且明显大于硬塞最小字号", () => {
    let calls = 0;
    const measure = (s: number): number => {
      calls++;
      return 900 * s * s; // 模拟字号平方缩放的正文高度
    };
    const s = shrinkScaleToFit(500, 900, 0.5, measure);
    expect(calls <= 8).toBe(true);
    expect(900 * s * s <= 500).toBe(true);
    expect(s > 0.5).toBe(true);
    expect(Math.abs(s - Math.sqrt(500 / 900)) < 0.02).toBe(true);
  });

  it("怎么缩都放不下时退回最小字号兜底，不出现 NaN 或死循环", () => {
    const s = shrinkScaleToFit(100, 900, 0.7, (v) => 1000 * v);
    expect(s >= 0.7 && s <= 1).toBe(true);
    expect(Number.isFinite(s)).toBe(true);
  });

  it("等高一页：滚动定位与线性最近页一致", () => {
    const tops = Array.from({ length: 1000 }, (_, i) => i * 640);
    for (const y of [0, 319, 321, 640, 12345, 639999]) {
      expect(nearestPageIndex((i) => tops[i]!, tops.length, y)).toBe(
        y === 639999 ? 999 : Math.round(y / 640),
      );
    }
  });

  it("混入不等高编辑页：二分结果与线性最近下标完全一致", () => {
    const tops: number[] = [];
    let y = 0;
    for (let i = 0; i < 120; i++) {
      tops.push(y);
      y += i % 7 === 0 ? 1300 : 580;
    }
    for (let i = 0; i < tops.length; i++) {
      const probe = tops[i]! + 17;
      let best = 0;
      for (let j = 1; j < tops.length; j++) {
        if (Math.abs(tops[j]! - probe) < Math.abs(tops[best]! - probe)) best = j;
      }
      expect(nearestPageIndex((k) => tops[k]!, tops.length, probe)).toBe(best);
    }
  });
});
