import {
  emptyChapter,
  emptyDB,
  emptySubject,
  type DB,
} from "./db.ts";
import {
  collectExportReview,
  countContent,
  countsLine,
  exportFileName,
  makePreImportSnapshot,
  parsePreImportSnapshot,
  parsePreImportSnapshots,
  PRE_IMPORT_KEEP,
  pushPreImportSnapshot,
  serializeExport,
  snapshotTimeLabel,
  type PreImportSnapshot,
} from "./export.ts";
import { collectExportCollapsed, collectLegacyCollapsed, normalizeDB } from "./normalize.ts";
import { emptyReviewBook } from "../notes/reviewSchedule.ts";

const NO_FOLDS: Record<string, boolean> = {};

function sampleDB(): DB {
  const db = emptyDB();
  const subject = emptySubject("s_pol", "政治");
  const chapter = emptyChapter("c1", "导论");

  chapter.map.nodes = [
    // 负坐标 + wide：画布无限、表格不折行，导出不能把它们磨平
    { id: "n1", text: "为什么要中国化", x: -420, y: -160, raw: 1, foldable: 1, wide: 1 },
    { id: "n2", text: "内在要求", x: 180, y: 60, sides: ["补充一句"] },
  ];
  chapter.map.links = [{ from: "n1", to: "n2" }];
  chapter.subMaps["f1"] = {
    id: "f1",
    name: "子图一",
    owner: null,
    nodes: [{ id: "n3", text: "要点", x: 0, y: 0, note: "nt1" }],
    links: [],
  };
  chapter.subMapOrder = ["f1"];

  subject.chapters["c1"] = chapter;
  subject.order = ["c1"];
  subject.notes["nt1"] = {
    id: "nt1",
    title: "导论卡",
    cards: [{ id: "b1", question: "第一问", answer: "第一答" }],
    createdAt: 1,
    updatedAt: 2,
  };

  db.subjects["s_pol"] = subject;
  db.subjectOrder = ["s_pol"];
  return db;
}

describe("countContent 内容统计", () => {
  it("空库全是 0", () => {
    expect(countContent(emptyDB())).toEqual({
      subjects: 0,
      chapters: 0,
      subMaps: 0,
      nodes: 0,
      cards: 0,
    });
  });

  it("章主图和子图节点合在一起算", () => {
    const c = countContent(sampleDB());
    expect(c).toEqual({ subjects: 1, chapters: 1, subMaps: 1, nodes: 3, cards: 1 });
  });

  it("一句人话：没卡时不提卡", () => {
    expect(countsLine(countContent(sampleDB()))).toBe("1 个学科、1 章、1 张子图、3 个节点、1 张卡");
    const noNotes = sampleDB();
    delete noNotes.subjects["s_pol"]!.notes["nt1"];
    expect(countsLine(countContent(noNotes))).toBe("1 个学科、1 章、1 张子图、3 个节点");
  });
});

describe("exportFileName 文件名", () => {
  it("用本地日期，不用 UTC", () => {
    expect(exportFileName(new Date(2026, 9, 23, 12, 0))).toBe("复习数据_2026-10-23.json");
    // 深夜导出：toISOString() 会写成次日/前一日，本地日期必须是当天
    expect(exportFileName(new Date(2026, 9, 22, 23, 30))).toBe("复习数据_2026-10-22.json");
    expect(exportFileName(new Date(2026, 0, 5, 0, 5))).toBe("复习数据_2026-01-05.json");
  });
});

describe("serializeExport 导出内容", () => {
  it("没有折叠快照时只有三个内容键", () => {
    const out = JSON.parse(serializeExport(sampleDB(), NO_FOLDS)) as Record<string, unknown>;
    expect(Object.keys(out).sort()).toEqual(["schemaVersion", "subjectOrder", "subjects"]);
    expect(out.schemaVersion).toBe(2);
  });

  it("缩进 1 空格，文件仍可 diff", () => {
    expect(serializeExport(emptyDB(), NO_FOLDS)).toContain('{\n "schemaVersion": 2');
  });

  it("导出→读回完全等价（含负坐标与 wide）", () => {
    const db = sampleDB();
    const round = normalizeDB(JSON.parse(serializeExport(db, NO_FOLDS)));
    expect(round).toEqual(db);
    const node = round.subjects["s_pol"]!.chapters["c1"]!.map.nodes[0]!;
    expect(node.x).toBe(-420);
    expect(node.wide).toBe(1);
  });

  it("导出文件再导一次，统计不变", () => {
    const db = sampleDB();
    const counts = countContent(normalizeDB(JSON.parse(serializeExport(db, NO_FOLDS))));
    expect(counts).toEqual(countContent(db));
  });
});

describe("serializeExport 折叠快照", () => {
  it("带上折叠的节点，读回来还是折叠", () => {
    const text = serializeExport(sampleDB(), { n1: true, n2: false });
    expect(collectExportCollapsed(JSON.parse(text))).toEqual({ n1: true });
  });

  it("已删掉的卡不留在快照里", () => {
    const text = serializeExport(sampleDB(), { n1: true, n_gone: true });
    const file = JSON.parse(text) as { collapsed?: Record<string, true> };
    expect(file.collapsed).toEqual({ n1: true });
  });

  it("一个折叠都没有就不写快照键", () => {
    const file = JSON.parse(serializeExport(sampleDB(), { n1: false })) as Record<string, unknown>;
    expect("collapsed" in file).toBe(false);
  });

  it("快照不污染内容库：normalizeDB 只认三个键", () => {
    const text = serializeExport(sampleDB(), { n1: true });
    expect(normalizeDB(JSON.parse(text))).toEqual(sampleDB());
  });

  it("回炉排期随备份往返；不带 review 的老备份或坏 review 字段返回 undefined 不误清本机排期", () => {
    const review = emptyReviewBook();
    review.items.b1 = { level: 2, due: "2026-12-30", lastDay: "2026-12-23", stuck: 1 };
    const parsed = JSON.parse(serializeExport(sampleDB(), { n1: true }, review));
    expect(collectExportReview(parsed)).toEqual(review);
    expect(normalizeDB(parsed)).toEqual(sampleDB()); // 内容库不受 review 字段影响

    expect(collectExportReview(JSON.parse(serializeExport(sampleDB(), NO_FOLDS)))).toBeUndefined();
    expect(collectExportReview({ ...parsed, review: "broken" })).toBeUndefined();
    // 留底也带上 review，读回无损
    const snap = makePreImportSnapshot(sampleDB(), { n1: true }, 123, review);
    const roundSnap = parsePreImportSnapshot(JSON.parse(JSON.stringify(snap)));
    expect(roundSnap?.review).toEqual(review);
    expect(parsePreImportSnapshot({ at: 1, db: sampleDB(), collapsed: {} })?.review).toBeUndefined();
  });

  it("collectExportCollapsed 不吃脏形状", () => {
    expect(collectExportCollapsed(null)).toEqual({});
    expect(collectExportCollapsed({ collapsed: "nope" })).toEqual({});
    expect(collectExportCollapsed({ collapsed: { a: 1, b: 0, c: "yes" } })).toEqual({ a: true, c: true });
  });

  it("旧备份的折叠仍从节点上捞", () => {
    const legacy = {
      subjects: {
        政治: {
          _order: ["c1"],
          _meta: { c1: { name: "导论" } },
          c1: {
            outline: "",
            canvas: { nodes: [{ id: "n1", text: "题干", foldable: 1, isCollapsed: true }], links: [] },
            files: {},
          },
        },
      },
    };
    expect(collectLegacyCollapsed(legacy)).toEqual({ n1: true });
    expect(collectExportCollapsed(legacy)).toEqual({});
  });
});

describe("导入前的留底", () => {
  const FOLDS: Record<string, boolean> = { n1: true, n2: false, gone: true };

  it("只留真折叠的 id，db 原样带住", () => {
    const snap = makePreImportSnapshot(sampleDB(), FOLDS, 1_700_000_000_000);
    expect(snap.collapsed).toEqual({ n1: true, gone: true });
    expect(snap.at).toBe(1_700_000_000_000);
    expect(snap.db.subjects["s_pol"]!.chapters["c1"]!.map.nodes[0]!.x).toBe(-420);
  });

  it("存成字符串再读回来完全等价（localStorage 就走这条路）", () => {
    const db = sampleDB();
    const raw = JSON.stringify(makePreImportSnapshot(db, FOLDS, 1_700_000_000_000));
    expect(parsePreImportSnapshot(JSON.parse(raw))).toEqual(JSON.parse(raw));
  });

  it("脏底一律当没有，别把管理菜单卡死", () => {
    const junk = [
      null,
      undefined,
      "x",
      42,
      [],
      {},
      { db: null },
      { db: "x" },
      // 空壳会被 normalizeDB 补成空库，显示成一份 0 内容的假底
      { db: [] },
      { db: {} },
      { db: { subjectOrder: ["s"] } },
      { db: { subjects: null } },
      { db: { subjects: [] } },
    ];
    for (const raw of junk) {
      expect(parsePreImportSnapshot(raw)).toBe(null);
    }
  });

  it("底里的 db 过一遍规范化：缺字段补默认，不认识的键丢掉", () => {
    const snap = parsePreImportSnapshot({
      at: 5,
      db: { schemaVersion: 2, junk: 1, subjects: { s: { chapters: { c: {} } } } },
    });
    expect(snap).toBeTruthy();
    expect(snap!.at).toBe(5);
    expect(snap!.collapsed).toEqual({});
    expect(snap!.db.subjectOrder).toEqual(["s"]);
    expect(snap!.db.schemaVersion).toBe(2);
    expect("junk" in (snap!.db as unknown as Record<string, unknown>)).toBe(false);
    expect(snap!.db.subjects["s"]!.chapters["c"]!.map.nodes).toEqual([]);
  });

  it("更高版本的留底直接不认，别降级还原剥掉新字段", () => {
    expect(
      parsePreImportSnapshot({
        at: 5,
        db: { schemaVersion: 9, subjects: { s: { chapters: { c: {} } } } },
      }),
    ).toBe(null);
  });

  it("collapsed 写成脏值也只认 truthy 的", () => {
    const snap = parsePreImportSnapshot({ at: 1, db: emptyDB(), collapsed: { a: 1, b: 0, c: "x", d: null } });
    expect(snap!.collapsed).toEqual({ a: true, c: true });
  });

  it("上一版只留一份（单对象）：照样认，不能当用户没留过底", () => {
    const legacy = makePreImportSnapshot(sampleDB(), NO_FOLDS, 1_700_000_000_000);
    const list = parsePreImportSnapshots(JSON.parse(JSON.stringify(legacy)));
    expect(list.length).toBe(1);
    expect(list[0]!.at).toBe(1_700_000_000_000);
    expect(list[0]!.db.subjects["s_pol"]!.chapters["c1"]!.map.nodes[0]!.x).toBe(-420);
  });

  it("数组底按原顺序认，坏的那一条单独丢掉而不拖累整摞", () => {
    const good = makePreImportSnapshot(emptyDB(), NO_FOLDS, 7);
    const list = parsePreImportSnapshots([
      { ...good, at: 30 },
      { db: null },
      { ...good, at: 12 },
    ]);
    expect(list.map((s) => s.at)).toEqual([30, 12]);
    expect(parsePreImportSnapshots(null)).toEqual([]);
    expect(parsePreImportSnapshots([])).toEqual([]);
  });

  it("压新底排最前，超过留底份数就从最旧那份扔掉", () => {
    let list: PreImportSnapshot[] = [];
    for (const at of [1, 2, 3, 4]) {
      list = pushPreImportSnapshot(list, makePreImportSnapshot(emptyDB(), NO_FOLDS, at));
    }
    expect(list.map((s) => s.at)).toEqual([4, 3]);
    expect(list.length).toBe(PRE_IMPORT_KEEP);
  });

  it("时间说人话：当天只报时分，跨天补日期", () => {
    const now = new Date(2026, 9, 23, 14, 5);
    expect(snapshotTimeLabel(new Date(2026, 9, 23, 9, 3).getTime(), now)).toBe("今天 09:03");
    expect(snapshotTimeLabel(new Date(2026, 9, 22, 23, 59).getTime(), now)).toBe("10月22日 23:59");
    expect(snapshotTimeLabel(0, now)).toBe("更早");
    expect(snapshotTimeLabel(Number.NaN, now)).toBe("更早");
  });
});
