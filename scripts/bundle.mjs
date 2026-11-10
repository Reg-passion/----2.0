import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 零依赖 ESM 单文件打包
 *
 * 为什么手写而不上 esbuild/rollup：
 *   这台机器完全离线（registry.npmjs.org 连 HEAD 都连不上），装不了任何打包器；
 *   而项目又规定构建不许 spawn 子进程。所以只能自己把 tsc 产物拼成一个文件。
 *
 * 为什么敢这么简单 —— 先扫过一遍 dist/web 的真实形态，四条前提都成立：
 *   1. 只有 `import { a, b } from "./x.js"` 一种导入（65 单行 + 1 跨行），没有 default、没有 `* as ns`；
 *   2. 只有 `export function/const/class/async function` 加一个 `export { normalizeCards }`，
 *      没有 `export default`、没有 `export * from`、没有动态 import()；
 *   3. 依赖图零循环、最大深度 2；
 *   4. 跨模块的顶层重名只有 3 个（PHONE_MEDIA / notebookOf / walkSubjectNodes），
 *      都是各模块私有的同名副本 —— 这一点恰好说明「扁平拼接」是不安全的，所以下面用每模块一个函数作用域。
 *   任何一条被推翻（比如以后出现 `export * from`、default 导出或循环依赖），构建会直接报错退出，
 *   不会悄悄产出语义不同的包。
 *
 * 产出的 bundle.js 是普通 <script>（不是 module）：省掉模块图解析，
 * 手机上首屏从「36 个文件、2~3 级串行瀑布」变成一次请求、一次解析。
 *
 * 求值顺序：拓扑序（依赖先于使用者）生成函数，再按同一个顺序依次调用 —— 与浏览器的
 * 模块求值顺序一致，所以顶层副作用（如建表、注册）的先后不会变。
 */

const ROOT = process.cwd();
const DIST = join(ROOT, "dist/web");
const ENTRY = "apps/desktop/src/main.js";

/** 跨行的 `import { ... } from "./x.js"`（含尾逗号、换行缩进） */
const IMPORT_RE = /^[ \t]*import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?[ \t]*$/gm;
/** 裸副作用导入：`import "./x.js"` */
const SIDE_EFFECT_RE = /^[ \t]*import\s*["']([^"']+)["'];?[ \t]*$/gm;
/** default / 命名空间导入 —— 一旦出现就必须走真正的打包器 */
const UNSUPPORTED_IMPORT_RE = /^[ \t]*import\s+(?:\*\s+as\s+\w+|\w+)\s*(?:,\s*\{[^}]*\}\s*)?from\s*["']/m;
/**
 * `export const x` / `export function f` / `export class C` / `export async function g`
 * 分组：1 = 缩进，2 = 声明名
 *
 * 剥的时候只删 `export ` 这个前缀（含其后的空白），关键字和名字原样留着：
 * 之前试过把关键字一起换成 `$1$2`，结果 `function emptyMapDoc` 变成 `emptyMapDoc(`，语法直接崩。
 */
const EXPORT_DECL_RE = /^([ \t]*)export\s+(?=(?:const|let|var|class|async\s+function|function)\b)/gm;
/** 用来看「这个模块导出了哪些名字」，只在统计导出表时用 */
const EXPORT_NAME_RE =
  /^[ \t]*export\s+(?:(?:const|let|var|class)\s+|(?:async\s+)?function\s*\*?\s*)([\w$]+)/gm;
/** `export { a, b as c };` 聚合导出 */
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([^}]*)\};?[ \t]*$/gm;
/** 任何其它 export 形态都拒绝 */
const OTHER_EXPORT_RE = /^[ \t]*export\s+(?:default|\*)/m;
const DYNAMIC_IMPORT_RE = /(?:^|[^.\w$])import\s*\(/m;

function readModule(rel) {
  const abs = join(DIST, rel);
  if (!existsSync(abs)) throw new Error(`[bundle] 找不到模块：${rel}`);
  return readFileSync(abs, "utf8");
}

/**
 * 解析 import 的具名列表
 *
 * ★ 必须先剥注释：tsc 会把跨行 import 原样输出，而源码里允许在花括号中间夹一行 `//` 说明
 * （main.js 导入 notes.js 那条就有「boot() 里已有删导图章的 deleteChapter…」）。
 * 不剥的话注释会被原样抄进 `const { a, b, // 注释 }`，把后面半串名字全注释掉 —— 实测就是这么炸的：
 * KEYS 变成 undefined，boot() 里 `KEYS.db` 直接 TypeError。
 */
function parseNames(list) {
  const noComment = list.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  return noComment
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const parts = s.split(/\s+as\s+/);
      return { imported: parts[0].trim(), local: (parts[1] ?? parts[0]).trim() };
    });
}
function importsOf(rel, src) {
  const out = [];
  IMPORT_RE.lastIndex = 0;
  for (const m of src.matchAll(IMPORT_RE)) {
    const target = posix.normalize(posix.join(posix.dirname(rel), m[2]));
    out.push({ target, names: parseNames(m[1]) });
  }
  SIDE_EFFECT_RE.lastIndex = 0;
  for (const m of src.matchAll(SIDE_EFFECT_RE)) {
    const target = posix.normalize(posix.join(posix.dirname(rel), m[1]));
    if (!out.some((x) => x.target === target)) out.push({ target, names: [] });
  }
  return out;
}

/** 收集本模块自己声明的导出名：`export function f` / `export const X` / `export { a, b as c }` */
function exportsOf(src) {
  const names = new Set();
  EXPORT_NAME_RE.lastIndex = 0;
  for (const m of src.matchAll(EXPORT_NAME_RE)) names.add(m[1]);
  EXPORT_LIST_RE.lastIndex = 0;
  for (const m of src.matchAll(EXPORT_LIST_RE)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t) continue;
      const as = t.split(/\s+as\s+/);
      names.add((as[1] ?? as[0]).trim());
    }
  }
  return [...names];
}

/** 拓扑排序：依赖排在使用者前面。DFS 顺带查环。 */
function topoSort(entry) {
  const order = [];
  const state = new Map();
  const stack = [];

  function visit(rel) {
    const st = state.get(rel);
    if (st === 2) return;
    if (st === 1) {
      const cycle = [...stack.slice(stack.indexOf(rel)), rel].join(" → ");
      throw new Error(`[bundle] 发现循环依赖，需要真正的打包器：${cycle}`);
    }
    const src = readModule(rel);
    if (UNSUPPORTED_IMPORT_RE.test(src)) {
      throw new Error(`[bundle] ${rel} 用了 default 或命名空间导入，手写打包器不支持`);
    }
    if (OTHER_EXPORT_RE.test(src)) {
      throw new Error(`[bundle] ${rel} 用了 export default / export * from，手写打包器不支持`);
    }
    if (DYNAMIC_IMPORT_RE.test(src)) {
      throw new Error(`[bundle] ${rel} 里有动态 import()，需要真正的打包器做分块`);
    }
    state.set(rel, 1);
    stack.push(rel);
    for (const dep of importsOf(rel, src)) visit(dep.target);
    stack.pop();
    state.set(rel, 2);
    order.push(rel);
  }

  visit(entry);
  return order;
}

/**
 * 把模块名压成一个合法、唯一、不撞库的标识符
 * `packages/core/src/store/persist.js` → `m$packages_core_src_store_persist`
 */
function modName(rel) {
  return "m$" + rel.replace(/\.js$/, "").replace(/[^\w$]/g, "_");
}

/** 模块导出的缓存槽：模块函数只在求值顺序里跑一次，导出表存这里给别的模块解构 */
function modSlot(rel) {
  return "$x$" + rel.replace(/\.js$/, "").replace(/[^\w$]/g, "_");
}

/**
 * 剥掉模块包装，改造成一个函数体
 *
 * - `export function f` → `function f`，末尾 return { f } 暴露出去
 * - `import { a, b } from "./x.js"` → `const { a, b } = $x$xxx;`
 *   必须解构「那个模块的导出表缓存」，而不是模块函数本身 —— 直接写 `const {a} = m$xxx` 拿到的是
 *   函数对象，解构出来全是 undefined（实测：KEYS 变 undefined，boot() 里 KEYS.db 直接 TypeError）。
 *   模块函数只在按拓扑序求值时跑一次，返回值写进 $x$ 槽，后续谁引用都读槽。
 */
function wrapModule(rel, src) {
  const exported = exportsOf(src);
  const imports = importsOf(rel, src);

  let body = src.replace(IMPORT_RE, "").replace(SIDE_EFFECT_RE, "").replace(EXPORT_LIST_RE, "");
  // 只删 `export ` 前缀，关键字与名字原样保留
  body = body.replace(EXPORT_DECL_RE, "$1");

  const head = imports
    .flatMap((dep) => {
      if (dep.names.length === 0) return [];
      const left = dep.names
        .map((n) => (n.local === n.imported ? n.local : `${n.imported}: ${n.local}`))
        .join(", ");
      return [`const { ${left} } = ${modSlot(dep.target)};`];
    })
    .join("\n");

  const tail = exported.length > 0 ? `\nreturn { ${exported.join(", ")} };` : "\nreturn undefined;";

  return `function ${modName(rel)}() {\n${head}\n${body.trimEnd()}${tail}\n}`;
}

export function bundle() {
  const order = topoSort(ENTRY);
  const parts = [];

  parts.push(`/* 由 scripts/bundle.mjs 从 ${order.length} 个 ESM 模块拼成，请勿手改 */`);
  parts.push("(function () {");
  parts.push('"use strict";');
  // 每个模块的导出表缓存槽，先声明（var 提升无害，求值顺序决定赋值先后）
  for (const rel of order) parts.push(`var ${modSlot(rel)};`);

  for (const rel of order) {
    parts.push(`\n/* ==== ${rel} ==== */`);
    parts.push(wrapModule(rel, readModule(rel)));
  }

  parts.push("\n/* 按拓扑序求值：依赖先于使用者，与浏览器模块求值顺序一致 */");
  for (const rel of order) parts.push(`${modSlot(rel)} = ${modName(rel)}();`);
  parts.push("})();");

  const code = parts.join("\n");

  // 最后一道保险：拼接后不该再有任何模块语法残留
  for (const [label, re] of [
    ["静态 import", /^[ \t]*import\s*[\{*"']/m],
    ["export 语句", /^[ \t]*export\s+(?:\{|default|\*|const|let|var|function|class|async)/m],
  ]) {
    if (re.test(code)) throw new Error(`[bundle] 产物里还有残留的${label}，拼接不完整`);
  }

  return { code, order };
}

function main() {
  const { code, order } = bundle();
  const out = join(DIST, "bundle.js");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, code, "utf8");
  const kb = (Buffer.byteLength(code, "utf8") / 1024).toFixed(1);
  console.log(`[bundle] ${order.length} 个模块 → dist/web/bundle.js（${kb} KB）`);
}

// 只在被直接执行时跑（被测试 import 时不跑）。用 pathToFileURL 比较：
// 本机路径带中文，import.meta.url 里是百分号编码的，直接拼字符串永远对不上。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
