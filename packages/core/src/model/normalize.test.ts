import {
  defaultViewState,
  emptyChapter,
  emptyDB,
  emptySubject,
  type Chapter,
  type DB,
  type MapDoc,
  type Node,
} from "./db.ts";
import {
  collectExportCollapsed,
  collectLegacyCollapsed,
  isDBLike,
  isFutureVersion,
  normalizeCards,
  normalizeDB,
  normalizeSettings,
  normalizeViewState,
  pruneViewCollapsed,
} from "./normalize.ts";

function makeMap(): MapDoc {
  return { nodes: [], links: [] };
}

describe("normalizeDB 基础", () => {
  it("null / undefined 返回空 DB", () => {
    expect(normalizeDB(null).subjects).toEqual({});
    expect(normalizeDB(undefined).subjects).toEqual({});
  });

  it("非对象返回空 DB", () => {
    expect(normalizeDB("garbage").subjects).toEqual({});
    expect(normalizeDB(42).subjects).toEqual({});
  });

  it("已有新结构原样保留", () => {
    const db = emptyDB();
    db.subjects["s1"] = {
      id: "s1",
      name: "政治",
      order: [],
      chapters: {},
      notes: {},
      readerPages: {},
    };
    db.subjectOrder = ["s1"];
    const out = normalizeDB(db);
    expect(out.subjects["s1"]!.name).toBe("政治");
  });
});

describe("normalizeDB 阅读器页面", () => {
  it("没有块的旧页面按切块规则补齐", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          readerPages: {
            r1: { title: "第三讲", text: "第一句。第二句。", splitRule: "period" },
          },
        },
      },
    });
    const page = db.subjects["s1"]!.readerPages["r1"]!;
    expect(page.blocks).toHaveLength(2);
    expect(page.blocks[1]!.text).toBe("第二句。");
  });

  it("越界挖空区间被收进正文", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          readerPages: {
            r1: {
              title: "页",
              text: "第一句。",
              blocks: [
                {
                  id: "b1",
                  text: "第一句。",
                  clozes: [{ start: 1, end: 999, mode: "template" }],
                },
              ],
            },
          },
        },
      },
    });
    const block = db.subjects["s1"]!.readerPages["r1"]!.blocks[0]!;
    expect(block.clozes).toEqual([{ start: 1, end: 4, mode: "template" }]);
  });

  it("有页面原文但没有块时，text 缺失也能从块拼回来", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          readerPages: {
            r1: { blocks: [{ id: "b1", text: "第一段" }, { id: "b2", text: "第二段" }] },
          },
        },
      },
    });
    const page = db.subjects["s1"]!.readerPages["r1"]!;
    expect(page.text).toBe("第一段\n第二段");
    expect(page.splitRule).toBe("blankLine");
  });
});

describe("normalizeMap 坐标规整（原版踩坑）", () => {
  it("x 是字符串 'abc' → 变成 0", () => {
    const map = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: { nodes: [{ id: "n1", text: "a", x: "abc", y: "def" }], links: [] },
            },
          },
        },
      },
    });
    const n = map.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!;
    expect(n.x).toBe(0);
    expect(n.y).toBe(0);
  });

  it("x 缺失 → 变成 0（避免 undefinedpx）", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: { name: "第一章", map: { nodes: [{ id: "n1", text: "a" }], links: [] } },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.x).toBe(0);
  });

  it("数字字符串 '100' 会被转成数字 100", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: { nodes: [{ id: "n1", text: "a", x: "100", y: "200" }], links: [] },
            },
          },
        },
      },
    });
    const n = db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!;
    expect(n.x).toBe(100);
    expect(typeof n.x).toBe("number");
  });

  it("text 不是字符串 → 转成字符串", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: { name: "第一章", map: { nodes: [{ id: "n1", text: 123, x: 0, y: 0 }], links: [] } },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.text).toBe("123");
  });
});

describe("normalizeMap 引用清洗", () => {
  it("指向不存在节点的连线被丢弃", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0 }],
                links: [
                  { from: "n1", to: "ghost" },
                  { from: "n1", to: "n1" },
                ],
              },
            },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.links).toHaveLength(0);
  });

  it("重复 id 的节点只保留第一个", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "n1", text: "第一个", x: 0, y: 0 },
                  { id: "n1", text: "第二个", x: 10, y: 10 },
                ],
                links: [],
              },
            },
          },
        },
      },
    });
    const nodes = db.subjects["s1"]!.chapters["c1"]!.map.nodes;
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.text).toBe("第一个");
  });

  it("悬空的 note 引用被清洗", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0, note: "nt_ghost" }],
                links: [],
              },
            },
          },
          notes: {},
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.note).toBeUndefined();
  });

  it("有效的 note 引用保留", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0, note: "nt1" }],
                links: [],
              },
            },
          },
          notes: { nt1: { title: "笔记", cards: [{ id: "c1", question: "问题", answer: "内容" }] } },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.note).toBe("nt1");
  });

  it("节点挂卡：有效引用保留、重复去重、悬空清洗", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "n1", text: "a", x: 0, y: 0, cards: ["c1", "c1", "c_ghost"] },
                  { id: "n2", text: "b", x: 0, y: 0, cards: ["c_ghost"] },
                ],
                links: [],
              },
            },
          },
          notes: { nt1: { title: "笔记", cards: [{ id: "c1", question: "问题", answer: "内容" }] } },
        },
      },
    });
    const nodes = db.subjects["s1"]!.chapters["c1"]!.map.nodes;
    expect(nodes[0]!.cards).toEqual(["c1"]);
    expect(nodes[1]!.cards).toBeUndefined();
  });

  it("多份旧笔记按创建先后并成一本随身记，节点引用重指", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "n1", text: "a", x: 0, y: 0, note: "nt_new" },
                  { id: "n2", text: "b", x: 0, y: 0, note: "nt_ghost" },
                ],
                links: [],
              },
            },
          },
          notes: {
            nt_new: {
              title: "后建的",
              cards: [{ id: "b3", question: "三", answer: "x" }],
              createdAt: 300,
              updatedAt: 900,
            },
            nt_old: {
              title: "先建的",
              cards: [
                { id: "b1", question: "一", answer: "x" },
                { id: "b2", question: "二", answer: "x" },
              ],
              createdAt: 100,
              updatedAt: 200,
            },
          },
        },
      },
    });
    const s = db.subjects["s1"]!;
    expect(Object.keys(s.notes)).toEqual(["nt_old"]);
    const book = s.notes["nt_old"]!;
    expect(book.cards.map((c) => c.question)).toEqual(["一", "二", "三"]);
    expect(book.createdAt).toBe(100);
    expect(book.updatedAt).toBe(900);
    const nodes = s.chapters["c1"]!.map.nodes;
    expect(nodes[0]!.note).toBe("nt_old");
    expect(nodes[1]!.note).toBeUndefined();
  });

  it("旧卡没 id 时并本一张不丢（兜底 id 带上笔记键）", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          notes: {
            nA: {
              title: "本A",
              createdAt: 1,
              updatedAt: 1,
              cards: [{ text: "A卡0" }, { text: "A卡1" }],
            },
            nB: {
              title: "本B",
              createdAt: 2,
              updatedAt: 2,
              cards: [{ text: "B卡0" }, { text: "B卡1" }],
            },
          },
        },
      },
    });
    const book = Object.values(db.subjects["s1"]!.notes)[0]!;
    expect(book.cards.map((c) => c.answer)).toEqual(["A卡0", "A卡1", "B卡0", "B卡1"]);
    expect(new Set(book.cards.map((c) => c.id)).size).toBe(4);
  });

  it("并本只去真重复：同 id 且内容一字不差才丢，撞车的两张都留", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          notes: {
            nA: {
              title: "本A",
              createdAt: 1,
              updatedAt: 1,
              cards: [{ id: "b1", question: "一", answer: "x" }],
            },
            nB: {
              title: "本B",
              createdAt: 2,
              updatedAt: 2,
              cards: [
                { id: "b1", question: "一", answer: "x" },
                { id: "b1", question: "二", answer: "y" },
              ],
            },
          },
        },
      },
    });
    const book = Object.values(db.subjects["s1"]!.notes)[0]!;
    expect(book.cards.map((c) => c.question)).toEqual(["一", "二"]);
    expect(book.cards[0]!.id).toBe("b1");
    expect(book.cards[1]!.id).not.toBe("b1");
  });

  it("只有一本时原样通过，重复规范化结果不变", () => {
    const once = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          notes: {
            a: { title: "A", cards: [{ id: "b1", question: "q", answer: "x" }], createdAt: 1, updatedAt: 1 },
            b: { title: "B", cards: [{ id: "b2", question: "q", answer: "x" }], createdAt: 2, updatedAt: 2 },
          },
        },
      },
    });
    const twice = normalizeDB(JSON.parse(JSON.stringify(once)));
    expect(twice).toEqual(once);
  });

  it("笔记章节：归属保真，悬空归属随章节表一起清", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          notes: {
            nt1: {
              title: "随身记",
              createdAt: 1,
              updatedAt: 1,
              cards: [
                { id: "b1", question: "一", answer: "x", chapterId: "nc_1" },
                { id: "b2", question: "二", answer: "x", chapterId: "nc_ghost" },
                { id: "b3", question: "三", answer: "x" },
              ],
              chapters: [
                { id: "nc_1", name: "第一章" },
                { id: "nc_1", name: "重号只留第一份" },
                { name: "" },
              ],
            },
          },
        },
      },
    });
    const book = db.subjects["s1"]!.notes["nt1"]!;
    expect(book.chapters).toHaveLength(2);
    expect(book.chapters![0]!.name).toBe("第一章");
    expect(book.chapters![1]!.name).toBe("未命名章节");
    expect(book.chapters![1]!.id).not.toBe("nc_1");
    expect(book.cards[0]!.chapterId).toBe("nc_1");
    expect(book.cards[1]!.chapterId).toBeUndefined();
    expect(book.cards[2]!.chapterId).toBeUndefined();
  });

  it("并本时章节一起并：id 撞车换号，卡上的归属跟着重指", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          notes: {
            oldBook: {
              title: "早",
              createdAt: 1,
              updatedAt: 1,
              chapters: [{ id: "nc_a", name: "甲的章" }],
              cards: [{ id: "b1", question: "一", answer: "x", chapterId: "nc_a" }],
            },
            newBook: {
              title: "晚",
              createdAt: 2,
              updatedAt: 2,
              chapters: [{ id: "nc_a", name: "乙的章" }],
              cards: [{ id: "b2", question: "二", answer: "x", chapterId: "nc_a" }],
            },
          },
        },
      },
    });
    const book = db.subjects["s1"]!.notes["oldBook"]!;
    expect(book.cards.map((c) => c.question)).toEqual(["一", "二"]);
    expect(book.chapters!.map((c) => c.name)).toEqual(["甲的章", "乙的章"]);
    const ids = book.chapters!.map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
    expect(book.cards[0]!.chapterId).toBe(ids[0]);
    expect(book.cards[1]!.chapterId).toBe(ids[1]);
  });

  it("悬空的 child（子图引用）被清洗", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0, child: "f_ghost" }],
                links: [],
              },
            },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.child).toBeUndefined();
  });
});

describe("连线虚实标记", () => {
  function linksOf(link: Record<string, unknown>) {
    return normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "n1", text: "题干", x: 0, y: 0 },
                  { id: "n2", text: "要点", x: 100, y: 0 },
                ],
                links: [link],
              },
            },
          },
        },
      },
    }).subjects["s1"]!.chapters["c1"]!.map.links;
  }

  it("dashed 布尔值原样保留（false 也算显式设置）", () => {
    expect(linksOf({ from: "n1", to: "n2", dashed: true })[0]!.dashed).toBe(true);
    expect(linksOf({ from: "n1", to: "n2", dashed: false })[0]!.dashed).toBe(false);
  });

  it("缺省或非法值不写字段，交给 kind 决定默认画法", () => {
    expect("dashed" in linksOf({ from: "n1", to: "n2" })[0]!).toBe(false);
    expect("dashed" in linksOf({ from: "n1", to: "n2", dashed: "yes" })[0]!).toBe(false);
  });
});

describe("normalizeMap 多父清洗", () => {
  function mapOf(links: Record<string, unknown>[]): MapDoc {
    return normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "a", text: "甲", x: 0, y: 0 },
                  { id: "b", text: "乙", x: 100, y: 0 },
                  { id: "c", text: "丙", x: 200, y: 0 },
                  { id: "leaf", text: "被几张卡同时连的", x: 300, y: 0 },
                ],
                links,
              },
            },
          },
        },
      },
    }).subjects["s1"]!.chapters["c1"]!.map;
  }

  const kindOf = (map: MapDoc, from: string, to: string): unknown =>
    map.links.find((l) => l.from === from && l.to === to)?.kind;

  it("一张卡只认第一个父节点，后来的实线降级成关系线", () => {
    const map = mapOf([
      { from: "a", to: "leaf" },
      { from: "b", to: "leaf" },
      { from: "c", to: "leaf" },
    ]);
    expect(kindOf(map, "a", "leaf")).toBe(undefined);
    expect(kindOf(map, "b", "leaf")).toBe("relation");
    expect(kindOf(map, "c", "leaf")).toBe("relation");
    expect(map.links).toHaveLength(3);
  });

  it("本来就是关系线的不占父节点名额", () => {
    const map = mapOf([
      { from: "a", to: "leaf", kind: "relation" },
      { from: "b", to: "leaf" },
      { from: "c", to: "leaf" },
    ]);
    expect(kindOf(map, "a", "leaf")).toBe("relation");
    expect(kindOf(map, "b", "leaf")).toBe(undefined);
    expect(kindOf(map, "c", "leaf")).toBe("relation");
  });

  it("各连各的孩子不受影响，重复规范化结果稳定", () => {
    const links = [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "a", to: "c", kind: "relation" },
    ];
    const once = mapOf(links).links;
    const twice = mapOf(once as unknown as Record<string, unknown>[]).links;
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });
});

describe("normalizeCards 单问题卡", () => {
  it("新结构原样保留", () => {
    const cards = normalizeCards([
      { id: "c1", question: "为什么要中国化？", answer: "第一，内在要求。" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toBe("为什么要中国化？");
    expect(cards[0]!.answer).toBe("第一，内在要求。");
  });

  it("★ 旧结构自动迁移：第一行像问句 → 拆成问题 + 答案", () => {
    const cards = normalizeCards([
      { id: "c1", text: "为什么要马克思主义中国化时代化？\n第一，内在要求。\n第二，客观需要。" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toBe("为什么要马克思主义中国化时代化？");
    expect(cards[0]!.answer).toContain("第一，内在要求。");
    expect(cards[0]!.answer).toContain("第二，客观需要。");
  });

  it("★ 旧结构迁移：第一行不像问句 → 整段当答案，问题留空", () => {
    const cards = normalizeCards([
      { id: "c1", text: "第一，用（赎买）的方法改造资本主义工商业。" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toBe("");
    expect(cards[0]!.answer).toContain("赎买");
  });

  it("旧结构里「简述…」也识别为问题", () => {
    const cards = normalizeCards([
      { id: "c1", text: "简述社会主义改造的历史经验\n第一，坚持社会主义…" },
    ]);
    expect(cards[0]!.question).toContain("简述");
  });

  it("空白卡被丢弃", () => {
    const cards = normalizeCards([
      { id: "c1", question: "", answer: "  " },
      { id: "c2", question: "有效", answer: "" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.question).toBe("有效");
  });

  it("star 归一为 1 或删除", () => {
    const cards = normalizeCards([
      { id: "c1", question: "q1", answer: "a1", star: 1 },
      { id: "c2", question: "q2", answer: "a2", star: 0 },
      { id: "c3", question: "q3", answer: "a3", star: "yes" },
    ]);
    expect(cards[0]!.star).toBe(1);
    expect(cards[1]!.star).toBeUndefined();
    expect(cards[2]!.star).toBe(1);
  });

  it("卡片类型：cloze 保留，未知值退回问答卡", () => {
    const cards = normalizeCards([
      { id: "c1", question: "提示", answer: "（甲）", type: "cloze" },
      { id: "c2", question: "q", answer: "a", type: "basic" },
      { id: "c3", question: "q", answer: "a", type: "unknown" },
    ]);
    expect(cards[0]!.type).toBe("cloze");
    expect(cards[1]!.type).toBeUndefined();
    expect(cards[2]!.type).toBeUndefined();
  });

  it("缺 id 的卡自动补一个", () => {
    const cards = normalizeCards([{ question: "没 id", answer: "" }]);
    expect(cards).toHaveLength(1);
    expect(typeof cards[0]!.id).toBe("string");
  });

  it("非对象项被丢弃", () => {
    const cards = normalizeCards([null, 42, { question: "有效", answer: "" }]);
    expect(cards).toHaveLength(1);
  });
});

describe("normalizeDB 旧版（1.x）数据迁移", () => {
  function legacyDB(): unknown {
    return {
      subjects: {
        政治: {
          _order: ["c1", "c2"],
          _meta: {
            c1: { name: "导论", title: "导论旧标题" },
            c2: { name: "第一章" },
          },
          c1: {
            outline: [],
            canvas: {
              nodes: [
                { id: "n1", text: "题干", x: 10, y: 20, raw: 1, foldable: 1, isCollapsed: true, wide: true, bold: 1 },
                { id: "n2", text: "要点", x: 30, y: 40, child: "f1" },
              ],
              links: [{ from: "n1", to: "n2", label: "分" }],
            },
            files: {
              f1: {
                name: "子图一",
                owner: null,
                kind: "map",
                canvas: {
                  nodes: [{ id: "n3", text: "延伸", x: 0, y: 0 }],
                  links: [],
                },
              },
            },
            _fOrder: ["f1"],
          },
          c2: { outline: [], canvas: { nodes: [], links: [] }, files: {}, _fOrder: [] },
        },
        英语: {
          _order: ["c3"],
          _meta: { c3: { name: "名词" } },
          c3: { outline: [], canvas: { nodes: [], links: [] }, files: {}, _fOrder: [] },
        },
      },
    };
  }

  it("学科名取键名，章名取 _meta.name，顺序按 _order", () => {
    const db = normalizeDB(legacyDB());
    expect(db.subjectOrder).toEqual(["政治", "英语"]);
    const s = db.subjects["政治"]!;
    expect(s.name).toBe("政治");
    expect(s.order).toEqual(["c1", "c2"]);
    expect(s.chapters["c1"]!.name).toBe("导论");
    expect(s.chapters["c2"]!.name).toBe("第一章");
  });

  it("canvas → map，files → subMaps，_fOrder → subMapOrder", () => {
    const db = normalizeDB(legacyDB());
    const ch = db.subjects["政治"]!.chapters["c1"]!;
    expect(ch.map.nodes).toHaveLength(2);
    expect(ch.map.links[0]!.label).toBe("分");
    expect(ch.subMapOrder).toEqual(["f1"]);
    expect(ch.subMaps["f1"]!.name).toBe("子图一");
    expect(ch.subMaps["f1"]!.nodes[0]!.text).toBe("延伸");
  });

  it("折叠态不进内容库，child / wide / bold 保留", () => {
    const db = normalizeDB(legacyDB());
    const nodes = db.subjects["政治"]!.chapters["c1"]!.map.nodes;
    expect(nodes[0]!.isCollapsed).toBeUndefined();
    expect(nodes[0]!.wide).toBe(1);
    expect(nodes[0]!.bold).toBe(1);
    expect(nodes[1]!.child).toBe("f1");
  });

  it("折叠点被单独收集给视图态", () => {
    // 上面两条钉住「normalizeDB 不认 isCollapsed」，所以 boot 和导入两条路都得自己调这个收集器
    expect(collectLegacyCollapsed(legacyDB())).toEqual({ n1: true });
  });
});

describe("normalizeDB 结构完整性", () => {
  it("章缺 map 时补空图", () => {
    const db = normalizeDB({
      subjects: { s1: { name: "政治", chapters: { c1: { name: "第一章" } } } },
    });
    const ch: Chapter = db.subjects["s1"]!.chapters["c1"]!;
    expect(ch.map.nodes).toEqual([]);
    expect(ch.map.links).toEqual([]);
  });

  it("subjectOrder 补齐缺失的学科", () => {
    const db = normalizeDB({
      subjects: { s1: { name: "政治" }, s2: { name: "英语" } },
      subjectOrder: [],
    });
    expect(db.subjectOrder).toHaveLength(2);
  });

  it("subjectOrder 剔除悬空引用", () => {
    const db = normalizeDB({
      subjects: { s1: { name: "政治" } },
      subjectOrder: ["s1", "ghost"],
    });
    expect(db.subjectOrder).toEqual(["s1"]);
  });

  it("chapter order 补齐并剔除悬空", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          order: ["c1", "ghost"],
          chapters: {
            c1: { name: "第一章" },
            c2: { name: "第二章" },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.order).toEqual(["c1", "c2"]);
  });
});

describe("normalizeDB 不删字段（给未来留空间）", () => {
  it("未知字段不会被误删（在 entities 层面）", () => {
    // 新字段允许自由穿过；这里验证节点上的扩展字段不会让 normalize 崩
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0, futureField: "x" } as Node],
                links: [],
              },
            },
          },
        },
      },
    });
    expect(db.subjects["s1"]!.chapters["c1"]!.map.nodes).toHaveLength(1);
  });
});

describe("isDBLike", () => {
  it("正常库与空库都认", () => {
    expect(isDBLike(emptyDB())).toBe(true);
    expect(isDBLike({ schemaVersion: 2, subjects: {}, subjectOrder: [] })).toBe(true);
  });

  it("JSON 合法但结构不是库：字符串 / 数组 / 缺 subjects / subjects 不是对象", () => {
    expect(isDBLike("junk")).toBe(false);
    expect(isDBLike(42)).toBe(false);
    expect(isDBLike([])).toBe(false);
    expect(isDBLike({})).toBe(false);
    expect(isDBLike({ subjects: [] })).toBe(false);
    expect(isDBLike({ subjects: "x" })).toBe(false);
  });

  it("没有存档时不算库，播种交给调用方", () => {
    expect(isDBLike(null)).toBe(false);
    expect(isDBLike(undefined)).toBe(false);
  });
});

describe("isFutureVersion", () => {
  it("当前版本与旧版本都不挡（旧档交给 normalizeDB 补字段）", () => {
    expect(isFutureVersion(emptyDB())).toBe(false);
    expect(isFutureVersion({ schemaVersion: 1, subjects: {} })).toBe(false);
    // 1.x 备份根本没有 schemaVersion
    expect(isFutureVersion({ subjects: {} })).toBe(false);
  });

  it("更高版本挡下来：normalizeDB 会把新字段剥光，落盘就打残它", () => {
    expect(isFutureVersion({ schemaVersion: 3, subjects: {} })).toBe(true);
    expect(isFutureVersion({ schemaVersion: 99, subjects: { s1: {} } })).toBe(true);
  });

  it("脏版本号不当作高版本（交给结构判定那条路留底）", () => {
    expect(isFutureVersion({ schemaVersion: "3", subjects: {} })).toBe(false);
    expect(isFutureVersion({ schemaVersion: NaN, subjects: {} })).toBe(false);
    expect(isFutureVersion("junk")).toBe(false);
    expect(isFutureVersion(null)).toBe(false);
  });
});

describe("normalizeSettings", () => {
  it("合法值原样保留", () => {
    expect(normalizeSettings({ theme: "dark", fontSize: "lg" })).toEqual({
      theme: "dark",
      fontSize: "lg",
    });
  });

  it("缺字段 / 非对象回默认", () => {
    expect(normalizeSettings(null)).toEqual({ theme: "light", fontSize: "md" });
    expect(normalizeSettings("垃圾")).toEqual({ theme: "light", fontSize: "md" });
    expect(normalizeSettings({})).toEqual({ theme: "light", fontSize: "md" });
  });

  it("认不出的枚举值回默认，不连带拖坏另一个字段", () => {
    expect(normalizeSettings({ theme: "nonsense", fontSize: "sm" })).toEqual({
      theme: "light",
      fontSize: "sm",
    });
    expect(normalizeSettings({ theme: 42, fontSize: "特大" })).toEqual({
      theme: "light",
      fontSize: "md",
    });
  });
});

describe("normalizeViewState", () => {
  it("合法视图态原样保留", () => {
    const view = {
      current: { subjectId: "s1", chapterId: "c1", subMapId: "f1" },
      collapsed: { n1: true },
      selectedNodeId: "n1",
      notesView: "book",
      mode: "review",
      pane: "note",
      railOpen: false,
      layoutMode: "down",
    };
    expect(normalizeViewState(view)).toEqual(view);
  });

  it("非对象 / 数组回默认", () => {
    const d = defaultViewState();
    for (const junk of [null, undefined, "x", 42, [], true]) {
      expect(normalizeViewState(junk)).toEqual(d);
    }
  });

  it("current 坏掉时三格全 null，不把 null / 数组当对象往下读", () => {
    const none = { subjectId: null, chapterId: null, subMapId: null };
    expect(normalizeViewState({ current: null }).current).toEqual(none);
    expect(normalizeViewState({ current: ["s1"] }).current).toEqual(none);
    expect(normalizeViewState({ current: { subjectId: 42, chapterId: {}, subMapId: "" } }).current).toEqual(none);
  });

  it("collapsed 只认 true：false / 数字 / 字符串全丢，别的字段不受牵连", () => {
    const view = normalizeViewState({
      collapsed: { a: true, b: false, c: 1, d: "true", e: null },
      mode: "review",
    });
    expect(view.collapsed).toEqual({ a: true });
    expect(view.mode).toBe("review");
    expect(normalizeViewState({ collapsed: null }).collapsed).toEqual({});
    expect(normalizeViewState({ collapsed: ["a"] }).collapsed).toEqual({});
  });

  it("collapsed 里的 __proto__ 键不会换掉原型", () => {
    const view = normalizeViewState(JSON.parse('{"collapsed":{"__proto__":{"polluted":true}}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(view.collapsed["polluted"]).toBeUndefined();
  });

  it("枚举认不出回默认，railOpen / selectedNodeId 只认本类型", () => {
    const d = defaultViewState();
    const view = normalizeViewState({
      notesView: "x",
      mode: "复习",
      pane: "split",
      railOpen: "false",
      layoutMode: "spiral",
      selectedNodeId: 42,
    });
    expect(view.notesView).toBe(d.notesView);
    expect(view.mode).toBe(d.mode);
    expect(view.pane).toBe(d.pane);
    expect(view.railOpen).toBe(d.railOpen);
    expect(view.layoutMode).toBe(d.layoutMode);
    expect(view.selectedNodeId).toBe(null);
    expect(normalizeViewState({ railOpen: 0 }).railOpen).toBe(true);
  });
});

describe("pruneViewCollapsed", () => {
  function dbWithNodes(): DB {
    const db = emptyDB();
    const subject = emptySubject("s1", "政治");
    const chapter = emptyChapter("c1", "导论");
    chapter.map.nodes = [{ id: "n1", text: "主图", x: 0, y: 0 }];
    chapter.subMaps["f1"] = {
      id: "f1",
      name: "子图",
      owner: null,
      nodes: [{ id: "n2", text: "子图", x: 0, y: 0 }],
      links: [],
    };
    chapter.subMapOrder = ["f1"];
    subject.chapters["c1"] = chapter;
    subject.order = ["c1"];
    db.subjects["s1"] = subject;
    db.subjectOrder = ["s1"];
    return db;
  }

  it("主图、子图里还活着的折叠键保留，删掉的 / 从没有过的清掉", () => {
    const collapsed: Record<string, boolean> = {
      n1: true,
      n2: true,
      deleted: true,
      n3: false,
    };
    pruneViewCollapsed(dbWithNodes(), collapsed);
    expect(collapsed).toEqual({ n1: true, n2: true });
  });

  it("库全删光后折叠字典也清空", () => {
    const collapsed: Record<string, boolean> = { n1: true, n2: true };
    pruneViewCollapsed(emptyDB(), collapsed);
    expect(collapsed).toEqual({});
  });

  it("本来就空 / 库里没有节点时不炸", () => {
    const collapsed: Record<string, boolean> = {};
    pruneViewCollapsed(emptyDB(), collapsed);
    expect(collapsed).toEqual({});
    pruneViewCollapsed(dbWithNodes(), collapsed);
    expect(collapsed).toEqual({});
  });
});

describe("normalizeDB 抗原型污染", () => {
  const json = (text: string): unknown => JSON.parse(text);

  it("学科表的 \"__proto__\" 键被丢掉，别的学科照常进来", () => {
    const out = normalizeDB(
      json(
        '{"subjects":{"__proto__":{"name":"evil"},"s1":{"name":"政治"}},' +
          '"subjectOrder":["__proto__","s1"]}',
      ),
    );
    expect(Object.keys(out.subjects)).toEqual(["s1"]);
    expect(out.subjectOrder).toEqual(["s1"]);
    expect(Object.getPrototypeOf(out.subjects)).toBe(Object.prototype);
  });

  it("章 / 子图 / 笔记 / 阅读页表里的 \"__proto__\" 键一律跳过", () => {
    const out = normalizeDB(
      json(
        '{"subjects":{"s1":{"name":"政治",' +
          '"chapters":{"__proto__":{"name":"evil"},"c1":{"name":"章",' +
          '"subMaps":{"__proto__":{"name":"evil"},' +
          '"f1":{"name":"子图","owner":"__proto__"}},' +
          '"subMapOrder":["__proto__","f1"]}},' +
          '"order":["__proto__","c1"],' +
          '"notes":{"__proto__":{"title":"evil"},"n1":{"title":"笔记"}},' +
          '"readerPages":{"__proto__":{"title":"evil","text":"一句。"},' +
          '"r1":{"title":"页","text":"一句。"}}}}}',
      ),
    );
    const subject = out.subjects["s1"]!;
    expect(Object.keys(subject.chapters)).toEqual(["c1"]);
    expect(subject.order).toEqual(["c1"]);
    const chapter = subject.chapters["c1"]!;
    expect(Object.keys(chapter.subMaps)).toEqual(["f1"]);
    expect(chapter.subMapOrder).toEqual(["f1"]);
    expect(chapter.subMaps["f1"]!.owner).toBe(null);
    expect(Object.keys(subject.notes)).toEqual(["n1"]);
    expect(Object.keys(subject.readerPages)).toEqual(["r1"]);
    for (const table of [
      subject.chapters,
      chapter.subMaps,
      subject.notes,
      subject.readerPages,
    ]) {
      expect(Object.getPrototypeOf(table)).toBe(Object.prototype);
    }
  });

  it("节点上指向 \"__proto__\" 的 note 引用被清掉", () => {
    const out = normalizeDB(
      json(
        '{"subjects":{"s1":{"chapters":{"c1":{"name":"章","map":' +
          '{"nodes":[{"id":"n1","text":"卡","x":0,"y":0,"note":"__proto__"}],"links":[]}}}}}}',
      ),
    );
    expect(out.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!.note).toBeUndefined();
  });

  it("旧版文件的 files 表同样挡 \"__proto__\"", () => {
    const out = normalizeDB(
      json(
        '{"subjects":{"s1":{"_meta":{},"c1":{"canvas":{"nodes":[],"links":[]},' +
          '"files":{"__proto__":{"name":"evil","canvas":{"nodes":[],"links":[]}},' +
          '"f1":{"name":"子图","canvas":{"nodes":[],"links":[]}}}}}}}',
      ),
    );
    const chapter = out.subjects["s1"]!.chapters["c1"]!;
    expect(Object.keys(chapter.subMaps)).toEqual(["f1"]);
    expect(Object.getPrototypeOf(chapter.subMaps)).toBe(Object.prototype);
  });

  it("视图态里的 \"__proto__\" id 当没选，折叠键也丢掉", () => {
    const view = normalizeViewState(
      json(
        '{"current":{"subjectId":"__proto__","chapterId":"c1"},' +
          '"selectedNodeId":"__proto__","collapsed":{"__proto__":true,"n1":true}}',
      ),
    );
    expect(view.current.subjectId).toBe(null);
    expect(view.current.chapterId).toBe("c1");
    expect(view.selectedNodeId).toBe(null);
    expect(Object.keys(view.collapsed)).toEqual(["n1"]);
  });

  it("从旧数据 / 导出文件捞折叠态时也挡 \"__proto__\"", () => {
    const legacy = collectLegacyCollapsed(
      json(
        '{"subjects":{"s1":{"chapters":{"c1":{"map":' +
          '{"nodes":[{"id":"__proto__","foldable":1,"isCollapsed":1}]}}}}}}',
      ),
    );
    expect(legacy).toEqual({});
    const exported = collectExportCollapsed(json('{"collapsed":{"__proto__":true,"n1":true}}'));
    expect(exported).toEqual({ n1: true });
  });
});




