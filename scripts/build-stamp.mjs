import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { collectSourceFiles } from "./build-info.mjs";
import { compactCss } from "./css-compact.mjs";

/**
 * 构建指纹存档（内容指纹版）
 *
 * 为什么要有这份东西：
 *   以前判「产物过不过期」看的是文件时间戳（源码 mtime 比产物 mtime 新 = 过期）。
 *   时间戳这东西靠不住：
 *     - 拷贝文件、git checkout、解压 zip 都会把 mtime 顶到「现在」，
 *       于是源码明明没变，却被判成过期，逼人白跑一次构建；
 *     - 反过来，文件系统时间精度只到秒、或者有人手动把产物的时间戳拨到后面，
 *       源码改了产物没重编译也会被判成「新鲜」—— 页面看着是新版，实际跑的是旧代码。
 *   这两种错法都会让人「不知道该信哪个」，而这个项目最怕的就是用户跑着旧版却以为在跑新版。
 *
 * 所以改成比内容：构建时把每个源文件的字节哈希、以及它编译出来的产物的字节哈希
 * 记进一份存档（dist/.build-stamp.json）；检查时按内容重算一遍，对不上就报过期。
 *   - 源码内容变了 → 指纹不同 → 报「源码 X 内容变了」，并点名是哪个文件；
 *   - 产物内容变了（被手改过、或者不是这次编译出来的）→ 报「产物 X 与构建时不一致」；
 *   - 产物缺了 → 报「产物 X 缺失」；
 *   - 存档不存在 → 直接报错（宁可拦住，也不发一份说不清来路的产物）。
 *
 * 存档放在 dist/ 根下（不是 dist/web/）：dist/web 会被原样打进 APK，
 * 这份是本地构建记录，不该进包。
 *
 * 存档什么时候写：tsc 编译成功之后立刻写（scripts/write-build-stamp.mjs）。
 * 只有紧跟在编译后面写，才代表「产物确实是这份源码编译出来的」；
 * 写早了（编译前）等于自说自话，写晚了（打包之后）就分不清产物是新的还是旧的。
 */

export const STAMP_REL = "dist/.build-stamp.json";

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** 文件内容的 sha256；文件不在或读不了就返回 null */
function hashFile(abs) {
  try {
    return sha256(readFileSync(abs));
  } catch {
    return null;
  }
}

/**
 * 源文件对应的产物文件（相对 dist/web 的路径）
 *   .ts  → tsc 编译成同名 .js
 *   .css → build-assets 经 compactCss 压缩后写到同名路径
 * 配置文件（package.json / tsconfig.json / 构建脚本）没有对应产物 → null
 */
export function artifactRelOf(rel) {
  if (rel.endsWith(".ts")) return rel.replace(/\.ts$/, ".js");
  if (rel.endsWith(".css")) return rel;
  return null;
}

/**
 * 写一份构建指纹存档
 *
 * @param root 仓库根
 * @param options.dist 产物目录（默认 root/dist/web）
 */
export function writeBuildStamp(root, options = {}) {
  const dist = options.dist ?? join(root, "dist/web");
  const sources = {};
  const artifacts = {};
  for (const rel of collectSourceFiles(root)) {
    const srcHash = hashFile(join(root, rel));
    if (srcHash === null) continue;
    sources[rel] = srcHash;
    const artRel = artifactRelOf(rel);
    if (!artRel) continue;
    if (rel.endsWith(".css")) {
      // 样式产物 = compactCss(源样式)：源哈希与期望产物哈希都要记，打包前也能核对
      const mini = compactCss(readFileSync(join(root, rel), "utf8"));
      artifacts[artRel] = { hash: sha256(Buffer.from(mini, "utf8")), kind: "copied" };
    } else {
      artifacts[artRel] = { hash: hashFile(join(dist, artRel)), kind: "compiled" };
    }
  }
  const stamp = {
    schema: 1,
    builtAt: new Date().toISOString(),
    sources,
    artifacts,
  };
  const abs = join(root, STAMP_REL);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(stamp, null, 2)}\n`);
  return stamp;
}

/** 读存档；没有 / 读不懂 / 版本不对都当没有（宁可报错拦住） */
export function readBuildStamp(root) {
  const abs = join(root, STAMP_REL);
  if (!existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(readFileSync(abs, "utf8"));
    if (!parsed || parsed.schema !== 1) return null;
    if (!parsed.sources || typeof parsed.sources !== "object") return null;
    if (!parsed.artifacts || typeof parsed.artifacts !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 拿当前源码与当前产物去和存档对一遍
 *
 * @returns {{ok: boolean, problems: string[]}} problems 是人话，直接拼进报错
 */
export function verifyBuildStamp(root, options = {}) {
  const dist = options.dist ?? join(root, "dist/web");
  const problems = [];
  const stamp = readBuildStamp(root);
  if (!stamp) {
    problems.push(`缺少构建指纹存档 ${STAMP_REL}（没跑过完整的 npm run build，或产物目录被清掉了）`);
    return { ok: false, problems };
  }

  // 源码：内容变了、删了、或者构建之后才冒出来
  for (const rel of collectSourceFiles(root)) {
    const recorded = stamp.sources[rel];
    if (typeof recorded !== "string") {
      problems.push(`源码 ${rel} 是这次构建之后才有的，没进过产物`);
      continue;
    }
    const current = hashFile(join(root, rel));
    if (current === null) continue;
    if (current !== recorded) problems.push(`源码 ${rel} 内容变了（内容指纹不同）`);
  }
  for (const rel of Object.keys(stamp.sources)) {
    if (!existsSync(join(root, rel))) problems.push(`源码 ${rel} 已删掉，但产物里还留着它编译出来的东西`);
  }

  // 产物：缺了，或者内容跟构建时不是一个样
  for (const [rel, info] of Object.entries(stamp.artifacts)) {
    const abs = join(dist, rel);
    if (!existsSync(abs)) {
      problems.push(`产物 ${rel} 缺失`);
      continue;
    }
    if (!info || typeof info.hash !== "string") continue;
    const current = hashFile(abs);
    if (current !== info.hash) {
      problems.push(`产物 ${rel} 内容与构建时不一致（被改过，或者不是这次编译出来的）`);
    }
  }

  return { ok: problems.length === 0, problems };
}
