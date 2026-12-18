import { parsePastedText, summarizeBlocks } from "./paste.ts";

describe("空输入", () => {
  it("空字符串返回空数组", () => {
    expect(parsePastedText("")).toHaveLength(0);
    expect(parsePastedText("   \n\n  ")).toHaveLength(0);
  });
});

describe("按空行切段", () => {
  it("两个空行分隔的段落变两块", () => {
    const blocks = parsePastedText("第一段内容。\n\n第二段内容。");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.text).toBe("第一段内容。");
    expect(blocks[1]!.text).toBe("第二段内容。");
  });

  it("多个连续空行只算一次分隔", () => {
    const blocks = parsePastedText("A内容。\n\n\n\nB内容。");
    expect(blocks).toHaveLength(2);
  });
});

describe("按编号切块", () => {
  it("「第一，第二，」各成一块", () => {
    const text = `第一，用（　　）的方法改造资本主义工商业。
第二，采取从低级到高级的（国家资本主义）的过渡形式。`;
    const blocks = parsePastedText(text);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.text).toContain("第一，");
    expect(blocks[1]!.text).toContain("第二，");
  });

  it("阿拉伯数字编号", () => {
    const text = `1. 第一个要点。
2. 第二个要点。
3. 第三个要点。`;
    expect(parsePastedText(text)).toHaveLength(3);
  });

  it("中文括号编号", () => {
    const text = `（1）第一项内容。
（2）第二项内容。`;
    expect(parsePastedText(text)).toHaveLength(2);
  });

  it("中文括号编号不再算挖空", () => {
    const text = `（1）第一项内容。
（2）第二项内容。`;
    expect(parsePastedText(text).map((b) => b.holeCount)).toEqual([0, 0]);
  });

  it("圈码编号 ①②③", () => {
    const text = `①第一项。
②第二项。
③第三项。`;
    expect(parsePastedText(text)).toHaveLength(3);
  });

  it("「一、二、」中文数字编号", () => {
    const text = `一、总论部分。
二、分论部分。`;
    expect(parsePastedText(text)).toHaveLength(2);
  });

  it("破折号/圆点列表", () => {
    const text = `- 第一个要点
- 第二个要点
- 第三个要点`;
    expect(parsePastedText(text)).toHaveLength(3);
  });
});

describe("标题识别", () => {
  it("短且无句号的行识别为标题", () => {
    const blocks = parsePastedText("2. 资本主义工商业的社会主义改造");
    // 有编号且短无句号 → 标题
    expect(blocks[0]!.isHeading).toBe(true);
  });

  it("带句号的不算标题", () => {
    const blocks = parsePastedText("这是完整的一句话。");
    expect(blocks[0]!.isHeading).toBe(false);
  });

  it("带逗号的不算标题", () => {
    const blocks = parsePastedText("时代不同，国情不同");
    expect(blocks[0]!.isHeading).toBe(false);
  });

  it("段落首行标题独立成块，不被无编号正文吞掉", () => {
    const blocks = parsePastedText(
      "资本主义工商业的社会主义改造\n用赎买的方法改造资本主义工商业。",
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.isHeading).toBe(true);
    expect(blocks[0]!.text).toBe("资本主义工商业的社会主义改造");
    expect(blocks[1]!.isHeading).toBe(false);
    expect(blocks[1]!.text).toBe("用赎买的方法改造资本主义工商业。");
  });

  it("编号标题 + 无编号正文：标题仍独立成块", () => {
    const blocks = parsePastedText(
      "2. 资本主义工商业的社会主义改造\n用（赎买）的方法改造资本主义工商业。",
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.isHeading).toBe(true);
    expect(blocks[0]!.text).toBe("2. 资本主义工商业的社会主义改造");
    expect(blocks[1]!.isHeading).toBe(false);
    expect(blocks[1]!.holeCount).toBe(1);
  });
});

describe("挖空统计", () => {
  it("数出块里的挖空", () => {
    const blocks = parsePastedText(
      "第二，采取从低级到高级的（国家资本主义）的过渡形式。",
    );
    expect(blocks[0]!.holeCount).toBe(1);
  });

  it("多个挖空", () => {
    const blocks = parsePastedText("初级形式是（委托加工）、（计划订货）、（统购包销）。");
    expect(blocks[0]!.holeCount).toBe(3);
  });

  it("没有挖空", () => {
    const blocks = parsePastedText("这是一句没有挖空的话。");
    expect(blocks[0]!.holeCount).toBe(0);
  });
});

describe("真实教材文本（截图里的那段）", () => {
  const REAL = `2. 资本主义工商业的社会主义改造
第一，用（　　）的方法改造资本主义工商业。
第二，采取从低级到高级的（国家资本主义）的过渡形式。
初级形式的国家资本主义是国家对私营工商业实行委托加工、计划订货、统购包销、代销销售等；高级形式的国家资本主义是（公私合营，包括个别企业的公私合营和全行业公私合营）。
三个步骤：初级形式的国家资本主义、个别企业的公私合营（企业利润的分配（四马分肥））、全行业的公私合营。
第三，把资本主义工商业者改造成为自食其力的社会主义劳动者。`;

  it("能切成合理数量的块", () => {
    const blocks = parsePastedText(REAL);
    // 标题 1 块 + 「第一，」「第二，」「第三，」三块
    // （「初级形式」「三个步骤」是第二条的展开说明，跟着上一块走，不单独切）
    expect(blocks).toHaveLength(4);
    expect(blocks[0]!.isHeading).toBe(true);
  });

  it("标题被识别出来", () => {
    const blocks = parsePastedText(REAL);
    const heading = blocks.find((b) => b.text.includes("资本主义工商业的社会主义改造"));
    expect(heading).toBeDefined();
    expect(heading!.isHeading).toBe(true);
  });

  it("每个编号要点都在独立块里", () => {
    const blocks = parsePastedText(REAL);
    const texts = blocks.map((b) => b.text);
    expect(texts.some((t) => t.startsWith("第一，"))).toBe(true);
    expect(texts.some((t) => t.startsWith("第二，"))).toBe(true);
    expect(texts.some((t) => t.startsWith("第三，"))).toBe(true);
  });

  it("挖空全部被数出来", () => {
    const blocks = parsePastedText(REAL);
    const total = blocks.reduce((s, b) => s + b.holeCount, 0);
    // （　　）+（国家资本主义）+（公私合营…）+（四马分肥）= 4
    expect(total).toBe(4);
  });
});

describe("超长段落", () => {
  it("超过 300 字按句号切", () => {
    const long = "这是一个很长的句子。".repeat(40); // 400 字
    const blocks = parsePastedText(long);
    expect(blocks.length > 1).toBeTruthy();
    for (const b of blocks) {
      expect(b.text.length <= 320).toBeTruthy();
    }
  });

  it("短段落不切", () => {
    const blocks = parsePastedText("短句子。");
    expect(blocks).toHaveLength(1);
  });

  it("没有句末标点的长段落也会硬切", () => {
    const blocks = parsePastedText("甲".repeat(500));
    expect(blocks).toHaveLength(2);
    for (const b of blocks) expect(b.text.length <= 300).toBe(true);
    expect(blocks[0]!.text.length + blocks[1]!.text.length).toBe(500);
  });

  it("单句超长时，后面的句子仍按句号切", () => {
    const tail = "乙".repeat(50) + "。";
    const blocks = parsePastedText("甲".repeat(350) + "。" + tail);
    expect(blocks[0]!.text.length).toBeLessThanOrEqual(300);
    expect(blocks[blocks.length - 1]!.text).toBe(tail);
  });

  it("硬切不会从代理对中间切开", () => {
    const blocks = parsePastedText("甲".repeat(299) + "😀" + "乙".repeat(100));
    for (const b of blocks) {
      expect(/^[\uD800-\uDBFF]$/.test(b.text.slice(-1))).toBe(false);
      expect(/^[\uDC00-\uDFFF]$/.test(b.text[0] ?? "")).toBe(false);
    }
  });

  it("纯英文长段按句号切，不会拦腰截断", () => {
    const sentence = "This is a plain english sentence about nothing in particular. ";
    const text = sentence.repeat(8); // 8 句，每句 61 字符
    const blocks = parsePastedText(text);
    expect(blocks.length).toBeGreaterThan(1);
    for (const b of blocks) {
      // 每块都停在句号上，没有半句被砍断
      expect(b.text.trim().endsWith(".")).toBe(true);
    }
  });

  it("小数点不会被当成句末标点", () => {
    const blocks = parsePastedText("The value of pi is 3.14 exactly as everyone knows. ");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.text).toContain("3.14");
  });

  it("emoji 按码点算长度：200 个 emoji 不会被切成两张卡", () => {
    const blocks = parsePastedText("😀".repeat(200));
    expect(blocks).toHaveLength(1);
    expect([...blocks[0]!.text].length).toBe(200);
  });
});

describe("summarizeBlocks", () => {
  it("统计总数、含挖空数、挖空总数、标题数", () => {
    const blocks = parsePastedText(`标题
第一，内容（甲）。
第二，内容。
（乙）和（丙）在一句里。`);
    const s = summarizeBlocks(blocks);
    expect(s.total).toBe(blocks.length);
    expect(s.totalHoles).toBe(3);
    expect(s.withHoles).toBe(2);
  });
});

describe("边界情况", () => {
  it("CRLF 换行正确处理", () => {
    const blocks = parsePastedText("第一段。\r\n\r\n第二段。");
    expect(blocks).toHaveLength(2);
  });

  it("行首行尾空白被清理", () => {
    const blocks = parsePastedText("   第一段内容。   ");
    expect(blocks[0]!.text).toBe("第一段内容。");
  });

  it("纯空白行不产生空块", () => {
    const blocks = parsePastedText("\n\n\n内容。\n\n\n");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.text).toBe("内容。");
  });
});
