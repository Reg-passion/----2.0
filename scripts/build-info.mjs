import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

/**
 * 构建指纹工具（零依赖）
 *
 * 两件事：
 *   1. sourceFingerprint：把会影响产物的源文件拼起来算哈希，写进 dist/web/build.json，
 *      让 bundle() 能判断 dist 是否还对得上源码。
 *   2. contentFingerprint：把 dist/web 里除 index.html / build.json 之外的所有文件
 *      算一个内容指纹，作为页面里看得见的 buildId，页面用它和 build.json 自比发现过期。
 */

const SOURCE_EXT = /\.(?:ts|css)$/;

function walk(root, relDir, out) {
  const abs = join(root, relDir);
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(root, rel, out);
    else out.push(rel);
  }
}

/** 会影响产物的源文件（排除测试文件），路径统一用 `/` 分隔 */
export function collectSourceFiles(root) {
  const all = [];
  walk(root, "packages", all);
  walk(root, "apps/desktop/src", all);
  const picked = all
    .filter((rel) => SOURCE_EXT.test(rel) && !rel.endsWith(".test.ts"))
    .sort();
  for (const extra of [
    "scripts/bundle.mjs",
    "scripts/build-assets.mjs",
    "scripts/build-info.mjs",
    "scripts/build-stamp.mjs",
    "scripts/write-build-stamp.mjs",
    "tsconfig.json",
    "tsconfig.build.json",
    "package.json",
  ]) {
    // 配置文件缺了（比如打包器测试的临时目录）就跳过，不因为没有 package.json 报错
    if (existsSync(join(root, extra))) picked.push(extra);
  }
  return picked;
}

/** 源码指纹：路径 + 文件字节，排序后喂 sha256 */
export function sourceFingerprint(root) {
  const h = createHash("sha256");
  for (const rel of collectSourceFiles(root)) {
    h.update(rel);
    h.update("\0");
    h.update(readFileSync(join(root, rel)));
    h.update("\0");
  }
  return h.digest("hex");
}

/** dist/web 内容指纹（默认跳过 index.html 与 build.json，避免自指） */
export function contentFingerprint(distDir, exclude = new Set(["index.html", "build.json"])) {
  const all = [];
  walk(distDir, "", all);
  const h = createHash("sha256");
  const kept = all.filter((rel) => !exclude.has(rel)).sort();
  for (const rel of kept) {
    h.update(rel);
    h.update("\0");
    h.update(readFileSync(join(distDir, rel)));
    h.update("\0");
  }
  return h.digest("hex");
}
