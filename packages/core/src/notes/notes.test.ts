import {
  addCard,
  assignToChapter,
  cardAnswerPlain,
  cardAnswerSnippet,
  cardFromText,
  cardHaystack,
  cardQuestionPlain,
  cardType,
  cardsInChapter,
  chaptersOf,
  createCard,
  createChapter,
  createNote,
  deleteChapter,
  ensureNotebook,
  isCardType,
  moveCard,
  moveCardTo,
  notebookOf,
  noteStats,
  normalizeQuery,
  removeCard,
  renameChapter,
  setCardType,
  sortCardsByStar,
  studyCards,
  toggleCardStar,
  transferCards,
  updateCardAnswer,
  updateCardQuestion,
} from "./notes.ts";
import { emptySubject } from "../model/db.ts";

describe("createNote / createCard", () => {
  it("新建随身记默认无卡", () => {
    const note = createNote("随身记");
    expect(note.title).toBe("随身记");
    expect(note.cards).toHaveLength(0);
  });

  it("空标题用默认名", () => {
    expect(createNote("").title).toBe("随身记");
    expect(createNote("   ").title).toBe("随身记");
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

  it("同值重复提交 / 重复设同类型不改 updatedAt（防抖 flush 不制造假写库）", () => {
    const note = createNote("t");
    const c = addCard(note, "问题", "答案", "cloze");
    const stamp = note.updatedAt = 12345;
    updateCardQuestion(note, c.id, "问题");
    updateCardAnswer(note, c.id, "答案");
    setCardType(note, c.id, "cloze");
    expect(note.updatedAt).toBe(stamp);
    expect(updateCardAnswer(note, c.id, "新答案")).toBe(true);
    expect(note.updatedAt > stamp).toBe(true);
  });

  it("检索缓存跨对象克隆（同字符串新对象）仍然命中且结果一致", () => {
    const c1 = createCard("【新发展理念】是什么？", "创新、协调、（绿色）发展");
    const c2 = { ...c1 };
    expect(cardHaystack(c1)).toBe(cardHaystack(c2));
    expect(cardQuestionPlain(c1)).toBe("新发展理念是什么？");
  });

  it("updateCardAnswer 改背面", () => {
    const note = createNote("t");
    const c = addCard(note, "问题", "旧答案");
    expect(updateCardAnswer(note, c.id, "新答案")).toBe(true);
    expect(note.cards[0]!.answer).toBe("新答案");
    expect(note.cards[0]!.question).toBe("问题");
  });

  it("toggleCardStar 加星 / 双星标 / 取消", () => {
    const note = createNote("t");
    const c = addCard(note, "q", "a");
    toggleCardStar(note, c.id);
    expect(note.cards[0]!.star).toBe(1);
    toggleCardStar(note, c.id);
    expect(note.cards[0]!.star).toBe(2);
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

  it("moveCardTo 挪到绝对位置", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    addCard(note, "B", "");
    addCard(note, "C", "");
    addCard(note, "D", "");

    // 第 1 张拖到末尾：目标下标按「抽出来之后」的位置算
    moveCardTo(note, a.id, 3);
    expect(note.cards.map((c) => c.question)).toEqual(["B", "C", "D", "A"]);

    // 再拖回最前
    moveCardTo(note, a.id, 0);
    expect(note.cards.map((c) => c.question)).toEqual(["A", "B", "C", "D"]);

    // 中段插入
    moveCardTo(note, a.id, 2);
    expect(note.cards.map((c) => c.question)).toEqual(["B", "C", "A", "D"]);
  });

  it("moveCardTo 越界夹回有效区间，位置没变返回 false", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    addCard(note, "B", "");
    addCard(note, "C", "");

    expect(moveCardTo(note, a.id, -5)).toBe(false); // 夹到 0，本来就在 0
    expect(moveCardTo(note, a.id, 99)).toBe(true); // 夹到末尾
    expect(note.cards.map((c) => c.question)).toEqual(["B", "C", "A"]);
    expect(moveCardTo(note, "ghost", 0)).toBe(false);
  });
});

describe("星标不改位置", () => {
  it("点星标只换档位，卡留在原位", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    addCard(note, "B", "");
    const c = addCard(note, "C", "");

    toggleCardStar(note, c.id);
    expect(note.cards.map((x) => x.question)).toEqual(["A", "B", "C"]);
    expect(note.cards[2]!.star).toBe(1);

    toggleCardStar(note, c.id);
    expect(note.cards.map((x) => x.question)).toEqual(["A", "B", "C"]);
    expect(note.cards[2]!.star).toBe(2);

    toggleCardStar(note, c.id);
    expect(note.cards.map((x) => x.question)).toEqual(["A", "B", "C"]);
    expect(note.cards[2]!.star).toBeUndefined();
    expect(a.id).toBeTruthy();
  });

  it("卡不存在返回 false", () => {
    const note = createNote("t");
    addCard(note, "A", "");
    expect(toggleCardStar(note, "ghost")).toBe(false);
  });

  it("跨本子搬过来的星标卡保留档位，顺序不动", () => {
    const source = createNote("源");
    addCard(source, "X", "");
    const y = addCard(source, "Y2", "");
    toggleCardStar(source, y.id);
    toggleCardStar(source, y.id);

    const target = createNote("目标");
    addCard(target, "T1", "");
    addCard(target, "T2", "");
    expect(transferCards(source, target, [y.id], "copy")).toBe(1);
    const moved = target.cards[target.cards.length - 1]!;
    expect(moved.star).toBe(2);
  });
});

describe("按星标数整理卡库", () => {
  it("双星标 → 星标 → 无星，同档保持原有相对顺序", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    const b = addCard(note, "B", "");
    const c = addCard(note, "C", "");
    addCard(note, "D", "");
    const e = addCard(note, "E", "");

    toggleCardStar(note, c.id); // C ★
    toggleCardStar(note, e.id); // E ★
    toggleCardStar(note, e.id); // E ★★
    toggleCardStar(note, b.id); // B ★
    toggleCardStar(note, a.id); // A ★
    toggleCardStar(note, a.id); // A ★★

    // 点星标不挪位置：顺序仍是 A B C D E
    expect(note.cards.map((x) => x.question)).toEqual(["A", "B", "C", "D", "E"]);
    expect(sortCardsByStar(note)).toBe(true);
    // A 在 E 前（同为双星，保持原顺序）；B、C 单星保持原顺序
    expect(note.cards.map((x) => x.question)).toEqual(["A", "E", "B", "C", "D"]);
    expect(note.cards.map((x) => x.star ?? 0)).toEqual([2, 2, 1, 1, 0]);
  });

  it("整理过的库再点返回 false，不碰 updatedAt", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    const b = addCard(note, "B", "");
    toggleCardStar(note, b.id);
    expect(sortCardsByStar(note)).toBe(true);
    expect(note.cards.map((x) => x.question)).toEqual(["B", "A"]);
    const stamp = note.updatedAt;
    expect(sortCardsByStar(note)).toBe(false);
    expect(note.updatedAt).toBe(stamp);
    expect(a.star).toBeUndefined();
  });

  it("没星标 / 空库 / 单张 → 返回 false，顺序不变", () => {
    const note = createNote("t");
    expect(sortCardsByStar(note)).toBe(false);
    addCard(note, "A", "");
    expect(sortCardsByStar(note)).toBe(false);
    addCard(note, "B", "");
    expect(sortCardsByStar(note)).toBe(false);
    expect(note.cards.map((x) => x.question)).toEqual(["A", "B"]);
  });

  it("整理只改顺序，不改章节归属", () => {
    const note = createNote("t");
    const ch = createChapter(note, "第一章", []);
    const a = addCard(note, "A", "");
    const b = addCard(note, "B", "");
    assignToChapter(note, [b.id], ch.id);
    toggleCardStar(note, b.id);
    expect(sortCardsByStar(note)).toBe(true);
    expect(note.cards.map((x) => x.question)).toEqual(["B", "A"]);
    expect(note.cards[0]!.chapterId).toBe(ch.id);
    expect(note.cards[1]!.chapterId).toBeUndefined();
    expect(a.id).toBeTruthy();
  });
});

describe("随身记定位", () => {
  it("没记过的科目没有随身记", () => {
    expect(notebookOf(emptySubject("s1", "政治"))).toBe(null);
  });

  it("ensureNotebook 惰性建本，重复调用拿到同一本", () => {
    const subject = emptySubject("s1", "政治");
    const a = ensureNotebook(subject);
    const b = ensureNotebook(subject);
    expect(a).toBe(b);
    expect(Object.keys(subject.notes)).toEqual([a.id]);
    expect(notebookOf(subject)).toBe(a);
  });
});

describe("cardFromText 快捷成卡", () => {
  it("含（）挖空 → 挖空卡，整段是原文", () => {
    const card = cardFromText("  社会主义的本质是（共同富裕）。 ");
    expect(cardType(card)).toBe("cloze");
    expect(card.question).toBe("");
    expect(card.answer).toBe("社会主义的本质是（共同富裕）。");
  });

  it("问句 → 问答卡，首行当问题", () => {
    const card = cardFromText("为什么要改革开放？\n解放和发展生产力");
    expect(cardType(card)).toBe("basic");
    expect(card.question).toBe("为什么要改革开放？");
    expect(card.answer).toBe("解放和发展生产力");
  });

  it("单行问句 → 问答卡，背面留空待补", () => {
    const card = cardFromText("简述新发展理念");
    expect(card.question).toBe("简述新发展理念");
    expect(card.answer).toBe("");
  });

  it("普通陈述 → 问答卡，整段当答案", () => {
    const card = cardFromText("新发展理念：创新、协调、绿色、开放、共享");
    expect(cardType(card)).toBe("basic");
    expect(card.question).toBe("");
    expect(card.answer).toBe("新发展理念：创新、协调、绿色、开放、共享");
  });

  it("标题块首行当问题", () => {
    const card = cardFromText("第一节 概述\n正文一句", true);
    expect(card.question).toBe("第一节 概述");
    expect(card.answer).toBe("正文一句");
  });

  it("行首编号不算挖空，导入成问答卡", () => {
    const card = cardFromText("（1）第一项内容。");
    expect(cardType(card)).toBe("basic");
    expect(card.answer).toBe("（1）第一项内容。");
  });

  it("带行首编号的标题块仍走问答题", () => {
    const card = cardFromText("（一）马克思主义中国化时代化的内涵", true);
    expect(cardType(card)).toBe("basic");
    expect(card.question).toBe("（一）马克思主义中国化时代化的内涵");
    expect(card.answer).toBe("");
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
    toggleCardStar(note, c.id); // 双星标
    addCard(note, "q3", "普通（洞）");
    const stats = noteStats(note);
    expect(stats.cards).toBe(3);
    expect(stats.basic).toBe(2);
    expect(stats.cloze).toBe(1);
    expect(stats.holes).toBe(3);
    expect(stats.starred).toBe(1);
    expect(stats.doubleStarred).toBe(1);
  });

  it("空笔记统计全 0", () => {
    expect(noteStats(createNote("t"))).toEqual({
      cards: 0,
      basic: 0,
      cloze: 0,
      holes: 0,
      starred: 0,
      doubleStarred: 0,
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

  it("只看双星：只留双星标卡；只看星标包含双星标", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    const b = addCard(note, "B", "");
    addCard(note, "C", "");
    toggleCardStar(note, a.id); // A 单星
    toggleCardStar(note, b.id);
    toggleCardStar(note, b.id); // B 双星

    expect(studyCards(note, { doubleStarOnly: true }).map((c) => c.question)).toEqual(["B"]);
    // 星标不改位置 → 只看星标按卡库原顺序 A、B
    expect(studyCards(note, { starOnly: true }).map((c) => c.question)).toEqual(["A", "B"]);
    // 双星筛选优先于星标筛选
    expect(
      studyCards(note, { starOnly: true, doubleStarOnly: true }).map((c) => c.question),
    ).toEqual(["B"]);
  });

  it("只看双星可按章叠加；没有双星卡返回空数组", () => {
    const note = createNote("t");
    const a = addCard(note, "A", "");
    const b = addCard(note, "B", "");
    const ch = createChapter(note, "甲", [a.id]);
    toggleCardStar(note, a.id);
    toggleCardStar(note, a.id);
    toggleCardStar(note, b.id);
    toggleCardStar(note, b.id);

    expect(
      studyCards(note, { chapterId: ch.id, doubleStarOnly: true }).map((c) => c.question),
    ).toEqual(["A"]);
    expect(studyCards(createNote("空"), { doubleStarOnly: true })).toEqual([]);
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

describe("章节细分", () => {
  function book(): { note: ReturnType<typeof createNote>; ids: string[] } {
    const note = createNote("随身记");
    addCard(note, "A", "");
    addCard(note, "B", "");
    addCard(note, "C", "");
    return { note, ids: note.cards.map((c) => c.id) };
  }

  it("createChapter 建章并把挑中的卡归进去，其余留在未分章", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "  第一章  ", [ids[0]!, ids[2]!]);
    expect(ch.name).toBe("第一章");
    expect(chaptersOf(note)).toHaveLength(1);
    expect(cardsInChapter(note, ch.id).map((c) => c.question)).toEqual(["A", "C"]);
    expect(note.cards[1]!.chapterId).toBeUndefined();
  });

  it("空章节名给默认名", () => {
    const { note } = book();
    expect(createChapter(note, "   ").name).toBe("未命名章节");
  });

  it("一张卡只归一 章：再归入新章会从旧章移走", () => {
    const { note, ids } = book();
    const a = createChapter(note, "甲", [ids[0]!]);
    const b = createChapter(note, "乙", [ids[0]!]);
    expect(cardsInChapter(note, a.id)).toHaveLength(0);
    expect(cardsInChapter(note, b.id)).toHaveLength(1);
  });

  it("assignToChapter(null) 移出章节，卡留在总库", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "甲", [ids[1]!]);
    expect(assignToChapter(note, [ids[1]!], null)).toBe(1);
    expect(note.cards).toHaveLength(3);
    expect(chaptersOf(note)).toHaveLength(1);
    expect(cardsInChapter(note, ch.id)).toHaveLength(0);
    expect(note.cards[1]!.chapterId).toBeUndefined();
  });

  it("重复归入同一章不再记账", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "甲", [ids[0]!]);
    expect(assignToChapter(note, [ids[0]!], ch.id)).toBe(0);
    expect(assignToChapter(note, [ids[0]!], "ghost")).toBe(0);
  });

  it("归入不存在的章：不写悬空归属，原有归属不动", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "甲", [ids[0]!]);
    expect(assignToChapter(note, [ids[1]!], "ghost")).toBe(0);
    expect(note.cards[1]!.chapterId).toBeUndefined();
    expect(assignToChapter(note, [ids[0]!], "ghost")).toBe(0);
    expect(note.cards[0]!.chapterId).toBe(ch.id);
  });

  it("renameChapter 改名，空名不改", () => {
    const { note } = book();
    const ch = createChapter(note, "旧名");
    expect(renameChapter(note, ch.id, "新名")).toBe(true);
    expect(chaptersOf(note)[0]!.name).toBe("新名");
    expect(renameChapter(note, ch.id, "   ")).toBe(false);
    expect(chaptersOf(note)[0]!.name).toBe("新名");
  });

  it("deleteChapter 只摘标记，卡一张不丢，最后一章删掉不留空数组", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "甲", [ids[0]!, ids[1]!]);
    expect(deleteChapter(note, ch.id)).toBe(true);
    expect(note.cards).toHaveLength(3);
    expect(note.cards.every((c) => c.chapterId === undefined)).toBe(true);
    expect("chapters" in note).toBe(false);
    expect(deleteChapter(note, ch.id)).toBe(false);
  });

  it("studyCards 按章取卡，可与只看星标叠加", () => {
    const { note, ids } = book();
    const ch = createChapter(note, "甲", [ids[0]!, ids[1]!]);
    note.cards[0]!.star = 1;
    expect(studyCards(note, { chapterId: ch.id }).map((c) => c.question)).toEqual(["A", "B"]);
    expect(studyCards(note, { chapterId: ch.id, starOnly: true }).map((c) => c.question)).toEqual([
      "A",
    ]);
    expect(studyCards(note, { chapterId: "ghost" })).toHaveLength(0);
  });
});

describe("跨科目复制 / 转移", () => {
  function pair() {
    const source = createNote("源");
    addCard(source, "A", "a", "basic");
    addCard(source, "B", "b", "cloze");
    addCard(source, "C", "c", "basic");
    source.cards[0]!.star = 1;
    const ids = source.cards.map((c) => c.id);
    const chapter = createChapter(source, "第一章", [ids[0]!, ids[2]!]);
    const target = createNote("目标");
    return { source, target, ids, chapter };
  }

  it("copy：源库原样保留，目标拿到独立副本", () => {
    const { source, target, ids } = pair();
    expect(transferCards(source, target, [ids[0]!, ids[1]!], "copy")).toBe(2);

    expect(source.cards.map((c) => c.question)).toEqual(["A", "B", "C"]);
    expect(target.cards.map((c) => c.question)).toEqual(["A", "B"]);
    expect(target.cards[0]!.id).not.toBe(ids[0]);
    expect(target.cards[1]!.id).not.toBe(ids[1]);
    expect(target.cards[0]!.answer).toBe("a");
    expect(target.cards[0]!.star).toBe(1);
    expect(cardType(target.cards[1]!)).toBe("cloze");
  });

  it("copy 不带走章节归属", () => {
    const { source, target, ids } = pair();
    transferCards(source, target, [ids[0]!], "copy");
    expect(target.cards[0]!.chapterId).toBeUndefined();
    expect(source.cards[0]!.chapterId).toBeDefined();
  });

  it("move：源库删除，目标保留原卡 id，清掉章节归属", () => {
    const { source, target, ids, chapter } = pair();
    expect(transferCards(source, target, [ids[0]!, ids[1]!], "move")).toBe(2);

    expect(source.cards.map((c) => c.question)).toEqual(["C"]);
    expect(target.cards.map((c) => c.id)).toEqual([ids[0]!, ids[1]!]);
    expect(target.cards.every((c) => c.chapterId === undefined)).toBe(true);
    expect(cardsInChapter(source, chapter.id).map((c) => c.question)).toEqual(["C"]);
  });

  it("没选中 / id 已不在库 / 同一本：一张不动", () => {
    const { source, target, ids } = pair();
    expect(transferCards(source, target, [], "copy")).toBe(0);
    expect(transferCards(source, target, ["ghost"], "move")).toBe(0);
    expect(transferCards(source, source, [ids[0]!], "copy")).toBe(0);
    expect(source.cards).toHaveLength(3);
    expect(target.cards).toHaveLength(0);
  });
});

describe("cardHaystack 搜索口径", () => {
  it("括号扒掉，跨括号的词也命中", () => {
    const card = createCard("为什么要", "用（赎买）的方法实现和平改造");
    expect(cardHaystack(card)).toContain("用赎买的方法");
  });

  it("【】关键词标记同样不进搜索串", () => {
    const card = createCard("", "答案是【赎买】");
    expect(cardHaystack(card)).toContain("是赎买");
    expect(cardHaystack(card)).not.toContain("【");
  });

  it("大小写归一，查询侧去首尾空白", () => {
    const card = createCard("What is AI?", "artificial intelligence");
    const q = normalizeQuery("  Artificial ");
    expect(q).toBe("artificial");
    expect(cardHaystack(card).includes(q)).toBe(true);
  });

  it("正面背面都能搜到", () => {
    const card = createCard("赎买", "用和平方式");
    expect(cardHaystack(card)).toContain("赎买");
    expect(cardHaystack(card)).toContain("和平方式");
  });

  // 缓存是这张卡性能优化的核心，漏掉失效就是「搜到旧字」
  it("同一张卡连问两次，结果一致（走缓存）", () => {
    const card = createCard("缓存", "命中");
    expect(cardHaystack(card)).toBe(cardHaystack(card));
  });

  it("卡被就地改过，缓存必须失效", () => {
    const card = createCard("旧问题", "旧答案");
    expect(cardHaystack(card)).toContain("旧问题");
    // 直接改字段（不进 store，绕过写时复制），模拟「同一对象被就地修改」
    card.question = "新问题";
    expect(cardHaystack(card)).toContain("新问题");
    expect(cardHaystack(card)).not.toContain("旧问题");
    card.answer = "新答案";
    expect(cardHaystack(card)).toContain("新答案");
    expect(cardHaystack(card)).not.toContain("旧答案");
  });

  it("改完再改回去，也跟得上", () => {
    const card = createCard("甲", "乙");
    expect(cardHaystack(card)).toContain("甲");
    card.question = "丙";
    expect(cardHaystack(card)).toContain("丙");
    card.question = "甲";
    expect(cardHaystack(card)).toContain("甲");
    expect(cardHaystack(card)).not.toContain("丙");
  });

  it("不同卡互不串味", () => {
    const a = createCard("苹果", "");
    const b = createCard("香蕉", "");
    expect(cardHaystack(a)).not.toContain("香蕉");
    expect(cardHaystack(b)).not.toContain("苹果");
  });
});

describe("cardAnswerSnippet 答案命中片段", () => {
  it("答案检索形态去【】、小写", () => {
    const card = createCard("标题", "答案是【新时代】");
    expect(cardAnswerPlain(card)).toBe("答案是新时代");
  });

  it("命中在答案里，前后原样带出", () => {
    const card = createCard("标题", "前文 新时代 后文");
    expect(cardAnswerSnippet(card, "新时代")).toEqual({
      before: "前文 ",
      hit: "新时代",
      after: " 后文",
    });
  });

  it("前后超出窗口就截断并加省略号", () => {
    const card = createCard("标题", "甲".repeat(30) + "新时代" + "乙".repeat(30));
    expect(cardAnswerSnippet(card, "新时代", 4, 5)).toEqual({
      before: "…甲甲甲甲",
      hit: "新时代",
      after: "乙乙乙乙乙…",
    });
  });

  it("只在答案里找：问题里有、答案里没有返回 null", () => {
    const card = createCard("新时代", "没有那个词");
    expect(cardAnswerSnippet(card, "新时代")).toBe(null);
  });

  it("空关键词返回 null；大小写与【】归一后照样命中", () => {
    const card = createCard("", "关于【Artificial】 Intelligence");
    expect(cardAnswerSnippet(card, "")).toBe(null);
    expect(cardAnswerSnippet(card, normalizeQuery("Artificial"))?.hit).toBe("Artificial");
  });

  it("命中片段保留答案原文大小写，不因检索转小写", () => {
    const card = createCard("光合作用", "The process of Photosynthesis converts light");
    const s = cardAnswerSnippet(card, "PHOTOSYNTHESIS", 14, 14);
    expect(s).not.toBe(null);
    expect(s!.hit).toBe("Photosynthesis");
    expect(s!.before).toContain("process");
    expect(s!.after.startsWith(" converts")).toBe(true);
  });

  it("卡被就地改过，片段跟着新答案走", () => {
    const card = createCard("标题", "旧答案");
    expect(cardAnswerSnippet(card, "新词")).toBe(null);
    card.answer = "新词在这里";
    expect(cardAnswerSnippet(card, "新词")?.hit).toBe("新词");
  });
});
