import { findHoles } from "./parse.ts";
import {
  findLeadLabelRanges,
  listHoleEntries,
  unwrapHoleAt,
  wrapOrUnwrapSelection,
} from "./editCloze.ts";

describe("wrapOrUnwrapSelection（挖空/取消挖空幂等切换）", () => {
  it("普通选中文字包括号，且选区落在内部文字上（再按一次即可还原）", () => {
    const r1 = wrapOrUnwrapSelection("采用和平赎买方法", 2, 6);
    expect(r1.text).toBe("采用（和平赎买）方法");
    const r2 = wrapOrUnwrapSelection(r1.text, r1.selStart, r1.selEnd);
    expect(r2.text).toBe("采用和平赎买方法");
    expect(r2.selStart).toBe(2);
    expect(r2.selEnd).toBe(6);
  });

  it("选区包含外层（）时直接剥外层，不套成双层括号", () => {
    const r = wrapOrUnwrapSelection("改革（开放）政策", 2, 6);
    expect(r.text).toBe("改革开放政策");
    expect(r.selStart).toBe(2);
    expect(r.selEnd).toBe(4);
  });

  it("选区两侧紧贴（）时也剥外层括号", () => {
    const r = wrapOrUnwrapSelection("第一，用（和平赎买）的方法", 5, 9);
    expect(r.text).toBe("第一，用和平赎买的方法");
    expect(r.selStart).toBe(4);
    expect(r.selEnd).toBe(8);
  });

  it("空选区插入全角空白挖空，光标停中间；越界下标夹紧不崩", () => {
    const r = wrapOrUnwrapSelection("前后", 99, 120);
    expect(r.text).toBe("前后（　　）");
    expect(r.selStart).toBe(4);
    expect(r.selEnd).toBe(4);
  });
});

describe("unwrapHoleAt（去光标处洞的括号）", () => {
  it("去掉含答案洞的括号、保留答案文字", () => {
    const t = "毛泽东思想是（第一重大理论成果）和（第二次飞跃）";
    const pos = t.indexOf("重大");
    const r = unwrapHoleAt(t, pos)!;
    expect(r.text).toBe("毛泽东思想是第一重大理论成果和（第二次飞跃）");
    expect(r.selStart).toBe(r.selEnd);
  });

  it("空白挖空整体去掉不留空格；点在两括号外空档时去左侧最近洞；无洞返回 null", () => {
    expect(unwrapHoleAt("甲（　　）乙", 3)!.text).toBe("甲乙");
    expect(unwrapHoleAt("（赎买）和平", 4)!.text).toBe("赎买和平");
    expect(unwrapHoleAt("没有括号", 2)).toBe(null);
  });
});

describe("listHoleEntries 与 findLeadLabelRanges", () => {
  it("listHoleEntries 与 findHoles 数量/位置完全一致，并标出疑似序号/注释", () => {
    const text = "①理论（核心）\n（1）句首编号豁免\n句中有（2）个序号和（如和平赎买）注释";
    const entries = listHoleEntries(text);
    const holes = findHoles(text);
    expect(entries.length).toBe(holes.length);
    expect(entries[0]!.answer).toBe("核心");
    const two = entries.find((e) => e.answer === "2");
    expect(two?.suspectHint).toBe("疑似序号");
    const note = entries.find((e) => e.answer.startsWith("如"));
    expect(note?.suspectHint).toBe("疑似注释");
  });

  it("findLeadLabelRanges 只圈短行首标签且不含冒号，长句/句中标签不圈", () => {
    const t = "①毛泽东思想：中国化成果\n②邓小平理论：开篇之作\n普通句子冒号：不应当当短标签加粗加长版测试示例一二三：xx";
    const rs = findLeadLabelRanges(t);
    expect(rs.length).toBe(2);
    expect(t.slice(rs[0]!.start, rs[0]!.end)).toBe("①毛泽东思想");
    expect(t.slice(rs[1]!.start, rs[1]!.end)).toBe("②邓小平理论");
  });
});
