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

import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const filter = process.argv[2] ?? ".";
const TEST_TIMEOUT_MS = 10_000;

// ─────────────────────────── 迷你测试框架 ───────────────────────────
const state = { pass: 0, fail: 0, failures: [], currentSuite: [], pending: [], suitePending: [] };

export function describe(name, fn) {
  const suitePath = [...state.currentSuite, name];
  state.currentSuite.push(name);
  let result;
  try {
    result = fn();
  } catch (e) {
    state.currentSuite.pop();
    state.fail++;
    state.failures.push({ name: [...suitePath, "(suite crash)"].join(" › "), error: e });
    return;
  }
  // 异步 suite：体里的 it 可能晚于「断言排空」才注册，老写法会静默丢掉那些断言
  //（跑出来是全绿假象，最后 process.exit(0) 连带把没跑完的断言杀掉）。这里单独收一份，
  // 排空时先等 suite 跑完，再排它注册出来的 it。
  if (result && typeof result.then === "function") {
    state.suitePending.push(
      Promise.resolve(result)
        .catch((e) => {
          state.fail++;
          state.failures.push({ name: [...suitePath, "(suite crash)"].join(" › "), error: e });
        })
        .finally(() => {
          state.currentSuite.pop();
        }),
    );
    return;
  }
  state.currentSuite.pop();
}

export function it(name, fn) {
  const full = [...state.currentSuite, name].join(" › ");
  const pass = () => {
    state.pass++;
    process.stdout.write(`  \x1b[32m✓\x1b[0m ${name}\n`);
  };
  const fail = (e) => {
    state.fail++;
    state.failures.push({ name: full, error: e });
    process.stdout.write(`  \x1b[31m✗\x1b[0m ${name}\n`);
  };
  try {
    const r = fn();
    if (r && typeof r.then === "function") {
      const guarded = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`测试超时（超过 ${TEST_TIMEOUT_MS}ms）`)),
          TEST_TIMEOUT_MS,
        );
        Promise.resolve(r).then(
          (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          (e) => {
            clearTimeout(timer);
            reject(e);
          },
        );
      });
      state.pending.push(
        guarded.then(
          () => pass(),
          (e) => fail(e),
        ),
      );
      return;
    }
    pass();
  } catch (e) {
    fail(e);
  }
}

function deepEqual(a, b, seen = new Map()) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (a instanceof RegExp && b instanceof RegExp) return a.source === b.source && a.flags === b.flags;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  let seenB = seen.get(a);
  if (seenB?.has(b)) return true;
  if (!seenB) {
    seenB = new Set();
    seen.set(a, seenB);
  }
  seenB.add(b);
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i], seen)) return false;
    }
    return true;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !deepEqual(v, b.get(k), seen)) return false;
    }
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
    // 原始值集合直接按 SameValueZero 查表 O(n)；对象元素才退回逐项深比较（且一项只配对一次）
    let allPrimitive = true;
    for (const v of a) {
      if (v !== null && typeof v === "object") { allPrimitive = false; break; }
    }
    if (allPrimitive) {
      for (const v of a) if (!b.has(v)) return false;
      return true;
    }
    const pool = Array.from(b);
    for (const v of a) {
      let idx = pool.indexOf(v);
      if (idx < 0) {
        for (let i = 0; i < pool.length; i += 1) {
          if (deepEqual(v, pool[i], seen)) { idx = i; break; }
        }
      }
      if (idx < 0) return false;
      pool.splice(idx, 1);
    }
    return true;
  }
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k) && b[k] === undefined) return false;
    if (!deepEqual(a[k], b[k], seen)) return false;
  }
  return true;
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
      // 只在失败时 stringify：大对象断言以前每次通过也白白序列化两边两遍
      if (deepEqual(actual, expected)) return;
      const fmt = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
      assert(false, `期望 ${fmt(expected)}\n         实际 ${fmt(actual)}`);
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
        assert(!deepEqual(actual, expected), `期望不等于 ${JSON.stringify(expected)}`);
      },
      toContain(s) {
        assert(!String(actual).includes(s), `期望不包含 "${s}"，实际 "${actual}"`);
      },
    },
    toMatchObject(obj) {
      assert(
        matchObject(actual, obj),
        `期望至少包含 ${JSON.stringify(obj)}\n         实际 ${JSON.stringify(actual)}`,
      );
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

/**
 * 部分匹配：嵌套对象只比「期望里写了的那几项」
 *
 * vitest 的 toMatchObject 就是这个语义：期望 { a: { b: 1 } } 时，
 * 实际 { a: { b: 1, c: 2 } } 也算过（c 是额外的，不算不符）。
 * 数组则要长度一致、逐项部分匹配。
 */
function matchObject(actual, expected, seen = new Map()) {
  if (expected === null || typeof expected !== "object") return deepEqual(actual, expected);
  if (actual === null || typeof actual !== "object") return false;
  if (Array.isArray(expected) !== Array.isArray(actual)) return false;
  let seenB = seen.get(actual);
  if (seenB?.has(expected)) return true;
  if (!seenB) {
    seenB = new Set();
    seen.set(actual, seenB);
  }
  seenB.add(expected);
  if (Array.isArray(expected)) {
    if (actual.length !== expected.length) return false;
    return expected.every((v, i) => matchObject(actual[i], v, seen));
  }
  for (const [k, v] of Object.entries(expected)) {
    if (!(k in actual)) return false;
    if (!matchObject(actual[k], v, seen)) return false;
  }
  return true;
}

// ─────────────────────────── 发现并跑测试文件 ───────────────────────────
async function findTestFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (
        e.name === "node_modules" ||
        e.name === "dist" ||
        e.name === "android-app" ||
        e.name === "_shots" ||
        e.name === "录屏" ||
        e.name === "vibe_images" ||
        e.name.startsWith(".")
      ) {
        continue;
      }
      out.push(...(await findTestFiles(p)));
    } else if (e.name.endsWith(".test.ts")) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 命令行 filter → 要跑哪些测试文件
 *
 * 三种写法都认：
 *   目录      packages/core/src
 *   单个文件  packages/core/src/cloze/parse.test.ts
 *   通配      packages/core/src/**\/*.test.ts、**\/*.test.ts
 */
async function resolveFilterFiles(filterArg) {
  const target = join(ROOT, filterArg);
  const st = await stat(target).catch(() => null);
  if (st?.isFile()) {
    if (!target.endsWith(".test.ts")) {
      console.error(`指定的文件不是测试文件：${filterArg}`);
      process.exit(1);
    }
    return [target];
  }
  if (/[*?]/.test(filterArg)) {
    const prefix = filterArg.split(/[*?]/)[0];
    const base = prefix.endsWith("/") || prefix.endsWith("\\") ? prefix.slice(0, -1) : prefix;
    const all = await findTestFiles(join(ROOT, base || "."));
    const rel = (f) => relative(ROOT, f).split(/[\\/]/).join("/");
    const rx = globToRegExp(filterArg);
    return all.filter((f) => rx.test(rel(f)));
  }
  return findTestFiles(target);
}

/** 极简通配：`**` → 任意多层，`*` → 一层里任意字符，`?` → 一个字符 */
function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i += 1;
        if (pattern[i + 1] === "/" || pattern[i + 1] === "\\") i += 1;
      } else {
        out += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

globalThis.describe = describe;
globalThis.it = it;
globalThis.expect = expect;

let files = [];
try {
  files = await resolveFilterFiles(filter);
} catch (e) {
  console.error(`找不到测试（filter：${filter}）：${e.message}`);
  process.exit(1);
}
if (!files.length) {
  console.error(`没有找到测试文件（filter：${filter}）`);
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
  // 排空断言：异步 suite 先跑完，它里面注册的 it 才会进 pending
  while (state.suitePending.length > 0 || state.pending.length > 0) {
    const suites = state.suitePending.splice(0);
    if (suites.length > 0) await Promise.all(suites);
    const tests = state.pending.splice(0);
    if (tests.length > 0) await Promise.all(tests);
  }
  console.log("");
}

// ─────────────────────────── 汇总 ───────────────────────────
console.log("─".repeat(60));
if (state.fail) {
  console.log(`\n\x1b[31m失败 ${state.fail} 个，通过 ${state.pass} 个\x1b[0m\n`);
  for (const f of state.failures) {
    console.log(`\x1b[31m✗ ${f.name}\x1b[0m`);
    console.log(`  ${f.error?.stack ?? f.error?.message ?? f.error}\n`);
  }
  // 显式退出：测试可能残留定时器（例如保存重试），不能靠事件循环自然结束
  process.exit(1);
} else {
  console.log(`\n\x1b[32m全部通过：${state.pass} 个测试\x1b[0m\n`);
  process.exit(0);
}
