#!/usr/bin/env node
/**
 * 把 dist/web 同步进安卓工程真正打包用的那一处 webDir
 *
 * 为什么要有这个脚本：
 *   本项目没有 Capacitor CLI，`npx cap sync` 用不了，镜像以前靠手敲 rm + cp。
 *   手敲有两个坑：漏了「先删」会把上一版已经删掉的模块继续留在包里；
 *   整包拷又会把十几份 *.test.js 一起打进 APK（运行时没人 import，纯占体积）。
 *   先删后拷 + 剔掉测试产物，两个坑一起堵掉。
 *
 * assets/ 顶层手工维护的 capacitor.config.json 不在 public/ 里面，
 * 本脚本只重写 android/assets/public/ 这一个纯生成物目录。
 *
 * 先比对目录指纹：已经一致就整目录跳过，不产生任何写入（Gradle 不会白重跑资源任务）。
 * 写入走「同目录临时目录 → 换入」：中途失败不会留下半份被打进 APK；
 * 上次崩溃遗留的 .tmp-* / .old-* 目录在本次开头清掉（缺 public 时用最新 .old-* 恢复）。
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyBuildStamp } from "./build-stamp.mjs";

// 仓库根锚在脚本位置上，不看 cwd（同 scripts/serve.mjs 的写法）
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const SRC = join(ROOT, "dist", "web");

// 只维护 Gradle 真正吃进 APK 的那份镜像。
// android-app/app 是早期留下的死镜像（没有 Capacitor CLI / 构建脚本消费它），不再同步。
const TARGETS = [join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public")];

/** 测试产物不进手机包 */
const isTestArtifact = (p) => p.endsWith(".test.js");

/**
 * bundle 形态下，dist/web 里那 36 个散落的 .js 已经没有任何人 import 了
 * （index.html 只引 bundle.js），拷进 APK 纯占体积。
 * build-assets.mjs 会写下 .bundled 标记，读到它就剔掉散 js；ESM 形态下没有这个文件，照旧全拷。
 */
const USE_BUNDLE = existsSync(join(SRC, ".bundled"));
const isDeadModule = (p) => USE_BUNDLE && p.endsWith(".js") && !p.endsWith("bundle.js");
/**
 * 构建标记只在 dist 里有意义（给本脚本读），没必要塞进安装包。
 * ★ 两种分隔符都要认：cpSync 的 filter 给的是平台原生路径（Windows 是反斜杠），
 *   而 contentHash 内部用的是 `/`；只写 `/.bundled` 在 Windows 上永远命中不了。
 */
const isBuildMarker = (p) => /[\\/]\.bundled$/.test(p) || p === ".bundled";

function relativeLabel(p) {
  return p.startsWith(ROOT + sep) ? p.slice(ROOT.length + 1) : p;
}

/** 这份文件要不要进手机包 */
const isSkipped = (p) => isTestArtifact(p) || isDeadModule(p) || isBuildMarker(p);

/** Windows 上目录刚被别的进程看过时 rename / rm 常见 EPERM / EBUSY：短暂重试几次 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function retryFs(fn, tries = 5) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return fn();
    } catch (e) {
      lastErr = e;
      const code = e && e.code;
      if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(code) || i === tries - 1) throw e;
      sleepSync(80 * (i + 1));
    }
  }
  throw lastErr;
}
function rmDirForce(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // 清不掉的遗留目录下次再清；不是本次同步的致命错误
  }
}

/**
 * 清理上一次中途失败留下的临时 / 旧目录
 *
 * 没清干净的话它们会同在 assets/ 下，被 Gradle 一起当资源打进 APK。
 * 如果目标目录本身不在而有一个完整的 .old-*，说明上次在换入时崩了，先把它恢复回来。
 */
function cleanupStale(dest) {
  const parent = join(dest, "..");
  const base = basename(dest);
  if (!existsSync(parent)) return;
  const staleOld = [];
  for (const name of readdirSync(parent)) {
    if (!name.startsWith(base + ".tmp-") && !name.startsWith(base + ".old-")) continue;
    const abs = join(parent, name);
    if (name.startsWith(base + ".old-") && !existsSync(dest)) {
      staleOld.push(abs);
      continue;
    }
    rmDirForce(abs);
  }
  if (staleOld.length > 0) {
    staleOld.sort((a, b) => {
      try {
        return statSync(b).mtimeMs - statSync(a).mtimeMs;
      } catch {
        return 0;
      }
    });
    try {
      retryFs(() => renameSync(staleOld[0], dest));
      console.log(`[sync-android] 发现上次中断的旧镜像，已恢复到 ${relativeLabel(dest)}`);
    } catch {
      // 恢复不了就留着 old 目录，下面也别删它
      staleOld.shift();
    }
  }
  for (const abs of staleOld) rmDirForce(abs);
  // 恢复或删完后仍没目标目录也没关系，后面会整份重拷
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
 * 只算会被拷过去的文件，否则「源里有散 js、目标里按规则剔掉了」会永远判为不一致，每次白删白拷。
 */
function contentHash(dir) {
  const list = [];
  const walk = (d, prefix) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(d, entry.name), rel);
      else if (!isSkipped(rel)) list.push(rel);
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

// ★ 产物得是当前源码编译出来的那一份（内容指纹核对，见 scripts/build-stamp.mjs）。
//   改了源码忘了 build，这里会拦住：否则把旧产物打进 APK，手机上跑着旧代码还以为同步成功。
//   确实要强推现成产物：加 --force。
if (!process.argv.includes("--force")) {
  const check = verifyBuildStamp(ROOT, { dist: SRC });
  if (!check.ok) {
    console.error("[sync-android] dist/web 与当前源码对不上，拒绝同步：");
    for (const p of check.problems.slice(0, 8)) console.error(`  - ${p}`);
    if (check.problems.length > 8) console.error(`  … 等 ${check.problems.length} 处`);
    console.error("  先跑 npm run build；确定要强推现成产物就加 --force");
    process.exit(1);
  }
}

const src = countFiles(SRC);
const srcSum = contentHash(SRC);
console.log(
  `[sync-android] 源 ${relativeLabel(SRC)}：${src.files} 个文件（测试产物 ${src.tests} 个）指纹 ${srcSum.hash}` +
    (USE_BUNDLE ? "\n              bundle 形态：散落的 ESM 模块已由 bundle.js 取代，不进包" : ""),
);

// capacitor.config.json 只保留 android-app/ 下的一份源，assets 里由同步脚本生成
// （纯本地应用不需要 CapacitorHttp 劫持 fetch/XHR，plugins 配置已去掉）。
const capSource = join(ROOT, "android-app", "capacitor.config.json");
const capTarget = join(ROOT, "android-app", "android", "app", "src", "main", "assets", "capacitor.config.json");
if (existsSync(capSource)) {
  const prev = existsSync(capTarget) ? readFileSync(capTarget, "utf8") : null;
  const next = readFileSync(capSource, "utf8");
  if (prev !== next) {
    copyFileSync(capSource, capTarget);
    console.log(`[sync-android] 更新 ${relativeLabel(capTarget)}`);
  }
}

for (const dest of TARGETS) {
  const label = relativeLabel(dest);
  cleanupStale(dest);
  /**
   * 只在「该有的文件都一致」时才跳过写入。
   * 光比指纹不够：指纹只统计该进包的文件，于是「目标里多出几个不该在的文件」
   * （比如上次留下的 .bundled、或早先敲进包的散 js）算不出差异，会一直留在安装包里。
   * 实测就踩过：报告「5 个文件，与源一致，跳过写入」，目录里却还躺着 .bundled。
   */
  if (existsSync(join(dest, "index.html"))) {
    const have = contentHash(dest);
    const strays = countFiles(dest).files - have.files;
    if (have.hash === srcSum.hash && strays === 0) {
      console.log(`[sync-android] -> ${label}：${have.files} 个文件，与源一致，跳过写入`);
      continue;
    }
    console.log(
      `[sync-android] -> ${label}：` +
        (have.hash === srcSum.hash
          ? `内容一致但多出 ${strays} 个不该进包的文件，重写`
          : `指纹 ${have.hash} ≠ ${srcSum.hash}，重写`),
    );
  }
  // 先拷到同目录临时目录，校验通过后再整体换上；中途失败不会留下半份被打进 APK
  const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
  const old = `${dest}.old-${process.pid}-${Date.now()}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(join(dest, ".."), { recursive: true });
  cpSync(SRC, tmp, {
    recursive: true,
    filter: (p) => !isSkipped(relativeLabel(p)),
  });
  let swappedOld = false;
  try {
    if (existsSync(dest)) {
      retryFs(() => renameSync(dest, old));
      swappedOld = true;
    }
    retryFs(() => renameSync(tmp, dest));
  } catch (e) {
    // 换入失败：把旧目录放回去，清掉临时目录后再把错误抛给调用方
    if (swappedOld && !existsSync(dest)) {
      try {
        retryFs(() => renameSync(old, dest));
      } catch {
        // 恢复也失败时只能保留 old 目录，至少不静默丢掉已有一份
      }
    }
    rmDirForce(tmp);
    throw e;
  }
  if (swappedOld) rmDirForce(old);
  const after = countFiles(dest);
  console.log(
    `[sync-android]    ${after.files} 个文件，测试产物 ${after.tests} 个` +
      (after.tests === 0 ? "" : "  ★ 仍有测试文件，检查 filter"),
  );
  console.log(`             剔掉 ${src.files - after.files} 个，${src.files} → ${after.files}`);
}

console.log("[sync-android] 下一步：cd android-app/android && ./gradlew assembleDebug --offline");
