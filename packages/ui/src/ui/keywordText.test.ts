/**
 * 关键词【】标记的纯文本工具：显示层怎么藏括号、选区怎么包【】
 * （caretPoint 要量 DOM，不在单测范围）
 */

import { keywordMarkup, keywordWrap } from "./keywordText.ts";

describe("keywordMarkup：显示层藏起【】括号", () => {
  it("合法【关键词】包成高亮，括号做成隐形占位", () => {
    const html = keywordMarkup("做成【一件事】，首先");
    expect(html).toBe(
      '做成<span class="mm-kw-edit"><span class="mm-kw-bracket">【</span>一件事' +
        '<span class="mm-kw-bracket">】</span></span>，首先',
    );
  });

  it("没闭合的【】与特殊字符按原样转义", () => {
    expect(keywordMarkup("a < b 【没闭合")).toBe("a &lt; b 【没闭合");
    expect(keywordMarkup("【<b>】")).toBe(
      '<span class="mm-kw-edit"><span class="mm-kw-bracket">【</span>&lt;b&gt;' +
        '<span class="mm-kw-bracket">】</span></span>',
    );
  });

  it("末尾换行补零宽字符，保住最后一行高度", () => {
    expect(keywordMarkup("一行\n")).toBe("一行\n\u200b");
  });

  it("普通段交给调用方的渲染回调（笔记编辑器借它继续认〖隐藏〗）", () => {
    const html = keywordMarkup("x〖隐〗【词】", (t) => `[${t}]`);
    expect(html).toBe(
      '[x〖隐〗]<span class="mm-kw-edit"><span class="mm-kw-bracket">【</span>词' +
        '<span class="mm-kw-bracket">】</span></span>',
    );
  });
});

describe("keywordWrap：选区包成【】", () => {
  it("选中一段：整段换成【…】，光标落在】前", () => {
    const r = keywordWrap("做成一件事，首先", 2, 5);
    expect(r).toEqual({ inserted: "【一件事】", caret: 6, start: 2, end: 5 });
  });

  it("没选中：默认不标，allowEmpty 时插空【】光标落在中间", () => {
    expect(keywordWrap("abc", 1, 1)).toBe(null);
    expect(keywordWrap("abc", 1, 1, true)).toEqual({ inserted: "【】", caret: 2, start: 1, end: 1 });
  });

  it("下标越界时夹回文本范围内", () => {
    expect(keywordWrap("abc", -5, 99)).toEqual({ inserted: "【abc】", caret: 4, start: 0, end: 3 });
  });
});
