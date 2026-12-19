/**
 * 清掉上一版产物再编译
 *
 * tsc 只增量写文件、不清理 outDir：源文件改名或删掉后，旧的 .js 会一直躺在 dist/web 里，
 * 被 npm run sync:android 原样打进 APK。先清空再编，dist 才严格等于当前源码。
 *
 * 删除目标固定按脚本所在仓库根解析，不信 cwd：在别处执行
 * `node .../clean-dist.mjs` 时旧实现会删掉那个目录的 dist/web。
 *
 * 顺手把上一版的构建指纹存档（dist/.build-stamp.json）一起删掉：
 * 它记的是「这份产物是这份源码编译出来的」，产物都清空了还留着它，
 * 下一次检查就会拿着旧存档去比新源码，比出来的结论没意义。
 */

import { rmSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const rel of ["dist/web", "dist/.build-stamp.json"]) {
  const target = resolve(ROOT, rel);
  const inside = relative(ROOT, target);
  if (inside.startsWith("..") || inside === "" || inside.includes(`..${sep}`)) {
    throw new Error(`[clean-dist] 拒绝删除仓库外的目录：${target}`);
  }
  console.log(`[clean-dist] 清理 ${target}`);
  rmSync(target, { recursive: true, force: true });
}
