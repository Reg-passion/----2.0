import {
  applyRulesToPage,
  applyTemplateToPage,
  brushBlock,
  countPageClozes,
  createReaderPage,
  findBlock,
  resplitPage,
  setBlockClozes,
  setBlockTitle,
  splitBlocks,
} from "./blocks.ts";

describe("切块 splitBlocks", () => {
  it("按段落：每一行一块", () => {
    expect(splitBlocks("第一行\n第二行\n\n第三行", "paragraph")).toEqual([
      "第一行",
      "第二行",
      "第三行",
    ]);
  });

  it("按空行：空行才分块，块内保留换行", () => {
    expect(splitBlocks("第一行\n第二行\n\n第三行", "blankLine")).toEqual([
      "第一行\n第二行",
      "第三行",
    ]);
  });

  it("按句号：中英文句末标点都切", () => {
    expect(splitBlocks("第一句。第二句！第三句？第四句", "period")).toEqual([
      "第一句。",
      "第二句！",
      "第三句？",
      "第四句",
    ]);
  });

  it("按句号：小数点不切", () => {
    expect(splitBlocks("圆周率约等于3.14。下一步", "period")).toEqual([
      "圆周率约等于3.14。",
      "下一步",
    ]);
  });

  it("按句号：英文句点后跟空格才切", () => {
    expect(splitBlocks("First. Second.", "period")).toEqual(["First.", "Second."]);
  });

  it("空文本返回空数组", () => {
    expect(splitBlocks("  \n\n ", "paragraph")).toEqual([]);
  });
});

describe("页面 createReaderPage", () => {
  it("建页时按规则切好块", () => {
    const page = createReaderPage("第三讲", "第一句。第二句。", "period");
    expect(page.blocks).toHaveLength(2);
    expect(page.blocks[0]!.text).toBe("第一句。");
    expect(page.blocks[0]!.titleStatus).toBe("none");
    expect(page.blocks[0]!.clozes).toEqual([]);
  });

  it("重新切块会清空旧块的挖空", () => {
    const page = createReaderPage("第三讲", "第一行\n第二行", "paragraph");
    applyTemplateToPage(page, { unit: "char", interval: { kind: "fixed", every: 1, hide: 1 } }, true);
    expect(countPageClozes(page)).toBeGreaterThan(0);

    resplitPage(page, "blankLine");
    expect(page.splitRule).toBe("blankLine");
    expect(countPageClozes(page)).toBe(0);
    expect(page.blocks).toHaveLength(1);
  });
});

describe("页面批量挖空", () => {
  it("模板挖空作用到每一块", () => {
    const page = createReaderPage("页", "一二三四\n五六七八", "paragraph");
    const total = applyTemplateToPage(
      page,
      { unit: "char", interval: { kind: "fixed", every: 1, hide: 1 }, seed: 1 },
      true,
    );
    expect(total).toBe(4);
    expect(page.blocks[0]!.clozes[0]).toMatchObject({ start: 1, end: 2, mode: "template" });
    expect(page.blocks[1]!.clozes[0]).toMatchObject({ start: 1, end: 2, mode: "template" });
  });

  it("规则挖空能整页应用", () => {
    const page = createReaderPage("页", "1949年。1950年。", "period");
    const total = applyRulesToPage(page, { content: { years: true } }, true);
    expect(total).toBe(2);
    expect(page.blocks[0]!.clozes[0]).toMatchObject({ start: 0, end: 4, mode: "rule" });
  });

  it("补充策略保留原有挖空", () => {
    const page = createReaderPage("页", "1949年 甲乙", "paragraph");
    applyRulesToPage(page, { content: { years: true } }, true);
    expect(countPageClozes(page)).toBe(1);

    applyRulesToPage(page, { content: { customWords: ["甲乙"] } }, false);
    expect(countPageClozes(page)).toBe(2);
  });

  it("覆盖策略丢掉原有挖空", () => {
    const page = createReaderPage("页", "（甲）1949年", "paragraph");
    applyTemplateToPage(page, { unit: "char", interval: { kind: "fixed", every: 1, hide: 1 }, seed: 1 }, true);
    applyRulesToPage(page, { content: { years: true } }, true);

    const ranges = page.blocks[0]!.clozes;
    expect(ranges).toHaveLength(1);
    expect(page.blocks[0]!.text.slice(ranges[0]!.start, ranges[0]!.end)).toBe("1949");
  });
});

describe("块操作", () => {
  it("设置标题会标记为 ready", () => {
    const page = createReaderPage("页", "正文", "paragraph");
    const id = page.blocks[0]!.id;
    expect(setBlockTitle(page, id, "  社会主义改造  ")).toBe(true);
    expect(findBlock(page, id)!.title).toBe("社会主义改造");
    expect(findBlock(page, id)!.titleStatus).toBe("ready");
  });

  it("挖空刷：加一次、再刷一次取消", () => {
    const page = createReaderPage("页", "一二三四五", "paragraph");
    const id = page.blocks[0]!.id;

    brushBlock(page, id, 1, 3);
    expect(findBlock(page, id)!.clozes).toEqual([{ start: 1, end: 3, mode: "brush" }]);

    brushBlock(page, id, 1, 3);
    expect(findBlock(page, id)!.clozes).toEqual([]);
  });

  it("setBlockClozes 会把越界区间收进正文", () => {
    const page = createReaderPage("页", "一二三四五", "paragraph");
    const id = page.blocks[0]!.id;

    setBlockClozes(page, id, [{ start: 2, end: 999, mode: "manual" }], true);
    expect(findBlock(page, id)!.clozes).toEqual([{ start: 2, end: 5, mode: "manual" }]);
  });
});
