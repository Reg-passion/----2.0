import {
  addRefNode,
  axisNodes,
  ensureOverview,
  findRefNode,
  refBackLabels,
  refSite,
  refSource,
  resolveOverview,
  seedChapterAxis,
  sweepOverviewRefs,
  syncOverviewSnapshots,
  type RefIndexCache,
} from "./overview.ts";
import { estimateNodeWidth, suggestChildPosition, tidyLayout } from "./layout.ts";
import { normalizeDB, normalizeViewState, pruneViewCollapsed } from "../model/normalize.ts";
import { countContent } from "../model/export.ts";
import { dropCardRefs } from "../notes/links.ts";
import { emptyChapter, emptyDB, emptySubject, type DB, type MapDoc, type Subject } from "../model/db.ts";

/** 两章的政治科：第一章有中心卡 + 一张要点，第二章只有一张卡 */
function politics(): Subject {
  const s = emptySubject("s1", "政治");
  const c1 = emptyChapter("c1", "第一章 毛概导论");
  c1.map = {
    nodes: [
      { id: "n1", text: "为什么要中国化时代化", x: 0, y: 0, raw: 1, side: "答案要点", bold: 1 },
      { id: "n2", text: "是理论发展的内在要求", x: 300, y: 0 },
    ],
    links: [{ from: "n1", to: "n2" }],
  };
  const c2 = emptyChapter("c2", "第二章 新民主主义革命");
  c2.map = {
    nodes: [{ id: "n3", text: "总路线", x: 0, y: 0 }],
    links: [],
  };
  c2.subMaps["f1"] = {
    id: "f1",
    name: "三大法宝",
    owner: null,
    nodes: [{ id: "n4", text: "统一战线", x: 0, y: 0 }],
    links: [],
  };
  c2.subMapOrder = ["f1"];
  s.chapters = { c1, c2 };
  s.order = ["c1", "c2"];
  return s;
}

describe("关联总图：引用节点", () => {
  it("ensureOverview 惰性建，重复调用是同一份", () => {
    const s = politics();
    expect(s.overview).toBe(undefined);
    const map = ensureOverview(s);
    expect(map.nodes).toEqual([]);
    expect(ensureOverview(s) === map).toBe(true);
  });

  it("加入引用：新建一张卡并挂到轴节点下面", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push({ id: "ax", text: "1949 新中国成立", x: 60, y: 60, axis: 1 });

    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n1" }, "ax", { x: 60, y: 200 });
    expect(hit?.created).toBe(true);
    expect(hit?.node.text).toBe("为什么要中国化时代化");
    expect(hit?.node.ref).toEqual({ chapterId: "c1", nodeId: "n1" });
    // 源卡的答案 / 加粗一并带过来，总图上抽背时正是要看的东西
    expect(hit?.node.side).toBe("答案要点");
    expect(hit?.node.bold).toBe(1);
    expect(map.links).toEqual([{ from: "ax", to: hit!.node.id }]);
  });

  it("同一张源卡不重复入图，再加入只刷新快照", () => {
    const s = politics();
    const first = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, null, { x: 0, y: 0 })!;
    s.chapters["c1"]!.map.nodes[1]!.text = "改了字的要点";
    const again = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, null, { x: 999, y: 999 })!;
    expect(again.created).toBe(false);
    expect(again.node.id).toBe(first.node.id);
    expect(again.node.x).toBe(0);
    expect(again.node.text).toBe("改了字的要点");
    expect(s.overview!.nodes).toHaveLength(1);
  });

  it("源卡不在就加不进来", () => {
    const s = politics();
    expect(addRefNode(s, { chapterId: "c1", nodeId: "ghost" }, null, { x: 0, y: 0 })).toBe(null);
    expect(addRefNode(s, { chapterId: "nope", nodeId: "n1" }, null, { x: 0, y: 0 })).toBe(null);
    expect(s.overview).toBe(undefined);
  });

  it("子图里的卡也能引用，来源地址带子图名", () => {
    const s = politics();
    const ref = { chapterId: "c2", nodeId: "n4", subMapId: "f1" };
    const hit = addRefNode(s, ref, null, { x: 0, y: 0 })!;
    expect(refSource(s, ref)?.text).toBe("统一战线");
    expect(refSite(s, ref)).toMatchObject({ chapterName: "第二章 新民主主义革命", fileName: "三大法宝" });
    expect(findRefNode(s.overview!, ref)?.id).toBe(hit.node.id);
  });

  it("显示用的图：文字跟着源节点走，坐标与连线不动", () => {
    const s = politics();
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n1" }, null, { x: 40, y: 300 })!;
    s.chapters["c1"]!.map.nodes[0]!.text = "源章改了字";

    const before = resolveOverview(s, s.overview!);
    expect(before.map.nodes[0]!.text).toBe("源章改了字");
    expect(before.map.nodes[0]!.x).toBe(40);
    expect(before.labels.get(hit.node.id)).toEqual({ chapterName: "第一章 毛概导论", tone: 0 });
    // 存档里留的还是加入时的快照，显示层现读源节点
    expect(s.overview!.nodes[0]!.text).toBe("为什么要中国化时代化");

    // 引用内容没变时指纹一致，调用方据此保住同一份对象（选中一张卡不该整层重绘）
    const again = resolveOverview(s, s.overview!);
    expect(again.sig).toBe(before.sig);
    s.chapters["c1"]!.map.nodes[0]!.text = "又改一次";
    expect(resolveOverview(s, s.overview!).sig === before.sig).toBe(false);
  });

  it("非引用节点原样透传，画布的形状比对仍然有效", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push({ id: "ax", text: "时期", x: 0, y: 0, axis: 1 });
    addRefNode(s, { chapterId: "c1", nodeId: "n1" }, "ax", { x: 0, y: 100 });
    const resolved = resolveOverview(s, map);
    expect(resolved.map.nodes[0] === map.nodes[0]).toBe(true);
  });

  it("指纹不许被卡面文字里的控制字符伪造：两份不同的内容算出两个指纹", () => {
    const s = politics();
    addRefNode(s, { chapterId: "c1", nodeId: "n1" }, null, { x: 40, y: 300 });
    const src = s.chapters["c1"]!.map.nodes[0]!;
    // 这两份内容在「控制字符拼字段」的老算法下会算出同一个指纹，
    // 画布就会以为「没变」而不重画 —— 用户的字被吞了都看不出来
    src.text = "A\u0000B";
    src.side = "";
    const a = resolveOverview(s, s.overview!).sig;
    src.text = "A";
    src.side = "B\u0000";
    const b = resolveOverview(s, s.overview!).sig;
    expect(a).not.toBe(b);
  });
});

describe("关联总图：悬空引用与清库", () => {
  it("源章改完字再删源卡：总图留的是最后一稿，不是加入那天的旧字", () => {
    const s = politics();
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n1" }, null, { x: 0, y: 0 })!;
    const source = s.chapters["c1"]!.map.nodes[0]!;
    source.text = "改过的题干";
    source.side = "改过的答案";
    delete source.bold;
    source.cards = ["b9"];

    expect(syncOverviewSnapshots(s)).toBe(1);
    expect(hit.node.text).toBe("改过的题干");
    expect(hit.node.side).toBe("改过的答案");
    expect(hit.node.bold).toBe(undefined);
    expect(hit.node.cards).toEqual(["b9"]);
    // 内容一样时不再动它（每次写库都跑一趟，不该白改）
    expect(syncOverviewSnapshots(s)).toBe(0);

    s.chapters["c1"]!.map.nodes = s.chapters["c1"]!.map.nodes.filter((n) => n.id !== "n1");
    expect(sweepOverviewRefs(s)).toBe(1);
    expect(hit.node.text).toBe("改过的题干");
    expect(hit.node.side).toBe("改过的答案");
    // b9 在全库没有对应的卡：和 sweepChapter 同一口径，死卡引用一并摘掉
    expect(hit.node.cards).toBe(undefined);
  });

  it("刷快照只动内容：坐标 / 连线 / 轴标记都不碰", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push({ id: "ax", text: "时期", x: 0, y: 0, axis: 1 });
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, "ax", { x: 40, y: 300 })!;
    s.chapters["c1"]!.map.nodes[1]!.text = "改了字";
    syncOverviewSnapshots(s);
    expect(hit.node.x).toBe(40);
    expect(hit.node.y).toBe(300);
    expect(map.links).toEqual([{ from: "ax", to: hit.node.id }]);
    expect(map.nodes[0]!.axis).toBe(1);
  });

  it("没建总图 / 源卡已死时刷快照不报错", () => {
    const s = politics();
    expect(syncOverviewSnapshots(s)).toBe(0);
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, null, { x: 0, y: 0 })!;
    delete s.chapters["c1"];
    expect(syncOverviewSnapshots(s)).toBe(0);
    expect(hit.node.text).toBe("是理论发展的内在要求");
  });

  it("源节点删掉：摘引用、文字快照留成普通卡", () => {
    const s = politics();
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, null, { x: 0, y: 0 })!;
    s.chapters["c1"]!.map.nodes = s.chapters["c1"]!.map.nodes.filter((n) => n.id !== "n2");

    expect(sweepOverviewRefs(s)).toBe(1);
    expect(hit.node.ref).toBe(undefined);
    expect(hit.node.text).toBe("是理论发展的内在要求");
    expect(s.overview!.nodes).toHaveLength(1);
    expect(sweepOverviewRefs(s)).toBe(0);
  });

  it("源章 / 源子图删掉同样摘干净", () => {
    const s = politics();
    addRefNode(s, { chapterId: "c2", nodeId: "n4", subMapId: "f1" }, null, { x: 0, y: 0 });
    delete s.chapters["c2"]!.subMaps["f1"];
    expect(sweepOverviewRefs(s)).toBe(1);

    addRefNode(s, { chapterId: "c1", nodeId: "n1" }, null, { x: 0, y: 0 });
    delete s.chapters["c1"];
    expect(sweepOverviewRefs(s)).toBe(1);
    expect(s.overview!.nodes.every((n) => !n.ref)).toBe(true);
  });

  it("总图节点挂的卡：删卡时一并摘引用", () => {
    const s = politics();
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n1" }, null, { x: 0, y: 0 })!;
    hit.node.cards = ["b1", "b2"];
    expect(dropCardRefs(s, "b1")).toBe(1);
    expect(hit.node.cards).toEqual(["b2"]);
  });
});

describe("关联总图：按章节铺时间线", () => {
  it("一章一个轴节点，中心卡挂在下面", () => {
    const s = politics();
    expect(seedChapterAxis(s)).toBe(2);
    const map = s.overview!;
    const axis = axisNodes(map);
    expect(axis.map((n) => n.text)).toEqual(["第一章 毛概导论", "第二章 新民主主义革命"]);
    expect(axis[0]!.x < axis[1]!.x).toBe(true);
    expect(axis.every((n) => n.y === axis[0]!.y)).toBe(true);

    const refs = map.nodes.filter((n) => n.ref);
    expect(refs.map((n) => n.ref!.nodeId)).toEqual(["n1", "n3"]);
    // 中心卡的答案 / 加粗 / 挂的卡也进快照，和挑知识点入图一个口径
    expect(refs[0]!.side).toBe("答案要点");
    expect(refs[0]!.bold).toBe(1);
    expect(map.links).toEqual([
      { from: axis[0]!.id, to: refs[0]!.id },
      { from: axis[1]!.id, to: refs[1]!.id },
    ]);
  });

  it("已经有轴就不重复铺", () => {
    const s = politics();
    seedChapterAxis(s);
    const count = s.overview!.nodes.length;
    expect(seedChapterAxis(s)).toBe(0);
    expect(s.overview!.nodes).toHaveLength(count);
  });

  it("空学科铺不出东西，也不报错", () => {
    const s = emptySubject("s0", "空科");
    expect(seedChapterAxis(s)).toBe(0);
    expect(s.overview!.nodes).toEqual([]);
  });
});

describe("关联总图：存档往返", () => {
  it("overview / ref / axis 都穿得过 normalize", () => {
    const s = politics();
    seedChapterAxis(s);
    addRefNode(s, { chapterId: "c2", nodeId: "n4", subMapId: "f1" }, null, { x: 10, y: 20 });
    const db = { schemaVersion: 2 as const, subjects: { s1: s }, subjectOrder: ["s1"] };

    const back = normalizeDB(JSON.parse(JSON.stringify(db)));
    const map = back.subjects["s1"]!.overview!;
    expect(map.nodes.filter((n) => n.axis === 1)).toHaveLength(2);
    const sub = map.nodes.find((n) => n.ref?.subMapId === "f1")!;
    expect(sub.ref).toEqual({ chapterId: "c2", nodeId: "n4", subMapId: "f1" });
    expect(countContent(back).nodes).toBe(4 + map.nodes.length);
  });

  it("载入时清掉指向已删源节点的引用，文字留着", () => {
    const s = politics();
    const hit = addRefNode(s, { chapterId: "c1", nodeId: "n2" }, null, { x: 0, y: 0 })!;
    const db = { schemaVersion: 2 as const, subjects: { s1: s }, subjectOrder: ["s1"] };
    const raw = JSON.parse(JSON.stringify(db));
    raw.subjects.s1.chapters.c1.map.nodes = [{ id: "n1", text: "中心", x: 0, y: 0 }];

    const back = normalizeDB(raw);
    const node = back.subjects["s1"]!.overview!.nodes.find((n) => n.id === hit.node.id)!;
    expect(node.ref).toBe(undefined);
    expect(node.text).toBe("是理论发展的内在要求");
  });

  it("脏 ref（缺 id / 类型不对）当没写，这张卡退回普通卡", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push(
      { id: "bad1", text: "缺 nodeId", x: 0, y: 0, ref: { chapterId: "c1" } as never },
      { id: "bad2", text: "数字 id", x: 0, y: 0, ref: { chapterId: "c1", nodeId: 7 } as never },
      { id: "ok", text: "正常", x: 0, y: 0, ref: { chapterId: "c1", nodeId: "n1" } },
    );
    const db = { schemaVersion: 2 as const, subjects: { s1: s }, subjectOrder: ["s1"] };
    const back = normalizeDB(JSON.parse(JSON.stringify(db))).subjects["s1"]!.overview!;
    expect(back.nodes.find((n) => n.id === "bad1")!.ref).toBe(undefined);
    expect(back.nodes.find((n) => n.id === "bad2")!.ref).toBe(undefined);
    expect(back.nodes.find((n) => n.id === "ok")!.ref).toEqual({ chapterId: "c1", nodeId: "n1" });
  });

  it("总图的折叠键不被当死键清掉", () => {
    const s = politics();
    seedChapterAxis(s);
    const axisId = axisNodes(s.overview!)[0]!.id;
    const db = { schemaVersion: 2 as const, subjects: { s1: s }, subjectOrder: ["s1"] };
    const collapsed: Record<string, boolean> = { [axisId]: true, ghost: true };
    pruneViewCollapsed(db, collapsed);
    expect(collapsed[axisId]).toBe(true);
    expect(collapsed["ghost"]).toBe(undefined);
  });

  it("视图态记住「正在看总图」与时间线档", () => {
    const v = normalizeViewState({
      current: { subjectId: "s1", chapterId: "c1", subMapId: null, overview: 1 },
      layoutMode: "timeline",
    });
    expect(v.current.overview).toBe(1);
    expect(v.layoutMode).toBe("timeline");

    const dirty = normalizeViewState({ current: { overview: "yes" }, layoutMode: "spiral" });
    expect(dirty.current.overview).toBe(undefined);
    expect(dirty.layoutMode).toBe("right");
  });
});

describe("时间线排版", () => {
  /** 两段轴，第一段下面挂两张卡（其中一张还有孙卡） */
  function timeline(): ReturnType<typeof ensureOverview> {
    return {
      nodes: [
        { id: "e1", text: "1921 建党", x: 60, y: 80, axis: 1 },
        { id: "e2", text: "1949 建国", x: 900, y: 80, axis: 1 },
        { id: "a", text: "开天辟地", x: 60, y: 200 },
        { id: "b", text: "初心使命", x: 60, y: 300 },
        { id: "a1", text: "为中国人民谋幸福", x: 120, y: 400 },
        { id: "c", text: "中国人民站起来了", x: 900, y: 200 },
      ],
      links: [
        { from: "e1", to: "a" },
        { from: "e1", to: "b" },
        { from: "a", to: "a1" },
        { from: "e2", to: "c" },
      ],
    };
  }

  it("轴节点横排同一条线，子树垂在自己下面", () => {
    const pos = tidyLayout(timeline(), { mode: "timeline" });
    expect(pos.size).toBe(6);
    const e1 = pos.get("e1")!;
    const e2 = pos.get("e2")!;
    expect(e1.y).toBe(e2.y);
    expect(e1.y).toBe(80); // 轴钉在第一段现在的 y
    expect(e2.x > e1.x).toBe(true);

    const a = pos.get("a")!;
    expect(a.x).toBe(e1.x + 56); // 缩进一列
    expect(a.y > e1.y).toBe(true);
    expect(pos.get("a1")!.x).toBe(a.x + 56);
    expect(pos.get("c")!.x).toBe(e2.x + 56);
  });

  it("段间按整段子树的宽度让位，右段压不到左段", () => {
    const map = timeline();
    const pos = tidyLayout(map, { mode: "timeline" });
    const rightEdge = Math.max(
      ...["e1", "a", "b", "a1"].map((id) => {
        const node = map.nodes.find((n) => n.id === id)!;
        return pos.get(id)!.x + estimateNodeWidth(node);
      }),
    );
    expect(pos.get("e2")!.x >= rightEdge).toBe(true);
  });

  it("轴的先后按画面左右：拖换了 x，顺序跟着换", () => {
    const map = timeline();
    map.nodes[0]!.x = 1200;
    map.nodes[1]!.x = 100;
    const pos = tidyLayout(map, { mode: "timeline" });
    expect(pos.get("e2")!.x < pos.get("e1")!.x).toBe(true);
    expect(axisNodes(map).map((n) => n.id)).toEqual(["e2", "e1"]);
  });

  it("收起一段：那一段只占自己一行，隔壁段跟着左移", () => {
    const map = timeline();
    const open = tidyLayout(map, { mode: "timeline" });
    const folded = tidyLayout(map, { mode: "timeline", collapsed: { e1: true } });
    expect(folded.get("e2")!.x < open.get("e2")!.x).toBe(true);
    // 收起的那一支仍跟在父卡下面停着，展开时不必从远处飞回来
    expect(folded.get("a")!.y > folded.get("e1")!.y).toBe(true);
  });

  it("没有轴节点时拿主根当独段", () => {
    const map: MapDoc = {
      nodes: [
        { id: "r", text: "中心", x: 40, y: 50, raw: 1 },
        { id: "k", text: "要点", x: 400, y: 50 },
      ],
      links: [{ from: "r", to: "k" }],
    };
    const pos = tidyLayout(map, { mode: "timeline" });
    expect(pos.get("r")).toEqual({ x: 40, y: 50 });
    expect(pos.get("k")!.y > 50).toBe(true);
  });

  it("没挂在轴上的散卡排到轴下面，一张不丢", () => {
    const map = timeline();
    map.nodes.push({ id: "loose", text: "散卡", x: -500, y: -500 });
    const pos = tidyLayout(map, { mode: "timeline" });
    expect(pos.size).toBe(7);
    const bottom = Math.max(...[...pos].filter(([id]) => id !== "loose").map(([, p]) => p.y));
    expect(pos.get("loose")!.y > bottom).toBe(true);
  });

  it("轴卡同时被别的卡连着时仍当顶层", () => {
    const map = timeline();
    map.links.push({ from: "e1", to: "e2" });
    const pos = tidyLayout(map, { mode: "timeline" });
    expect(pos.get("e1")!.y).toBe(pos.get("e2")!.y);
    expect(pos.get("e2")!.x > pos.get("e1")!.x).toBe(true);
  });

  it("成环也不死循环，每张卡都有位置", () => {
    const map: MapDoc = {
      nodes: [
        { id: "p", text: "甲", x: 0, y: 0, axis: 1 },
        { id: "q", text: "乙", x: 100, y: 100 },
      ],
      links: [
        { from: "p", to: "q" },
        { from: "q", to: "p" },
      ],
    };
    const pos = tidyLayout(map, { mode: "timeline" });
    expect(pos.size).toBe(2);
  });

  it("新子卡落在父卡下方缩进一列", () => {
    const map = timeline();
    const pos = suggestChildPosition(map, "e1", { mode: "timeline" });
    expect(pos.x).toBe(map.nodes[0]!.x + 56);
    expect(pos.y > map.nodes[0]!.y).toBe(true);
  });
});
describe("关联总图：反向签（章里看得到自己在总图哪一段）", () => {
  it("按轴祖先报出段名，键是源卡 id", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push(
      { id: "ax1", text: "1921—1949", x: 60, y: 60, axis: 1 },
      { id: "ax2", text: "1949—1978", x: 500, y: 60, axis: 1 },
    );
    map.links.push({ from: "ax1", to: "r1" }, { from: "ax2", to: "r2" });
    map.nodes.push(
      { id: "r1", text: "总路线", x: 60, y: 200, ref: { chapterId: "c2", nodeId: "n3" } },
      { id: "r2", text: "统一战线", x: 500, y: 200, ref: { chapterId: "c2", nodeId: "n4", subMapId: "f1" } },
    );

    const back = refBackLabels(s, "c2");
    expect(back.get("n3")).toEqual({ overviewNodeId: "r1", where: "1921—1949" });
    expect(back.get("n4")).toEqual({ overviewNodeId: "r2", where: "1949—1978" });
  });

  it("拐了一层才挂到轴上，段名照样顺着连线找到", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push(
      { id: "ax1", text: "新时代", x: 60, y: 60, axis: 1 },
      { id: "mid", text: "中特体系", x: 60, y: 160 },
    );
    map.links.push({ from: "ax1", to: "mid" }, { from: "mid", to: "r1" });
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 260, ref: { chapterId: "c2", nodeId: "n3" } });

    expect(refBackLabels(s, "c2").get("n3")?.where).toBe("新时代");
  });

  it("总图上没有轴：where 留空，签上只写「在总图」", () => {
    const s = politics();
    const map = ensureOverview(s);
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 60, ref: { chapterId: "c2", nodeId: "n3" } });

    expect(refBackLabels(s, "c2").get("n3")).toEqual({ overviewNodeId: "r1", where: "" });
  });

  it("别的章的引用不出现在这一章里；没建总图就给空表", () => {
    const s = politics();
    expect(refBackLabels(s, "c1").size).toBe(0);
    const map = ensureOverview(s);
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 60, ref: { chapterId: "c2", nodeId: "n3" } });
    expect(refBackLabels(s, "c1").size).toBe(0);
    expect(refBackLabels(s, "c2").size).toBe(1);
  });
});

describe("关联总图：跨学科引用（毛概总图上挂习概的卡）", () => {
  /** 两科：s1 政治（毛概），s2 习概；s1 的总图引用 s2 的卡 */
  function twoSubjects(): { db: DB; s1: Subject; s2: Subject } {
    const s1 = politics();
    const s2 = emptySubject("s2", "习概");
    const c9 = emptyChapter("c9", "第一章 新时代");
    c9.map = { nodes: [{ id: "x1", text: "十个明确", x: 0, y: 0, side: "答案" }], links: [] };
    s2.chapters = { c9 };
    s2.order = ["c9"];
    const db = emptyDB();
    db.subjects = { s1, s2 };
    db.subjectOrder = ["s1", "s2"];
    return { db, s1, s2 };
  }

  it("引用别学科的卡：ref 记 subjectId，本学科的 ref 不多写字段", () => {
    const { db, s1 } = twoSubjects();
    const foreign = { subjectId: "s2", chapterId: "c9", nodeId: "x1" };
    const hit = addRefNode(s1, foreign, null, { x: 0, y: 0 }, db)!;
    expect(hit.created).toBe(true);
    expect(hit.node.ref).toEqual({ chapterId: "c9", nodeId: "x1", subjectId: "s2" });
    // 文字与答案现读别学科的源卡
    expect(refSource(s1, foreign, db)?.text).toBe("十个明确");
    expect(hit.node.side).toBe("答案");

    const local = addRefNode(s1, { chapterId: "c1", nodeId: "n1" }, null, { x: 0, y: 100 }, db)!;
    expect(local.node.ref).toEqual({ chapterId: "c1", nodeId: "n1" });
  });

  it("refSite 带出源学科名；没传全库时跨学科引用查不到、也不拿本学科的章表去套", () => {
    const { db, s1 } = twoSubjects();
    const foreign = { subjectId: "s2", chapterId: "c9", nodeId: "x1" };
    expect(refSite(s1, foreign, db)).toMatchObject({
      subjectId: "s2",
      subjectName: "习概",
      chapterName: "第一章 新时代",
    });
    expect(refSite(s1, foreign)).toBe(null);
    expect(refSource(s1, foreign)).toBe(null);
  });

  it("引用里的 subjectId / chapterId / subMapId 写成原型链键也不抛错、不当命中", () => {
    const { db, s1 } = twoSubjects();
    const safe = (ref: { subjectId?: string; chapterId: string; subMapId?: string; nodeId: string }): unknown => {
      try {
        return refSource(s1, ref, db);
      } catch {
        return "THREW";
      }
    };
    expect(safe({ subjectId: "toString", chapterId: "constructor", nodeId: "n1" })).toBe(null);
    expect(
      safe({ chapterId: "toString", subMapId: "constructor", nodeId: "ghost" }),
    ).toBe(null);
    // 位置不命中就退回全局 id 兜底（不抛错，也不拿原型链上的 constructor 当章节 / 子图）
    expect((safe({ chapterId: "toString", nodeId: "n1" }) as { id: string }).id).toBe("n1");
    expect((safe({ chapterId: "c1", subMapId: "constructor", nodeId: "n1" }) as { id: string }).id).toBe("n1");
  });

  it("同一张源卡不重复入图：比 ref 时连学科一起比", () => {
    const { db, s1 } = twoSubjects();
    const ref = { subjectId: "s2", chapterId: "c9", nodeId: "x1" };
    const a = addRefNode(s1, ref, null, { x: 0, y: 0 }, db)!;
    const again = addRefNode(s1, ref, null, { x: 9, y: 9 }, db)!;
    expect(again.created).toBe(false);
    expect(again.node.id).toBe(a.node.id);
    expect(s1.overview!.nodes).toHaveLength(1);
    // 不写 subjectId = 本学科，哪怕章 id / 节点 id 撞上也不是同一张
    expect(findRefNode(s1.overview!, { chapterId: "c9", nodeId: "x1" })).toBe(null);
  });

  it("显示用的图：来源签带学科名，配色按源学科的章序", () => {
    const { db, s1, s2 } = twoSubjects();
    // 源学科的两个章：引用第二章的卡，配色该是源学科的 1 号色，不是本学科的
    const c10 = emptyChapter("c10", "第二章 新征程");
    c10.map = { nodes: [{ id: "x2", text: "中国式现代化", x: 0, y: 0 }], links: [] };
    s2.chapters["c10"] = c10;
    s2.order.push("c10");
    const hit = addRefNode(s1, { subjectId: "s2", chapterId: "c10", nodeId: "x2" }, null, { x: 0, y: 0 }, db)!;

    const r = resolveOverview(s1, s1.overview!, db);
    expect(r.labels.get(hit.node.id)).toEqual({
      chapterName: "第二章 新征程",
      tone: 1,
      subjectName: "习概",
    });
    expect(r.map.nodes[0]!.text).toBe("中国式现代化");

    s1.overview!.nodes.push({ id: "loc", text: "本地卡", x: 0, y: 80, ref: { chapterId: "c1", nodeId: "n1" } });
    expect(resolveOverview(s1, s1.overview!, db).labels.get("loc")).toEqual({
      chapterName: "第一章 毛概导论",
      tone: 0,
    });
  });

  it("刷快照按全库读源卡；没全库时清引用也不误摘跨学科引用", () => {
    const { db, s1, s2 } = twoSubjects();
    const hit = addRefNode(s1, { subjectId: "s2", chapterId: "c9", nodeId: "x1" }, null, { x: 0, y: 0 }, db)!;
    s2.chapters["c9"]!.map.nodes[0]!.text = "改过的题干";
    expect(syncOverviewSnapshots(s1, db)).toBe(1);
    expect(hit.node.text).toBe("改过的题干");
    expect(syncOverviewSnapshots(s1, db)).toBe(0);

    expect(sweepOverviewRefs(s1)).toBe(0);
    expect(hit.node.ref).toEqual({ chapterId: "c9", nodeId: "x1", subjectId: "s2" });

    // 源学科删掉那张卡：摘引用，文字快照留成普通卡
    s2.chapters["c9"]!.map.nodes = [];
    expect(sweepOverviewRefs(s1, db)).toBe(1);
    expect(hit.node.ref).toBe(undefined);
    expect(hit.node.text).toBe("改过的题干");
  });

  it("整科删掉：引用它的学科的总图摘掉引用", () => {
    const { db, s1 } = twoSubjects();
    const hit = addRefNode(s1, { subjectId: "s2", chapterId: "c9", nodeId: "x1" }, null, { x: 0, y: 0 }, db)!;
    delete db.subjects["s2"];
    db.subjectOrder = db.subjectOrder.filter((id) => id !== "s2");
    expect(sweepOverviewRefs(s1, db)).toBe(1);
    expect(hit.node.ref).toBe(undefined);
    expect(hit.node.text).toBe("十个明确");
  });

  it("源学科那一章的反向签：指回引用方的总图，带学科名；本学科的优先", () => {
    const { db, s1, s2 } = twoSubjects();
    // s1 的总图引用了 s2 的 x1，挂在轴上
    s1.overview = {
      nodes: [
        { id: "ax", text: "新时代", x: 0, y: 0, axis: 1 },
        { id: "r1", text: "十个明确", x: 0, y: 100, ref: { chapterId: "c9", nodeId: "x1", subjectId: "s2" } },
      ],
      links: [{ from: "ax", to: "r1" }],
    };

    expect(refBackLabels(s2, "c9", db).get("x1")).toEqual({
      overviewNodeId: "r1",
      where: "新时代",
      subjectId: "s1",
      subjectName: "政治",
    });
    // 不传全库：只看本学科的总图
    expect(refBackLabels(s2, "c9").size).toBe(0);

    // s2 自己的总图也引了同一张卡：本章看到的是自己这份，签上不写学科
    const own = addRefNode(s2, { chapterId: "c9", nodeId: "x1" }, null, { x: 0, y: 0 }, db)!;
    expect(refBackLabels(s2, "c9", db).get("x1")).toEqual({ overviewNodeId: own.node.id, where: "" });
  });

  it("存档往返：跨学科引用保留 subjectId；指到已不存在的学科时摘引用、文字留着", () => {
    const { db, s1 } = twoSubjects();
    const hit = addRefNode(s1, { subjectId: "s2", chapterId: "c9", nodeId: "x1" }, null, { x: 0, y: 0 }, db)!;

    const back = normalizeDB(JSON.parse(JSON.stringify(db)));
    const node = back.subjects["s1"]!.overview!.nodes.find((n) => n.id === hit.node.id)!;
    expect(node.ref).toEqual({ chapterId: "c9", nodeId: "x1", subjectId: "s2" });
    expect(back.subjectOrder).toEqual(["s1", "s2"]);

    const raw = JSON.parse(JSON.stringify(db));
    delete raw.subjects["s2"];
    raw.subjectOrder = ["s1"];
    const gone = normalizeDB(raw).subjects["s1"]!.overview!.nodes.find((n) => n.id === hit.node.id)!;
    expect(gone.ref).toBe(undefined);
    expect(gone.text).toBe("十个明确");
  });
});

describe("关联总图：反向签的提前掐断（省掉无关学科的全量索引）", () => {
  /** 一科两章（politics()）：c1 里是 n1/n2，c2 里是 n3 */
  function oneSubject(): { db: DB; s: Subject } {
    const s = politics();
    const db = emptyDB();
    db.subjects = { s };
    db.subjectOrder = ["s"];
    return { db, s };
  }

  it("指到别的章的引用：结果为空，而且一个索引都不用建", () => {
    const { db, s } = oneSubject();
    const map = ensureOverview(s);
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 60, ref: { chapterId: "c2", nodeId: "n3" } });

    const cache: RefIndexCache = new Map();
    expect(refBackLabels(s, "c1", db, cache).size).toBe(0);
    // 提前掐断：没给任何学科建全量节点索引
    expect(cache.size).toBe(0);
  });

  it("指到本章的引用：照旧报得出来（掐断不影响结果）", () => {
    const { db, s } = oneSubject();
    const map = ensureOverview(s);
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 60, ref: { chapterId: "c2", nodeId: "n3" } });

    const cache: RefIndexCache = new Map();
    expect(refBackLabels(s, "c2", db, cache).get("n3")).toEqual({ overviewNodeId: "r1", where: "" });
    expect(cache.size).toBe(1);
  });

  it("源卡搬到别的章：按节点 id 兜底照样认得（ref 里记的还是老章）", () => {
    const { db, s } = oneSubject();
    const map = ensureOverview(s);
    map.nodes.push({ id: "r1", text: "总路线", x: 60, y: 60, ref: { chapterId: "c2", nodeId: "n3" } });

    const c3 = emptyChapter("c3", "第三章");
    c3.map = { nodes: [], links: [] };
    s.chapters["c3"] = c3;
    s.order.push("c3");
    const moved = s.chapters["c2"]!.map.nodes.splice(0, 1)[0]!;
    c3.map.nodes.push(moved);

    expect(refBackLabels(s, "c3", db).get("n3")).toEqual({ overviewNodeId: "r1", where: "" });
  });
});
