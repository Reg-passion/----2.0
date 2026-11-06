import {
  SNAPSHOT_HEAP_RATIO,
  UNDO_BUDGET_BYTES,
  UNDO_STEPS,
  trimUndoStack,
} from "./undo.ts";

describe("trimUndoStack", () => {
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
