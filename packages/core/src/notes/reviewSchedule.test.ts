import {
  REVIEW_STEPS_DAYS,
  addDaysToDayStr,
  applyReviewResult,
  countCardsDueByDay,
  emptyReviewBook,
  enrollCards,
  formatDay,
  isDueToday,
  isValidDayStr,
  mergeReviewBooks,
  normalizeReviewBook,
  normalizeReviewPrefs,
  selectNewCardIdsToEnroll,
  restoreReviewEntry,
  selectDueCardIds,
  summarizeReviewScope,
  selectStuckCardIds,
  todayDayStr,
  unenrolledCardIds,
} from "./reviewSchedule.ts";
import { createCard } from "./notes.ts";
import {
  createReviewQueue,
  currentReviewCardId,
  isQueueFinished,
  pruneReviewQueue,
  reviewQueueProgress,
  stepReviewQueue,
} from "./studySession.ts";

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
    const c4 = { ...createCard(), id: "c4" };
    expect(summarizeReviewScope(book, [c1, c2, c3, c4], "2026-12-25")).toEqual({
      due: selectDueCardIds(book, [c1, c2, c3, c4], "2026-12-25").length,
      stuck: selectStuckCardIds(book, [c1, c2, c3, c4]).length,
      unenrolled: unenrolledCardIds(book, [c1, c2, c3, c4]).length,
    });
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

  it("pruneReviewQueue 剔除中途被删的卡：当前卡、当前位置与统计保持一致", () => {
    let q = createReviewQueue(["a", "b", "c", "d"]);
    q = stepReviewQueue(q, "a", "known"); // index 1，当前 b
    // 删掉排在已答位置之前的 a 与后面的 d：当前仍应是 b，且 currentReviewCardId 一致
    const p1 = pruneReviewQueue(q, new Set(["b", "c"]));
    expect(p1.index).toBe(0);
    expect(currentReviewCardId(p1)).toBe("b");
    expect(p1.ids).toEqual(["b", "c"]);

    // 删掉当前卡 b：直接落到原下一张 c 上，绝不串到别的卡
    const p2 = pruneReviewQueue(q, new Set(["a", "c", "d"]));
    expect(currentReviewCardId(p2)).toBe("c");
    expect(p2.index).toBe(1);

    // 不删任何东西返回原对象引用（不制造无意义渲染）
    expect(pruneReviewQueue(q, new Set(["a", "b", "c", "d"]))).toBe(q);
  });

  it("restoreReviewEntry 支持撤销：恢复旧排期、未入池的删掉新增项、不改动原簿", () => {
    let book = emptyReviewBook();
    book = applyReviewResult(book, "newCard", "known", "2026-12-25");
    expect(book.items.newCard).toBeDefined();
    const undone = restoreReviewEntry(book, "newCard", undefined);
    expect(undone.items.newCard).toBeUndefined();
    expect(Object.keys(undone.items)).toHaveLength(0);
    expect(book.items.newCard).toBeDefined(); // 原簿不动

    const prev = { level: 2, due: "2026-12-30", lastDay: "2026-12-23", stuck: 1 };
    book = applyReviewResult(book, "old", "stuck", "2026-12-25");
    const back = restoreReviewEntry(book, "old", prev);
    expect(back.items.old).toEqual(prev);
    expect(back.items.old).not.toBe(prev); // 克隆一份，外部改不到簿里

    // __proto__ 这类原型键不进 items，不污染原型
    const polluted = normalizeReviewBook(JSON.parse('{"items":{"__proto__":{"level":1,"due":"2026-12-25"}}}'));
    expect(Object.prototype.hasOwnProperty.call(polluted.items, "__proto__")).toBe(false);
  });

  it("mergeReviewBooks 可交换、幂等：due 取早、lastDay 取晚、卡壳回退项优先且不丢卡壳计数", () => {
    const a = normalizeReviewBook({
      items: {
        onlyA: { level: 3, due: "2026-12-28", lastDay: "2026-12-13", stuck: 0 },
        both: { level: 4, due: "2027-01-05", lastDay: "2026-12-06", stuck: 0 },
      },
    });
    const b = normalizeReviewBook({
      items: {
        onlyB: { level: 0, due: "2026-12-24", lastDay: "2026-12-23", stuck: 1 },
        both: { level: -1, due: "2026-12-25", lastDay: "2026-12-24", stuck: 2 },
      },
    });
    const ab = mergeReviewBooks(a, b);
    expect(ab).toEqual(mergeReviewBooks(b, a));
    expect(mergeReviewBooks(ab, ab)).toEqual(ab);
    expect(ab.items.both).toEqual({ level: -1, due: "2026-12-25", lastDay: "2026-12-24", stuck: 2 });
    expect(Object.keys(ab.items).sort()).toEqual(["both", "onlyA", "onlyB"]);
    expect(a.items.both!.due).toBe("2027-01-05"); // 原簿不被修改
  });

  it("retryGap 可选重考间隔：默认回队尾不变；隔 N 张插入位置正确、每张最多重考 1 次、不改原队列", () => {
    const base = createReviewQueue(["a", "b", "c", "d", "e"]);
    // 默认 / -1：回队尾
    const endQ = stepReviewQueue(base, "a", "stuck", -1);
    expect(endQ.ids).toEqual(["a", "b", "c", "d", "e", "a"]);
    expect(base.ids).toEqual(["a", "b", "c", "d", "e"]); // 原对象不被修改

    // 隔 2 张：a 卡壳 → 下一个出 b，再 c、d，第 4 个才重考 a（中间隔着 b/c/d 3 张? 核对位置）
    // insertAt = index(0) + 1 + gap(2) = 3 → [a,b,c,a,d,e]，下标 1=b、2=c、3=a：中间隔 b、c 两张！
    let gap2 = stepReviewQueue(base, "a", "stuck", 2);
    expect(gap2.ids).toEqual(["a", "b", "c", "a", "d", "e"]);
    expect(currentReviewCardId(gap2)).toBe("b");
    gap2 = stepReviewQueue(gap2, "b", "known", 2);
    expect(currentReviewCardId(gap2)).toBe("c");
    gap2 = stepReviewQueue(gap2, "c", "known", 2);
    expect(currentReviewCardId(gap2)).toBe("a");
    // 重考时又卡壳不再二次追加
    const again = stepReviewQueue(gap2, "a", "stuck", 2);
    expect(again.ids).toEqual(["a", "b", "c", "a", "d", "e"]);

    // 隔 0 张 = 紧接着下一张就重考
    const gap0 = stepReviewQueue(base, "a", "stuck", 0);
    expect(gap0.ids).toEqual(["a", "a", "b", "c", "d", "e"]);
    expect(currentReviewCardId(gap0)).toBe("a");

    // 剩余卡不够隔 N 张时自然落在队尾；非法 NaN 回落队尾
    const shortQ = stepReviewQueue(createReviewQueue(["x", "y"]), "x", "stuck", 5);
    expect(shortQ.ids).toEqual(["x", "y", "x"]);
    const nanQ = stepReviewQueue(createReviewQueue(["x", "y"]), "x", "stuck", Number.NaN);
    expect(nanQ.ids).toEqual(["x", "y", "x"]);
  });

  it("normalizeReviewPrefs 容错坏值并夹取整数范围", () => {
    expect(normalizeReviewPrefs(undefined)).toEqual({ retryGap: -1 });
    expect(normalizeReviewPrefs({ retryGap: "3" })).toEqual({ retryGap: -1 });
    expect(normalizeReviewPrefs({ retryGap: 2.8 })).toEqual({ retryGap: 2 });
    expect(normalizeReviewPrefs({ retryGap: -99 })).toEqual({ retryGap: -1 });
    expect(normalizeReviewPrefs({ retryGap: 99 })).toEqual({ retryGap: 10 });
    expect(normalizeReviewPrefs(null)).toEqual({ retryGap: -1 });
  });

  it("selectNewCardIdsToEnroll 按星标优先限量且跳过已入池；countCardsDueByDay 算明天预计到期量", () => {
    const cs = [
      { ...createCard(), id: "plain" },
      { ...createCard(), id: "s1", star: 1 as const },
      { ...createCard(), id: "s2", star: 2 as const },
      { ...createCard(), id: "already", star: 2 as const },
    ];
    const book = enrollCards(emptyReviewBook(), ["already"], "2026-12-20");
    expect(selectNewCardIdsToEnroll(book, cs, 2)).toEqual(["s2", "s1"]);
    expect(selectNewCardIdsToEnroll(book, cs).sort()).toEqual(["plain", "s1", "s2"]);
    const tomorrow = addDaysToDayStr("2026-12-25", 1);
    expect(countCardsDueByDay(book, cs, tomorrow)).toBe(1); // already 的 due 是 12-20 ≤ 明天
  });
});
