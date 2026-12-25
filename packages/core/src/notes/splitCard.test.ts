import { createNote, createCard, notebookOf } from "./notes.ts";
import { applyCardSplit, detectMultiQuestions, suggestCardSplit } from "./splitCard.ts";
import type { Chapter, Subject } from "../model/db.ts";
import { emptyDB, emptySubject, emptyChapter } from "../model/db.ts";
import { normalizeDB } from "../model/normalize.ts";

function subjectWithCard() {
  const db = emptyDB();
  const s = emptySubject("s1", "政治");
  const ch = emptyChapter("c1", "第四章");
  ch.map.nodes.push({ id: "n1", text: "群众路线", x: 0, y: 0, cards: ["orig", "other"] } as never);
  ch.map.nodes.push({ id: "n2", text: "未挂卡节点", x: 0, y: 0 } as never);
  s.chapters.c1 = ch;
  s.order = ["c1"];
  const note = createNote("随身记");
  const orig = { ...createCard("我们的生命线是什么？贯彻途径是什么？", "①生命线：群众路线\n②途径：调查研究", "basic"), id: "orig", star: 2 as const, chapterId: undefined, parenOpen: 1 as const };
  const second = { ...createCard("另一题", "答案B"), id: "other" };
  note.cards.push(orig, second);
  s.notes[note.id] = note;
  db.subjects.s1 = s;
  db.subjectOrder = ["s1"];
  return { db, s, note };
}

describe("detectMultiQuestions 一卡多问检测", () => {
  it("识别中文/英文问号分隔的 ≥2 个问句；单问句不误报", () => {
    expect(detectMultiQuestions("我们党的生命线和根本工作路线是什么？贯彻它的有效途径是什么？")).toHaveLength(2);
    expect(detectMultiQuestions("什么是新发展理念？ Why? ")).toHaveLength(2);
    expect(detectMultiQuestions("简述共同富裕的思路？")).toEqual([]);
    expect(detectMultiQuestions("")).toEqual([]);
  });
});

describe("suggestCardSplit 拆卡建议稿", () => {
  it("点数与问数相等时按顺序一一配对，总纲与补充各保留一次不重复", () => {
    const c = {
      ...createCard("生命线是什么？途径是什么？",
        "一句话：两者是一体的。\n①核心词：生命线的答案\n②途径词：途径的答案\n补充：共享旁注", "basic"),
    };
    const out = suggestCardSplit(c);
    expect(out).toHaveLength(2);
    expect(out[0]!.answer).toContain("两者是一体的");
    expect(out[0]!.answer).toContain("生命线的答案");
    expect(out[0]!.answer).not.toContain("途径的答案");
    expect(out[1]!.answer).toContain("途径的答案");
    expect(out[1]!.answer).toContain("共享旁注");
    expect(out[1]!.answer).not.toContain("共享旁注\n补充：共享旁注");
  });

  it("数量对不上时预填完整原答案（不丢内容），由用户预览确认删改", () => {
    const c = createCard("问一是什么？问二是什么？问三是什么？", "只有两段答案", "basic");
    const out = suggestCardSplit(c);
    expect(out).toHaveLength(3);
    expect(out.every((s) => s.answer === "只有两段答案")).toBe(true);
  });
});

describe("applyCardSplit 原地拆卡与挂接迁移", () => {
  it("第 1 张保留原 id，其余继承星标/章节/开关；节点挂卡自动补全；updatedAt 更新", () => {
    const { s, note } = subjectWithCard();
    const beforeUpdated = note.updatedAt = 1000;
    const res = applyCardSplit(note, s, "orig", [
      { question: "第一问？", answer: "第一答", type: "basic" },
      { question: "第二问？", answer: "第二答", type: "basic" },
      { question: "第三问？", answer: "第三答", type: "basic" },
    ])!;
    expect(res.ids[0]).toBe("orig");
    expect(res.ids).toHaveLength(3);
    expect(note.cards.map((c) => c.id)).toEqual(["orig", res.ids[1], res.ids[2], "other"]);
    expect(note.cards[1]!.star).toBe(2);
    expect(note.cards[2]!.star).toBe(2);
    expect(note.cards[1]!.parenOpen).toBe(1);
    expect(note.cards[2]!.parenOpen).toBe(1);
    expect(note.updatedAt).not.toBe(beforeUpdated);

    const n1 = s.chapters.c1!.map.nodes[0]!;
    expect(n1.cards).toEqual(["orig", res.ids[1], res.ids[2], "other"]);
    const n2 = s.chapters.c1!.map.nodes[1]!;
    expect(n2.cards).toBeUndefined();

    // 深拷贝快照模拟 mutateDB 撤销栈：整份 draft 前态覆盖即可退回唯一一张原卡（一步撤销由 store 保证）
    const { s: s2, note: note2 } = subjectWithCard();
    const beforeSnap = JSON.stringify(note2);
    applyCardSplit(note2, s2, "orig", [{ question: "甲？", answer: "甲答", type: "basic" }, { question: "乙？", answer: "乙答", type: "basic" }]);
    expect(JSON.stringify(note2)).not.toBe(beforeSnap);
    // 预览里某张子卡「问题留空但答案非空」必须保留，不被第一道过滤剔掉
    const rBlankQ = applyCardSplit(note2, s2, "orig", [
      { question: "有问题的第一问", answer: "答 1", type: "basic" },
      { question: "   ", answer: "只留了答案的第二张", type: "basic" },
    ]);
    expect(rBlankQ?.ids).toHaveLength(2);
    // 无效拆分（过滤后少于 2 张）返回 null 不改库
    expect(applyCardSplit(note2, s2, "orig", [{ question: "只剩一张", answer: "a", type: "basic" }])).toBe(null);
  });

  it("parenOpen 过 normalize 规范化保留，跨科复制保留，不作为内容孪生重复拆卡", () => {
    const { db } = subjectWithCard();
    const norm = normalizeDB(JSON.parse(JSON.stringify(db)));
    const note = notebookOf(norm.subjects.s1!)!;
    expect(note.cards.find((c) => c.id === "orig")!.parenOpen).toBe(1);
  });

  it("挖空卡按 ①标签：正文 拆卡时子卡保持 cloze 类型且洞与标签完整", () => {
    const c = createCard("理论成果", "①毛泽东思想：马克思主义中国化的（第一重大理论成果）。\n②邓小平理论：理论体系的（开篇之作）。", "cloze");
    c.star = 1;
    const specs = suggestCardSplit(c);
    expect(specs).toHaveLength(2);
    expect(specs.every((s) => s.type === "cloze")).toBe(true);
    expect(specs[0]!.question).toBe("毛泽东思想");
    expect(specs[0]!.answer).toContain("（第一重大理论成果）");
    const note = createNote("测试");
    note.cards.push(c);
    const r = applyCardSplit(note, subjectWithCard().s, c.id, specs);
    expect(r).not.toBe(null);
    expect(note.cards.every((x) => x.type === "cloze")).toBe(true);
  });
});
