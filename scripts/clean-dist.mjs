/**
 * 清掉上一版产物再编译
 *
 * tsc 只增量写文件、不清理 outDir：源文件改名或删掉后，旧的 .js 会一直躺在 dist/web 里，
 * 被 npm run sync:android 原样打进 APK。先清空再编，dist 才严格等于当前源码。
 *
 * 删除目标固定按脚本所在仓库根解析，不信 cwd：在别处执行
 * `node .../clean-dist.mjs` 时旧实现会删掉那个目录的 dist/web。
 */

import { rmSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = resolve(ROOT, "dist/web");
const rel = relative(ROOT, target);
if (rel.startsWith("..") || rel === "" || rel.includes(`..${sep}`)) {
  throw new Error(`[clean-dist] 拒绝删除仓库外的目录：${target}`);
}
console.log(`[clean-dist] 清理 ${target}`);
rmSync(target, { recursive: true, force: true });
