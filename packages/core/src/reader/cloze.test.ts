import {
  clozeSegments,
  diffClozes,
  hashSeed,
  makeRng,
  mergeRanges,
  ruleCloze,
  sanitizeClozes,
  suggestTitle,
  templateCloze,
  toggleBrushRange,
} from "./cloze.ts";
import type { ClozeRange } from "./model.ts";

function slices(text: string, ranges: readonly ClozeRange[]): string[] {
  return ranges.map((r) => text.slice(r.start, r.end));
}

describe("区间运算", () => {
  it("重叠区间合并", () => {
    expect(mergeRanges([
      { start: 0, end: 3, mode: "rule" },
      { start: 2, end: 5, mode: "brush" },
    ])).toEqual([{ start: 0, end: 5, mode: "rule" }]);
  });

  it("相邻区间合并", () => {
    expect(mergeRanges([
      { start: 0, end: 2, mode: "brush" },
      { start: 2, end: 4, mode: "brush" },
    ])).toEqual([{ start: 0, end: 4, mode: "brush" }]);
  });

  it("sanitize 把越界区间收进正文", () => {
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

  it("覆盖策略：替换原有挖空", () => {
    const oldR = [{ start: 0, end: 2, mode: "template" as const }];
    const next = [{ start: 5, end: 8, mode: "rule" as const }];
    expect(diffClozes(oldR, next, true)).toEqual(next);
  });

  it("补充策略：新旧合并", () => {
    expect(diffClozes(
      [{ start: 0, end: 2, mode: "template" }],
      [{ start: 5, end: 8, mode: "rule" }],
      false,
    )).toEqual([
      { start: 0, end: 2, mode: "template" },
      { start: 5, end: 8, mode: "rule" },
    ]);
  });
});

describe("挖空刷 toggleBrushRange", () => {
  it("选区落成挖空", () => {
    expect(toggleBrushRange([], 2, 5)).toEqual([{ start: 2, end: 5, mode: "brush" }]);
  });

  it("再次选中同一段 = 取消", () => {
    expect(toggleBrushRange([{ start: 2, end: 5, mode: "brush" }], 2, 5)).toEqual([]);
  });

  it("选中已有挖空内部 = 取消整段", () => {
    expect(toggleBrushRange([{ start: 0, end: 6, mode: "brush" }], 2, 3)).toEqual([]);
  });

  it("与已有区间相邻会自动并成一段", () => {
    expect(toggleBrushRange([{ start: 0, end: 2, mode: "brush" }], 2, 4)).toEqual([
      { start: 0, end: 4, mode: "brush" },
    ]);
  });
});

describe("模板挖空 templateCloze", () => {
  it("字：每间隔 3 个字，隐藏 3 个字（开头先留 3 个）", () => {
    const text = "一二三四五六七八九十";
    const out = templateCloze(text, {
      unit: "char",
      interval: { kind: "fixed", every: 3, hide: 3 },
    });
    expect(slices(text, out)).toEqual(["四五六", "十"]);
  });

  it("字：间隔 3 隐藏 2 的节奏", () => {
    const text = "一二三四五六七八九十";
    const out = templateCloze(text, {
      unit: "char",
      interval: { kind: "fixed", every: 3, hide: 2 },
    });
    expect(slices(text, out)).toEqual(["四五", "九十"]);
  });

  it("字：标点不会被算进间隔，也不会被遮住", () => {
    const text = "一二，三四五六";
    const out = templateCloze(text, {
      unit: "char",
      interval: { kind: "fixed", every: 1, hide: 2 },
    });
    const values = slices(text, out);
    expect(values).toEqual(["二", "三", "五六"]);
    expect(values.join("")).not.toContain("，");
  });

  it("词：英文按词数间隔", () => {
    const text = "one two three four five six";
    const out = templateCloze(text, {
      unit: "word",
      interval: { kind: "fixed", every: 2, hide: 2 },
    });
    expect(slices(text, out)).toEqual(["three", "four"]);
  });

  it("段：整段隐藏", () => {
    const text = "第一段\n第二段\n第三段";
    const out = templateCloze(text, {
      unit: "segment",
      interval: { kind: "fixed", every: 1, hide: 1 },
    });
    expect(slices(text, out)).toEqual(["第二段"]);
  });

  it("随机间隔：同一种子结果相同", () => {
    const text = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
    const opts = {
      unit: "char" as const,
      interval: {
        kind: "random" as const,
        everyMin: 1,
        everyMax: 3,
        hideMin: 1,
        hideMax: 3,
      },
      seed: 2026,
    };
    expect(templateCloze(text, opts)).toEqual(templateCloze(text, opts));
  });

  it("随机间隔：每段隐藏长度在设定范围内", () => {
    const text = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
    const out = templateCloze(text, {
      unit: "char",
      interval: { kind: "random", everyMin: 1, everyMax: 3, hideMin: 1, hideMax: 3 },
      seed: 7,
    });
    expect(out.length).toBeGreaterThan(0);
    for (const r of out) {
      const len = r.end - r.start;
      expect(len).toBeGreaterThanOrEqual(1);
      expect(len).toBeLessThanOrEqual(3);
    }
  });

  it("空文本 / 太短 → 没有挖空", () => {
    expect(templateCloze("", { unit: "char", interval: { kind: "fixed", every: 3, hide: 3 } })).toEqual([]);
    expect(templateCloze("短", { unit: "char", interval: { kind: "fixed", every: 3, hide: 3 } })).toEqual([]);
  });

  it("确定性随机数可复现", () => {
    const a = makeRng(hashSeed("同一个种子"));
    const b = makeRng(hashSeed("同一个种子"));
    expect(a()).toBe(b());
  });
});

describe("规则挖空 ruleCloze", () => {
  it("数字：整数与小数", () => {
    const text = "1949年10月1日，增长3.5倍";
    const out = ruleCloze(text, { content: { digits: true } });
    expect(slices(text, out)).toEqual(["1949", "10", "1", "3.5"]);
  });

  it("年份只匹配四位数", () => {
    const text = "1949年和2026年，共75年";
    const out = ruleCloze(text, { content: { years: true } });
    expect(slices(text, out)).toEqual(["1949", "2026"]);
  });

  it("英文单词", () => {
    const text = "马克思主义 Marxism 中国化";
    const out = ruleCloze(text, { content: { english: true } });
    expect(slices(text, out)).toEqual(["Marxism"]);
  });

  it("自定义词语（多个）", () => {
    const text = "资本主义工商业的社会主义改造";
    const out = ruleCloze(text, { content: { customWords: ["资本主义", "社会主义"] } });
    expect(slices(text, out)).toEqual(["资本主义", "社会主义"]);
  });

  it("括号：只挖括号里的内容，括号留在正文", () => {
    const text = "第一，用（赎买）的方法";
    const out = ruleCloze(text, { symbols: { paren: true } });
    expect(slices(text, out)).toEqual(["赎买"]);
    expect(text.slice(out[0]!.start - 1, out[0]!.end + 1)).toBe("（赎买）");
  });

  it("方括号 / 书名号 / 引号", () => {
    const text = "看[重点]和【要点】和“关键”和\"key\"";
    const out = ruleCloze(text, {
      symbols: { square: true, lenticular: true, quotes: true },
    });
    expect(slices(text, out)).toEqual(["重点", "要点", "关键", "key"]);
  });

  it("自定义起止符", () => {
    const text = "《共产党宣言》和《资本论》";
    const out = ruleCloze(text, { symbols: { custom: { start: "《", end: "》" } } });
    expect(slices(text, out)).toEqual(["共产党宣言", "资本论"]);
  });

  it("多种规则叠加并合并重叠", () => {
    const text = "（1949年）与2026年";
    const out = ruleCloze(text, {
      content: { digits: true, years: true },
      symbols: { paren: true },
    });
    expect(slices(text, out)).toEqual(["1949年", "2026"]);
  });

  it("没有勾选任何规则 → 空", () => {
    expect(ruleCloze("1949年", {})).toEqual([]);
  });
});

describe("渲染切片 clozeSegments", () => {
  it("文字与挖空交替，挖空保留原始文本", () => {
    const text = "第一，用（赎买）的方法";
    const segs = clozeSegments(text, [{ start: 5, end: 7, mode: "rule" }]);
    expect(segs).toEqual([
      { type: "text", text: "第一，用（" },
      { type: "hole", text: "赎买", range: { start: 5, end: 7, mode: "rule" }, index: 0 },
      { type: "text", text: "）的方法" },
    ]);
  });

  it("没有挖空时只剩一段文字", () => {
    const segs = clozeSegments("原文", []);
    expect(segs).toEqual([{ type: "text", text: "原文" }]);
  });
});

describe("本地标题 suggestTitle", () => {
  it("取第一句并截断", () => {
    const title = suggestTitle("第一，是马克思主义理论本身发展的内在要求。第二，是解决中国实际问题的客观需要。");
    expect(title).toContain("第一");
    expect(title).toContain("…");
  });

  it("短句原样返回", () => {
    expect(suggestTitle("资本主义工商业的社会主义改造")).toBe("资本主义工商业的社会主义改造");
  });

  it("空文本返回空串", () => {
    expect(suggestTitle("   ")).toBe("");
  });
});
