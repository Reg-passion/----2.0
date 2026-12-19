import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STAMP_REL, writeBuildStamp } from "./build-stamp.mjs";

/**
 * tsc 编译成功后立刻记一份构建指纹（内容哈希）
 *
 * 为什么要单独一步：
 *   只有「刚编译完就记」，这份存档才能代表「产物确实是当前这份源码编译出来的」。
 *   记在编译之前等于自说自话；记在打包之后就分不清产物是刚编的还是旧的。
 *
 * 挂在 npm run build 的 tsc 后面（见 package.json）：
 *   node scripts/clean-dist.mjs && tsc -p tsconfig.build.json
 *     && node scripts/write-build-stamp.mjs && node scripts/build-assets.mjs
 *
 * 仓库根按脚本自身位置解析，不信 cwd：在别处执行也不会把记录写到别的仓库去。
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const stamp = writeBuildStamp(ROOT);
const sourceCount = Object.keys(stamp.sources).length;
const artifactCount = Object.keys(stamp.artifacts).length;
console.log(
  `[build-stamp] 已记录 ${sourceCount} 个源文件、${artifactCount} 个产物的内容指纹 → ${join(STAMP_REL)}`,
);
