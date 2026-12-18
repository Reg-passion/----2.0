import { emptyChapter, emptyDB, emptySubject, type DB } from "./db.ts";
import { mergeIntoDB } from "./merge.ts";

/** 两科的底库：政治一科两章，英语一科一章 */
function baseDB(): DB {
  const db = emptyDB();

  const pol = emptySubject("s_pol", "政治");
  const c1 = emptyChapter("c1", "导论");
  c1.map.nodes = [{ id: "n1", text: "为什么要中国化", x: 0, y: 0, raw: 1 }];
  const c2 = emptyChapter("c2", "社会主义改造");
  pol.order = ["c1", "c2"];
  pol.chapters = { c1, c2 };
  pol.notes = {
    nt1: { id: "nt1", title: "改造理论", cards: [], createdAt: 1, updatedAt: 1 },
  };

  const eng = emptySubject("s_eng", "英语");
  const e1 = emptyChapter("e1", "长难句");
  eng.order = ["e1"];
  eng.chapters = { e1 };

  db.subjects = { s_pol: pol, s_eng: eng };
  db.subjectOrder = ["s_pol", "s_eng"];
  return db;
}

describe("mergeIntoDB 只加不改", () => {
  it("空库整包进来", () => {
    const current = emptyDB();
    const incoming = baseDB();

    const result = mergeIntoDB(current, incoming);

    expect(result.subjects).toBe(2);
    expect(result.chapters).toBe(3);
    expect(Object.keys(current.subjects)).toHaveLength(2);
    expect(current.subjectOrder).toEqual(["s_pol", "s_eng"]);
  });

  it("新学科追加到末尾，不动现有顺序", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const his = emptySubject("s_his", "历史");
    const h1 = emptyChapter("h1", "古代史");
    his.order = ["h1"];
    his.chapters = { h1 };
    incoming.subjects = { s_his: his };
    incoming.subjectOrder = ["s_his"];

    const result = mergeIntoDB(current, incoming);

    expect(result.subjects).toBe(1);
    expect(current.subjectOrder).toEqual(["s_pol", "s_eng", "s_his"]);
    // 现有学科原样
    expect(current.subjects["s_pol"]!.name).toBe("政治");
    expect(current.subjects["s_pol"]!.chapters["c1"]!.map.nodes[0]!.text).toBe("为什么要中国化");
  });

  it("同 ID 学科补进没有的章，已有的保持现状；随身记的卡按内容并进同一本", () => {
    const current = baseDB();
    current.subjects["s_pol"]!.notes["nt1"]!.cards = [
      { id: "b1", question: "老卡", answer: "a" },
    ];
    const incoming = emptyDB();

    // 备份里的政治：c1 两边都有但内容不同（不许被顶掉），c3 是新的；
    // 随身记 id 不同，b1 两边都有但内容不同（重发 id 都留），b2 是新卡
    const pol = emptySubject("s_pol", "政治（备份里改过名）");
    const c1 = emptyChapter("c1", "被改名了的导论");
    const c3 = emptyChapter("c3", "新章");
    pol.order = ["c1", "c3"];
    pol.chapters = { c1, c3 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [
          { id: "b1", question: "备份里改过的老卡", answer: "a" },
          { id: "b2", question: "新卡", answer: "b" },
        ],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    const result = mergeIntoDB(current, incoming);

    expect(result.chapters).toBe(1);
    expect(result.cards).toBe(2);
    expect(result.same).toBe(1);
    // 现有章的内容没被备份顶掉
    expect(current.subjects["s_pol"]!.chapters["c1"]!.name).toBe("导论");
    expect(current.subjects["s_pol"]!.name).toBe("政治");
    // 新章排在本学科已有章后面
    expect(current.subjects["s_pol"]!.order).toEqual(["c1", "c2", "c3"]);
    // 仍是一本随身记：老卡原样，撞 id 但内容不同的那张重发 id 留下，新卡接在后面
    const notes = current.subjects["s_pol"]!.notes;
    expect(Object.keys(notes)).toEqual(["nt1"]);
    expect(notes["nt1"]!.cards.map((c) => c.question)).toEqual([
      "老卡",
      "备份里改过的老卡",
      "新卡",
    ]);
    expect(notes["nt1"]!.cards[0]!.id).toBe("b1");
    expect(notes["nt1"]!.cards[1]!.id).not.toBe("b1");
  });

  it("随身记的章节一起并：同 ID 保持现状，新章节追加，卡归属不悬空", () => {
    const current = baseDB();
    const currentBook = current.subjects["s_pol"]!.notes["nt1"]!;
    currentBook.chapters = [
      { id: "nc1", name: "导论" },
      { id: "nc2", name: "改造" },
    ];
    currentBook.cards = [{ id: "b1", question: "老卡", answer: "a", chapterId: "nc1" }];

    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    const c1 = emptyChapter("c1", "导论");
    pol.order = ["c1"];
    pol.chapters = { c1 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        chapters: [
          { id: "nc1", name: "备份里改过的名字" },
          { id: "nc3", name: "新章节" },
        ],
        cards: [
          { id: "b1", question: "备份里改过的老卡", answer: "a", chapterId: "nc1" },
          { id: "b2", question: "新卡", answer: "b", chapterId: "nc1" },
          { id: "b3", question: "新章卡", answer: "c", chapterId: "nc3" },
        ],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    const result = mergeIntoDB(current, incoming);

    const book = current.subjects["s_pol"]!.notes["nt1"]!;
    // 同 ID 的章节保留现有名字，新章节追加在已有章节后面
    expect(book.chapters).toEqual([
      { id: "nc1", name: "导论" },
      { id: "nc2", name: "改造" },
      { id: "nc3", name: "新章节" },
    ]);
    // 老卡原样，撞 id 但内容不同的重发 id 留下，新卡接在后面；归属都能在章节表里找到
    expect(book.cards.map((c) => c.question)).toEqual([
      "老卡",
      "备份里改过的老卡",
      "新卡",
      "新章卡",
    ]);
    expect(book.cards.map((c) => c.chapterId)).toEqual(["nc1", "nc1", "nc1", "nc3"]);
    const alive = new Set((book.chapters ?? []).map((ch) => ch.id));
    for (const card of book.cards) {
      if (card.chapterId) expect(alive.has(card.chapterId)).toBe(true);
    }
    expect(result.cards).toBe(3);
    expect(result.same).toBe(2); // 图章 c1 + 章节 nc1
    expect(book.updatedAt).toBe(2);
  });

  it("内容一字不差只是 id 不同：并成一张，备份节点改指已有的卡", () => {
    const current = baseDB();
    current.subjects["s_pol"]!.notes["nt1"]!.cards = [
      { id: "b1", question: "老卡", answer: "a" },
    ];
    const incoming = emptyDB();

    const pol = emptySubject("s_pol", "政治");
    const c3 = emptyChapter("c3", "新章");
    c3.map.nodes = [{ id: "n3", text: "题", x: 0, y: 0, cards: ["b9", "b1"] }];
    pol.order = ["c3"];
    pol.chapters = { c3 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [{ id: "b9", question: "老卡", answer: "a" }],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    const result = mergeIntoDB(current, incoming);

    const book = current.subjects["s_pol"]!.notes["nt1"]!;
    expect(book.cards.map((c) => c.id)).toEqual(["b1"]);
    expect(result.cards).toBe(0);
    expect(result.same).toBe(1);
    // 备份章节里的节点改指已有的那张，重复引用顺手收敛
    expect(current.subjects["s_pol"]!.chapters["c3"]!.map.nodes[0]!.cards).toEqual(["b1"]);
  });

  it("同 id 不同内容：重发 id 都留下，备份节点上的引用跟到新 id", () => {
    const current = baseDB();
    current.subjects["s_pol"]!.notes["nt1"]!.cards = [
      { id: "b1", question: "老卡", answer: "a" },
    ];
    const incoming = emptyDB();

    const pol = emptySubject("s_pol", "政治");
    const c3 = emptyChapter("c3", "新章");
    c3.map.nodes = [{ id: "n3", text: "题", x: 0, y: 0, cards: ["b1"] }];
    pol.order = ["c3"];
    pol.chapters = { c3 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [{ id: "b1", question: "同名不同卡", answer: "z" }],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    const result = mergeIntoDB(current, incoming);

    const book = current.subjects["s_pol"]!.notes["nt1"]!;
    expect(book.cards.map((c) => c.question)).toEqual(["老卡", "同名不同卡"]);
    const newId = book.cards[1]!.id;
    expect(newId).not.toBe("b1");
    expect(current.subjects["s_pol"]!.chapters["c3"]!.map.nodes[0]!.cards).toEqual([newId]);
    expect(result.cards).toBe(1);
  });

  it("同一份备份合并两次，随身记章节不会重复", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        chapters: [{ id: "nc1", name: "新增章" }],
        cards: [{ id: "b1", question: "q", answer: "a", chapterId: "nc1" }],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    mergeIntoDB(current, incoming);
    mergeIntoDB(current, incoming);

    const book = current.subjects["s_pol"]!.notes["nt1"]!;
    expect(book.chapters).toEqual([{ id: "nc1", name: "新增章" }]);
    expect(book.cards.map((c) => c.id)).toEqual(["b1"]);
  });

  it("现有学科还没随身记时，整本收下", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const eng = emptySubject("s_eng", "英语");
    eng.notes = {
      nt9: {
        id: "nt9",
        title: "随身记",
        cards: [{ id: "b9", question: "q", answer: "a" }],
        createdAt: 1,
        updatedAt: 1,
      },
    };
    incoming.subjects = { s_eng: eng };
    incoming.subjectOrder = ["s_eng"];

    const result = mergeIntoDB(current, incoming);

    expect(result.cards).toBe(1);
    expect(current.subjects["s_eng"]!.notes["nt9"]!.cards).toHaveLength(1);
  });

  it("新学科的随身记 id 撞了全库：换新 id，节点引用跟过去", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const his = emptySubject("s_his", "历史");
    const h1 = emptyChapter("h1", "古代史");
    h1.map.nodes = [{ id: "hn", text: "x", x: 0, y: 0, note: "nt1" }];
    his.order = ["h1"];
    his.chapters = { h1 };
    his.notes = {
      nt1: { id: "nt1", title: "随身记", cards: [], createdAt: 1, updatedAt: 1 },
    };
    incoming.subjects = { s_his: his };
    incoming.subjectOrder = ["s_his"];

    mergeIntoDB(current, incoming);

    const book = Object.values(current.subjects["s_his"]!.notes)[0]!;
    expect(book.id).not.toBe("nt1");
    expect(current.subjects["s_his"]!.chapters["h1"]!.map.nodes[0]!.note).toBe(book.id);
  });

  it("章 ID 被别的学科占用时不添第二份", () => {
    const current = baseDB();
    const incoming = emptyDB();

    // 备份的英语想带一张和「政治 c1」同 ID 的章
    const eng = emptySubject("s_eng", "英语");
    const c1 = emptyChapter("c1", "撞了 ID 的章");
    const e2 = emptyChapter("e2", "正常新章");
    eng.order = ["c1", "e2"];
    eng.chapters = { c1, e2 };
    incoming.subjects = { s_eng: eng };
    incoming.subjectOrder = ["s_eng"];

    const result = mergeIntoDB(current, incoming);

    expect(result.chapters).toBe(1);
    expect(result.same).toBe(1);
    // 撞 ID 的没进英语科，政治科里那张同 ID 的图没被碰
    expect(current.subjects["s_eng"]!.order).toEqual(["e1", "e2"]);
    expect(current.subjects["s_pol"]!.chapters["c1"]!.name).toBe("导论");
  });

  it("新章节点挂的 note 跟着随身记并到目标本上，不留悬空引用", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    const c3 = emptyChapter("c3", "新章");
    c3.map.nodes = [{ id: "n3", text: "题", x: 0, y: 0, note: "nt2" }];
    pol.order = ["c3"];
    pol.chapters = { c3 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [{ id: "b9", question: "新卡", answer: "a" }],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    mergeIntoDB(current, incoming);

    const node = current.subjects["s_pol"]!.chapters["c3"]!.map.nodes[0]!;
    expect(node.note).toBe("nt1");
    expect(current.subjects["s_pol"]!.notes["nt1"]).toBeDefined();
  });

  it("接过来的总图是独立副本，改当前库不会改到备份", () => {
    const current = baseDB();
    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    pol.overview = {
      nodes: [
        { id: "ax", text: "轴", x: 0, y: 0, axis: 1 },
        { id: "r1", text: "引用", x: 0, y: 100, ref: { chapterId: "c1", nodeId: "n1" } },
      ],
      links: [{ from: "ax", to: "r1" }],
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    mergeIntoDB(current, incoming);

    const ov = current.subjects["s_pol"]!.overview!;
    expect(ov).not.toBe(pol.overview);
    ov.nodes[1]!.text = "改当前库";
    expect(pol.overview.nodes[1]!.text).toBe("引用");
  });

  it("合并后总图节点上指向被弃章的引用被摘掉，指向并进来的卡跟着重指", () => {
    const current = baseDB();
    current.subjects["s_pol"]!.notes["nt1"]!.cards = [
      { id: "b1", question: "老卡", answer: "a" },
    ];
    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    // 备份总图里既引用被剔掉的章，又挂了一张重复卡
    pol.chapters = {};
    pol.order = [];
    const c1 = emptyChapter("c1", "被剔的章");
    c1.map.nodes = [{ id: "nx", text: "x", x: 0, y: 0 }];
    pol.chapters["c1"] = c1;
    pol.order = ["c1"];
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [
          { id: "b1", question: "老卡", answer: "a" },
          { id: "b9", question: "新卡", answer: "z" },
        ],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    pol.overview = {
      nodes: [
        { id: "dead", text: "死引用", x: 0, y: 0, ref: { chapterId: "c1", nodeId: "nx" } },
        { id: "kept", text: "旧快照", x: 0, y: 100, cards: ["b1"] },
      ],
      links: [],
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    mergeIntoDB(current, incoming);

    const ov = current.subjects["s_pol"]!.overview!;
    expect(ov.nodes[0]!.ref).toBeUndefined();
    expect(ov.nodes[0]!.text).toBe("死引用");
    expect(ov.nodes[1]!.cards).toEqual(["b1"]);
  });

  it("新学科里的章 ID 也算占用，后来的学科不能再带同 ID 章", () => {
    const current = baseDB();
    const incoming = emptyDB();

    const his = emptySubject("s_his", "历史");
    const h1 = emptyChapter("h1", "古代史");
    his.order = ["h1"];
    his.chapters = { h1 };
    const geo = emptySubject("s_geo", "地理");
    const dup = emptyChapter("h1", "又见 h1");
    geo.order = ["h1"];
    geo.chapters = { h1: dup };
    incoming.subjects = { s_his: his, s_geo: geo };
    incoming.subjectOrder = ["s_his", "s_geo"];

    const result = mergeIntoDB(current, incoming);

    expect(result.subjects).toBe(2);
    expect(result.chapters).toBe(1);
    expect(result.same).toBe(1);
    expect(current.subjects["s_geo"]!.chapters["h1"]).toBeUndefined();
  });

  it("并进来的备份不被就地改写：调用方手里那份还是原样", () => {
    const current = baseDB();
    current.subjects["s_pol"]!.notes["nt1"]!.cards = [
      { id: "b1", question: "老卡", answer: "a" },
    ];
    const incoming = emptyDB();
    const pol = emptySubject("s_pol", "政治");
    const c3 = emptyChapter("c3", "新章");
    c3.map.nodes = [{ id: "n3", text: "题", x: 0, y: 0, cards: ["b1"] }];
    pol.order = ["c3"];
    pol.chapters = { c3 };
    pol.notes = {
      nt2: {
        id: "nt2",
        title: "随身记",
        cards: [{ id: "b1", question: "同名不同卡", answer: "z" }],
        createdAt: 2,
        updatedAt: 2,
      },
    };
    incoming.subjects = { s_pol: pol };
    incoming.subjectOrder = ["s_pol"];

    mergeIntoDB(current, incoming);

    // 备份里的卡 id 没被改（合并时重发 id 只发生在并进来的副本上）
    expect(incoming.subjects["s_pol"]!.notes["nt2"]!.cards[0]!.id).toBe("b1");
    // 备份里的节点引用也没被改指
    expect(incoming.subjects["s_pol"]!.chapters["c3"]!.map.nodes[0]!.cards).toEqual(["b1"]);
    // 并进来的卡是独立的一份，不是备份那张
    const merged = current.subjects["s_pol"]!.notes["nt1"]!.cards[1]!;
    expect(merged).not.toBe(incoming.subjects["s_pol"]!.notes["nt2"]!.cards[0]);
  });
});
