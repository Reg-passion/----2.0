import {
  copyFileSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle, compactBundleCode, compactCss } from "./bundle.mjs";
import { contentFingerprint, sourceFingerprint } from "./build-info.mjs";

/**
 * 把 CSS 和 HTML 拷进 dist/web（tsc 只管 .ts）
 *
 * 为什么不用 Vite：
 *   Vite 构建依赖 esbuild，esbuild 必须 spawn 子进程，
 *   而当前开发环境禁止 spawn（EPERM）。所以走「tsc 编译 + 浏览器原生 ESM」这条路。
 *
 * 首屏两种形态，靠环境变量切换：
 *   默认        → bundle.js（普通 <script>，一次请求一次解析，见 scripts/bundle.mjs）
 *   MINDMAP_ESM=1 → 原来的 36 个 ESM 文件 + modulepreload（bundle 出问题时的退路）
 * 两条路都保留：ESM 是唯一「没有我们自己写的拼接逻辑参与」的形态，
 * 真机上要是 bundle 表现异常，切过去就能确定问题在不在打包器身上。
 */

// 仓库根锚在脚本位置上，不看 cwd（同 scripts/serve.mjs 的写法）
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const USE_ESM = process.env.MINDMAP_ESM === "1";

function copy(src, dest) {
  if (!existsSync(src)) {
    console.warn(`[build] 跳过（不存在）: ${src}`);
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  console.log(`[build] ${src} -> ${dest}`);
}

// CSS（每个样式文件都要拷，入口链接也从同一份清单生成）
// 前三份的先后是层叠顺序，不能动；之后新增的按文件名排在后面，漏登记也不会悄悄丢样式。
const STYLE_DIR = "packages/ui/src/styles";
const CSS_ORDER = ["main.css", "overlay.css", "notes.css"];
let presentCss = [];
try {
  presentCss = readdirSync(join(ROOT, STYLE_DIR)).filter((f) => f.endsWith(".css"));
} catch (e) {
  // 目录不见了 = 仓库不完整（clone 没全 / 被人删了）。说清楚再退，
  // 别让 readdirSync 的 ENOENT 栈直接糊在脸上
  console.error(`[build] 读不到样式目录 ${join(ROOT, STYLE_DIR)}：${e.message}`);
  console.error("        先确认仓库完整（重新 clone 或 git checkout），再跑构建。");
  process.exit(1);
}
const missingCss = CSS_ORDER.filter((f) => !presentCss.includes(f));
if (missingCss.length > 0) {
  console.error(`[build] 样式清单里的文件不见了：${missingCss.join("、")}`);
  process.exit(1);
}
const cssFiles = [...CSS_ORDER, ...presentCss.filter((f) => !CSS_ORDER.includes(f)).sort()];

for (const css of cssFiles) {
  const raw = readFileSync(join(ROOT, `${STYLE_DIR}/${css}`), "utf8");
  const mini = compactCss(raw);
  const dest = join(ROOT, `dist/web/${STYLE_DIR}/${css}`);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, mini, "utf8");
  console.log(`[build] CSS ${css} 压缩 ${raw.length} -> ${mini.length} B`);
}

// HTML 入口
const styleLinks = cssFiles
  .map((f) => `    <link rel="stylesheet" href="./${STYLE_DIR}/${f}" />`)
  .join("\n");

/**
 * 把注释与模板字符串遮掉，只留「真的代码」
 *
 * 模块清单是从产物源码里扫 import/export 扫出来的。
 * 不遮罩的话，注释里贴的示例代码、错误提示里写的路径都会被当成真的依赖，
 * 把不存在的模块写进 modulepreload 清单（浏览器会去 404）。
 */
function stripNonCode(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, " ")
    .replace(/(^|[^:"'\\])\/\/[^\n]*/g, "$1 ");
}

/**
 * 把字符串字面量换成占位符
 *
 * 注释和模板字符串已经遮过一轮，但普通字符串（'...' / "..."）里也可能写着
 * `import x from "./fake.js"` 这种样例 —— 扫 import 时会把它当成真的依赖，
 * 把不存在的模块写进 modulepreload 清单（浏览器会去 404）。
 *
 * 先把字面量的**内容**换成 `\u0000序号\u0000`（引号留着，扫描规则不用改），
 * 扫完再按序号换回原字符串。
 */
function maskStrings(src) {
  const literals = [];
  const masked = src.replace(/"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g, (m) => {
    literals.push(m);
    return `"\u0000${literals.length - 1}\u0000"`;
  });
  return { masked, literals };
}

/**
 * 首屏模块预加载
 *
 * 入口是一个 <script type="module">，浏览器要「下载 main.js → 解析出 import → 再下载那 25 个」
 * 一层层往下走，手机上这就是一条 2~3 级的串行瀑布（WebView 一次并发 6 个请求）。
 * modulepreload 让浏览器在解析入口之前就把整棵静态依赖树抓下来，瀑布被压平成一轮并发。
 *
 * 清单从 tsc 产物里现场推出来，不写死：加了模块不用回来改这里，删了也不会留下 404。
 * 只用静态 `import ... from "./x.js"` / `export ... from` 这两种写法 —— 动态 import 不进首屏。
 */
function collectModules(entryRel) {
  const seen = new Set();
  const queue = [entryRel];
  while (queue.length > 0) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    const abs = join(ROOT, "dist/web", rel);
    if (!existsSync(abs)) continue;
    seen.add(rel);
    // 先遮字符串再遮注释：反过来会把字符串里的 "//" 当成注释起点，把引号吃掉
    const { masked, literals } = maskStrings(readFileSync(abs, "utf8"));
    const src = stripNonCode(masked);
    // 说明符已经被换成占位符：这里只能按序号取回原文
    for (const m of src.matchAll(/(?:^|\W)(?:import|export)\s[^;]*?from\s*"\u0000(\d+)\u0000"/g)) {
      const literal = literals[Number(m[1])];
      if (typeof literal !== "string") continue;
      const spec = literal.slice(1, -1); // 去掉引号
      if (!spec.startsWith(".")) continue;
      const target = posix.normalize(posix.join(posix.dirname(rel), spec));
      if (target.endsWith(".js") && !seen.has(target)) queue.push(target);
    }
  }
  seen.delete(entryRel); // 入口本身由 <script> 带，重复声明无益
  return [...seen].sort();
}

const ENTRY = "apps/desktop/src/main.js";

/**
 * 首屏脚本怎么进 HTML
 *
 * bundle 形态：一个普通 <script>（不是 module）。省掉模块图解析，
 *   手机上从「36 个文件、2~3 级串行瀑布」变成一次请求、一次解析；
 *   也不会因为 WebView 缓存的某个中间模块失效而整页白屏。
 * ESM 形态：入口 + modulepreload 清单，两者都从 tsc 产物现场推出来，不写死。
 */
let scriptTags;
let extraPreloads = [];
if (USE_ESM) {
  const modules = collectModules(ENTRY);
  const modulePreloads = modules
    .map((rel) => `    <link rel="modulepreload" href="./${rel}" />`)
    .join("\n");
  console.log(`[build] 预加载模块 ${modules.length} 个（ESM 形态）`);
  scriptTags = [`    <script type="module" src="./${ENTRY}"><\/script>`];
  extraPreloads = [modulePreloads];
} else {
  // 构建流程刚跑完 tsc，这里不要求旧 build.json 存在；源码新鲜度由内容指纹（build-stamp.mjs）把关
  const packed = bundle({ verifyManifest: false });
  const order = packed.order;
  const code = compactBundleCode(packed.code);
  mkdirSync(join(ROOT, "dist/web"), { recursive: true });
  writeFileSync(join(ROOT, "dist/web/bundle.js"), code, "utf8");
  // 标记：让 sync-android 知道「散落的 ESM 文件已经没人引用，别拷进 APK」。
  // 读的是文件而不是环境变量 —— build 和 sync:android 分两次命令跑，变量传不过去。
  writeFileSync(join(ROOT, "dist/web/.bundled"), `${order.length}\n`, "utf8");
  const kb = (Buffer.byteLength(code, "utf8") / 1024).toFixed(1);
  console.log(`[build] bundle.js：${order.length} 个模块拼成 ${kb} KB`);
  scriptTags = [`    <script src="./bundle.js"><\/script>`];
  // 预取样式之外没有别的首屏资源了，留空
}
const preloadBlock = extraPreloads.filter(Boolean).join("\n");

// 内容指纹：所有产物（bundle.js / 散模块 / CSS）算一个 id，页面里嵌一份、build.json 里放一份，
// 页面启动时拿两者的 id 对比，不一致就说明自己是被缓存的旧页面。
const DIST = join(ROOT, "dist/web");
const sourceHash = sourceFingerprint(ROOT);
const builtAt = new Date().toISOString();
const buildId = contentFingerprint(DIST).slice(0, 12);

const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="mm-build" content="${buildId}" />
    <meta name="mm-build-at" content="${builtAt}" />
    <!-- viewport-fit=cover：不给它 env(safe-area-inset-*) 恒为 0，底部操作条会被全面屏的手势条压住。
         user-scalable=no：画布自己处理双指缩放，留着页面级缩放会和拖图打架。 -->
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no, maximum-scale=1"
    />
    <title>思维导图 2.0</title>
${styleLinks}
${preloadBlock}
  </head>
  <body>
${scriptTags.join("\n")}
  </body>
</html>
`;
mkdirSync(join(ROOT, "dist/web"), { recursive: true });
writeFileSync(join(ROOT, "dist/web/index.html"), html, "utf8");
writeFileSync(
  join(DIST, "build.json"),
  `${JSON.stringify({ schema: 1, id: buildId, builtAt, sourceHash }, null, 2)}\n`,
  "utf8",
);
console.log(`[build] 生成 dist/web/index.html（构建指纹 ${buildId}）`);
