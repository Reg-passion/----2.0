import { createTextBlock, splitBlocks } from "./blocks.ts";

describe("旧档切块 splitBlocks", () => {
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

describe("旧档补块 createTextBlock", () => {
  it("默认值可被 normalize 直接使用", () => {
    const block = createTextBlock("正文", 2);
    expect(block.id.startsWith("b_")).toBe(true);
    expect(block.pageNo).toBe(2);
    expect(block.text).toBe("正文");
    expect(block.titleStatus).toBe("none");
    expect(block.clozes).toEqual([]);
  });

  it("不传页号时落在第 1 页", () => {
    expect(createTextBlock("正文").pageNo).toBe(1);
  });
});
