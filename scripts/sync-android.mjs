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
 *
 * 先比对目录指纹：已经一致就整目录跳过，不产生任何写入（Gradle 不会白重跑资源任务）。
 */

import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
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

/**
 * 目录内容指纹：路径排序后逐个喂「相对路径 + 文件字节」。
 * 用来判断镜像是不是已经和 dist/web 一字不差——是就别再删了重拷。
 */
function contentHash(dir) {
  const list = [];
  const walk = (d, prefix) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(d, entry.name), rel);
      else if (!isTestArtifact(entry.name)) list.push(rel);
    }
  };
  walk(dir, "");
  const h = createHash("sha256");
  for (const rel of list.sort()) {
    h.write(rel);
    h.write("\0");
    h.write(readFileSync(join(dir, rel)));
    h.write("\0");
  }
  return { hash: h.digest("hex").slice(0, 16), files: list.length };
}

if (!existsSync(join(SRC, "index.html"))) {
  console.error("[sync-android] 没找到 dist/web/index.html —— 先跑 npm run build");
  process.exit(1);
}

const src = countFiles(SRC);
const srcSum = contentHash(SRC);
console.log(
  `[sync-android] 源 ${relativeLabel(SRC)}：${src.files} 个文件（测试产物 ${src.tests} 个）指纹 ${srcSum.hash}`,
);

for (const dest of TARGETS) {
  const label = relativeLabel(dest);
  // 已经一字不差就别删了重拷：整包重刷会让 Gradle 认为资源全变，后面每次构建都白重跑一遍打包
  if (existsSync(join(dest, "index.html"))) {
    const have = contentHash(dest);
    if (have.hash === srcSum.hash) {
      console.log(`[sync-android] -> ${label}：${have.files} 个文件，与源一致，跳过写入`);
      continue;
    }
    console.log(`[sync-android] -> ${label}：指纹 ${have.hash} ≠ ${srcSum.hash}，重写`);
  }
  rmSync(dest, { recursive: true, force: true });
  cpSync(SRC, dest, { recursive: true, filter: (p) => !isTestArtifact(p) });
  const after = countFiles(dest);
  console.log(
    `[sync-android]    ${after.files} 个文件，测试产物 ${after.tests} 个` +
      (after.tests === 0 ? "" : "  ★ 仍有测试文件，检查 filter"),
  );
  console.log(`             剔掉 ${src.files - after.files} 个，${src.files} → ${after.files}`);
}

console.log("[sync-android] 下一步：cd android-app/android && ./gradlew assembleDebug --offline");
