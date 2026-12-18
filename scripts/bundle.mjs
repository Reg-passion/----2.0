import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { collectSourceFiles, sourceFingerprint } from "./build-info.mjs";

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
const EXPORT_DECL_RE =
  /^([ \t]*)(\*\/[ \t]*)?export\s+(?=(?:const|let|var|class|async\s+function|function)\b)/gm;
/** 用来看「这个模块导出了哪些名字」，只在统计导出表时用 */
const EXPORT_NAME_RE =
  /^[ \t]*export\s+(?:(?:const|let|var|class)\s+|(?:async\s+)?function\s*\*?\s*)([\w$]+)/gm;
/**
 * `export { a, b as c };` 聚合导出
 *
 * ★ 行尾可以带一句 `// 说明`：早先用 `...$` 收尾，`export {a}; // 说明` 就整行不匹配 ——
 *   导出表里少这一项、剥导出时也剥不掉，最后报「拼接不完整」这种看不懂的错。
 *   这里用前瞻把行尾注释排除在匹配之外（注释本身留在产物里，只剥 export 那段）。
 */
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([^}]*)\};?[ \t]*(?=\/\/|$)/gm;
/** 任何其它 export 形态都拒绝 */
const OTHER_EXPORT_RE = /^[ \t]*export\s+(?:default|\*)/m;
/**
 * `export { a } from "./b.js"` 再导出
 *
 * ★ 这种形态既不匹配 EXPORT_LIST_RE（导出表要跨模块转发）也不匹配 OTHER_EXPORT_RE，
 *   旧版会把它静默漏掉 —— 直到最后「产物里还有残留的export 语句」才报错，
 *   报错点离真正的问题很远。这里提前识别，给一句人话。
 */
const REEXPORT_RE = /^[ \t]*export\s*\{[^}]*\}\s*from\s*["']/m;
const DYNAMIC_IMPORT_RE = /(?:^|[^.\w$])import\s*\(/m;
const IMPORT_META_RE = /(?:^|[^.\w$])import\s*\.\s*meta\b/m;

/** 判断这个位置上的 `/` 是正则字面量开头还是除号（向后看上一个有效记号） */
function isRegexStart(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j--;
  if (j < 0) return true;
  const ch = src[j];
  if ("=(:,[!&|?{};>~+-*%^`".includes(ch)) return true;
  if (/[\w$]/.test(ch)) {
    let k = j;
    while (k >= 0 && /[\w$]/.test(src[k])) k--;
    const word = src.slice(k + 1, j + 1);
    return [
      "return",
      "typeof",
      "case",
      "delete",
      "in",
      "of",
      "void",
      "instanceof",
      "new",
      "do",
      "else",
      "yield",
      "await",
    ].includes(word);
  }
  return false;
}

/**
 * 标出源码里真正属于代码的字符（1 = 代码，0 = 注释 / 字符串 / 模板字面量文本 / 正则）
 *
 * 后面的 import / export 正则改写只对 mask 为 1 的位置动手，避免把模板字符串或注释里的
 * `export ...` 文本当成真语句删掉。模板里的 `${...}` 表达式照样算代码。
 */
function codeMask(src) {
  const code = new Uint8Array(src.length);
  const n = src.length;
  let i = 0;

  function skipLineComment() {
    i += 2;
    while (i < n && src[i] !== "\n") i++;
  }
  function skipBlockComment() {
    i += 2;
    while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
    i = Math.min(n, i + 2);
  }
  function skipString(q) {
    i++;
    while (i < n) {
      if (src[i] === "\\") {
        i += 2;
        continue;
      }
      if (src[i] === q) {
        i++;
        return;
      }
      i++;
    }
  }
  function skipRegex() {
    i++;
    let inClass = false;
    while (i < n) {
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        i++;
        return;
      }
      i++;
    }
  }
  function scanTemplate() {
    i++;
    while (i < n) {
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        i++;
        return;
      }
      if (c === "$" && src[i + 1] === "{") {
        // ${ 本身也算代码区：否则紧贴花括号的 `import(` / `import.meta` 匹配起点落在 mask=0 的 { 上会被漏检
        code[i] = 1;
        code[i + 1] = 1;
        i += 2;
        scanCode(true);
        continue;
      }
      i++;
    }
  }
  function scanCode(stopAtBrace) {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (c === "/" && src[i + 1] === "/") {
        skipLineComment();
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        skipBlockComment();
        continue;
      }
      if (c === "/" && isRegexStart(src, i)) {
        skipRegex();
        continue;
      }
      if (c === '"' || c === "'") {
        skipString(c);
        continue;
      }
      if (c === "`") {
        scanTemplate();
        continue;
      }
      if (c === "{") {
        depth++;
        code[i] = 1;
        i++;
        continue;
      }
      if (c === "}") {
        if (stopAtBrace && depth === 0) {
          code[i] = 1;
          i++;
          return;
        }
        if (depth > 0) depth--;
        code[i] = 1;
        i++;
        continue;
      }
      code[i] = 1;
      i++;
    }
  }

  scanCode(false);
  return code;
}

/** 正则只取起点落在代码区的匹配 */
function* codeMatches(src, re, mask) {
  const copy = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  for (const m of src.matchAll(copy)) {
    if (mask[m.index]) yield m;
  }
}

function hasCodeMatch(src, re, mask) {
  for (const m of codeMatches(src, re, mask)) {
    if (m) return true;
  }
  return false;
}

function replaceCode(src, re, replacer) {
  const mask = codeMask(src);
  let out = "";
  let last = 0;
  for (const m of codeMatches(src, re, mask)) {
    out += src.slice(last, m.index) + replacer(m);
    last = m.index + m[0].length;
  }
  return out + src.slice(last);
}

function readModule(dist, rel) {
  const abs = join(dist, rel);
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
  const mask = codeMask(src);
  for (const m of codeMatches(src, IMPORT_RE, mask)) {
    const target = resolveTarget(rel, m[2]);
    out.push({ target, names: parseNames(m[1]) });
  }
  for (const m of codeMatches(src, SIDE_EFFECT_RE, mask)) {
    const target = resolveTarget(rel, m[1]);
    if (!out.some((x) => x.target === target)) out.push({ target, names: [] });
  }
  return out;
}

/**
 * 把 import 说明符解析成产物目录内的相对路径
 *
 * ★ 必须挡住越界的说明符：`../../../../etc/hosts.js` 这种会在 join 之后
 *   变成一个跑到产物目录外面的路径，读文件时就会把仓库外的文件读进产物。
 *   现在越界直接报错，不给「读到了再说」的机会。
 */
function resolveTarget(rel, spec) {
  const target = posix.normalize(posix.join(posix.dirname(rel), spec));
  if (target.startsWith("/") || target === ".." || target.startsWith("../")) {
    throw new Error(`[bundle] ${rel} 的导入越出了产物目录：${spec}`);
  }
  return target;
}

/**
 * 收集本模块导出的 { local, exported }：
 * `export function f` → { f, f }；`export { a as b }` → { a, b }
 */
function exportsOf(src) {
  const byExported = new Map();
  const mask = codeMask(src);
  for (const m of codeMatches(src, EXPORT_NAME_RE, mask)) {
    byExported.set(m[1], { local: m[1], exported: m[1] });
  }
  for (const m of codeMatches(src, EXPORT_LIST_RE, mask)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t) continue;
      const as = t.split(/\s+as\s+/);
      const local = (as[0] ?? "").trim();
      const exported = (as[1] ?? as[0] ?? "").trim();
      if (local && exported) byExported.set(exported, { local, exported });
    }
  }
  return [...byExported.values()];
}

/** 拓扑排序：依赖排在使用者前面。DFS 顺带查环。 */
function topoSort(entry, dist) {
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
    const src = readModule(dist, rel);
    const mask = codeMask(src);
    if (hasCodeMatch(src, UNSUPPORTED_IMPORT_RE, mask)) {
      throw new Error(`[bundle] ${rel} 用了 default 或命名空间导入，手写打包器不支持`);
    }
    if (hasCodeMatch(src, OTHER_EXPORT_RE, mask)) {
      throw new Error(`[bundle] ${rel} 用了 export default / export * from，手写打包器不支持`);
    }
    if (hasCodeMatch(src, REEXPORT_RE, mask)) {
      throw new Error(`[bundle] ${rel} 用了 export { ... } from（再导出），手写打包器不支持`);
    }
    if (hasCodeMatch(src, DYNAMIC_IMPORT_RE, mask)) {
      throw new Error(`[bundle] ${rel} 里有动态 import()，需要真正的打包器做分块`);
    }
    if (hasCodeMatch(src, IMPORT_META_RE, mask)) {
      throw new Error(`[bundle] ${rel} 用了 import.meta，普通 <script> 打包不支持`);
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
 * `packages/core/src/store/persist.js` → `m$packages_2f_core_2f_src_2f_store_2f_persist`
 *
 * ★ 编码必须单射（旧版不单射）：旧版把所有非 [\w$] 字符一律换成 "_"，
 *   于是 packages/core/src/a-b.js 和 packages/core/src/a_b.js 都变成
 *   m$packages_core_src_a_b —— 两个模块共用一个函数名，产物里第二个悄悄覆盖第一个，
 *   构建照样报成功，页面上的错却是「某个函数 undefined」。
 *   现在：普通字母数字与 $ 原样保留，"_" 编码成 "_u"，其它字符编码成 "_xx_"（两位十六进制）。
 *   解码时 "_" 后面要么是 "u"（还原成 _），要么是十六进制数字到下一个 "_"（还原成那个字符），
 *   两种形态不会混淆 → 不同路径不会撞出同一个名字。
 */
export function encodeModulePath(rel) {
  let out = "";
  for (const ch of rel.replace(/\.js$/, "")) {
    if (/[A-Za-z0-9$]/.test(ch)) out += ch;
    else if (ch === "_") out += "_u";
    else out += "_" + ch.codePointAt(0).toString(16).padStart(2, "0") + "_";
  }
  return out;
}

function modName(rel) {
  return "m$" + encodeModulePath(rel);
}

/** 模块导出的缓存槽：模块函数只在求值顺序里跑一次，导出表存这里给别的模块解构 */
function modSlot(rel) {
  return "$x$" + encodeModulePath(rel);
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
function wrapModule(rel, src, dist) {
  const exported = exportsOf(src);
  const imports = importsOf(rel, src);

  // 每步都重新做一次代码区遮罩（删完上一批语句后下标会变）
  let body = replaceCode(src, IMPORT_RE, () => "");
  body = replaceCode(body, SIDE_EFFECT_RE, () => "");
  body = replaceCode(body, EXPORT_LIST_RE, () => "");
  // 只删 `export ` 前缀，关键字与名字原样保留（$2 是可能贴在 export 前面的 `*/`）
  body = replaceCode(body, EXPORT_DECL_RE, (m) => `${m[1]}${m[2] ?? ""}`);

  const head = imports
    .flatMap((dep) => {
      if (dep.names.length === 0) return [];
      const left = dep.names
        .map((n) => (n.local === n.imported ? n.local : `${n.imported}: ${n.local}`))
        .join(", ");
      return [`const { ${left} } = ${modSlot(dep.target)};`];
    })
    .join("\n");

  const tail =
    exported.length > 0
      ? `\nreturn { ${exported
          .map((e) => (e.local === e.exported ? e.exported : `${e.exported}: ${e.local}`))
          .join(", ")} };`
      : "\nreturn undefined;";

  return `function ${modName(rel)}() {\n${head}\n${body.trimEnd()}${tail}\n}`;
}

/**
 * 产物里的孤儿 .js —— 源文件已经删了，产物里还留着
 *
 * tsc 不清理旧产物（只有 clean-dist 才清），所以删掉一个 .ts 之后，dist/web 里
 * 会留着对应的 .js。它不会被拼进 bundle（拓扑序只从入口往下走），但它说明
 * 「这份产物和当前源码已经不是一份了」—— 那正是最危险的形态：页面跑的是删之前的旧代码。
 * 以前只查「每个 .ts 有对应 .js」，反过来的孤儿没人查。
 */
function findOrphanJs(root, dist) {
  const orphans = [];
  const walk = (relDir) => {
    const abs = join(dist, relDir);
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(rel);
        continue;
      }
      if (!rel.endsWith(".js")) continue;
      // bundle.js 是拼出来的产物本身，不是某个 .ts 编译出来的，不算孤儿
      if (rel === "bundle.js") continue;
      const srcRel = rel.replace(/\.js$/, ".ts");
      if (!existsSync(join(root, srcRel))) orphans.push(rel);
    }
  };
  walk("");
  return orphans;
}

/**
 * 编译产物新鲜度校验
 *
 * tsc 没重跑就拼 bundle.js，等于把旧 JS 换个名字发出去，页面看着是新版实际是老代码。
 * 这里按源码 mtime 对比对应 dist 产物（.ts 与 .css 都查）；另外默认还核对 build.json 里的源码指纹
 * （build-assets 自己调用时刚跑完 tsc，传 verifyManifest:false 跳过旧清单比对）。
 */
function assertDistFresh(options, root, dist) {
  const stale = [];
  for (const rel of collectSourceFiles(root)) {
    if (rel.endsWith(".ts")) {
      const jsRel = rel.replace(/\.ts$/, ".js");
      const jsAbs = join(dist, jsRel);
      if (!existsSync(jsAbs)) {
        stale.push(`${jsRel} 缺失`);
        continue;
      }
      const srcMs = statSync(join(root, rel)).mtimeMs;
      const distMs = statSync(jsAbs).mtimeMs;
      if (srcMs > distMs + 1) stale.push(`${rel} 比编译产物新`);
    } else if (rel.endsWith(".css")) {
      // 样式不进 tsc，是 build-assets 直接拷进产物的：拷贝路径与源文件同相对路径。
      // 以前这一关只看 .ts，改了样式不重跑构建也照样把旧样式发出去。
      const cssAbs = join(dist, rel);
      if (!existsSync(cssAbs)) {
        stale.push(`${rel} 缺失`);
        continue;
      }
      const srcMs = statSync(join(root, rel)).mtimeMs;
      const distMs = statSync(cssAbs).mtimeMs;
      if (srcMs > distMs + 1) stale.push(`${rel} 比产物样式新`);
    }
  }
  if (stale.length > 0) {
    throw new Error(
      `[bundle] dist/web 已过期（${stale.slice(0, 5).join("；")}${stale.length > 5 ? ` 等 ${stale.length} 处` : ""}），请先跑 npm run build`,
    );
  }
  const orphans = findOrphanJs(root, dist);
  if (orphans.length > 0) {
    throw new Error(
      `[bundle] dist/web 里有源文件已删的孤儿产物（${orphans.slice(0, 5).join("；")}${orphans.length > 5 ? ` 等 ${orphans.length} 处` : ""}），请先跑 npm run build`,
    );
  }
  if (options.verifyManifest === false) return;
  const manifest = join(dist, "build.json");
  if (!existsSync(manifest)) {
    throw new Error("[bundle] 缺少 dist/web/build.json，请先跑 npm run build");
  }
  let parsed = null;
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed.sourceHash !== "string" || parsed.sourceHash !== sourceFingerprint(root)) {
    throw new Error("[bundle] dist/web 的源码指纹与当前源码不一致，请先跑 npm run build");
  }
}

/**
 * 检查拼接后的产物里是否还残留模块语法
 *
 * 只看代码区：模板文本 / 字符串 / 注释里出现行首 import/export 是合法内容，不能误报。
 * 返回残留的类型（给报错用），干净时返回 null。
 */
const RESIDUAL_PATTERNS = [
  ["静态 import", /^[ \t]*import\s*[\{*"']/m],
  ["export 语句", /^[ \t]*(?:\*\/)?[ \t]*export\s+(?:\{|default|\*|const|let|var|function|class|async)/m],
];

export function findResidualModuleSyntax(code) {
  const mask = codeMask(code);
  for (const [label, re] of RESIDUAL_PATTERNS) {
    if (hasCodeMatch(code, re, mask)) return label;
  }
  return null;
}

export function bundle(options = {}) {
  const root = options.root ?? ROOT;
  const dist = options.dist ?? join(root, "dist/web");
  assertDistFresh(options, root, dist);
  const order = topoSort(ENTRY, dist);
  // 兜底：模块名必须两两不同（编码本身是单射，这里是防以后有人改编码）
  const nameOwner = new Map();
  for (const rel of order) {
    const name = modName(rel);
    const prev = nameOwner.get(name);
    if (prev) throw new Error(`[bundle] 模块名冲突：${prev} 与 ${rel} 都编码成 ${name}`);
    nameOwner.set(name, rel);
  }
  const parts = [];

  parts.push(`/* 由 scripts/bundle.mjs 从 ${order.length} 个 ESM 模块拼成，请勿手改 */`);
  parts.push("(function () {");
  parts.push('"use strict";');
  // 每个模块的导出表缓存槽，先声明（var 提升无害，求值顺序决定赋值先后）
  for (const rel of order) parts.push(`var ${modSlot(rel)};`);

  for (const rel of order) {
    parts.push(`\n/* ==== ${rel} ==== */`);
    parts.push(wrapModule(rel, readModule(dist, rel), dist));
  }

  parts.push("\n/* 按拓扑序求值：依赖先于使用者，与浏览器模块求值顺序一致 */");
  for (const rel of order) parts.push(`${modSlot(rel)} = ${modName(rel)}();`);
  parts.push("})();");

  const code = parts.join("\n");

  // 最后一道保险：拼接后不该再有任何模块语法残留
  // `[ \t]*(?:\*\/)?` 不是多余的：tsc 偶尔会把一句 JSDoc 和紧跟的声明挤到同一行
  // （`… */ export function refSite(`），只认行首白名单的话这种 export 会被漏检，
  // 产物里留一句 `export` 就是整包 SyntaxError，浏览器白屏而构建照样报成功。
  const residual = findResidualModuleSyntax(code);
  if (residual) throw new Error(`[bundle] 产物里还有残留的${residual}，拼接不完整`);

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
