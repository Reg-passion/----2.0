import { emptyDB, emptySubject, emptyChapter, type DB } from "../model/db.ts";
import { addCard, createChapter, ensureNotebook } from "../notes/notes.ts";
import { searchAll } from "./search.ts";

function fixture(): DB {
  const db = emptyDB();
  const s = emptySubject("s_1", "政治—毛概");
  const c1 = emptyChapter("c_1", "第一章 毛泽东思想");
  c1.map.nodes.push(
    { id: "n_1", text: "遵义会议【1935】", x: 0, y: 0, sides: ["独立自主解决路线问题"] },
    { id: "n_2", text: "井冈山道路", x: 0, y: 0, tags: ["矛盾"] },
  );
  c1.subMaps["f_1"] = {
    id: "f_1",
    name: "农村包围城市",
    owner: null,
    nodes: [{ id: "n_3", text: "武装夺取政权", x: 0, y: 0 }],
    links: [],
  };
  c1.subMapOrder.push("f_1");
  s.chapters["c_1"] = c1;
  s.order.push("c_1");
  s.overview = {
    nodes: [{ id: "o_1", text: "社会主义本质论", x: 0, y: 0 }],
    links: [],
  };
  const note = ensureNotebook(s);
  createChapter(note, "第六章 邓小平理论");
  const chId = note.chapters![0]!.id;
  const a = addCard(note, "社会主义的本质是什么？", "解放生产力，发展生产力");
  a.chapterId = chId;
  addCard(note, "遵义会议的意义", "遵义会议是第一次独立自主");
  db.subjects["s_1"] = s;
  db.subjectOrder.push("s_1");

  const s2 = emptySubject("s_2", "政治—习概");
  const c2 = emptyChapter("c_2", "第一章 新时代");
  c2.map.nodes.push({ id: "n_4", text: "遵义会议", x: 0, y: 0 });
  s2.chapters["c_2"] = c2;
  s2.order.push("c_2");
  db.subjects["s_2"] = s2;
  db.subjectOrder.push("s_2");
  return db;
}

describe("searchAll", () => {
  it("空串与空白返回空", () => {
    const r = searchAll(fixture(), "   ");
    expect(r.items).toHaveLength(0);
    expect(r.nodeTotal).toBe(0);
    expect(r.cardTotal).toBe(0);
  });

  it("命中章主图节点，路径是 学科 › 章", () => {
    const r = searchAll(fixture(), "遵义会议");
    const hit = r.items.find((x) => x.kind === "node" && x.nodeId === "n_1");
    expect(Boolean(hit)).toBe(true);
    if (hit && hit.kind === "node") {
      expect(hit.path).toBe("政治—毛概 › 第一章 毛泽东思想");
      expect(hit.subMapId).toBe(null);
      expect(hit.overview).toBe(false);
    }
  });

  it("命中子图节点，带 subMapId 与路径", () => {
    const r = searchAll(fixture(), "武装夺取");
    const hit = r.items.find((x) => x.kind === "node" && x.nodeId === "n_3");
    expect(Boolean(hit)).toBe(true);
    if (hit && hit.kind === "node") {
      expect(hit.subMapId).toBe("f_1");
      expect(hit.path).toBe("政治—毛概 › 第一章 毛泽东思想 › 农村包围城市");
    }
  });

  it("命中关联总图节点，overview = true、chapterId = null", () => {
    const r = searchAll(fixture(), "本质论");
    const hit = r.items.find((x) => x.kind === "node" && x.nodeId === "o_1");
    expect(Boolean(hit)).toBe(true);
    if (hit && hit.kind === "node") {
      expect(hit.overview).toBe(true);
      expect(hit.chapterId).toBe(null);
      expect(hit.path).toBe("政治—毛概 › 关联总图");
    }
  });

  it("命中 sides / tags", () => {
    expect(searchAll(fixture(), "独立自主解决").nodeTotal).toBeGreaterThan(0);
    expect(searchAll(fixture(), "矛盾").nodeTotal).toBeGreaterThan(0);
  });

  it("答案区 sides 里的【】不影响匹配，每一块都能搜到", () => {
    const db = fixture();
    db.subjects["s_1"]!.chapters["c_1"]!.map.nodes.push({
      id: "n_side",
      text: "补充卡",
      x: 0,
      y: 0,
      sides: ["这里藏着【两个确立】的出处", "第二块写着【十四个坚持】"],
    });
    expect(searchAll(db, "两个确立").nodeTotal).toBe(1);
    expect(searchAll(db, "十四个坚持").nodeTotal).toBe(1);
  });

  it("命中卡片：正面优先于背面；【】不影响匹配；带章名", () => {
    const r = searchAll(fixture(), "社会主义");
    const cards = r.items.filter((x) => x.kind === "card");
    expect(cards.length).toBe(1);
    if (cards[0] && cards[0].kind === "card") {
      expect(cards[0].question).toBe("社会主义的本质是什么？");
      expect(cards[0].chapterName).toBe("第六章 邓小平理论");
      expect(cards[0].type).toBe("basic");
    }
    // 节点里有【1935】，去括号后可命中
    expect(searchAll(fixture(), "1935").nodeTotal).toBe(1);
  });

  it("节点与卡片分组统计、limit 截断", () => {
    const db = fixture();
    addCard(ensureNotebook(db.subjects["s_1"]!), "遵义会议的时间", "1935");
    const r = searchAll(db, "遵义会议", 1);
    expect(r.nodeTotal).toBe(2);
    expect(r.cardTotal).toBe(2);
    expect(r.items.filter((x) => x.kind === "node")).toHaveLength(1);
    expect(r.items.filter((x) => x.kind === "card")).toHaveLength(1);
  });

  it("大小写不敏感", () => {
    const db = fixture();
    db.subjects["s_1"]!.chapters["c_1"]!.map.nodes.push({ id: "n_5", text: "ABC 理论", x: 0, y: 0 });
    expect(searchAll(db, "abc").nodeTotal).toBe(1);
  });

  it("节点检索缓存跨深拷贝换引用仍命中，内容改动即时失效", () => {
    const db = JSON.parse(JSON.stringify(fixture())) as DB;
    const r1 = searchAll(db, "独立自主").nodeTotal;
    const cloned = JSON.parse(JSON.stringify(db)) as DB;
    const r2 = searchAll(cloned, "独立自主").nodeTotal;
    expect(r2).toBe(r1);
    const nodes = cloned.subjects["s_1"]!.chapters["c_1"]!.map.nodes;
    nodes[0]!.sides = ["改成别的内容"];
    expect(searchAll(cloned, "独立自主").nodeTotal).toBe(r1 - 1);
  });
});
