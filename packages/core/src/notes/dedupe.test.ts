import type { Card, Chapter, MapDoc, Note, Subject } from "../model/db.ts";
import {
  applyDuplicateMerge,
  countDuplicateGroups,
  duplicateKeyOf,
  findDuplicateGroups,
  normalizeForDedupe,
} from "./dedupe.ts";
import { cardUsage } from "./links.ts";
import {
  applyReviewResult,
  emptyReviewBook,
  mergeReviewEntriesOnDedupe,
} from "./reviewSchedule.ts";

function card(id: string, q: string, a: string, extra: Partial<Card> = {}): Card {
  return { id, question: q, answer: a, ...extra };
}

function mapDoc(id: string, nodes: MapDoc["nodes"]): MapDoc {
  return { id, name: id, nodes, links: [] } as unknown as MapDoc;
}

function makeSubject(noteCards: Card[], chNodes: MapDoc["nodes"] = [], subNodes: MapDoc["nodes"] = [], ovNodes: MapDoc["nodes"] = []): Subject {
  const ch: Chapter = {
    id: "ch1",
    name: "第一章",
    map: mapDoc("ch1map", chNodes),
    subMaps: { sub1: mapDoc("sub1", subNodes) },
    subMapOrder: ["sub1"],
  } as unknown as Chapter;
  const note: Note = {
    id: "n1",
    title: "随身记",
    chapters: [{ id: "nc1", name: "分组一" }],
    cards: noteCards,
    createdAt: 100,
    updatedAt: 100,
  };
  return {
    id: "s1",
    name: "政治",
    order: ["ch1"],
    chapters: { ch1: ch },
    notes: { n1: note },
    overview: mapDoc("ov", ovNodes),
  } as unknown as Subject;
}

describe("查重归一化与分组", () => {
  it("忽略挖空括号、关键词标记、隐藏壳、标点空白与大小写，保留文字本体", () => {
    expect(normalizeForDedupe("用（赎买）的方法，实现【和平】过渡！〖政策〗")).toBe("用赎买的方法实现和平过渡政策");
    const a = card("a", "三大改造方法？", "用（赎买）的方法");
    const b = card("b", " 三大改造方法 ", "用赎买的方法。");
    expect(duplicateKeyOf(a)).toBe(duplicateKeyOf(b));
  });

  it("只答案相同但问法不同的卡不合并；答案为纯标点或空白的卡不参与", () => {
    const s = makeSubject([
      card("c1", "什么是首要任务？", "高质量发展"),
      card("c2", "高质量发展的定位是什么？", "高质量发展"),
      card("c3", "空答案草稿1", "（）"),
      card("c4", "空答案草稿2", "。"),
    ]);
    expect(findDuplicateGroups(s.notes.n1!, s)).toEqual([]);
  });

  it("跨不同随身记分组（chapterId 不同）也能找出；默认推荐已分章、非空挖空的卡", () => {
    const s = makeSubject([
      card("x1", "首要任务", "高质量发展", { type: "cloze" }), // 0 洞空挖空且无 chapterId
      card("x2", "首要任务", "（高质量发展）", { chapterId: "nc1", type: "cloze" }),
      card("x3", "别的内容", "另一个答案"),
    ]);
    const groups = findDuplicateGroups(s.notes.n1!, s);
    expect(groups.length).toBe(1);
    expect(groups[0]!.members.length).toBe(2);
    expect(groups[0]!.keepCardId).toBe("x2");
  });

  it("统计每个成员挂在多少个节点并给位置提示", () => {
    const s = makeSubject(
      [card("k1", "问", "答"), card("k2", "问", "答")],
      [
        { id: "n1", text: "节点甲", cards: ["k1", "k2"] },
        { id: "n2", text: "节点乙", cards: ["k1"] },
      ] as unknown as MapDoc["nodes"],
    );
    const groups = findDuplicateGroups(s.notes.n1!, s);
    const m1 = groups[0]!.members.find((m) => m.card.id === "k1")!;
    const m2 = groups[0]!.members.find((m) => m.card.id === "k2")!;
    expect(m1.refCount).toBe(2);
    expect(m2.refCount).toBe(1);
    expect(m1.siteHints.length).toBe(2);
  });
});

describe("applyDuplicateMerge 安全执行与引用迁移", () => {
  it("跨章主图/子图/总图迁移引用：节点同时挂两张重复卡时合并后只留一张保留卡且不挪顺序", () => {
    const s = makeSubject(
      [
        card("keep", "首要任务是什么", "（高质量发展）"),
        card("other", "无关卡", "别的"),
        card("dup1", "首要任务是什么？", "高质量发展"),
        card("dup2", "首要任务是什么", "高质量发展！"),
      ],
      [
        { id: "nA", text: "A", cards: ["dup1", "other", "keep"] }, // 替换后变 [keep, other]（去重不抢 keep 原位置？见断言）
        { id: "nB", text: "B", cards: ["dup2"] }, // 只挂了 dup2 → 应变 [keep]
      ] as unknown as MapDoc["nodes"],
      [{ id: "nSub", text: "子图节点", cards: ["dup1"] }] as unknown as MapDoc["nodes"],
      [{ id: "nOv", text: "总图节点", cards: ["dup2", "other"] }] as unknown as MapDoc["nodes"],
    );
    const note = s.notes.n1!;
    const res = applyDuplicateMerge(note, s, [{ keepId: "keep", removeIds: ["dup1", "dup2"] }]);

    expect(res.removedCards).toBe(2);
    expect(res.removedIds).toEqual(["dup1", "dup2"]);
    expect(note.cards.map((c) => c.id)).toEqual(["keep", "other"]);
    // 被删卡在全科所有图节点上 0 残留引用
    expect(cardUsage(s, "dup1").length).toBe(0);
    expect(cardUsage(s, "dup2").length).toBe(0);

    const nA = s.chapters.ch1!.map.nodes.find((n) => n.id === "nA")!;
    // 原位替换后 [keep, other, keep] → 按首次出现去重为 [keep, other]
    expect(nA.cards).toEqual(["keep", "other"]);
    const nB = s.chapters.ch1!.map.nodes.find((n) => n.id === "nB")!;
    expect(nB.cards).toEqual(["keep"]);
    expect(s.chapters.ch1!.subMaps.sub1!.nodes[0]!.cards).toEqual(["keep"]);
    expect(s.overview!.nodes[0]!.cards).toEqual(["keep", "other"]);
    expect(res.migratedRefs).toBe(4); // nA(dup1)、nB(dup2)、nSub(dup1)、nOv(dup2) 共 4 处「节点→被删卡」引用
  });

  it("防线：内容不一致的 removeId 拒绝合并；另一组的 keepId 绝不被删；空结果不改 updatedAt", () => {
    const s = makeSubject([
      card("a1", "甲问题", "甲答案"),
      card("a2", "甲问题", "甲答案"),
      card("b1", "乙问题", "乙答案"),
      card("b2", "乙问题", "乙答案"),
    ]);
    const note = s.notes.n1!;
    // 故意传错：想把 b1 并进 a1（内容不同），且 removeIds 里混进了 b2（另一组的 keepId）
    const bad = applyDuplicateMerge(note, s, [
      // b1 与 a1 内容不同拒绝；b2 是第二组的 keepId 受保护拒绝；a1 自身跳过
      { keepId: "a1", removeIds: ["b1", "b2", "ghost", "a1"] },
      // a2 与 b2 内容不同拒绝
      { keepId: "b2", removeIds: ["a2"] },
    ]);
    expect(bad.removedCards).toBe(0);
    expect(note.cards.length).toBe(4);
    expect(note.updatedAt).toBe(100); // 空操作不改时间戳，上层不会记假撤销

    const good = applyDuplicateMerge(note, s, [
      { keepId: "a1", removeIds: ["a2"] },
      { keepId: "b2", removeIds: ["b1", "a2"] },
    ]);
    expect(good.removedCards).toBe(2);
    expect(note.cards.map((c) => c.id)).toEqual(["a1", "b2"]);
    expect(note.updatedAt > 100).toBe(true);
  });

  it("保留卡原文与类型一字不动，星标取整组最大值", () => {
    const s = makeSubject([
      card("k", "定位词", "原文无括号", { type: "basic", star: 1, chapterId: "nc1" }),
      card("r", "定位词", "原文无括号", { type: "basic", star: 2 }),
    ]);
    const note = s.notes.n1!;
    applyDuplicateMerge(note, s, [{ keepId: "k", removeIds: ["r"] }]);
    expect(note.cards.length).toBe(1);
    expect(note.cards[0]!.answer).toBe("原文无括号");
    expect(note.cards[0]!.chapterId).toBe("nc1");
    expect(note.cards[0]!.star).toBe(2);
  });
});

describe("回炉排期合并迁移", () => {
  it("被删卡排期转给未入池的保留卡；两边都有排期取更早到期、stuck 取大、不修改原簿", () => {
    let book = emptyReviewBook();
    // r 排期在 2026-12-28（明天），keep 原本没排期
    book = applyReviewResult(book, "r", "stuck", "2026-12-25");
    const originalSnapshot = JSON.stringify(book);
    const merged1 = mergeReviewEntriesOnDedupe(book, "k", ["r"]);
    expect(merged1.items.r).toBe(undefined);
    expect(merged1.items.k!.due).toBe("2026-12-26");
    expect(merged1.items.k!.stuck).toBe(1);
    expect(JSON.stringify(book)).toBe(originalSnapshot); // 不可变

    // 两边都有：k 到期 12-30，r2 到期更早 12-27 → 取 r2 的到期日，stuck 取两者最大
    let b2 = emptyReviewBook();
    b2 = { schema: 1, items: {
      k: { level: 2, due: "2026-12-30", lastDay: "2026-12-23", stuck: 0 },
      r2: { level: 0, due: "2026-12-27", lastDay: "2026-12-26", stuck: 3 },
    } };
    const merged2 = mergeReviewEntriesOnDedupe(b2, "k", ["r2"]);
    expect(merged2.items.r2).toBe(undefined);
    expect(merged2.items.k).toEqual({ level: 0, due: "2026-12-27", lastDay: "2026-12-26", stuck: 3 });
  });
});

describe("countDuplicateGroups 轻量计数", () => {
  it("计数与完整 findDuplicateGroups 一致，不需要导图节点", () => {
    const note = {
      cards: [
        card("1", "问题", "答案"),
        card("2", "问（题）", "答 案"),
        card("3", "别的问题", "另一个答案"),
        card("4", "只有一个", ""),
      ],
    } as unknown as Note;
    const subject = { id: "s", name: "政治", notes: { n: note }, chapters: {}, order: [] } as unknown as Subject;
    expect(countDuplicateGroups(note)).toBe(findDuplicateGroups(note, subject).length);
    expect(countDuplicateGroups(note)).toBe(1);
  });
});
