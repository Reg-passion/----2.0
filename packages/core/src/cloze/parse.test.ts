import { findHoles, countHoles, maskBlocks, maskHole, parse, toMaskedText, toPlainText } from "./parse.ts";

describe("挖空解析 parse", () => {
  it("有内容的括号 = 有答案的挖空", () => {
    const segs = parse("高级形式是（公私合营）的过渡形式");
    expect(segs).toEqual([
      { type: "text", text: "高级形式是" },
      { type: "hole", answer: "公私合营", raw: "（公私合营）" },
      { type: "text", text: "的过渡形式" },
    ]);
  });

  it("空白括号（全角空格）= 待填挖空", () => {
    const segs = parse("第一，用（　　）的方法改造");
    expect(segs).toEqual([
      { type: "text", text: "第一，用" },
      { type: "hole", answer: "", raw: "（　　）" },
      { type: "text", text: "的方法改造" },
    ]);
  });

  it("半角空格也是空白挖空", () => {
    expect(countHoles("用（   ）的方法")).toBe(1);
  });

  it("一句话里多个挖空", () => {
    const segs = parse("初级形式是（委托加工）、（计划订货）、（统购包销）");
    const holes = segs.filter((s) => s.type === "hole");
    expect(holes).toHaveLength(3);
  });

  it("超过 40 字的括号内容当普通文本（不挖空）", () => {
    const long = "甲".repeat(41);
    expect(countHoles(`这是（${long}）一段说明`)).toBe(0);
  });

  it("正好 40 字仍然挖空", () => {
    const ok = "甲".repeat(40);
    expect(countHoles(`这是（${ok}）`)).toBe(1);
  });

  it("嵌套括号只认内层", () => {
    // （企业利润的分配（四马分肥））→ 内层（四马分肥）被识别，外层被忽略
    const segs = parse("个别企业的公私合营（企业利润的分配（四马分肥））");
    const holes = segs.filter((s) => s.type === "hole");
    expect(holes).toHaveLength(1);
    expect(holes[0]).toMatchObject({ answer: "四马分肥" });
  });

  it("没有括号的文本原样返回", () => {
    const segs = parse("时代不同，国情不同");
    expect(segs).toEqual([{ type: "text", text: "时代不同，国情不同" }]);
  });

  it("空文本返回空数组", () => {
    expect(parse("")).toEqual([]);
  });

  it("括号在开头", () => {
    const segs = parse("（实事求是）是精髓");
    expect(segs[0]).toMatchObject({ type: "hole", answer: "实事求是" });
  });

  it("括号在结尾", () => {
    const segs = parse("精髓是（实事求是）");
    expect(segs[segs.length - 1]).toMatchObject({ type: "hole", answer: "实事求是" });
  });
});

describe("findHoles", () => {
  it("返回正确的位置", () => {
    const text = "第一，用（　　）的方法";
    const holes = findHoles(text);
    expect(holes).toHaveLength(1);
    expect(holes[0]).toMatchObject({
      start: 4,
      end: 8,
      answer: "",
      raw: "（　　）",
    });
    // 位置能切回原文
    expect(text.slice(holes[0]!.start, holes[0]!.end)).toBe("（　　）");
  });

  it("多个挖空位置正确", () => {
    const text = "（甲）和（乙）";
    const holes = findHoles(text);
    expect(holes).toHaveLength(2);
    expect(holes[0]!.answer).toBe("甲");
    expect(holes[1]!.answer).toBe("乙");
  });
});

describe("行首纯编号不算挖空", () => {
  it("行首（1）是讲义序号", () => {
    expect(findHoles("（1）第一项内容")).toHaveLength(0);
    expect(parse("（1）第一项内容")).toEqual([
      { type: "text", text: "（1）第一项内容" },
    ]);
  });

  it("行首（一）是讲义序号", () => {
    expect(countHoles("（一）总论部分")).toBe(0);
  });

  it("第二行行首的（2）也是序号", () => {
    expect(countHoles("上一行说明\n（2）第二项内容")).toBe(0);
  });

  it("行首带缩进的编号同样不算", () => {
    expect(countHoles("　　（ 1 ）第一项内容")).toBe(0);
  });

  it("行首空白挖空仍算挖空", () => {
    expect(countHoles("（　　）是空格填答")).toBe(1);
  });

  it("正文中间的（1）仍按挖空处理", () => {
    expect(countHoles("答案选（1）项")).toBe(1);
  });

  it("行首四位数按数字答案保留（年份不是序号）", () => {
    expect(countHoles("（1949）年新中国成立")).toBe(1);
  });

  it("toMaskedText 不遮行首编号", () => {
    expect(toMaskedText("（1）第一项")).toBe("（1）第一项");
  });
});

describe("toPlainText / toMaskedText", () => {
  it("toPlainText 保留答案", () => {
    expect(toPlainText("用（赎买）的方法")).toBe("用赎买的方法");
  });

  it("toMaskedText 遮住答案", () => {
    const masked = toMaskedText("用（赎买）的方法");
    expect(masked).toContain("▢");
    expect(masked).not.toContain("赎买");
  });

  it("空白挖空遮成两个方框", () => {
    expect(toMaskedText("用（　　）的方法")).toBe("用（▢▢）的方法");
  });

  it("长答案最多 8 个方框", () => {
    const masked = toMaskedText("这是（一二三四五六七八九十）");
    expect(masked.match(/▢/g)!.length).toBe(8);
  });
});

describe("maskBlocks / maskHole", () => {
  it("方框至少 2 格、最多 8 格", () => {
    expect(maskBlocks(0)).toBe("▢▢");
    expect(maskBlocks(1)).toBe("▢▢");
    expect(maskBlocks(3)).toBe("▢▢▢");
    expect(maskBlocks(20)).toBe("▢".repeat(8));
  });

  it("maskHole 与 maskBlocks 同口径，并带中文括号", () => {
    expect(maskHole("赎买")).toBe("（▢▢）");
    expect(maskHole("一二三四五六七八九十")).toBe("（" + maskBlocks(10) + "）");
  });
});

describe("真实教材文本", () => {
  const REAL = `第二，采取从低级到高级的（国家资本主义）的过渡形式。
初级形式的国家资本主义是国家对私营工商业实行委托加工、计划订货、统购包销、代销销售等；高级形式的国家资本主义是（公私合营，包括个别企业的公私合营和全行业公私合营）。
三个步骤：初级形式的国家资本主义、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。`;

  it("能识别真实文本里的挖空", () => {
    const holes = findHoles(REAL);
    // （国家资本主义）+（公私合营…）+（四马分肥）= 3 个
    expect(holes).toHaveLength(3);
    expect(holes.map((h) => h.answer)).toEqual([
      "国家资本主义",
      "公私合营，包括个别企业的公私合营和全行业公私合营",
      "四马分肥",
    ]);
  });

  it("含顿号、逗号的长答案仍算挖空（只要 ≤40 字）", () => {
    const holes = findHoles("（公私合营，包括个别企业的公私合营和全行业公私合营）");
    expect(holes).toHaveLength(1);
    expect(holes[0]!.answer.length).toBeLessThanOrEqual(40);
  });
});



