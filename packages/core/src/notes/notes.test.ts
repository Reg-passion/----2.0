import {
  addCard,
  cardCount,
  cardType,
  createCard,
  createNote,
  deleteNote,
  findNodesLinkedTo,
  isCardType,
  isNoteEmpty,
  linkNoteToNode,
  listNotes,
  moveCard,
  noteStats,
  removeCard,
  setCardType,
  studyCards,
  toggleCardStar,
  unlinkNoteFromNode,
  updateCardAnswer,
  updateCardQuestion,
} from "./notes.ts";
import { emptyChapter, emptySubject, type Chapter, type Subject } from "../model/db.ts";

function makeSubject(): { subject: Subject; chapter: Chapter; n1: string; n2: string; n3: string } {
  const subject = emptySubject("s1", "政治");
  const chapter = emptyChapter("c1", "第一章");
  subject.chapters["c1"] = chapter;
  subject.order = ["c1"];

  chapter.map.nodes = [
    { id: "n1", text: "题干", x: 0, y: 0, raw: 1 },
    { id: "n2", text: "要点一", x: 200, y: 0 },
    { id: "n3", text: "要点二", x: 200, y: 100 },
  ];
  chapter.map.links = [
    { from: "n1", to: "n2" },
    { from: "n1", to: "n3" },
  ];

  return { subject, chapter, n1: "n1", n2: "n2", n3: "n3" };
}

describe("createNote / createCard", () => {
  it("新建笔记默认无卡", () => {
    const note = createNote("第三章 社会主义改造理论");
    expect(note.title).toBe("第三章 社会主义改造理论");
    expect(note.cards).toHaveLength(0);
  });

  it("空标题用默认名", () => {
    expect(createNote("").title).toBe("未命名笔记");
    expect(createNote("   ").title).toBe("未命名笔记");
  });

  it("新建卡有正反两面", () => {
    const card = createCard("为什么要马克思主义中国化时代化？", "第一，是内在要求。");
    expect(card.question).toBe("为什么要马克思主义中国化时代化？");
    expect(card.answer).toBe("第一，是内在要求。");
  });

  it("空卡两面都是空串", () => {
    const card = createCard();
    expect(card.question).toBe("");
    expect(card.answer).toBe("");
  });
});

describe("卡片操作", () => {
  it("addCard 增加卡", () => {
    const note = createNote("t");
    addCard(note, "问题1", "答案1");
    addCard(note, "问题2", "答案2");
    expect(note.cards).toHaveLength(2);
    expect(note.cards[0]!.question).toBe("问题1");
  });

  it("removeCard 删除卡", () => {
    const note = createNote("t");
    const c = addCard(note, "q", "a");
    expect(removeCard(note, c.id)).toBe(true);
    expect(note.cards).toHaveLength(0);
  });

  it("removeCard 不存在返回 false", () => {
    const note = createNote("t");
    expect(removeCard(note, "ghost")).toBe(false);
  });

  it("updateCardQuestion 改正面", () => {
    const note = createNote("t");
    const c = addCard(note, "旧问题", "答案");
    expect(updateCardQuestion(note, c.id, "新问题")).toBe(true);
    expect(note.cards[0]!.question).toBe("新问题");
    expect(note.cards[0]!.answer).toBe("答案");
  });

  it("updateCardAnswer 改背面", () => {
    const note = createNote("t");
    const c = addCard(note, "问题", "旧答案");
    expect(updateCardAnswer(note, c.id, "新答案")).toBe(true);
    expect(note.cards[0]!.answer).toBe("新答案");
    expect(note.cards[0]!.question).toBe("问题");
  });

  it("toggleCardStar 加星 / 取消", () => {
    const note = createNote("t");
    const c = addCard(note, "q", "a");
    toggleCardStar(note, c.id);
    expect(note.cards[0]!.star).toBe(1);
    toggleCardStar(note, c.id);
    expect(note.cards[0]!.star).toBeUndefined();
  });

  it("moveCard 上移", () => {
    const note = createNote("t");
    addCard(note, "A", "");
    const b = addCard(note, "B", "");
    addCard(note, "C", "");
    moveCard(note, b.id, -1);
    expect(note.cards.map((c) => c.question)).toEqual(["B", "A", "C"]);
  });

  it("moveCard 下移", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    addCard(note, "B", "");
    addCard(note, "C", "");
    moveCard(note, a.id, 1);
    expect(note.cards.map((c) => c.question)).toEqual(["B", "A", "C"]);
  });

  it("moveCard 越界返回 false", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    expect(moveCard(note, a.id, -1)).toBe(false);
    expect(moveCard(note, a.id, 1)).toBe(false);
  });
});

describe("关联笔记到节点", () => {
  it("成功关联", () => {
    const { subject, chapter, n2 } = makeSubject();
    const note = createNote("笔记");
    subject.notes[note.id] = note;

    expect(linkNoteToNode(subject, chapter, n2, note.id)).toBe(true);
    expect(chapter.map.nodes.find((n) => n.id === n2)!.note).toBe(note.id);
  });

  it("笔记不存在时关联失败", () => {
    const { subject, chapter, n2 } = makeSubject();
    expect(linkNoteToNode(subject, chapter, n2, "ghost")).toBe(false);
  });

  it("一份笔记可被多个节点关联", () => {
    const { subject, chapter, n2, n3 } = makeSubject();
    const note = createNote("共用");
    subject.notes[note.id] = note;
    linkNoteToNode(subject, chapter, n2, note.id);
    linkNoteToNode(subject, chapter, n3, note.id);
    expect(chapter.map.nodes.find((n) => n.id === n3)!.note).toBe(note.id);
  });

  it("解除关联不删笔记", () => {
    const { subject, chapter, n2 } = makeSubject();
    const note = createNote("t");
    subject.notes[note.id] = note;
    linkNoteToNode(subject, chapter, n2, note.id);
    expect(unlinkNoteFromNode(chapter, n2)).toBe(true);
    expect(subject.notes[note.id]).toBeDefined();
  });
});

describe("deleteNote 级联清引用", () => {
  it("删笔记会清掉所有指向它的节点引用", () => {
    const { subject, chapter, n2, n3 } = makeSubject();
    const note = createNote("会被删的");
    subject.notes[note.id] = note;
    linkNoteToNode(subject, chapter, n2, note.id);
    linkNoteToNode(subject, chapter, n3, note.id);

    expect(deleteNote(subject, note.id)).toBe(true);
    expect(subject.notes[note.id]).toBeUndefined();
    expect(chapter.map.nodes.find((n) => n.id === n2)!.note).toBeUndefined();
    expect(chapter.map.nodes.find((n) => n.id === n3)!.note).toBeUndefined();
  });

  it("删笔记会清子图里的引用", () => {
    const { subject, chapter } = makeSubject();
    const note = createNote("t");
    subject.notes[note.id] = note;

    chapter.subMaps["f1"] = {
      id: "f1",
      name: "子图",
      owner: null,
      nodes: [{ id: "sn1", text: "子图节点", x: 0, y: 0, note: note.id }],
      links: [],
    };

    deleteNote(subject, note.id);
    expect(chapter.subMaps["f1"]!.nodes[0]!.note).toBeUndefined();
  });
});

describe("findNodesLinkedTo", () => {
  it("找出所有引用该笔记的节点", () => {
    const { subject, chapter, n2, n3 } = makeSubject();
    const note = createNote("t");
    subject.notes[note.id] = note;
    linkNoteToNode(subject, chapter, n2, note.id);
    linkNoteToNode(subject, chapter, n3, note.id);

    const refs = findNodesLinkedTo(subject, note.id);
    expect(refs).toHaveLength(2);
    expect(refs[0]!.chapterName).toBe("第一章");
  });
});

describe("统计", () => {
  it("listNotes 按更新时间倒序", () => {
    const { subject } = makeSubject();
    const a = createNote("A");
    const b = createNote("B");
    a.updatedAt = 1000;
    b.updatedAt = 2000;
    subject.notes[a.id] = a;
    subject.notes[b.id] = b;

    expect(listNotes(subject)[0]!.title).toBe("B");
  });

  it("cardCount", () => {
    const note = createNote("t");
    addCard(note, "q1", "a1");
    addCard(note, "q2", "a2");
    expect(cardCount(note)).toBe(2);
  });

  it("isNoteEmpty 判断空笔记", () => {
    const note = createNote("t");
    expect(isNoteEmpty(note)).toBe(true);
    addCard(note, "问题", "");
    expect(isNoteEmpty(note)).toBe(false);
  });
});

describe("卡片类型", () => {
  it("不写类型默认问答卡", () => {
    const card = createCard("问题", "答案");
    expect(card.type).toBeUndefined();
    expect(cardType(card)).toBe("basic");
  });

  it("显式创建挖空卡", () => {
    const card = createCard("提示", "社会主义的本质是（共同富裕）。", "cloze");
    expect(card.type).toBe("cloze");
    expect(cardType(card)).toBe("cloze");
  });

  it("setCardType 双向切换", () => {
    const note = createNote("t");
    const card = addCard(note, "q", "a（洞）");
    expect(setCardType(note, card.id, "cloze")).toBe(true);
    expect(note.cards[0]!.type).toBe("cloze");
    expect(setCardType(note, card.id, "basic")).toBe(true);
    expect(note.cards[0]!.type).toBeUndefined();
  });

  it("setCardType 卡不存在返回 false", () => {
    const note = createNote("t");
    expect(setCardType(note, "ghost", "cloze")).toBe(false);
  });

  it("isCardType 类型守卫", () => {
    expect(isCardType("cloze")).toBe(true);
    expect(isCardType("basic")).toBe(true);
    expect(isCardType("other")).toBe(false);
    expect(isCardType(undefined)).toBe(false);
  });

  it("noteStats 统计两类卡与挖空数", () => {
    const note = createNote("t");
    addCard(note, "q1", "无挖空");
    const c = addCard(note, "提示", "（甲）和（乙），还有（丙）", "cloze");
    toggleCardStar(note, c.id);
    addCard(note, "q3", "普通（洞）");
    const stats = noteStats(note);
    expect(stats.cards).toBe(3);
    expect(stats.basic).toBe(2);
    expect(stats.cloze).toBe(1);
    expect(stats.holes).toBe(4);
    expect(stats.starred).toBe(1);
  });

  it("空笔记统计全 0", () => {
    expect(noteStats(createNote("t"))).toEqual({
      cards: 0,
      basic: 0,
      cloze: 0,
      holes: 0,
      starred: 0,
    });
  });
});

describe("背诵顺序", () => {
  it("默认按原顺序，不改动笔记", () => {
    const note = createNote("t");
    addCard(note, "A", "");
    addCard(note, "B", "");
    addCard(note, "C", "");

    const order = studyCards(note);
    expect(order.map((c) => c.question)).toEqual(["A", "B", "C"]);
    expect(note.cards.map((c) => c.question)).toEqual(["A", "B", "C"]);
    expect(order).not.toBe(note.cards);
  });

  it("只要星标卡", () => {
    const note = createNote("t");
    addCard(note, "A", "");
    const b = addCard(note, "B", "");
    addCard(note, "C", "");
    toggleCardStar(note, b.id);

    expect(studyCards(note, { starOnly: true }).map((c) => c.question)).toEqual(["B"]);
  });

  it("没有星标卡时返回空数组", () => {
    const note = createNote("t");
    addCard(note, "A", "");
    expect(studyCards(note, { starOnly: true })).toEqual([]);
  });

  it("打乱顺序可复现，且不丢卡", () => {
    const note = createNote("t");
    for (const q of ["A", "B", "C", "D", "E"]) addCard(note, q, "");

    // 固定随机源：Fisher-Yates 的 j 永远是 0
    const order = studyCards(note, { shuffle: true, random: () => 0 });
    expect(order).toHaveLength(5);
    expect(order.map((c) => c.question).sort()).toEqual(["A", "B", "C", "D", "E"]);
    expect(order.map((c) => c.question)).not.toEqual(["A", "B", "C", "D", "E"]);
    expect(note.cards.map((c) => c.question)).toEqual(["A", "B", "C", "D", "E"]);
  });
});
