import {
  isLayeredAnswerText,
  layeredSummaryText,
  parseLayeredAnswer,
  serializeLayeredAnswer,
  suggestLayeredDraft,
  type LayeredAnswer,
} from "./layeredAnswer.ts";

describe("layeredAnswer 规范格式双向转换", () => {
  it("分层结构序列化后严格规范，再解析逐字段等价", () => {
    const data: LayeredAnswer = {
      summary: "时代是出卷人，我们是答卷人，人民是阅卷人。",
      points: [
        {
          label: "根本标准",
          core: "让群众满意是价值取向和根本标准",
          detail: "人民在理论路线方针政策和一切工作中始终处于最高地位。\n这决定了最高评判者只能是人民。",
        },
        { label: "正确政绩观", core: "为后人做铺垫、打基础、利长远", detail: "" },
      ],
      extra: "补充例子放这里，不参与必踩点判分。",
    };
    const text = serializeLayeredAnswer(data);
    expect(isLayeredAnswerText(text)).toBe(true);
    const back = parseLayeredAnswer(text);
    expect(back).toEqual(data);
    expect(serializeLayeredAnswer(back!)).toBe(text);
  });

  it("空标签与多冒号核心句也能无损往返；标签内的冒号与换行被规范化", () => {
    const data: LayeredAnswer = {
      summary: "",
      points: [
        { label: "前提：条件", core: "比例 1:2 的关系，甲：乙", detail: "第一行\n第二行：带冒号" },
        { label: "", core: "没有标签的要点", detail: "" },
      ],
      extra: "补充第一行\n补充第二行：也有冒号",
    };
    const text = serializeLayeredAnswer(data);
    const back = parseLayeredAnswer(text)!;
    expect(serializeLayeredAnswer(back)).toBe(text);
    expect(back.points[0]!.core).toBe("比例 1:2 的关系，甲：乙");
    expect(back.points[0]!.label).toBe("前提、条件");
    expect(back.points[1]).toEqual({ label: "", core: "没有标签的要点", detail: "" });
    expect(back.extra).toBe("补充第一行\n补充第二行：也有冒号");
  });

  it("普通未分层答案解析返回 null，绝不误当成规范分层文本", () => {
    const plain = "一句话总结写得像普通句子但没有冒号\n①没有按规范序列化的混合行\n随手写的一行普通备注";
    expect(parseLayeredAnswer(plain)).toBe(null);
    expect(isLayeredAnswerText(plain)).toBe(false);
    const plain2 = "①根本标准：这一句本身是规范点行\n随手写的普通备注行没有规范前缀";
    expect(parseLayeredAnswer(plain2)).toBe(null);
    // 只有总纲没有得分点，不触发分层背诵
    expect(isLayeredAnswerText("一句话：只有一个总纲")).toBe(false);
  });

  it("超过 20 个点用 21. 22. 编号仍能往返，超过 99 点（100.…）也能解析触发分层", () => {
    const points = Array.from({ length: 125 }, (_, i) => ({ label: `标签${i + 1}`, core: `核心${i + 1}`, detail: "" }));
    const text = serializeLayeredAnswer({ summary: "", points, extra: "" });
    const back = parseLayeredAnswer(text)!;
    expect(back.points).toHaveLength(125);
    expect(isLayeredAnswerText(text)).toBe(true);
    expect(back.points[20]!.label).toBe("标签21");
    expect(back.points[99]!.label).toBe("标签100");
    expect(back.points[124]!.core).toBe("核心125");
    expect(serializeLayeredAnswer(back)).toBe(text);
    expect(isLayeredAnswerText(text)).toBe(true);
  });
});

describe("suggestLayeredDraft 旧文本分层草稿（预览确认用，不修改原文）", () => {
  it("识别「一句话：／①标签：…／补充」习惯；已规范的直接认，带（1）括号的整理成草稿且实质字词不丢", () => {
    const raw =
      "一句话：时代是出卷人，我们是答卷人，人民是阅卷人。\n" +
      "①根本标准：让群众满意是价值取向。人民处于最高地位。\n" +
      "②正确政绩观：必须牢固树立和践行正确的政绩观。\n" +
      "补充：三次分配分工，初次分配——市场。";
    const original = raw;
    expect(suggestLayeredDraft(raw).fromPlain).toBe(false); // 本身已是规范格式
    const withParenNumbers = raw.replace("①", "（1）").replace("②", "（2）");
    const { draft, fromPlain } = suggestLayeredDraft(withParenNumbers);
    expect(fromPlain).toBe(true);
    expect(raw).toBe(original); // 不改入参
    expect(draft.summary).toContain("时代是出卷人");
    expect(draft.points).toHaveLength(2);
    expect(draft.points[0]!.label).toBe("根本标准");
    expect(draft.points[0]!.core).toContain("让群众满意");
    expect(draft.extra).toContain("三次分配分工");
    const serialized = serializeLayeredAnswer(draft);
    expect(isLayeredAnswerText(serialized)).toBe(true);
    expect(parseLayeredAnswer(serialized)).toEqual(draft);
  });

  it("一行连写 ①…②… 与无编号短句整理后都成为独立得分点，不漏句子", () => {
    const raw = "（群众路线）是生命线。①调查研究是有效途径。②坚持知行合一";
    const { draft } = suggestLayeredDraft(raw);
    expect(draft.points.length).toBe(3);
    const serialized = serializeLayeredAnswer(draft);
    expect(serialized).toContain("群众路线");
    expect(serialized).toContain("调查研究");
    expect(serialized).toContain("知行合一");
  });

  it("普通括号保留在核心句里；单行陈述也能生成一个可背的得分点", () => {
    const { draft } = suggestLayeredDraft("效率优先，兼顾公平");
    expect(draft.points).toHaveLength(1);
    expect(draft.points[0]!.core).toBe("效率优先，兼顾公平");
    const s = layeredSummaryText(draft, 2);
    expect(s).toContain("1 个得分点");
    expect(s).toContain("2 个自测点");
  });
});
