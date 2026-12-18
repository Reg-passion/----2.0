/** normalizeDB 这一层：整库规范化、旧版迁移、结构完整性、字段只补不删、抗原型污染 */
import {
  defaultViewState,
  emptyChapter,
  emptyDB,
  emptySubject,
  type Chapter,
  type DB,
  type Node,
} from "./db.ts";
import {
  collectExportCollapsed,
  collectLegacyCollapsed,
  normalizeDB,
  normalizeViewState,
} from "./normalize.ts";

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
    const node = db.subjects["s1"]!.chapters["c1"]!.map.nodes[0]!;
    expect((node as unknown as { futureField?: string }).futureField).toBe("x");
  });
});

describe("normalizeDB 只补字段不删字段（map/note/chapter/subject 四层）", () => {
  it("学科、章、连线、笔记上的未知字段都原样留着", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          futureSubjectField: "S",
          chapters: {
            c1: {
              name: "第一章",
              futureChapterField: "C",
              map: {
                nodes: [
                  { id: "n1", text: "a", x: 0, y: 0 },
                  { id: "n2", text: "b", x: 0, y: 0 },
                ],
                links: [{ from: "n1", to: "n2", futureLinkField: "L" }],
              },
            },
          },
          notes: {
            nt1: { title: "随身记", cards: [], futureNoteField: "N" },
          },
        },
      },
    } as unknown as DB);

    const subject = db.subjects["s1"]! as unknown as { futureSubjectField?: string };
    expect(subject.futureSubjectField).toBe("S");

    const chapter = db.subjects["s1"]!.chapters["c1"]! as unknown as { futureChapterField?: string };
    expect(chapter.futureChapterField).toBe("C");

    const link = db.subjects["s1"]!.chapters["c1"]!.map.links[0] as unknown as {
      futureLinkField?: string;
    };
    expect(link.futureLinkField).toBe("L");

    const note = db.subjects["s1"]!.notes["nt1"]! as unknown as { futureNoteField?: string };
    expect(note.futureNoteField).toBe("N");
  });

  it("认识的字段仍然被规范化：非法值照旧剔除，不认识的才留着", () => {
    const db = normalizeDB({
      subjects: {
        s1: {
          name: "政治",
          chapters: {
            c1: {
              name: "第一章",
              map: {
                nodes: [{ id: "n1", text: "a", x: 0, y: 0 }],
                links: [{ from: "n1", to: "n1", kind: "weird", label: 42 }],
              },
            },
          },
        },
      },
    } as unknown as DB);

    // 自环连线照旧丢掉（无效连线不留）
    expect(db.subjects["s1"]!.chapters["c1"]!.map.links.length).toBe(0);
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
