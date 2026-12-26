/** normalizeCards 这一层：单问题卡的规范化 */
import { normalizeCards } from "./normalize.ts";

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

  it("star 归一为 1 / 2 或删除", () => {
    const cards = normalizeCards([
      { id: "c1", question: "q1", answer: "a1", star: 1 },
      { id: "c2", question: "q2", answer: "a2", star: 0 },
      { id: "c3", question: "q3", answer: "a3", star: "yes" },
      { id: "c4", question: "q4", answer: "a4", star: 2 },
      { id: "c5", question: "q5", answer: "a5", star: 9 },
    ]);
    expect(cards[0]!.star).toBe(1);
    expect(cards[1]!.star).toBeUndefined();
    expect(cards[2]!.star).toBe(1);
    expect(cards[3]!.star).toBe(2);
    expect(cards[4]!.star).toBe(2);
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

  it("★ 骨架卡旧写法读入即规整：要点后的非编号补充行并成句尾 〖…〗 隐藏段", () => {
    const cards = normalizeCards([
      {
        id: "c1",
        question: "为什么要中国化？",
        answer: "总起一句话。\n①第一点。\n第一点的补充甲\n第一点的补充乙\n②第二点。\n第二点的补充",
      },
    ]);
    expect(cards[0]!.answer).toBe(
      "总起一句话。\n①第一点。 〖第一点的补充甲 第一点的补充乙〗\n②第二点。 〖第二点的补充〗",
    );
    // 再归一一次不变（幂等），编辑框里的「……」视图才稳定
    const again = normalizeCards([{ id: "c1", question: cards[0]!.question, answer: cards[0]!.answer }]);
    expect(again[0]!.answer).toBe(cards[0]!.answer);
  });

  it("非骨架卡（<2 条编号要点）的答案不被改动", () => {
    const plain = "只有一段话。\n没有编号。";
    const one = "①只有一条要点。\n后面一行";
    const cards = normalizeCards([
      { id: "c1", question: "q", answer: plain },
      { id: "c2", question: "q", answer: one },
      { id: "c3", question: "挖空", answer: "（甲）和（乙）", type: "cloze" },
    ]);
    expect(cards[0]!.answer).toBe(plain);
    expect(cards[1]!.answer).toBe(one);
    expect(cards[2]!.answer).toBe("（甲）和（乙）");
  });
});
