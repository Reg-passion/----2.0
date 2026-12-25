import {
  lineBlockToCard,
  parseLineBlocks,
  parsePastedTextWithMode,
  splitColumns,
} from "./paste.ts";

describe("一行一卡", () => {
  it("每行独立成卡，空行忽略", () => {
    const blocks = parseLineBlocks("1927.8.7 | 八七会议 | 枪杆子里面出政权\n\n1935.1 | 遵义会议 | 独立自主\n");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.question).toBe("1927.8.7 · 八七会议");
    expect(blocks[0]!.answer).toBe("枪杆子里面出政权");
    expect(blocks[0]!.columns).toBe(3);
    expect(blocks[1]!.text).toBe("1935.1 | 遵义会议 | 独立自主");
  });

  it("splitColumns 支持全角竖线与制表符，去边框竖线但保留中间空列", () => {
    expect(splitColumns("| 正面 | 背面 |")).toEqual(["正面", "背面"]);
    expect(splitColumns("问题｜答案")).toEqual(["问题", "答案"]);
    expect(splitColumns("问题\t答案")).toEqual(["问题", "答案"]);
    expect(splitColumns("| | 背面答案 |")).toEqual(["", "背面答案"]);
    expect(splitColumns("问题 || 补充答案")).toEqual(["问题", "", "补充答案"]);
  });

  it("Markdown 表格的表头、分隔行和空白列行不会被导成卡片", () => {
    const blocks = parseLineBlocks("| 会议 | 意义 |\n| :--- | --- |\n| 遵义会议 | 独立自主 |\n| | |");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.question).toBe("遵义会议");
    expect(blocks[0]!.answer).toBe("独立自主");
  });

  it("单列行：question 为空、answer 是整行", () => {
    const b = parseLineBlocks("为什么说实践是检验真理的唯一标准？")[0]!;
    expect(b.question).toBe("");
    expect(b.answer).toBe("为什么说实践是检验真理的唯一标准？");
    expect(b.columns).toBe(1);
  });

  it("空白输入返回空", () => {
    expect(parseLineBlocks("  \n \n").length).toBe(0);
    expect(parseLineBlocks("").length).toBe(0);
  });

  it("parsePastedTextWithMode：blocks 走原逻辑，lines 走一行一卡", () => {
    const raw = "标题\n正文一段";
    expect(parsePastedTextWithMode(raw, "blocks")[0]!.isHeading).toBe(true);
    const lines = parsePastedTextWithMode(raw, "lines");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.isHeading).toBe(false);
  });

  it("lineBlockToCard：两列 → 问答卡；答案含挖空 → 挖空卡", () => {
    const qa = lineBlockToCard(parseLineBlocks("遵义会议 | 第一次独立自主")[0]!);
    expect(qa.type).toBeUndefined();
    expect(qa.question).toBe("遵义会议");
    expect(qa.answer).toBe("第一次独立自主");

    const cloze = lineBlockToCard(parseLineBlocks("井冈山 | 走（农村包围城市）道路")[0]!);
    expect(cloze.type).toBe("cloze");
    expect(cloze.question).toBe("井冈山");
    expect(cloze.answer).toBe("走（农村包围城市）道路");
  });

  it("lineBlockToCard：单列陈述句生成请默写正面 + 原文背面；单列问句作题干", () => {
    const statement = lineBlockToCard(parseLineBlocks("实践是检验真理的唯一标准")[0]!);
    expect(statement.type).toBeUndefined();
    expect(statement.question).toBe("请默写：实践是检验真理的唯一标准");
    expect(statement.answer).toBe("实践是检验真理的唯一标准");

    const question = lineBlockToCard(parseLineBlocks("为什么实践是检验真理的唯一标准？")[0]!);
    expect(question.question).toBe("为什么实践是检验真理的唯一标准？");
    expect(question.answer).toBe("");
  });

  it("lineBlockToCard：正面留空的两列行也生成可背的正面，翻面不会看到空答案", () => {
    const c = lineBlockToCard(parseLineBlocks("| | 社会主义本质内容是解放和发展生产力 |")[0]!);
    expect(c.answer).toBe("社会主义本质内容是解放和发展生产力");
    expect(c.question.length > 0).toBe(true);
  });
});
