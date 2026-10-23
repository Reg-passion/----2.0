/**
 * 极简测试运行器 —— 不依赖任何第三方工具
 *
 * 为什么自己写：
 *   vitest 依赖 esbuild（spawn 子进程）+ tinypool（spawn worker），
 *   node --test 也默认 spawn 子进程 —— 在限制子进程的环境里全部 EPERM。
 *   这个运行器直接用 tsx/tsc 编译后的 ESM 在单进程内跑，零 spawn。
 *
 * 用法：
 *   node --experimental-strip-types run-tests.mjs
 *   node --experimental-strip-types run-tests.mjs packages/core/src/cloze
 */

import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const filter = process.argv[2] ?? "packages";

// ─────────────────────────── 迷你测试框架 ───────────────────────────
const state = { pass: 0, fail: 0, failures: [], currentSuite: [] };

export function describe(name, fn) {
  state.currentSuite.push(name);
  try {
    fn();
  } catch (e) {
    state.fail++;
    state.failures.push({ name: [...state.currentSuite, "(suite crash)"].join(" › "), error: e });
  } finally {
    state.currentSuite.pop();
  }
}

export function it(name, fn) {
  const full = [...state.currentSuite, name].join(" › ");
  try {
    const r = fn();
    if (r && typeof r.then === "function") throw new Error("不支持异步测试");
    state.pass++;
    process.stdout.write(`  \x1b[32m✓\x1b[0m ${name}\n`);
  } catch (e) {
    state.fail++;
    state.failures.push({ name: full, error: e });
    process.stdout.write(`  \x1b[31m✗\x1b[0m ${name}\n`);
  }
}

export function expect(actual) {
  const assert = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  return {
    toBe(expected) {
      assert(actual === expected, `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
    },
    toEqual(expected) {
      const a = JSON.stringify(actual);
      const b = JSON.stringify(expected);
      assert(a === b, `期望 ${b}\n         实际 ${a}`);
    },
    toHaveLength(n) {
      assert(actual?.length === n, `期望长度 ${n}，实际 ${actual?.length}`);
    },
    toContain(s) {
      assert(String(actual).includes(s), `期望包含 "${s}"，实际 "${actual}"`);
    },
    not: {
      toBe(expected) {
        assert(actual !== expected, `期望不等于 ${JSON.stringify(expected)}`);
      },
      toEqual(expected) {
        const a = JSON.stringify(actual);
        const b = JSON.stringify(expected);
        assert(a !== b, `期望不等于 ${b}`);
      },
      toContain(s) {
        assert(!String(actual).includes(s), `期望不包含 "${s}"，实际 "${actual}"`);
      },
    },
    toMatchObject(obj) {
      for (const [k, v] of Object.entries(obj)) {
        assert(
          JSON.stringify(actual?.[k]) === JSON.stringify(v),
          `字段 ${k} 期望 ${JSON.stringify(v)}，实际 ${JSON.stringify(actual?.[k])}`,
        );
      }
    },
    toBeLessThanOrEqual(n) {
      assert(actual <= n, `期望 ≤ ${n}，实际 ${actual}`);
    },
    toBeGreaterThan(n) {
      assert(actual > n, `期望 > ${n}，实际 ${actual}`);
    },
    toBeUndefined() {
      assert(actual === undefined, `期望 undefined，实际 ${JSON.stringify(actual)}`);
    },
    toBeDefined() {
      assert(actual !== undefined, `期望非 undefined，实际 undefined`);
    },
    toBeTruthy() {
      assert(Boolean(actual), `期望真值，实际 ${JSON.stringify(actual)}`);
    },
    toBeFalsy() {
      assert(!actual, `期望假值，实际 ${JSON.stringify(actual)}`);
    },
    toBeLessThan(n) {
      assert(actual < n, `期望 < ${n}，实际 ${actual}`);
    },
    toBeGreaterThanOrEqual(n) {
      assert(actual >= n, `期望 ≥ ${n}，实际 ${actual}`);
    },
    toBeLessThanOrEqual(n) {
      assert(actual <= n, `期望 ≤ ${n}，实际 ${actual}`);
    },
  };
}

// ─────────────────────────── 发现并跑测试文件 ───────────────────────────
async function findTestFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      out.push(...(await findTestFiles(p)));
    } else if (e.name.endsWith(".test.ts")) {
      out.push(p);
    }
  }
  return out;
}

globalThis.describe = describe;
globalThis.it = it;
globalThis.expect = expect;

const files = await findTestFiles(join(ROOT, filter));
if (!files.length) {
  console.error(`没有找到测试文件（目录：${filter}）`);
  process.exit(1);
}

console.log(`\n\x1b[1m发现 ${files.length} 个测试文件\x1b[0m\n`);

for (const f of files) {
  console.log(`\x1b[36m${relative(ROOT, f)}\x1b[0m`);
  try {
    await import(pathToFileURL(f).href);
  } catch (e) {
    state.fail++;
    state.failures.push({ name: relative(ROOT, f), error: e });
    console.log(`  \x1b[31m✗ 文件加载失败\x1b[0m`);
  }
  console.log("");
}

// ─────────────────────────── 汇总 ───────────────────────────
console.log("─".repeat(60));
if (state.fail) {
  console.log(`\n\x1b[31m失败 ${state.fail} 个，通过 ${state.pass} 个\x1b[0m\n`);
  for (const f of state.failures) {
    console.log(`\x1b[31m✗ ${f.name}\x1b[0m`);
    console.log(`  ${f.error?.message ?? f.error}\n`);
  }
  // 显式退出：测试可能残留定时器（例如保存重试），不能靠事件循环自然结束
  process.exit(1);
} else {
  console.log(`\n\x1b[32m全部通过：${state.pass} 个测试\x1b[0m\n`);
  process.exit(0);
}
