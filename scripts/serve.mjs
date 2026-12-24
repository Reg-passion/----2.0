/**
 * 本地静态服务器（零依赖）
 *
 * 为什么不用 vite dev server：
 *   Vite 依赖 esbuild，esbuild 必须 spawn 子进程，当前环境禁止 spawn（EPERM）。
 *   这里用 node 内置的 http 起一个纯静态服务，够用。
 *
 * 用法：node scripts/serve.mjs  → 打开 http://127.0.0.1:5273
 */

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBuildStamp } from "./build-stamp.mjs";

/**
 * 静态目录：按「脚本自己的位置」算，不看 cwd
 *
 * ★ 以前写的是 resolve(process.cwd(), "dist/web")：在别的目录跑
 *   `node D:\...\scripts\serve.mjs` 时，静态目录就变成了「别的项目的 dist/web」——
 *   不是 404，就是把另一个项目的东西端出来。锚在脚本身上才对。
 */
const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const ROOT = resolve(fileURLToPath(new URL("../dist/web", import.meta.url)));
const RAW_PORT = process.env.PORT ?? "5273";
const PORT = Number(RAW_PORT);
if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535 || String(PORT) !== RAW_PORT.trim()) {
  console.error(`[serve] PORT=${JSON.stringify(RAW_PORT)} 不是合法端口号（应为 1~65535 的整数）`);
  process.exit(1);
}

// ★ 前端产物过期就提示：改了源码忘了 npm run build，浏览器里看到的是旧页面。
//   只在控制台提示、不拦启动——本地看页面时还想知道「现在跑的是哪一版」。
{
  const check = verifyBuildStamp(REPO_ROOT, { dist: ROOT });
  if (!check.ok) {
    console.log(
      `  ⚠ dist/web 与当前源码对不上（${check.problems.length} 处），页面可能是旧版；先跑 npm run build`,
    );
  }
}
/** 显式开了才允许往后找空端口；默认占位即失败，见 listen 的注释 */
const PORT_SHIFT = process.env.PORT_SHIFT === "1";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// 文本资源 gzip 缓存：按 mtimeMs+size 失效，bundle.js 从 ~900KB 降到 ~200KB 传输
// 有界 LRU：不能每压一个新文件就 clear()，否则 bundle.js 与三份 CSS 并发到达时会互相清空缓存
const gzipCache = new Map();
const GZIP_CACHE_MAX = 64;
const GZIP_EXT = new Set([".js", ".mjs", ".css", ".html", ".json", ".svg"]);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";

    // 防路径穿越：前缀比较必须带分隔符，否则 dist/webx 也会被当成 web 里面
    const filePath = normalize(join(ROOT, pathname));
    if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404 Not Found");
      return;
    }

    const ext = extname(filePath);
    const accept = String(req.headers["accept-encoding"] ?? "");
    const headers = {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": "no-store",
      "vary": "Accept-Encoding",
    };
    if (GZIP_EXT.has(ext) && /(?:^|,)\s*gzip\b/i.test(accept)) {
      const cached = gzipCache.get(filePath);
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        gzipCache.delete(filePath);
        gzipCache.set(filePath, cached);
        res.writeHead(200, { ...headers, "content-encoding": "gzip" });
        res.end(cached.gz);
        return;
      }
      const gz = gzipSync(await readFile(filePath), { level: 6 });
      gzipCache.delete(filePath);
      gzipCache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, gz });
      while (gzipCache.size > GZIP_CACHE_MAX) {
        gzipCache.delete(gzipCache.keys().next().value);
      }
      res.writeHead(200, { ...headers, "content-encoding": "gzip" });
      res.end(gz);
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, headers);
    res.end(body);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(`500 ${e.message}`);
  }
});

/**
 * 监听端口
 *
 * ★ 被占用时默认直接退出，不顺延：浏览器数据按 origin 隔离，换了端口就是另一个库，
 *   首次打开只会播种示例数据。已经有两个人把顺延后的空库当成自己的库，
 *   拿它「整库覆盖」回 5273，真档被顶掉。宁可让第二次启动失败，也不能悄悄开出第二个库。
 * ★ 确实要并排开第二个库（比如做隔离实测）：显式给 PORT，或加 PORT_SHIFT=1 让它自己往后找。
 * ★ 只打印真正绑上的端口：listen 的成功回调是 'listening' 监听器，失败那次
 *   注册的不会自删，顺延成功后会连着新回调一起触发，控制台就会先报旧端口
 *   再报新端口，把人直接带去空库。所以失败时要把成功回调摘掉。
 */
function listen(port, tries = 10) {
  const onListening = () => {
    server.removeListener("error", onError);
    console.log("");
    console.log("  思维导图 2.0 已启动");
    console.log(`  http://127.0.0.1:${port}`);
    console.log("");
    console.log(`  静态目录：${ROOT}`);
    console.log("  按 Ctrl+C 停止");
    console.log("");
  };

  const onError = (err) => {
    server.removeListener("listening", onListening);
    if (err.code === "EADDRINUSE" && PORT_SHIFT && tries > 0) {
      console.log(`  端口 ${port} 被占用，试 ${port + 1} …`);
      console.log(`  ⚠ 数据按端口隔离：${port + 1} 是另一个库，首开只播种示例数据。`);
      listen(port + 1, tries - 1);
      return;
    }
    if (err.code === "EADDRINUSE") {
      console.error(`\n  ✗ 端口 ${port} 已经被占用了，这个服务不顺延换端口（顺延＝悄悄换到另一个库上）。`);
      console.error(`    多半是之前开的窗口没关：先看一眼   netstat -ano | findstr :${port}`);
      console.error(`    要并排起第二个隔离实例（测试用，数据不共用）：`);
      console.error(`      $env:PORT=5299; npm run serve`);
      console.error(`    要让本脚本自己往后找空端口：$env:PORT_SHIFT=1（记得它开出来的是空库）\n`);
      process.exit(1);
    }
    throw err;
  };

  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(port, "127.0.0.1");
}

listen(PORT);
