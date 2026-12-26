/** 杂项：库型判断、版本判断、设置、视图态、折叠态清理 */
import { defaultViewState, emptyChapter, emptyDB, emptySubject, type DB } from "./db.ts";
import {
  isDBLike,
  isFutureVersion,
  normalizeDB,
  normalizeSettings,
  normalizeViewState,
  pruneViewCollapsed,
} from "./normalize.ts";

describe("isDBLike", () => {
  it("正常库与空库都认", () => {
    expect(isDBLike(emptyDB())).toBe(true);
    expect(isDBLike({ schemaVersion: 2, subjects: {}, subjectOrder: [] })).toBe(true);
  });

  it("JSON 合法但结构不是库：字符串 / 数组 / 缺 subjects / subjects 不是对象", () => {
    expect(isDBLike("junk")).toBe(false);
    expect(isDBLike(42)).toBe(false);
    expect(isDBLike([])).toBe(false);
    expect(isDBLike({})).toBe(false);
    expect(isDBLike({ subjects: [] })).toBe(false);
    expect(isDBLike({ subjects: "x" })).toBe(false);
  });

  it("没有存档时不算库，播种交给调用方", () => {
    expect(isDBLike(null)).toBe(false);
    expect(isDBLike(undefined)).toBe(false);
  });
});

describe("isFutureVersion", () => {
  it("当前版本与旧版本都不挡（旧档交给 normalizeDB 补字段）", () => {
    expect(isFutureVersion(emptyDB())).toBe(false);
    expect(isFutureVersion({ schemaVersion: 1, subjects: {} })).toBe(false);
    // 1.x 备份根本没有 schemaVersion
    expect(isFutureVersion({ subjects: {} })).toBe(false);
  });

  it("更高版本挡下来：normalizeDB 会把新字段剥光，落盘就打残它", () => {
    expect(isFutureVersion({ schemaVersion: 3, subjects: {} })).toBe(true);
    expect(isFutureVersion({ schemaVersion: 99, subjects: { s1: {} } })).toBe(true);
  });

  it("非数字版本号也按未知版本挡下留底", () => {
    expect(isFutureVersion({ schemaVersion: "3", subjects: {} })).toBe(true);
    expect(isFutureVersion({ schemaVersion: NaN, subjects: {} })).toBe(true);
    expect(isFutureVersion({ schemaVersion: null, subjects: {} })).toBe(true);
    expect(isFutureVersion("junk")).toBe(false);
    expect(isFutureVersion(null)).toBe(false);
  });

  it("normalizeDB 自己拒绝更高版本，不静默剥字段", () => {
    let threw = false;
    try {
      normalizeDB({ schemaVersion: 3, subjects: { s1: { future: 1 } } });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});

describe("normalizeSettings", () => {
  it("合法值原样保留", () => {
    expect(normalizeSettings({ theme: "dark", fontSize: "lg" })).toEqual({
      theme: "dark",
      fontSize: "lg",
      libShowHidden: false,
    });
  });

  it("缺字段 / 非对象回默认", () => {
    expect(normalizeSettings(null)).toEqual({ theme: "light", fontSize: "md", libShowHidden: false });
    expect(normalizeSettings("垃圾")).toEqual({ theme: "light", fontSize: "md", libShowHidden: false });
    expect(normalizeSettings({})).toEqual({ theme: "light", fontSize: "md", libShowHidden: false });
  });

  it("认不出的枚举值回默认，不连带拖坏另一个字段", () => {
    expect(normalizeSettings({ theme: "nonsense", fontSize: "sm" })).toEqual({
      theme: "light",
      fontSize: "sm",
      libShowHidden: false,
    });
    expect(normalizeSettings({ theme: 42, fontSize: "特大" })).toEqual({
      theme: "light",
      fontSize: "md",
      libShowHidden: false,
    });
  });

  it("卡库隐藏内容默认不显示（收成……）；只有明确 true 才露原文，旧存档缺键也回默认", () => {
    expect(normalizeSettings({}).libShowHidden).toBe(false);
    expect(normalizeSettings({ libShowHidden: false }).libShowHidden).toBe(false);
    expect(normalizeSettings({ libShowHidden: true }).libShowHidden).toBe(true);
    expect(normalizeSettings({ libShowHidden: "是" }).libShowHidden).toBe(false);
    expect(normalizeSettings({ libShowHidden: 1 }).libShowHidden).toBe(false);
  });
});

describe("normalizeViewState", () => {
  it("合法视图态原样保留", () => {
    const view = {
      current: { subjectId: "s1", chapterId: "c1", subMapId: "f1" },
      collapsed: { n1: true },
      selectedNodeId: "n1",
      notesView: "book",
      noteChapter: "ch1",
      mode: "review",
      pane: "note",
      railOpen: false,
      layoutMode: "down",
    };
    expect(normalizeViewState(view)).toEqual(view);
  });

  it("非对象 / 数组回默认", () => {
    const d = defaultViewState();
    for (const junk of [null, undefined, "x", 42, [], true]) {
      expect(normalizeViewState(junk)).toEqual(d);
    }
  });

  it("noteChapter 只认非空字符串，坏了回 null", () => {
    expect(normalizeViewState({ noteChapter: "ch1" }).noteChapter).toBe("ch1");
    for (const junk of [null, undefined, "", 42, {}, ["ch1"], true]) {
      expect(normalizeViewState({ noteChapter: junk }).noteChapter).toBe(null);
    }
    expect(defaultViewState().noteChapter).toBe(null);
  });

  it("current 坏掉时三格全 null，不把 null / 数组当对象往下读", () => {    const none = { subjectId: null, chapterId: null, subMapId: null };
    expect(normalizeViewState({ current: null }).current).toEqual(none);
    expect(normalizeViewState({ current: ["s1"] }).current).toEqual(none);
    expect(normalizeViewState({ current: { subjectId: 42, chapterId: {}, subMapId: "" } }).current).toEqual(none);
  });

  it("collapsed 只认 true：false / 数字 / 字符串全丢，别的字段不受牵连", () => {
    const view = normalizeViewState({
      collapsed: { a: true, b: false, c: 1, d: "true", e: null },
      mode: "review",
    });
    expect(view.collapsed).toEqual({ a: true });
    expect(view.mode).toBe("review");
    expect(normalizeViewState({ collapsed: null }).collapsed).toEqual({});
    expect(normalizeViewState({ collapsed: ["a"] }).collapsed).toEqual({});
  });

  it("collapsed 里的 __proto__ 键不会换掉原型", () => {
    const view = normalizeViewState(JSON.parse('{"collapsed":{"__proto__":{"polluted":true}}}'));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(view.collapsed["polluted"]).toBeUndefined();
  });

  it("枚举认不出回默认，railOpen / selectedNodeId 只认本类型", () => {
    const d = defaultViewState();
    const view = normalizeViewState({
      notesView: "x",
      mode: "复习",
      pane: "split",
      railOpen: "false",
      layoutMode: "spiral",
      selectedNodeId: 42,
    });
    expect(view.notesView).toBe(d.notesView);
    expect(view.mode).toBe(d.mode);
    expect(view.pane).toBe(d.pane);
    expect(view.railOpen).toBe(d.railOpen);
    expect(view.layoutMode).toBe(d.layoutMode);
    expect(view.selectedNodeId).toBe(null);
    expect(normalizeViewState({ railOpen: 0 }).railOpen).toBe(true);
  });
});

describe("pruneViewCollapsed", () => {
  function dbWithNodes(): DB {
    const db = emptyDB();
    const subject = emptySubject("s1", "政治");
    const chapter = emptyChapter("c1", "导论");
    chapter.map.nodes = [{ id: "n1", text: "主图", x: 0, y: 0 }];
    chapter.subMaps["f1"] = {
      id: "f1",
      name: "子图",
      owner: null,
      nodes: [{ id: "n2", text: "子图", x: 0, y: 0 }],
      links: [],
    };
    chapter.subMapOrder = ["f1"];
    subject.chapters["c1"] = chapter;
    subject.order = ["c1"];
    db.subjects["s1"] = subject;
    db.subjectOrder = ["s1"];
    return db;
  }

  it("主图、子图里还活着的折叠键保留，删掉的 / 从没有过的清掉", () => {
    const collapsed: Record<string, boolean> = {
      n1: true,
      n2: true,
      deleted: true,
      n3: false,
    };
    pruneViewCollapsed(dbWithNodes(), collapsed);
    expect(collapsed).toEqual({ n1: true, n2: true });
  });

  it("库全删光后折叠字典也清空", () => {
    const collapsed: Record<string, boolean> = { n1: true, n2: true };
    pruneViewCollapsed(emptyDB(), collapsed);
    expect(collapsed).toEqual({});
  });

  it("本来就空 / 库里没有节点时不炸", () => {
    const collapsed: Record<string, boolean> = {};
    pruneViewCollapsed(emptyDB(), collapsed);
    expect(collapsed).toEqual({});
    pruneViewCollapsed(dbWithNodes(), collapsed);
    expect(collapsed).toEqual({});
  });
});
