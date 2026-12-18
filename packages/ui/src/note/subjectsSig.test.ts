import { subjectsSig } from "./subjectsSig.ts";

describe("科目弹层指纹（看得见的内容没变就不重画）", () => {
  const rows = [
    { id: "s1", name: "政治", meta: "12 张 · ★2" },
    { id: "s2", name: "习概", meta: "还没记过" },
  ];

  it("同样的内容算出同样的指纹", () => {
    expect(subjectsSig("s1", rows)).toBe(subjectsSig("s1", rows));
  });

  it("换了当前科目（高亮变了）→ 指纹变", () => {
    expect(subjectsSig("s2", rows)).not.toBe(subjectsSig("s1", rows));
  });

  it("改了科目名 → 指纹变", () => {
    const other = [{ ...rows[0]!, name: "政治学" }, rows[1]!];
    expect(subjectsSig("s1", other)).not.toBe(subjectsSig("s1", rows));
  });

  it("改了统计（卡片张数变了）→ 指纹变", () => {
    const other = [{ ...rows[0]!, meta: "13 张 · ★2" }, rows[1]!];
    expect(subjectsSig("s1", other)).not.toBe(subjectsSig("s1", rows));
  });

  it("多了一门科目 / 少了一门 → 指纹变", () => {
    expect(subjectsSig("s1", [...rows, { id: "s3", name: "马原", meta: "1 张" }])).not.toBe(
      subjectsSig("s1", rows),
    );
    expect(subjectsSig("s1", rows.slice(0, 1))).not.toBe(subjectsSig("s1", rows));
  });

  it("科目名里塞控制字符：撞不出同一个指纹", () => {
    // 用户自己写的名字里能有控制字符，不能拼出同一个指纹（伪造 → 界面不重画）
    const nul = String.fromCharCode(0);
    const a = [{ id: "s1", name: "政" + nul + "治", meta: "1 张" }];
    const b = [{ id: "s1", name: "政治", meta: "1 张" }];
    expect(subjectsSig("s1", a)).not.toBe(subjectsSig("s1", b));
  });

  it("科目名里带分隔符 / 引号：也撞不出同一个指纹", () => {
    const a = [{ id: "s1", name: 'a","b', meta: "1 张" }];
    const b = [{ id: "s1", name: "a", meta: 'b","1 张' }];
    expect(subjectsSig("s1", a)).not.toBe(subjectsSig("s1", b));
  });
});
