/**
 * 清掉上一版产物再编译
 *
 * tsc 只增量写文件、不清理 outDir：源文件改名或删掉后，旧的 .js 会一直躺在 dist/web 里，
 * 被 npm run sync:android 原样打进 APK。先清空再编，dist 才严格等于当前源码。
 */

import { rmSync } from "node:fs";
import { resolve } from "node:path";

rmSync(resolve(process.cwd(), "dist/web"), { recursive: true, force: true });
