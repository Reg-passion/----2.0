import { sanitizeClozes } from "./cloze.ts";

function slices(text: string, ranges: readonly { start: number; end: number }[]): string[] {
  return ranges.map((r) => text.slice(r.start, r.end));
}

describe("旧档挖空区间清洗 sanitizeClozes", () => {
  it("重叠区间合并", () => {
    expect(sanitizeClozes("abcdef", [
      { start: 0, end: 3, mode: "rule" },
      { start: 2, end: 5, mode: "brush" },
    ])).toEqual([{ start: 0, end: 5, mode: "rule" }]);
  });

  it("相邻区间合并", () => {
    expect(sanitizeClozes("abcdef", [
      { start: 0, end: 2, mode: "brush" },
      { start: 2, end: 4, mode: "brush" },
    ])).toEqual([{ start: 0, end: 4, mode: "brush" }]);
  });

  it("越界区间收进正文", () => {
    const text = "abcdef";
    const out = sanitizeClozes(text, [
      { start: -5, end: 2, mode: "rule" },
      { start: 3, end: 99, mode: "rule" },
      { start: 10, end: 12, mode: "rule" },
    ]);
    expect(slices(text, out)).toEqual(["ab", "def"]);
  });

  it("倒置的区间会被翻正", () => {
    expect(sanitizeClozes("abcdef", [{ start: 4, end: 2, mode: "manual" }])).toEqual([
      { start: 2, end: 4, mode: "manual" },
    ]);
  });

  it("空区间与非有限数直接丢掉", () => {
    expect(sanitizeClozes("abcdef", [
      { start: 2, end: 2, mode: "manual" },
      { start: Number.NaN, end: 3, mode: "manual" },
      { start: 1, end: Number.POSITIVE_INFINITY, mode: "manual" },
    ])).toEqual([]);
  });

  it("空文本没有可清洗的区间", () => {
    expect(sanitizeClozes("", [{ start: 0, end: 5, mode: "rule" }])).toEqual([]);
  });
});
