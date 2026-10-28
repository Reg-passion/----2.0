import { countMarks, findMarks } from "./keywords.ts";

describe("关键词标记 findMarks", () => {
  it("【】里的词算关键词，位置含两侧括号", () => {
    const marks = findMarks("第一，是【理论】的内在要求");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.text).toBe("理论");
    expect(marks[0]!.raw).toBe("【理论】");
    expect(marks[0]!.start).toBe(4);
    expect(marks[0]!.end).toBe(8);
  });

  it("一句里可以标多个", () => {
    const marks = findMarks("【斗争性】和【同一性】互相联结");
    expect(marks.map((m) => m.text)).toEqual(["斗争性", "同一性"]);
  });

  it("空标记不算：刚点完按钮还没填词的中间态", () => {
    expect(findMarks("【】")).toHaveLength(0);
    expect(countMarks("用【　】的方法")).toBe(0);
  });

  it("包了整句不算关键词，避免把一长段当词", () => {
    expect(countMarks("【第一，这是带着标点的一整句话，不算关键词】")).toBe(0);
    expect(countMarks("【" + "字".repeat(17) + "，还带标点】")).toBe(0);
  });

  it("不带标点的长术语放宽到 30 字", () => {
    expect(countMarks("【改革开放和社会主义现代化建设新时期】")).toBe(1);
    expect(countMarks("【" + "字".repeat(30) + "】")).toBe(1);
    expect(countMarks("【" + "字".repeat(31) + "】")).toBe(0);
  });

  it("普通关键词仍守 16 字上限", () => {
    expect(countMarks("【" + "字".repeat(16) + "】")).toBe(1);
  });

  it("嵌套只认内层，和挖空同一套规矩", () => {
    const marks = findMarks("【外【内】】");
    expect(marks.map((m) => m.text)).toEqual(["内"]);
  });

  it("与挖空的（）互不干扰", () => {
    const text = "第一，用（和平赎买）的方法，是【内在要求】。";
    expect(countMarks(text)).toBe(1);
    expect(findMarks(text)[0]!.text).toBe("内在要求");
  });

  it("半个括号不成对，不当关键词", () => {
    expect(countMarks("【还没闭合")).toBe(0);
    expect(countMarks("没有起点】")).toBe(0);
  });

  it("空文本没有关键词", () => {
    expect(countMarks("")).toBe(0);
  });
});
