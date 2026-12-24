import {
  SNAPSHOT_HEAP_RATIO,
  UNDO_BUDGET_BYTES,
  UNDO_STEPS,
  type DbSizeState,
  freshDbBytes,
  markDbChanged,
  trimUndoStack,
} from "./undo.ts";

describe("trimUndoStack", () => {
  it("splice 一次到位与逐条 shift 的停止条件在极端浮点尺寸下完全一致", () => {
    const sizes = [0, 1, 123456.789, 1024 * 1024 * 1.0000003, 24 * 1024 * 1024 / 2.5 / 37];
    for (const bytes of sizes) {
      const a = Array.from({ length: 200 }, (_, i) => i);
      const b = a.slice();
      trimUndoStack(a, bytes);
      const stepBytes = bytes * SNAPSHOT_HEAP_RATIO;
      while (b.length > 1 && (b.length > UNDO_STEPS || b.length * stepBytes > UNDO_BUDGET_BYTES)) b.shift();
      expect(a).toEqual(b);
    }
  });
  it("小库只按步数封顶，保留最近 80 步", () => {
    const stack = Array.from({ length: 85 }, (_, i) => i);
    trimUndoStack(stack, 10_000);
    expect(stack.length).toBe(UNDO_STEPS);
    expect(stack[0]).toBe(5);
    expect(stack[stack.length - 1]).toBe(84);
  });

  it("大库先撞堆预算：按系数折算后从最老的丢", () => {
    const stack = Array.from({ length: 40 }, (_, i) => i);
    trimUndoStack(stack, 1024 * 1024);
    // 1MB JSON ≈ 2.5MB 堆/步，24MB 预算最多留 9 步
    const maxSteps = Math.floor(UNDO_BUDGET_BYTES / (1024 * 1024 * SNAPSHOT_HEAP_RATIO));
    expect(stack.length).toBe(maxSteps);
    expect(stack[stack.length - 1]).toBe(39);
  });

  it("库大到一步就超预算，仍留一步撤销", () => {
    const stack = [1, 2, 3];
    trimUndoStack(stack, 100 * 1024 * 1024);
    expect(stack).toEqual([3]);
  });

  it("字符数还没量过（0）时退回步数封顶", () => {
    const stack = Array.from({ length: 120 }, (_, i) => i);
    trimUndoStack(stack, 0);
    expect(stack.length).toBe(UNDO_STEPS);
    expect(stack[0]).toBe(40);
  });

  it("正好卡在预算线上不丢", () => {
    const perStepJson = 1024 * 1024;
    const maxSteps = Math.floor(UNDO_BUDGET_BYTES / (perStepJson * SNAPSHOT_HEAP_RATIO));
    const stack = Array.from({ length: maxSteps }, (_, i) => i);
    trimUndoStack(stack, perStepJson);
    expect(stack.length).toBe(maxSteps);
  });

  it("空栈 / 只有一步时不炸，也不清空", () => {
    const empty: number[] = [];
    trimUndoStack(empty, 100 * 1024 * 1024);
    expect(empty).toEqual([]);

    const one = [1];
    trimUndoStack(one, 100 * 1024 * 1024);
    expect(one).toEqual([1]);
  });
});

describe("库大小的新鲜度（撤销预算按改完的尺寸算）", () => {
  it("库没改过：直接用上次量的值，不再量一遍", () => {
    const state: DbSizeState = { bytes: 1000, stale: false };
    let calls = 0;
    const bytes = freshDbBytes(state, () => {
      calls += 1;
      return 9999;
    });
    expect(bytes).toBe(1000);
    expect(calls).toBe(0);
  });

  it("库改过了：现量一次，按改完的尺寸算", () => {
    const state: DbSizeState = { bytes: 1000, stale: false };
    markDbChanged(state);
    let calls = 0;
    const bytes = freshDbBytes(state, () => {
      calls += 1;
      return 4000;
    });
    expect(bytes).toBe(4000);
    expect(calls).toBe(1);
    expect(state.stale).toBe(false);
  });

  it("量过之后不重复量（没再改过就一直用这个值）", () => {
    const state: DbSizeState = { bytes: 1000, stale: false };
    markDbChanged(state);
    expect(freshDbBytes(state, () => 4000)).toBe(4000);
    let calls = 0;
    expect(
      freshDbBytes(state, () => {
        calls += 1;
        return 9999;
      }),
    ).toBe(4000);
    expect(calls).toBe(0);
  });

  it("库胀大之后裁剪按新尺寸收口：用旧尺寸会多留几步", () => {
    const state: DbSizeState = { bytes: 1024 * 1024, stale: false };
    const oldStack = Array.from({ length: 40 }, (_, i) => i);
    trimUndoStack(oldStack, state.bytes); // 按旧尺寸：1MB JSON ≈ 2.5MB 堆/步
    markDbChanged(state);
    const newStack = Array.from({ length: 40 }, (_, i) => i);
    trimUndoStack(newStack, freshDbBytes(state, () => 8 * 1024 * 1024)); // 改完是 8MB
    expect(newStack.length).toBeLessThan(oldStack.length);
    expect(oldStack.length).toBe(
      Math.floor(UNDO_BUDGET_BYTES / (1024 * 1024 * SNAPSHOT_HEAP_RATIO)),
    );
  });
});
