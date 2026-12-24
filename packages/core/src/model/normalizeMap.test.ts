/** normalizeMap 这一层：坐标规整、字段类型、引用清洗、连线虚实、多父清洗、栏目标签 */
import type { MapDoc, Node } from "./db.ts";
import { normalizeDB } from "./normalize.ts";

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

describe("normalizeMap 字段类型校验", () => {
  it("node.note 不是字符串就当没有（数字 / 对象都不进库）", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [
                  { id: "n1", text: "a", x: 0, y: 0, note: 42 },
                  { id: "n2", text: "b", x: 0, y: 0, note: { id: "x" } },
                  { id: "n3", text: "c", x: 0, y: 0, note: "" },
                ],
                links: [],
              },
            },
          },
        },
      },
    });
    const nodes = db.subjects["s1"]!.chapters["c1"]!.map.nodes;
    expect("note" in nodes[0]!).toBe(false);
    expect("note" in nodes[1]!).toBe(false);
    expect("note" in nodes[2]!).toBe(false);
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

  it("并本时总图节点上的 note 引用跟着重指，不被当死链清掉", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: { c1: { name: "第一章" } },
          notes: {
            nt_new: {
              title: "后建的",
              cards: [{ id: "b3", question: "三", answer: "x" }],
              createdAt: 300,
              updatedAt: 300,
            },
            nt_old: {
              title: "先建的",
              cards: [{ id: "b1", question: "一", answer: "x" }],
              createdAt: 100,
              updatedAt: 100,
            },
          },
          overview: {
            nodes: [{ id: "o1", text: "卡", x: 0, y: 0, note: "nt_new" }],
            links: [],
          },
        },
      },
    });
    const ov = db.subjects["s1"]!.overview!;
    expect(ov.nodes[0]!.note).toBe("nt_old");
  });

  it("总图节点的 note / cards 死引用会清洗，跨学科的卡引用保留", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: { c1: { name: "章" } },
          notes: {
            nt1: {
              title: "随身记",
              cards: [{ id: "b1", question: "q", answer: "a" }],
              createdAt: 1,
              updatedAt: 1,
            },
          },
          overview: {
            nodes: [
              { id: "o1", text: "引用", x: 0, y: 0, cards: ["b1", "b_ghost"], note: "nt_ghost" },
              { id: "o2", text: "跨科", x: 0, y: 0, cards: ["b_other"] },
            ],
            links: [],
          },
        },
        s2: {
          name: "英语",
          chapters: { c2: { name: "章" } },
          notes: {
            nt2: {
              title: "随身记",
              cards: [{ id: "b_other", question: "q2", answer: "a2" }],
              createdAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
    });
    const [o1, o2] = db.subjects["s1"]!.overview!.nodes;
    expect(o1!.cards).toEqual(["b1"]);
    expect(o1!.note).toBeUndefined();
    expect(o2!.cards).toEqual(["b_other"]);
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

describe("normalizeMap 栏目标签与跳转", () => {
  /** 一张卡，只关心额外字段怎么穿过去 */
  const oneNode = (extra: Record<string, unknown>) =>
    normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: { nodes: [{ id: "n1", text: "a", x: 0, y: 0, ...extra }], links: [] },
            },
          },
        },
      },
    }).subjects["s1"]!.chapters["c1"]!.map.nodes[0]!;

  it("栏目标签：空串丢掉、重复只留一条、逗号顿号空格都算分隔", () => {
    const n = oneNode({ tags: ["矛盾", " 矛盾 ", "", "国情、任务", "考点 方法"] });
    expect(n.tags).toEqual(["矛盾", "国情", "任务", "考点", "方法"]);
  });

  it("栏目标签最多 6 条、一条最多 12 字", () => {
    const many = oneNode({ tags: ["a", "b", "c", "d", "e", "f", "g"] });
    expect(many.tags).toHaveLength(6);
    const long = oneNode({ tags: ["一二三四五六七八九十十一十二多"] });
    expect(long.tags).toEqual(["一二三四五六七八九十十一"]);
  });

  it("没有标签的卡不长 tags 字段", () => {
    expect("tags" in oneNode({ tags: [] })).toBe(false);
  });

  it("跳转目标指不全就当没指", () => {
    expect("goto" in oneNode({ goto: { chapterId: "c1" } })).toBe(false);
    expect("goto" in oneNode({ goto: { chapterId: "", nodeId: "n9" } })).toBe(false);
    expect("goto" in oneNode({ goto: "x" })).toBe(false);
  });

  it("跳转目标正常时原样留下（含子图 id）", () => {
    expect(oneNode({ goto: { chapterId: "c1", nodeId: "n9", subMapId: "f1" } }).goto).toEqual({
      chapterId: "c1",
      nodeId: "n9",
      subMapId: "f1",
    });
  });
});

describe("normalizeMap 答案 / 补充多块", () => {
  const oneNode = (extra: Record<string, unknown>) =>
    normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: { nodes: [{ id: "n1", text: "a", x: 0, y: 0, ...extra }], links: [] },
            },
          },
        },
      },
    }).subjects["s1"]!.chapters["c1"]!.map.nodes[0]!;

  it("旧数据的单块 side 迁成 sides[0]，不再留 side 字段", () => {
    const n = oneNode({ side: "旧答案" });
    expect(n.sides).toEqual(["旧答案"]);
    expect("side" in n).toBe(false);
  });

  it("多块按顺序保留，空串和空白块丢掉", () => {
    expect(oneNode({ sides: ["第一块", "  ", "", "第二块"] }).sides).toEqual(["第一块", "第二块"]);
  });

  it("一块都没有就不长 sides 字段", () => {
    expect("sides" in oneNode({ sides: [] })).toBe(false);
    expect("sides" in oneNode({ side: "   " })).toBe(false);
    expect("sides" in oneNode({ sides: [1, null, {}] as unknown as string[] })).toBe(false);
  });

  it("side 和 sides 同时存在时以 sides 为准，side 丢掉", () => {
    const n = oneNode({ side: "旧答案", sides: ["新答案一", "新答案二"] });
    expect(n.sides).toEqual(["新答案一", "新答案二"]);
    expect("side" in n).toBe(false);
  });

  it("sides 误写成单个值时按一块收下，垃圾值才回退 legacy side", () => {
    expect(oneNode({ sides: "单块答案" as unknown as string[] }).sides).toEqual(["单块答案"]);
    expect(oneNode({ side: "旧答案", sides: "新答案" as unknown as string[] }).sides).toEqual(["新答案"]);
    expect(oneNode({ side: "旧答案", sides: { bad: 1 } as unknown as string[] }).sides).toEqual(["旧答案"]);
    expect(oneNode({ side: "旧答案", sides: null as unknown as string[] }).sides).toEqual(["旧答案"]);
  });

  it("重复规范化幂等", () => {
    const once = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0, side: "旧", sides: ["一", "二"] }],
                links: [],
              },
            },
          },
        },
      },
    });
    const twice = normalizeDB(once as unknown as Record<string, unknown>);
    expect(JSON.stringify(twice.subjects["s1"]!.chapters["c1"]!.map.nodes[0])).toBe(
      JSON.stringify(once.subjects["s1"]!.chapters["c1"]!.map.nodes[0]),
    );
  });
});
