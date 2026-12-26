import { findSkeletonHides } from "./skeletonAnswer.ts";
import {
  HIDE_MASK_TOKEN,
  hideEditAfterInput,
  hideEditClosedSpanAt,
  hideEditCollapse,
  hideEditDeleteTarget,
  hideEditExpand,
  hideEditView,
  hideEditWrapSelection,
} from "./hideEdit.ts";

const scan = findSkeletonHides;
const view = (stored: string, open: number[] = []): string => hideEditView(stored, open, scan).view;

describe("答案框隐藏段的编辑态", () => {
  it("收起时原文不露出来，只剩占位符", () => {
    const stored = "总起〖马克思主义中国化时代化〗。\n① 坚持人民至上。";
    const v = hideEditView(stored, [], scan);
    expect(v.view).toBe(`总起${HIDE_MASK_TOKEN}。\n① 坚持人民至上。`);
    expect(v.spans).toHaveLength(1);
    expect(v.spans[0]!.open).toBe(false);
    expect(v.spans[0]!.text).toBe("马克思主义中国化时代化");
    expect(v.view).not.toContain("马克思");
  });

  it("展开后显示纯原文（不带〖〗），光标落在原文开头；再收起回到占位符", () => {
    const stored = "A〖原文一〗B〖原文二〗C";
    const r = hideEditExpand({ stored, open: [] }, 1, scan)!;
    expect(r.view).toBe("A……B原文二C");
    expect(r.caret).toBe(r.view.indexOf("原文二"));
    expect(r.state.open).toEqual([1]);
    // 选区还在段内 → 保持展开
    expect(hideEditCollapse(r.state, r.caret, r.caret, scan)).toBe(null);
    // 光标移出 → 自动收回
    const c = hideEditCollapse(r.state, 0, 0, scan)!;
    expect(c.view).toBe("A……B……C");
    expect(c.selStart).toBe(0);
    expect(c.state.open).toEqual([]);
    // 下标越界 / 已展开的再点 → null
    expect(hideEditExpand({ stored, open: [] }, 5, scan)).toBe(null);
    expect(hideEditExpand(r.state, 1, scan)).toBe(null);
  });

  it("点占位符任意位置都能命中那一段", () => {
    const stored = "A〖原文〗B";
    const v = hideEditView(stored, [], scan);
    const sp = v.spans[0]!;
    for (let p = sp.start; p <= sp.end; p++) {
      const hit = hideEditClosedSpanAt(v.spans, p);
      expect(hit && hit.index).toBe(0);
    }
    expect(hideEditClosedSpanAt(v.spans, 0)).toBe(null);
    expect(hideEditClosedSpanAt(v.spans, v.view.length)).toBe(null);
  });

  it("在占位符外面改字不会丢原文（前面插字、后面接字、外面包【】都行）", () => {
    const stored = "① 第一句〖补充原文〗。";
    const v0 = hideEditView(stored, [], scan);
    const m = v0.view.indexOf(HIDE_MASK_TOKEN);
    // 占位符前插字
    let s = hideEditAfterInput({ stored, open: [] }, "新增【关键词】" + v0.view, scan);
    expect(s.stored).toBe("新增【关键词】① 第一句〖补充原文〗。");
    expect(hideEditView(s.stored, s.open, scan).view).toBe("新增【关键词】" + v0.view);
    // 占位符后接字
    s = hideEditAfterInput({ stored, open: [] }, v0.view.slice(0, m + 2) + "接后面" + v0.view.slice(m + 2), scan);
    expect(s.stored).toContain("〖补充原文〗");
    expect(s.stored).toContain("接后面");
    // 占位符外面包【】
    const a = m;
    const b = m + HIDE_MASK_TOKEN.length;
    s = hideEditAfterInput({ stored, open: [] }, v0.view.slice(0, a) + "【" + v0.view.slice(a, b) + "】" + v0.view.slice(b), scan);
    // 外面包【】：关键词括号包在隐藏段外面，原文一字不丢，视图里仍是「……」
    expect(s.stored).toBe("① 第一句【〖补充原文〗】。");
    expect(hideEditView(s.stored, s.open, scan).view).toBe("① 第一句【……】。");
    // 反复 input：先打字、再动占位符附近，原文还在
    s = hideEditAfterInput(s, hideEditView(s.stored, s.open, scan).view, scan);
    expect(s.stored).toBe("① 第一句【〖补充原文〗】。");
  });

  it("删掉/改坏占位符 = 这段隐藏连原文一起没了", () => {
    const stored = "A〖原文〗B";
    const v0 = hideEditView(stored, [], scan);
    // 删掉整个占位符
    const s1 = hideEditAfterInput({ stored, open: [] }, "AB", scan);
    expect(s1.stored).toBe("AB");
    expect(s1.open).toEqual([]);
    // 把占位符改成别的字
    const s2 = hideEditAfterInput({ stored, open: [] }, "AxxB", scan);
    expect(s2.stored).toBe("AxxB");
    // 占位符删剩一个「…」
    const s3 = hideEditAfterInput({ stored, open: [] }, "A…B", scan);
    expect(s3.stored).toBe("A…B");
    // 占位符中间插字（「…啊…」）→ 对不上连续的占位符 → 也算改掉
    const s4 = hideEditAfterInput({ stored, open: [] }, "A…啊…B", scan);
    expect(s4.stored).toBe("A…啊…B");
    expect(s4.open).toEqual([]);
    // 紧贴在占位符后面接字（「……啊」）不算改坏：原文还在
    const s5 = hideEditAfterInput({ stored, open: [] }, "A……啊B", scan);
    expect(s5.stored).toBe("A〖原文〗啊B");
    expect(v0.view).toBe("A……B");
  });

  it("展开着的段（纯原文）：改字自动写回 〖…〗 里还保持展开；整段删空就退掉隐藏", () => {
    const stored = "A〖原文〗B";
    const r = hideEditExpand({ stored, open: [] }, 0, scan)!;
    expect(r.view).toBe("A原文B");
    const edited = r.view.replace("原文", "改过的原文");
    const s = hideEditAfterInput(r.state, edited, scan);
    expect(s.stored).toBe("A〖改过的原文〗B");
    expect(s.open).toEqual([0]);
    expect(view(s.stored, s.open)).toBe(edited);
    // 边界插字也算进隐藏段里
    const edge = hideEditAfterInput(r.state, "A新起原文B", scan);
    expect(edge.stored).toBe("A〖新起原文〗B");
    expect(edge.open).toEqual([0]);
    // 整段原文删光 → 不再留空 〖〗，直接回到普通正文
    const emptied = hideEditAfterInput(r.state, "AB", scan);
    expect(emptied.stored).toBe("AB");
    expect(emptied.open).toEqual([]);
    expect(view(emptied.stored, emptied.open)).toBe("AB");
  });

  it("多处可同时展开：展开第二处不收第一处，各自编辑互不串段；选区离开谁才收谁", () => {
    const stored = "甲〖第一处〗中〖第二处〗尾";
    const r1 = hideEditExpand({ stored, open: [] }, 0, scan)!;
    const r2 = hideEditExpand(r1.state, 1, scan)!;
    expect(r2.state.open).toEqual([0, 1]);
    expect(r2.view).toBe("甲第一处中第二处尾");
    // 第一处不动，在第二处中间插「改」
    const edited = "甲第一处中第二改处尾";
    const s = hideEditAfterInput(r2.state, edited, scan);
    expect(s.stored).toBe("甲〖第一处〗中〖第二改处〗尾");
    expect(s.open).toEqual([0, 1]);
    expect(view(s.stored, s.open)).toBe(edited);
    // 光标挪到第二处里：第一处收回、第二处留住（下标平移后对应正确）
    const posInSecond = edited.indexOf("第二");
    const c = hideEditCollapse(s, posInSecond, posInSecond, scan)!;
    expect(c.state.open).toEqual([1]);
    expect(c.view).toBe("甲……中第二改处尾");
    expect(c.state.stored).toBe(s.stored);
  });

  it("防误删：收起态贴着「……」按 Backspace / Delete 只跳边界，不删隐藏原文", () => {
    const v = hideEditView("A〖秘密内容〗B", [], scan);
    const sp = v.spans[0]!; // view = "A……B"，sp = [1, 3)
    // 光标紧贴「……」右边（pos=3）按 Backspace → 跳到左边 pos=1，不删
    expect(hideEditDeleteTarget(v.spans, sp.end, sp.end, "backward")).toBe(sp.start);
    expect(hideEditDeleteTarget(v.spans, sp.start + 1, sp.start + 1, "backward")).toBe(sp.start);
    // 光标在「……」左边（pos=1）按 Backspace → null（正常删左边的普通字 A）
    expect(hideEditDeleteTarget(v.spans, sp.start, sp.start, "backward")).toBe(null);
    // 光标紧贴「……」左边（pos=1）按 Delete → 跳到右边 pos=3，不删
    expect(hideEditDeleteTarget(v.spans, sp.start, sp.start, "forward")).toBe(sp.end);
    expect(hideEditDeleteTarget(v.spans, sp.end, sp.end, "forward")).toBe(null);
    // 划选区删除不拦；展开的段不拦
    expect(hideEditDeleteTarget(v.spans, 0, 3, "backward")).toBe(null);
    const exp = hideEditExpand({ stored: "A〖秘密内容〗B", open: [] }, 0, scan)!;
    expect(hideEditDeleteTarget(exp.spans, exp.spans[0]!.start, exp.spans[0]!.start, "backward")).toBe(null);
  });

  it("手打 〖…〗 立刻被认成展开的隐藏段（视图里括号收掉、只留原文）", () => {
    const s = hideEditAfterInput({ stored: "AB", open: [] }, "A〖新藏〗B", scan);
    expect(s.stored).toBe("A〖新藏〗B");
    expect(s.open).toEqual([0]);
    expect(hideEditView(s.stored, s.open, scan).view).toBe("A新藏B");
  });

  it("包隐藏段：选区变占位符，光标停后面；原来里面的隐藏段连原文并成一个", () => {
    const stored = "① 第一句〖旧补充〗尾巴。";
    const v0 = hideEditView(stored, [], scan);
    // 从「第一句」选到「尾巴」（跨过已有占位符）
    const s = v0.view.indexOf("第一句");
    const e = v0.view.indexOf("尾巴") + 2;
    const r = hideEditWrapSelection({ stored, open: [] }, s, e, scan)!;
    expect(r.state.stored).toBe("① 〖第一句旧补充尾巴〗。");
    expect(r.view).toBe("① ……。");
    expect(r.caret).toBe(r.view.indexOf(HIDE_MASK_TOKEN) + HIDE_MASK_TOKEN.length);
    expect(r.state.open).toEqual([]);
  });

  it("包隐藏段：选区边界落在占位符中间时贴到整段边界", () => {
    const stored = "A〖原文〗B";
    const v0 = hideEditView(stored, [], scan);
    // 只选到占位符的第一个「…」
    const s = v0.view.indexOf(HIDE_MASK_TOKEN);
    const r = hideEditWrapSelection({ stored, open: [] }, s, s + 1, scan)!;
    expect(r.state.stored).toBe("A〖原文〗B");
    expect(r.view).toBe("A……B");
    // 占位符 + 后面的 B
    const r2 = hideEditWrapSelection({ stored, open: [] }, s, v0.view.length, scan)!;
    expect(r2.state.stored).toBe("A〖原文B〗");
    expect(r2.view).toBe("A……");
  });

  it("包隐藏段：空格子 / 全空白 / 已有展开段保持原样", () => {
    expect(hideEditWrapSelection({ stored: "AB", open: [] }, 1, 1, scan)).toBe(null);
    expect(hideEditWrapSelection({ stored: "A  B", open: [] }, 1, 3, scan)).toBe(null);
    const stored = "A〖原文〗B〖第二〗C";
    const exp = hideEditExpand({ stored, open: [] }, 1, scan)!.state;
    const v = hideEditView(stored, exp.open, scan).view; // A……B第二C
    const r = hideEditWrapSelection(exp, v.indexOf("第二"), v.indexOf("第二") + 2, scan)!;
    // 展开着的第二段被包成新的隐藏段 → 立刻收起；第一段仍是收起的占位符
    expect(r.state.stored).toBe("A〖原文〗B〖第二〗C");
    expect(r.view).toBe("A……B……C");
    expect(r.state.open).toEqual([]);
  });

  it("输入时占位符前插字后又删回：state 与 view 始终一致", () => {
    const stored = "总起〖甲〗中〖乙〗尾";
    let s = { stored, open: [] as number[] };
    const seq = ["总起X……中……尾", "总起……中……尾", "总起……中……尾！", "总起……中……尾"];
    for (const t of seq) {
      s = hideEditAfterInput(s, t, scan);
      expect(hideEditView(s.stored, s.open, scan).view).toBe(t);
    }
    expect(s.stored).toBe("总起〖甲〗中〖乙〗尾");
  });
});
