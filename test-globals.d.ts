// 测试运行器全局声明
// 本项目不用 vitest / node:test（沙箱里它们都要 spawn 子进程，会 EPERM），
// 改用 run-tests.mjs 提供的全局 describe / it / expect。
declare global {
  function describe(name: string, fn: () => void): void;
  function it(name: string, fn: () => void | Promise<void>): void;
  function expect(actual: unknown): {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toHaveLength(n: number): void;
    toContain(s: string): void;
    not: {
      toBe(expected: unknown): void;
      toEqual(expected: unknown): void;
      toContain(s: string): void;
    };
    toMatchObject(obj: Record<string, unknown>): void;
    toBeLessThanOrEqual(n: number): void;
    toBeGreaterThan(n: number): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeLessThan(n: number): void;
    toBeGreaterThanOrEqual(n: number): void;
  };
}

export {};
