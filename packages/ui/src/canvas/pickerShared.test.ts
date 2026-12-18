/**
 * 挑卡器行列表：对账而不是重建（无 jsdom，仓库零依赖，这里手搓一个最小 DOM 替身）
 *
 * 只实现行列表用到的那几个动作：createElement / append / insertBefore / removeChild /
 * firstChild / nextSibling / querySelector("input") / addEventListener。
 * 记下每次 DOM 动作的次数，才能证明「筛选一次只动真正变了的那几行」。
 */

import {
  refKey,
  renderPickerRows,
  type PickableSource,
} from "./pickerShared.ts";

class FakeEl {
  tagName: string;
  className = "";
  dataset: Record<string, string> = {};
  textContent = "";
  checked = false;
  disabled = false;
  parent: FakeEl | null = null;
  children: FakeEl[] = [];
  /** 动作计数：插进来的、摘掉的、被挪过的 */
  inserted = 0;
  removed = 0;
  moves = 0;
  listeners: Record<string, Array<() => void>> = {};

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  /** 免得失败信息里 JSON.stringify 撞上 parent/children 的环 */
  toJSON(): unknown {
    return { tagName: this.tagName, className: this.className, textContent: this.textContent };
  }

  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }

  get nextSibling(): FakeEl | null {
    const p = this.parent;
    if (!p) return null;
    const i = p.children.indexOf(this);
    return i >= 0 && i + 1 < p.children.length ? p.children[i + 1]! : null;
  }

  append(...els: FakeEl[]): void {
    for (const el of els) {
      el.parent?.detach(el);
      el.parent = this;
      this.children.push(el);
      this.inserted++;
    }
  }

  insertBefore(el: FakeEl, ref: FakeEl | null): void {
    if (el.parent) {
      el.parent.detach(el);
      el.moves++;
    }
    el.parent = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(el);
    else this.children.splice(i, 0, el);
    this.inserted++;
  }

  removeChild(el: FakeEl): void {
    const i = this.children.indexOf(el);
    if (i < 0) return;
    this.children.splice(i, 1);
    el.parent = null;
    this.removed++;
  }

  /** 挪位置时的摘除：不算一次动作（insertBefore 本身就是那一次） */
  detach(el: FakeEl): void {
    const i = this.children.indexOf(el);
    if (i < 0) return;
    this.children.splice(i, 1);
    el.parent = null;
  }

  querySelector(sel: string): FakeEl | null {
    if (sel === "input" && this.tagName === "input") return this;
    for (const c of this.children) {
      const hit = c.querySelector(sel);
      if (hit) return hit;
    }
    return null;
  }

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners[type] ?? [];
    list.push(fn);
    this.listeners[type] = list;
  }
}

// 挑卡器建行、建分组头都用 document.createElement
(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string): FakeEl => new FakeEl(tag),
};

function src(chapter: string, node: string, extra?: Partial<PickableSource>): PickableSource {
  return {
    ref: { chapterId: chapter, nodeId: node },
    text: `${chapter}-${node}`,
    chapterName: chapter,
    fileName: "章主图",
    tone: 1,
    hasSide: false,
    ...extra,
  };
}

function rowsOf(list: FakeEl): FakeEl[] {
  return list.children.filter((c) => c.className.includes("mm-card-picker-row"));
}

function headsOf(list: FakeEl): FakeEl[] {
  return list.children.filter((c) => c.className.includes("mm-ref-picker-group"));
}

function render(
  list: FakeEl,
  shown: PickableSource[],
  cache: Map<string, HTMLElement>,
  checked?: (s: PickableSource) => boolean,
): void {
  renderPickerRows(list as unknown as HTMLElement, shown, {
    inputType: "checkbox",
    checked: checked ?? (() => false),
    onToggle: () => {},
    cache,
  });
}

describe("renderPickerRows（筛选只动真正变了的那几行）", () => {
  it("同一批来源再渲一次：行原地不动，一个 DOM 动作都不做", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const sources = [src("章一", "n1"), src("章一", "n2"), src("章二", "n3")];
    render(list, sources, cache);
    const before = rowsOf(list);
    expect(before).toHaveLength(3);
    const insertedAfterFirst = list.inserted;

    render(list, sources, cache);
    // 第二次：一个插拔都没有（行还是原来那几个元素）
    expect(list.inserted).toBe(insertedAfterFirst);
    expect(list.removed).toBe(0);
    const after = rowsOf(list);
    expect(after).toHaveLength(3);
    for (let i = 0; i < 3; i++) expect(after[i] === before[i]).toBe(true);
  });

  it("行元素真的用上缓存：第二次渲染不新建行", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const a = src("章一", "n1");
    const b = src("章一", "n2");
    render(list, [a, b], cache);
    expect(cache.size).toBe(2);
    const first = cache.get(refKey(a.ref));
    expect(first).toBeDefined();

    render(list, [a, b], cache);
    expect(cache.size).toBe(2);
    expect(cache.get(refKey(a.ref)) === first).toBe(true);
  });

  it("筛掉最后一行：只摘掉那一个，其它行一次都没动", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const a = src("章一", "n1");
    const b = src("章一", "n2");
    const c = src("章一", "n3");
    render(list, [a, b, c], cache);
    const rows = rowsOf(list);
    const keepA = rows[0]!;
    const keepB = rows[1]!;
    const baseInserted = list.inserted;

    render(list, [a, b], cache);
    expect(rowsOf(list)).toHaveLength(2);
    expect(rowsOf(list)[0] === keepA).toBe(true);
    expect(rowsOf(list)[1] === keepB).toBe(true);
    // 留下的两行没有被挪、没有重装
    expect(keepA.moves).toBe(0);
    expect(keepB.moves).toBe(0);
    expect(list.inserted - baseInserted).toBe(0);
    expect(list.removed).toBe(1);
  });

  it("筛掉中间一行：只挪 + 摘那一行，别的不重建", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const a = src("章一", "n1");
    const b = src("章一", "n2");
    const c = src("章一", "n3");
    render(list, [a, b, c], cache);
    const rows = rowsOf(list);
    const keepA = rows[0]!;
    const keepC = rows[2]!;
    const baseInserted = list.inserted;

    render(list, [a, c], cache);
    expect(rowsOf(list)).toHaveLength(2);
    expect(rowsOf(list)[0] === keepA).toBe(true);
    expect(rowsOf(list)[1] === keepC).toBe(true);
    // 没被筛掉的行没有被重建（只是位置往前挪了一位）
    expect(keepA.moves).toBe(0);
    expect(list.inserted - baseInserted).toBeLessThanOrEqual(1);
    expect(list.removed).toBeLessThanOrEqual(1);
  });

  it("换顺序：只挪顺序变了的行", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const a = src("章一", "n1");
    const b = src("章一", "n2");
    const c = src("章一", "n3");
    render(list, [a, b, c], cache);
    const rows = rowsOf(list);
    const rowA = rows[0]!;
    const rowB = rows[1]!;

    render(list, [b, a, c], cache);
    const after = rowsOf(list);
    expect(after[0] === rowB).toBe(true);
    expect(after[1] === rowA).toBe(true);
  });

  it("分组头复用：换一组来源时头还是那个元素，标题跟着改", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    render(list, [src("章一", "n1")], cache);
    const head = headsOf(list)[0]!;
    expect(head.textContent).toBe("章一");

    render(list, [src("章二", "n2")], cache);
    const heads = headsOf(list);
    expect(heads).toHaveLength(1);
    expect(heads[0] === head).toBe(true);
    expect(head.textContent).toBe("章二");
  });

  it("筛空：列表被清干净（和以前 replaceChildren 一个结果）", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    render(list, [src("章一", "n1"), src("章一", "n2")], cache);
    expect(list.children.length > 0).toBe(true);

    render(list, [], cache);
    expect(list.children).toHaveLength(0);
  });

  it("勾选态跟着走：状态变了才写 DOM", () => {
    const list = new FakeEl("div");
    const cache = new Map<string, HTMLElement>();
    const a = src("章一", "n1");
    render(list, [a], cache, () => false);
    const row = rowsOf(list)[0]!;
    const box = row.querySelector("input")!;
    expect(box.checked).toBe(false);

    render(list, [a], cache, () => true);
    expect(rowsOf(list)[0]!.querySelector("input")!.checked).toBe(true);
  });
});
