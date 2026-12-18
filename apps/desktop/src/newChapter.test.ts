import { emptyDB, emptySubject } from "../../../packages/core/src/model/db.ts";
import { addChapterToSubject } from "./newChapter.ts";

describe("addChapterToSubject（新建章：建出来了没有 + 该不该切作用域）", () => {
  it("学科在：章建出来挂到学科下面，并给出新章的作用域", () => {
    const db = emptyDB();
    db.subjects["s1"] = emptySubject("s1", "政治");
    const scope = addChapterToSubject(db, "s1", "c1", "导论");
    expect(scope).toEqual({ subjectId: "s1", chapterId: "c1", subMapId: null });
    expect(db.subjects["s1"]?.order).toEqual(["c1"]);
    expect(db.subjects["s1"]?.chapters["c1"]?.name).toBe("导论");
  });

  it("早退：那一科已经不在库里了 → 库里一个字都不加，也不给作用域", () => {
    const db = emptyDB();
    const scope = addChapterToSubject(db, "s1", "c1", "导论");
    // 没有作用域 = 调用方整体不动：不切作用域（切了就是指向一个不存在的学科）
    expect(scope).toBe(null);
    expect(db.subjects["s1"]).toBe(undefined);
    expect(db.subjectOrder).toEqual([]);
  });

  it("早退：别的学科还在，但新章不会被挂到别科下面", () => {
    const db = emptyDB();
    db.subjects["s2"] = emptySubject("s2", "历史");
    const scope = addChapterToSubject(db, "s1", "c1", "导论");
    expect(scope).toBe(null);
    expect(db.subjects["s2"]?.order).toEqual([]);
    expect(Object.keys(db.subjects["s2"]?.chapters ?? {})).toEqual([]);
  });
});
