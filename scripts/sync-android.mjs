#!/usr/bin/env node
/**
 * 把 dist/web 同步进安卓工程的两处 webDir
 *
 * 为什么要有这个脚本：
 *   本项目没有 Capacitor CLI，`npx cap sync` 用不了，两处镜像以前靠手敲 rm + cp。
 *   手敲有两个坑：漏了「先删」会把上一版已经删掉的模块继续留在包里；
 *   整包拷又会把十几份 *.test.js 一起打进 APK（运行时没人 import，纯占体积）。
 *   先删后拷 + 剔掉测试产物，两个坑一起堵掉。
 *
 * assets/ 顶层手工维护的 capacitor.config.json 与 capacitor.plugins.json 不在
 * public/ 里面，本脚本只重写 app/ 与 assets/public/ 这两个纯生成物目录。
 */

import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, sep } from "node:path";

const ROOT = process.cwd();
const SRC = join(ROOT, "dist", "web");

const TARGETS = [
  join(ROOT, "android-app", "app"),
  join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public"),
];

/** 测试产物不进手机包 */
const isTestArtifact = (p) => p.endsWith(".test.js");

function relativeLabel(p) {
  return p.startsWith(ROOT + sep) ? p.slice(ROOT.length + 1) : p;
}

function countFiles(dir) {
  let files = 0;
  let tests = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const sub = countFiles(join(dir, entry.name));
      files += sub.files;
      tests += sub.tests;
    } else {
      files++;
      if (isTestArtifact(entry.name)) tests++;
    }
  }
  return { files, tests };
}

if (!existsSync(join(SRC, "index.html"))) {
  console.error("[sync-android] 没找到 dist/web/index.html —— 先跑 npm run build");
  process.exit(1);
}

const src = countFiles(SRC);
console.log(`[sync-android] 源 ${relativeLabel(SRC)}：${src.files} 个文件（测试产物 ${src.tests} 个）`);

for (const dest of TARGETS) {
  rmSync(dest, { recursive: true, force: true });
  cpSync(SRC, dest, { recursive: true, filter: (p) => !isTestArtifact(p) });
  const after = countFiles(dest);
  console.log(
    `[sync-android] -> ${relativeLabel(dest)}：${after.files} 个文件，测试产物 ${after.tests} 个` +
      (after.tests === 0 ? "" : "  ★ 仍有测试文件，检查 filter"),
  );
  console.log(`             剔掉 ${src.files - after.files} 个，${src.files} → ${after.files}`);
}

console.log("[sync-android] 下一步：cd android-app/android && ./gradlew assembleDebug --offline");
