import { createHistoryController } from "./historyController.ts";
import { createStore } from "../../../packages/core/src/store/createStore.ts";
import { emptyDB, emptySubject, emptyChapter } from "../../../packages/core/src/model/db.ts";
import { createNote, createCard } from "../../../packages/core/src/notes/notes.ts";
import type { ViewState } from "../../../packages/core/src/model/db.ts";

function makeFixture() {
  const db = emptyDB();
  const s1 = emptySubject("s1", "政治");
  const ch1 = emptyChapter("c1", "第一章");
  ch1.map.nodes.push({ id: "n1", text: "节点原文", x: 0, y: 0 } as never);
  s1.chapters.c1 = ch1;
  s1.order = ["c1"];
  const note = createNote("随身记");
  note.cards.push(createCard("问甲", "答甲"));
  s1.notes[note.id] = note;
  const s2 = emptySubject("s2", "英语");
  const note2 = createNote("随身记");
  note2.cards.push(createCard("Q", "A"));
  s2.notes[note2.id] = note2;
  db.subjects = { s1, s2 };
  db.subjectOrder = ["s1", "s2"];

  const dbStore = createStore(db);
  const viewStore = createStore({
    current: { subjectId: "s1", chapterId: "c1", subMapId: null },
    collapsed: {} as Record<string, true>,
    pane: "map",
  } as unknown as ViewState);

  const scheduled: string[] = [];
  const calls = { ensure: 0, reviewUndo: 0, flush: 0, interceptReview: false };
  const ctrl = createHistoryController({
    dbStore,
    viewStore,
    activeUndoScope: () => (viewStore.get().pane === "note" ? "note" : "map"),
    batchRender: (run) => run(),
    saver: { schedule: (key) => { scheduled.push(key); } },
    ensureSelection: () => { calls.ensure++; },
    noteView: {
      undoReviewJudgment: () => {
        calls.reviewUndo++;
        if (!calls.interceptReview) return false;
        calls.interceptReview = false;
        return true; // 本次拦截（模拟正在回炉撤销判分），之后放行内容撤销
      },
      isReviewing: () => false,
      flush: () => { calls.flush++; },
    },
  });
  return { dbStore, ctrl, scheduled, calls };
}

describe("createHistoryController 撤销/重做与写库收口（从 boot 抽出）", () => {
  it("空操作 recipe 不改 state 引用、不入历史、不触发落盘调度", () => {
    const { dbStore, ctrl, scheduled } = makeFixture();
    const before = dbStore.get();
    const ok = ctrl.mutateDB(() => {});
    expect(ok).toBe(false);
    expect(dbStore.get()).toBe(before);
    expect(scheduled).toEqual([]);
    expect(ctrl.undoStacks.map).toHaveLength(0);
  });

  it("record=true 一步入撤销；回炉判分撤销优先拦截一次后，普通撤销/重做精确还原", () => {
    const { dbStore, ctrl, scheduled, calls } = makeFixture();
    calls.interceptReview = true;
    ctrl.mutateDB((d) => { d.subjects.s1!.chapters.c1!.map.nodes[0]!.text = "改过节点"; });
    expect(ctrl.undoStacks.map).toHaveLength(1);
    expect(scheduled).toContain("db");

    ctrl.undo();
    expect(calls.reviewUndo).toBe(1); // 第一次被回炉判分撤销吃掉
    expect(dbStore.get().subjects.s1!.chapters.c1!.map.nodes[0]!.text).toBe("改过节点");

    ctrl.undo();
    expect(calls.reviewUndo).toBe(2);
    expect(calls.flush).toBeGreaterThan(0);
    expect(calls.ensure).toBeGreaterThan(0);
    expect(dbStore.get().subjects.s1!.chapters.c1!.map.nodes[0]!.text).toBe("节点原文");

    ctrl.redo();
    expect(dbStore.get().subjects.s1!.chapters.c1!.map.nodes[0]!.text).toBe("改过节点");
  });

  it("传 subjectId 的局部克隆：只改目标科卡本，其他科引用不变，撤销快照不被污染", () => {
    const { dbStore, ctrl } = makeFixture();
    const s2Before = dbStore.get().subjects.s2;
    const noteId = Object.keys(dbStore.get().subjects.s1!.notes)[0]!;

    ctrl.mutateDB((d) => {
      d.subjects.s1!.notes[noteId]!.cards[0]!.answer = "第一次改";
    }, true, { subjectId: "s1", overviewSync: false });
    expect(dbStore.get().subjects.s2).toBe(s2Before); // 其他学科引用原样保留

    ctrl.mutateDB((d) => {
      d.subjects.s1!.notes[noteId]!.cards[0]!.answer = "第二次改";
    }, false, { subjectId: "s1", overviewSync: false });

    // 撤销第一次入栈的那步：回到最初答案
    ctrl.undo();
    expect(dbStore.get().subjects.s1!.notes[noteId]!.cards[0]!.answer).toBe("答甲");
  });
});
