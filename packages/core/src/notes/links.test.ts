import {
  cardIdsOf,
  cardUsage,
  cardsOfNode,
  collectBranchCardIds,
  dropCardRefs,
  linkCard,
  setNodeCards,
  unlinkCard,
  walkCardLinkSites,
} from "./links.ts";
import { createCard, createNote } from "./notes.ts";
import { emptyChapter, emptySubject, type Node, type Subject } from "../model/db.ts";

function node(id: string, text: string, cards?: string[]): Node {
  const n: Node = { id, text, x: 0, y: 0 };
  if (cards) n.cards = cards;
  return n;
}

function fixture(): { subject: Subject; cardA: string; cardB: string } {
  const subject = emptySubject("s1", "政治");
  const note = createNote("随身记");
  const a = createCard("问题 A", "答案 A");
  const b = createCard("问题 B", "答案 B");
  note.cards = [a, b];
  subject.notes[note.id] = note;

  const chapter = emptyChapter("c1", "第一章");
  chapter.map.nodes = [node("n1", "根卡", [a.id]), node("n2", "第二张")];
  chapter.subMaps["f1"] = {
    id: "f1",
    name: "子图一",
    owner: null,
    nodes: [node("n3", "子图卡", [a.id, b.id])],
    links: [],
  };
  subject.chapters["c1"] = chapter;
  subject.order = ["c1"];
  return { subject, cardA: a.id, cardB: b.id };
}

describe("节点关联卡片 linkCard / unlinkCard", () => {
  it("挂一张卡，重复挂不会重复", () => {
    const n = node("n1", "卡");
    expect(linkCard(n, "c1")).toBe(true);
    expect(linkCard(n, "c1")).toBe(false);
    expect(n.cards).toEqual(["c1"]);
  });

  it("空 id 不挂", () => {
    const n = node("n1", "卡");
    expect(linkCard(n, "")).toBe(false);
    expect(n.cards).toBeUndefined();
  });

  it("解除最后一张后整个字段删掉，保持数据干净", () => {
    const n = node("n1", "卡", ["c1"]);
    expect(unlinkCard(n, "c1")).toBe(true);
    expect(n.cards).toBeUndefined();
    expect(unlinkCard(n, "c1")).toBe(false);
  });

  it("setNodeCards 去重并识别没变化", () => {
    const n = node("n1", "卡");
    expect(setNodeCards(n, ["c1", "c1", "c2"])).toBe(true);
    expect(n.cards).toEqual(["c1", "c2"]);
    expect(setNodeCards(n, ["c1", "c2"])).toBe(false);
    expect(setNodeCards(n, [])).toBe(true);
    expect(n.cards).toBeUndefined();
  });

  it("cardIdsOf 返回副本，改不到原数组", () => {
    const n = node("n1", "卡", ["c1"]);
    cardIdsOf(n).push("c2");
    expect(n.cards).toEqual(["c1"]);
  });
});

describe("多节点共用与删除清理", () => {
  it("同一张卡可挂多个节点（含子图）", () => {
    const { subject, cardA } = fixture();
    expect(cardUsage(subject, cardA)).toHaveLength(2);
  });

  it("cardUsage 给出章 / 子图 / 节点文字", () => {
    const { subject, cardA } = fixture();
    const sites = cardUsage(subject, cardA);
    expect(sites.map((s) => s.nodeId)).toEqual(["n1", "n3"]);
    expect(sites[0]).toMatchObject({ chapterName: "第一章", fileId: null, fileName: "章主图" });
    expect(sites[1]).toMatchObject({ chapterName: "第一章", fileId: "f1", fileName: "子图一" });
  });

  it("dropCardRefs 扫全科摘引用并返回处数", () => {
    const { subject, cardA, cardB } = fixture();
    expect(dropCardRefs(subject, cardA)).toBe(2);
    expect(cardUsage(subject, cardA)).toHaveLength(0);
    expect(subject.chapters["c1"]!.subMaps["f1"]!.nodes[0]!.cards).toEqual([cardB]);
  });

  it("walkCardLinkSites 覆盖主图与子图", () => {
    const { subject } = fixture();
    const ids: string[] = [];
    walkCardLinkSites(subject, (n) => ids.push(n.id));
    expect(ids).toEqual(["n1", "n2", "n3"]);
  });
});

describe("cardsOfNode", () => {
  it("按挂载顺序返回卡，悬空 id 跳过", () => {
    const { subject, cardA, cardB } = fixture();
    const n = subject.chapters["c1"]!.map.nodes[1]!;
    n.cards = [cardB, "ghost", cardA];
    expect(cardsOfNode(subject, n).map((c) => c.question)).toEqual(["问题 B", "问题 A"]);
  });

  it("没挂卡返回空数组", () => {
    const { subject } = fixture();
    expect(cardsOfNode(subject, subject.chapters["c1"]!.map.nodes[1]!)).toEqual([]);
  });

  it("写库换了卡库之后不拿旧索引：拿到的是新卡", () => {
    const { subject, cardA } = fixture();
    const n = subject.chapters["c1"]!.map.nodes[0]!;
    expect(cardsOfNode(subject, n).map((c) => c.id)).toEqual([cardA]);

    // 模拟写库（整库克隆）：notes 表换了引用，卡也换了
    const next = createNote("随身记");
    const b = createCard("新卡", "答案");
    next.cards = [b];
    subject.notes = { [next.id]: next };
    n.cards = [b.id];

    expect(cardsOfNode(subject, n).map((c) => c.question)).toEqual(["新卡"]);
  });
});

describe("collectBranchCardIds 分支挂卡收集", () => {
  it("选分支只收该节点及父子后代、跳过无关节点与悬空卡并去重；无有效 rootId 收全图", () => {
    const map = {
      nodes: [
        node("root", "根", ["c1"]),
        node("a", "甲", ["c2", "c3", "dead"]),
        node("b", "乙", ["c3", "c4"]),
        node("other", "旁支", ["c5"]),
      ],
      links: [
        { from: "root", to: "a" },
        { from: "a", to: "b" },
      ],
    } as never;
    const alive = new Set(["c1", "c2", "c3", "c4", "c5"]);
    // 选 a：收 a 和它的后代 b，不收 root 与 other；c3 去重；dead 已不在卡库跳过
    expect(collectBranchCardIds(map, "a", alive)).toEqual(["c2", "c3", "c4"]);
    // 只收单节点不带后代
    expect(collectBranchCardIds(map, "a", alive, false)).toEqual(["c2", "c3"]);
    // 整图（rootId 为 null 或指向不存在的节点）：按 map.nodes 顺序收齐
    expect(collectBranchCardIds(map, null, alive)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    expect(collectBranchCardIds(map, "ghost", alive)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
  });

  it("父子连成环时也能正常结束不死循环", () => {
    const map = {
      nodes: [node("x", "X", ["c1"]), node("y", "Y", ["c2"])],
      links: [
        { from: "x", to: "y" },
        { from: "y", to: "x" },
      ],
    } as never;
    expect(collectBranchCardIds(map, "x", new Set(["c1", "c2"]))).toEqual(["c1", "c2"]);
  });
});
