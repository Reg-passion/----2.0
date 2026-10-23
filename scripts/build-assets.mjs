import { copyFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * 把 CSS 和 HTML 拷进 dist/web（tsc 只管 .ts）
 *
 * 为什么不用 Vite：
 *   Vite 构建依赖 esbuild，esbuild 必须 spawn 子进程，
 *   而当前开发环境禁止 spawn（EPERM）。所以走「tsc 编译 + 浏览器原生 ESM」这条路。
 */

const ROOT = process.cwd();

function copy(src, dest) {
  if (!existsSync(src)) {
    console.warn(`[build] 跳过（不存在）: ${src}`);
    return;
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  console.log(`[build] ${src} -> ${dest}`);
}

// CSS（每个样式文件都要拷）
for (const css of ["main.css", "overlay.css", "notes.css"]) {
  copy(
    join(ROOT, `packages/ui/src/styles/${css}`),
    join(ROOT, `dist/web/packages/ui/src/styles/${css}`),
  );
}

// HTML 入口
const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <!-- viewport-fit=cover：不给它 env(safe-area-inset-*) 恒为 0，底部操作条会被全面屏的手势条压住。
         user-scalable=no：画布自己处理双指缩放，留着页面级缩放会和拖图打架。 -->
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no, maximum-scale=1"
    />
    <title>思维导图 2.0</title>
    <link rel="stylesheet" href="./packages/ui/src/styles/main.css" />
    <link rel="stylesheet" href="./packages/ui/src/styles/overlay.css" />
    <link rel="stylesheet" href="./packages/ui/src/styles/notes.css" />
  </head>
  <body>
    <script type="module" src="./apps/desktop/src/main.js"><\/script>
  </body>
</html>
`;
mkdirSync(join(ROOT, "dist/web"), { recursive: true });
writeFileSync(join(ROOT, "dist/web/index.html"), html, "utf8");
console.log("[build] 生成 dist/web/index.html");
