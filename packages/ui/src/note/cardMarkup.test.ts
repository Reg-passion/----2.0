/**
 * 卡片正文标记渲染：关键词【】与隐藏段〖〗的遮罩 / 点击是分开的
 *
 * 背诵模式里隐藏段默认遮住、关键词默认高亮，所以 interactive 只管关键词，
 * 隐藏段由 hideInteractive 单独控制（不给时跟 interactive 走，导图复习浮层就是这种用法）。
 * 无 jsdom，这里手搓一个只够 makeMarkSpan 用的最小 DOM 替身。
 */

import { appendKeywordText, appendMarkText } from "./cardMarkup.ts";

class FakeEl {
  className = "";
  textContent = "";
  title = "";
  children: unknown[] = [];
  listeners: Record<string, Array<(e: { stopPropagation: () => void }) => void>> = {};

  append(...nodes: unknown[]): void {
    for (const n of nodes) this.children.push(n);
  }

  addEventListener(type: string, fn: (e: { stopPropagation: () => void }) => void): void {
    const list = this.listeners[type] ?? [];
    list.push(fn);
    this.listeners[type] = list;
  }

  /** 模拟点击：返回是否调了 stopPropagation（防止冒到卡片上触发翻面） */
  click(): boolean {
    let stopped = false;
    for (const fn of this.listeners.click ?? []) {
      fn({ stopPropagation: () => (stopped = true) });
    }
    return stopped;
  }

  spans(): FakeEl[] {
    return this.children.filter((c): c is FakeEl => c instanceof FakeEl);
  }
}

(globalThis as unknown as { document: unknown }).document = {
  createElement: (): FakeEl => new FakeEl(),
  createTextNode: (t: string): unknown => ({ text: t }),
};

function render(
  text: string,
  opts: Parameters<typeof appendMarkText>[2],
): { parent: FakeEl; spans: FakeEl[] } {
  const parent = new FakeEl();
  appendMarkText(parent as unknown as HTMLElement, text, opts);
  return { parent, spans: parent.spans() };
}

describe("隐藏段〖〗与关键词【】的遮罩 / 点击分开控制", () => {
  it("关键词没遮时，隐藏段照样能单独点开", () => {
    const hides: number[] = [];
    const kws: number[] = [];
    const { spans } = render("口诀〖作文备存处〗【盯住】", {
      shown: () => true,
      interactive: false,
      onToggle: (i) => kws.push(i),
      hideShown: () => false,
      hideInteractive: true,
      onToggleHide: (i) => hides.push(i),
    });
    const hide = spans.find((s) => s.className.includes("hide"))!;
    const kw = spans.find((s) => s.className.includes("mm-kw") && !s.className.includes("hide"))!;
    expect(hide.className).toBe("mm-kw hide masked can-click");
    expect(hide.textContent).toBe("▢▢▢▢▢");
    expect(hide.title).toBe("点击揭示");
    expect(hide.click()).toBe(true);
    expect(hides).toEqual([0]);
    // 关键词没遮：不高亮成 ▢、不可点、不带 title
    expect(kw.className).toBe("mm-kw");
    expect(kw.textContent).toBe("盯住");
    expect(kw.title).toBe("");
    expect(kws).toEqual([]);
  });

  it("点开后的隐藏段：显示原文，再点一下收回去", () => {
    const hides: number[] = [];
    const { spans } = render("〖作文备存处〗", {
      shown: () => true,
      hideShown: () => true,
      hideInteractive: true,
      onToggleHide: (i) => hides.push(i),
    });
    const hide = spans[0]!;
    expect(hide.className).toBe("mm-kw hide can-click");
    expect(hide.textContent).toBe("作文备存处");
    expect(hide.title).toBe("点击遮住");
    expect(hide.click()).toBe(true);
    expect(hides).toEqual([0]);
  });

  it("遮住关键词时（遮住标记）：关键词也能点", () => {
    const kws: number[] = [];
    const { spans } = render("【盯住】", {
      shown: () => false,
      interactive: true,
      onToggle: (i) => kws.push(i),
    });
    const kw = spans[0]!;
    expect(kw.className).toBe("mm-kw masked can-click");
    expect(kw.textContent).toBe("▢▢");
    expect(kw.click()).toBe(true);
    expect(kws).toEqual([0]);
  });

  it("不给 hideInteractive 时跟 interactive 走（导图复习浮层的老用法）", () => {
    const masked = render("〖口诀〗", {
      shown: () => true,
      interactive: true,
      hideShown: () => false,
      onToggleHide: () => {},
    }).spans[0]!;
    expect(masked.className).toBe("mm-kw hide masked can-click");
    expect(masked.title).toBe("点击揭示");

    const plain = render("〖口诀〗", {
      shown: () => true,
      interactive: false,
      hideShown: () => false,
      onToggleHide: () => {},
    }).spans[0]!;
    expect(plain.className).toBe("mm-kw hide masked");
    expect(plain.title).toBe("");
    expect(plain.listeners.click).toBe(undefined);
  });
});

describe("画布答案区：appendKeywordText 只收【】括号，不认〖〗", () => {
  it("【】包成高亮 span，普通文字原样保留", () => {
    const parent = new FakeEl();
    appendKeywordText(parent as unknown as HTMLElement, "做成【一件事】，首先确认方向");
    expect(parent.children.length).toBe(3);
    expect((parent.children[0] as { text: string }).text).toBe("做成");
    const span = parent.spans()[0]!;
    expect(span.className).toBe("mm-kw");
    expect(span.textContent).toBe("一件事");
    expect(span.title).toBe("");
    expect(span.listeners.click).toBe(undefined);
    expect((parent.children[2] as { text: string }).text).toBe("，首先确认方向");
  });

  it("〖〗与没闭合的【都原样显示", () => {
    const parent = new FakeEl();
    appendKeywordText(parent as unknown as HTMLElement, "口诀〖隐藏〗和【未闭合");
    expect(parent.spans()).toEqual([]);
    const text = parent.children.map((c) => (c as { text?: string }).text ?? "").join("");
    expect(text).toBe("口诀〖隐藏〗和【未闭合");
  });
});
