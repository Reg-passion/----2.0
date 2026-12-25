import {
  REVIEW_STEPS_DAYS,
  addDaysToDayStr,
  applyReviewResult,
  emptyReviewBook,
  enrollCards,
  formatDay,
  isDueToday,
  isValidDayStr,
  normalizeReviewBook,
  selectDueCardIds,
  selectStuckCardIds,
  todayDayStr,
  unenrolledCardIds,
} from "./reviewSchedule.ts";
import { createCard } from "./notes.ts";
import { createReviewQueue, isQueueFinished, reviewQueueProgress, stepReviewQueue } from "./studySession.ts";

describe("日期工具：本地日历日串与跨月跨年", () => {
  it("formatDay 用本地年月日，不受 UTC 影响", () => {
    const d = new Date(2026, 11, 25, 7, 30, 0); // 2026-12-25 07:30 本地时间
    expect(formatDay(d)).toBe("2026-12-25");
    expect(todayDayStr(d)).toBe("2026-12-25");
  });

  it("addDaysToDayStr 跨月、跨年、闰年正确", () => {
    expect(addDaysToDayStr("2026-12-25", 1)).toBe("2026-12-26");
    expect(addDaysToDayStr("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDayStr("2027-02-28", 1)).toBe("2027-03-01");
    expect(addDaysToDayStr("2028-02-28", 1)).toBe("2028-02-29"); // 2028 闰年
  });

  it("isValidDayStr 拒绝假日期与坏格式", () => {
    expect(isValidDayStr("2027-02-30")).toBe(false);
    expect(isValidDayStr("2027-13-01")).toBe(false);
    expect(isValidDayStr("2027/01/01")).toBe(false);
    expect(isValidDayStr("2027-01-01")).toBe(true);
  });
});

describe("排期阶梯与 1-3-7-15（封顶30天）", () => {
  const today = "2026-12-25";
  it("首次想起来了 → 明天；再连续想起来 → 3天 / 7天 / 15天 / 30天后并封顶", () => {
    let book = enrollCards(emptyReviewBook(), ["c1"], today, "today");
    const daysSeen: number[] = [];
    for (let round = 0; round < 6; round++) {
      const before = book.items.c1!;
      book = applyReviewResult(book, "c1", "known", before.due);
      const e = book.items.c1!;
      const spanDays = Math.round((new Date(e.due).getTime() - new Date(before.due).getTime()) / 86400000);
      daysSeen.push(spanDays);
    }
    // 入池 today，第1次在 due(today) 点想起来了 → due 变 today+1（差1天）；后续 3/7/15/30/30
    expect(daysSeen).toEqual([1, 3, 7, 15, 30, 30]);
  });

  it("卡壳了 → 明天到期、level 回 -1、stuck+1；之后想起来 1 次走出顽固池（阶梯重新从1天走）", () => {
    let book = enrollCards(emptyReviewBook(), ["c1"], today, "today");
    book = applyReviewResult(book, "c1", "known", today); // level 0, stuck 0
    expect(book.items.c1!.level).toBe(0);
    book = applyReviewResult(book, "c1", "stuck", today);
    expect(book.items.c1!.stuck).toBe(1);
    expect(book.items.c1!.level).toBe(-1);
    expect(book.items.c1!.due).toBe("2026-12-26");
    expect(book.items.c1!.lastDay).toBe(today);
    expect(isDueToday(book.items.c1, today)).toBe(false); // 今天刚卡壳处理过，不再重复出现在今日自动到期
    expect(selectStuckCardIds(book, [createCard("", "", "basic")].map((c) => ({ ...c, id: "c1" })))).toEqual(["c1"]);

    // 明天想起来 → stuck 回到 0（出顽固池），due 为明天+1天
    const t2 = "2026-12-26";
    book = applyReviewResult(book, "c1", "known", t2);
    expect(book.items.c1!.stuck).toBe(0);
    expect(selectStuckCardIds(book, [{ ...createCard(), id: "c1" }])).toHaveLength(0);
    expect(book.items.c1!.due).toBe("2026-12-27");
  });

  it("同一卡连续卡壳 2 次进顽固池，需要想起来 2 次才完全走出", () => {
    let book = enrollCards(emptyReviewBook(), ["c1"], today, "today");
    book = applyReviewResult(book, "c1", "stuck", today);
    book = applyReviewResult(book, "c1", "stuck", "2026-12-26");
    expect(book.items.c1!.stuck).toBe(2);
    book = applyReviewResult(book, "c1", "known", "2026-12-27");
    expect(book.items.c1!.stuck).toBe(1);
    book = applyReviewResult(book, "c1", "known", "2026-12-28");
    expect(book.items.c1!.stuck).toBe(0);
  });
});

describe("入池幂等与队列选择排序", () => {
  it("enrollCards 幂等：已入池的卡重复加入不重置 due/level/stuck", () => {
    let book = enrollCards(emptyReviewBook(), ["a"], "2026-12-20", "today");
    book = applyReviewResult(book, "a", "known", "2026-12-20");
    const snapshot = JSON.stringify(book);
    book = enrollCards(book, ["a", "b"], "2026-12-25", "today");
    expect(JSON.stringify(book.items.a)).toBe(JSON.stringify(JSON.parse(snapshot).items.a));
    expect(book.items.b).toBeTruthy();
  });

  it("selectDueCardIds 过滤未来到期与已处理，过期早的在前；支持 chapterId 筛选", () => {
    let book = emptyReviewBook();
    const c1 = { ...createCard(), id: "c1", chapterId: "chA" };
    const c2 = { ...createCard(), id: "c2", chapterId: "chA" };
    const c3 = { ...createCard(), id: "c3", chapterId: "chB" };
    book.items.c1 = { level: 0, due: "2026-12-20", lastDay: "2026-12-19", stuck: 0 }; // 过期5天
    book.items.c2 = { level: 0, due: "2026-12-23", lastDay: "2026-12-20", stuck: 2 }; // 过期2天
    book.items.c3 = { level: 0, due: "2026-12-24", lastDay: "2026-12-23", stuck: 0 }; // 过期1天 chB

    expect(selectDueCardIds(book, [c1, c2, c3], "2026-12-25")).toEqual(["c1", "c2", "c3"]);
    expect(selectDueCardIds(book, [c1, c2, c3], "2026-12-25", "chA")).toEqual(["c1", "c2"]);
    // 早于所有到期日（最早是 12-20，取 12-19）→ 到期为空
    expect(selectDueCardIds(book, [c1, c2, c3], "2026-12-19")).toEqual([]);
    expect(unenrolledCardIds(book, [c1, c2, { ...createCard(), id: "c4" }])).toEqual(["c4"]);
  });

  it("normalizeReviewBook 容错坏结构、非法日期并夹取 level 范围", () => {
    expect(normalizeReviewBook(null).items).toEqual({});
    expect(normalizeReviewBook("abc").items).toEqual({});
    const b = normalizeReviewBook({
      items: {
        ok: { level: 99, due: "2027-01-01", lastDay: "bad", stuck: -5 },
        badDate: { level: 1, due: "2027-02-30", stuck: 0 },
        noDue: { level: 1 },
      },
    });
    expect(b.items.badDate).toBeUndefined();
    expect(b.items.noDue).toBeUndefined();
    expect(b.items.ok).toEqual({ level: REVIEW_STEPS_DAYS.length - 1, due: "2027-01-01", lastDay: "", stuck: 0 });
  });
});

describe("studySession 回炉队列推进状态机", () => {
  it("想起来了直接推进；卡壳追加到队尾重考一次；整轮最终能正常完成", () => {
    let q = createReviewQueue(["a", "b", "c"]);
    expect(reviewQueueProgress(q).current).toBe(1);
    q = stepReviewQueue(q, "a", "known"); // 过 a → 到 b
    expect(q.ids).toEqual(["a", "b", "c"]);
    q = stepReviewQueue(q, "b", "stuck"); // b 卡壳 → 末尾多一个 b，到 c
    expect(q.ids).toEqual(["a", "b", "c", "b"]);
    expect(isQueueFinished(q)).toBe(false);
    q = stepReviewQueue(q, "c", "known"); // 过 c → 到重考的 b
    expect(q.ids[q.index]).toBe("b");
    q = stepReviewQueue(q, "b", "stuck"); // 重考的 b 又卡壳 → 不再二次追加！
    expect(q.ids).toEqual(["a", "b", "c", "b"]);
    expect(isQueueFinished(q)).toBe(true);
    expect(q.knownCount).toBe(2);
    expect(q.stuckCount).toBe(2);
    expect(reviewQueueProgress(q).current).toBe(4);
  });

  it("全部一次过：不追加，步数等于初始卡数后 isQueueFinished", () => {
    let q = createReviewQueue(["x", "y"]);
    q = stepReviewQueue(q, "x", "known");
    expect(isQueueFinished(q)).toBe(false);
    q = stepReviewQueue(q, "y", "known");
    expect(isQueueFinished(q)).toBe(true);
    expect(q.knownCount).toBe(2);
    expect(q.stuckCount).toBe(0);
  });
});
