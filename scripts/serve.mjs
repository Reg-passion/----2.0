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
import { extname, join, normalize, resolve } from "node:path";

const ROOT = resolve(process.cwd(), "dist/web");
const PORT = Number(process.env.PORT ?? 5273);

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

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";

    // 防路径穿越
    const filePath = normalize(join(ROOT, pathname));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404 Not Found");
      return;
    }

    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(body);
  } catch (e) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(`500 ${e.message}`);
  }
});

/**
 * 监听端口，被占用时自动顺延到下一个
 *
 * ★ 为什么需要：之前手动起的服务没关，再跑 serve 就直接 EADDRINUSE 崩掉，
 *   还得自己去查进程。自动换端口省掉这一步。
 * ★ 顺延时必须喊一嗓子：浏览器数据按端口隔离，新端口是空库（播种示例），
 *   不喊就会有人把空库当成自己的库（已经栽过两次）。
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
    if (err.code === "EADDRINUSE" && tries > 0) {
      console.log(`  端口 ${port} 被占用，试 ${port + 1} …`);
      console.log(`  ⚠ 数据按端口隔离：你的库在占着 ${port} 的那个实例上。`);
      console.log(`    ${port + 1} 是空库，首次打开只会播种示例数据；`);
      console.log(`    不是故意要第二个库就关掉本窗口，直接开 http://127.0.0.1:${port}`);
      listen(port + 1, tries - 1);
      return;
    }
    if (err.code === "EADDRINUSE") {
      console.error(`\n  ✗ 5273-${port} 全都被占用了。`);
      console.error(`    可能是之前开的服务没关（关掉那个窗口），或者换一个端口：`);
      console.error(`    $env:PORT=8899; npm run serve\n`);
      process.exit(1);
    }
    throw err;
  };

  server.once("error", onError);
  server.once("listening", onListening);
  server.listen(port, "127.0.0.1");
}

listen(PORT);
