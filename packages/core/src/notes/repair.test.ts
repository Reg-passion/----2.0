import {
  applyCardRepairs,
  buildEmptyClozeFixOps,
  countEmptyClozes,
  suggestFullWidthFromHalf,
  isEmptyCloze,
  studyCardType,
  suggestClozeText,
  toBasicPatch,
} from "./repair.ts";
import { createCard, createNote } from "./notes.ts";
import { countHoles } from "../cloze/parse.ts";

describe("studyCardType / isEmptyCloze：0 洞挖空卡按问答卡兜底", () => {
  it("有洞的挖空卡仍是挖空卡", () => {
    const c = createCard("", "采用（和平赎买）的办法", "cloze");
    expect(isEmptyCloze(c)).toBe(false);
    expect(studyCardType(c)).toBe("cloze");
  });

  it("0 洞挖空卡在背诵里按 basic 处理，不再单面亮全文", () => {
    const c = createCard("时代背景（五点）", "①世界百年未有之大变局加速演进；②…", "cloze");
    expect(isEmptyCloze(c)).toBe(true);
    expect(studyCardType(c)).toBe("basic");
  });

  it("普通问答卡按 basic 处理，哪怕答案里有（）也算问答卡", () => {
    const c = createCard("问题", "答案带（括号内容）");
    expect(studyCardType(c)).toBe("basic");
  });

  it("只有行首编号（1）（2）不算挖空", () => {
    const c = createCard("第一", "（1）第一点\n（2）第二点", "cloze");
    expect(isEmptyCloze(c)).toBe(true);
  });
});

describe("countEmptyClozes", () => {
  it("支持按章节过滤与整库统计", () => {
    const note = createNote("随身记");
    const a = createCard("q1", "没有洞", "cloze");
    a.chapterId = "c1";
    const b = createCard("q2", "有（洞）", "cloze");
    b.chapterId = "c1";
    const c = createCard("q3", "另一章没洞", "cloze");
    c.chapterId = "c2";
    note.cards.push(a, b, c);
    expect(countEmptyClozes(note)).toBe(2);
    expect(countEmptyClozes(note, "c1")).toBe(1);
    expect(countEmptyClozes(note, "c3")).toBe(0);
  });
});

describe("suggestClozeText：分点辅助挖空只给建议稿", () => {
  it("单行连写的①②分点拆成独立洞，编号和分号留在洞外", () => {
    const src = "①世界百年未有之大变局加速演进；②中华民族伟大复兴进入关键时期";
    const r = suggestClozeText(src);
    expect(r.added).toBe(2);
    expect(r.text).toBe("①（世界百年未有之大变局加速演进）；②（中华民族伟大复兴进入关键时期）");
    expect(countHoles(r.text)).toBe(2);
    expect(studyCardType({ type: "cloze", answer: r.text })).toBe("cloze");
  });

  it("标签——内容与标签：内容优先挖说明部分", () => {
    const src = "三大主题\n方向道路——中国特色社会主义；目标任务——社会主义现代化强国";
    const r = suggestClozeText(src);
    expect(r.text).toContain("（三大主题）");
    expect(r.text).toContain("方向道路——（中国特色社会主义）；");
    expect(r.text).toContain("目标任务——（社会主义现代化强国）");
    expect(r.added).toBe(3);
  });

  it("含冒号列举的内容整段挖冒号后的答案", () => {
    const r = suggestClozeText("六个必须坚持：人民至上、自信自立、守正创新");
    expect(r.text).toBe("六个必须坚持：（人民至上、自信自立、守正创新）");
    expect(r.added).toBe(1);
  });

  it("已有挖空的行原样不动、不重复包", () => {
    const src = "第一，用（和平赎买）的方法改造工商业。\n第二行没有洞";
    const r = suggestClozeText(src);
    expect(r.text).toContain("第一，用（和平赎买）的方法改造工商业。");
    expect(countHoles(r.text)).toBeGreaterThanOrEqual(2);
  });

  it("空文本与纯编号行不强行生成，原样返回", () => {
    expect(suggestClozeText("").added).toBe(0);
    expect(suggestClozeText("").text).toBe("");
    const blank = suggestClozeText("（　　）\n（赎买）");
    expect(blank.added).toBe(0);
  });

  it("编号（1）保留在洞外，不会被行首编号规则吃掉洞", () => {
    const r = suggestClozeText("（1）坚持党的全面领导");
    expect(r.text).toBe("（1）（坚持党的全面领导）");
    expect(countHoles(r.text)).toBe(1);
  });
});

describe("toBasicPatch 与 applyCardRepairs", () => {
  it("转问答卡：answer 一字不动、question 非空保留", () => {
    const c = createCard("魂脉与根脉", "马克思主义是魂脉，中华优秀传统文化是根脉。", "cloze");
    const p = toBasicPatch(c);
    expect(p.type).toBe("basic");
    expect(p.question).toBe("魂脉与根脉");
    expect(p.answer).toBe(c.answer);
  });

  it("question 为空时用首行生成兜底题干，answer 不动", () => {
    const c = createCard("", "这是一个比较长的答案首行用来测试截断效果超过了十八个字\n第二行", "cloze");
    const p = toBasicPatch(c);
    expect(p.question).toContain("请默写：");
    expect(p.answer).toBe(c.answer);
  });

  it("批量修复一次改多卡：转类型、清星标、跳过不存在 id、统计真实改动数", () => {
    const note = createNote("随身记");
    const a = createCard("问A", "答案A", "cloze");
    a.star = 1;
    const b = createCard("问B", "答案B", "cloze");
    b.star = 2;
    note.cards.push(a, b);
    note.updatedAt = 12345;

    const ops = [
      { cardId: a.id, type: "basic" as const, clearStar: true },
      { cardId: b.id, type: "basic" as const, clearStar: true },
      { cardId: "b_not_exist", type: "basic" as const },
    ];
    const n = applyCardRepairs(note, ops);
    expect(n).toBe(2);
    expect(note.cards[0]!.type).toBeUndefined();
    expect(note.cards[0]!.star).toBeUndefined();
    expect(note.cards[1]!.star).toBeUndefined();
    expect(note.cards[0]!.question).toBe("问A");
    expect(note.cards[0]!.answer).toBe("答案A");
    expect(note.updatedAt).not.toBe(12345);
  });

  it("幂等：同一份修复再跑一遍返回 0 且不更新 updatedAt", () => {
    const note = createNote("随身记");
    const a = createCard("问A", "答案A", "cloze");
    note.cards.push(a);
    const op = [{ cardId: a.id, type: "basic" as const }];
    expect(applyCardRepairs(note, op)).toBe(1);
    const stamp = note.updatedAt;
    expect(applyCardRepairs(note, op)).toBe(0);
    expect(note.updatedAt).toBe(stamp);
  });
});

describe("suggestFullWidthFromHalf：半角括号老数据救回挖空", () => {
  it("(全面的) 这类半角答案转成中文（）真洞", () => {
    const a = "(全面的)——领导对象\n(系统的)——把方向\n(整体的)——组织";
    const r = suggestFullWidthFromHalf(a);
    expect(r).toBe("（全面的）——领导对象\n（系统的）——把方向\n（整体的）——组织");
    expect(countHoles(r ?? "")).toBe(3);
  });

  it("纯数字编号（1）不当挖空，转完仍 0 洞时返回 null 交给转问答", () => {
    expect(suggestFullWidthFromHalf("（1）第一点\n(2) 第二点")).toBe(null);
    expect(suggestFullWidthFromHalf("普通没有括号的答案")).toBe(null);
  });

  it("已经有全角洞的卡不处理（返回 null）", () => {
    expect(suggestFullWidthFromHalf("已有（中文洞）再加 (其他)")).toBe(null);
  });
});

describe("buildEmptyClozeFixOps", () => {
  it("只处理范围内的空挖空卡，可顺带清星，不碰正常挖空卡的类型", () => {
    const note = createNote("随身记");
    const a = createCard("问A", "没洞A", "cloze");
    a.chapterId = "c1";
    a.star = 1;
    const b = createCard("问B", "有（洞）B", "cloze");
    b.chapterId = "c1";
    b.star = 1;
    const c = createCard("问C", "没洞C", "cloze");
    c.chapterId = "c2";
    note.cards.push(a, b, c);

    const ops = buildEmptyClozeFixOps(note, "c1", true);
    expect(ops).toHaveLength(2);
    expect(ops[0]!.type).toBe("basic");
    expect(ops[1]!.clearStar).toBe(true);
    expect(ops[1]!.type).toBeUndefined();

    const onlyEmptyNoStar = buildEmptyClozeFixOps(note, null, false);
    expect(onlyEmptyNoStar).toHaveLength(2);
    expect(onlyEmptyNoStar.every((op) => op.clearStar === undefined)).toBe(true);
  });
});
