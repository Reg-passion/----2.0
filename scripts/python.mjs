/**
 * 找一个能用的 Python 再跑脚本
 *
 * ★ 为什么需要它：package.json 里原本写死 `python scripts/make-icons.py`。
 *   Windows 上 `python` 常在，macOS / Linux 上叫 `python3`（有些发行版干脆没有 `python`），
 *   Windows 的 Python Launcher 又叫 `py` 且要带 `-3`。写死一个名字，
 *   换台机器就 `command not found`。
 *
 * 用法：node scripts/python.mjs scripts/make-icons.py [参数...]
 * 依次试：$PYTHON → python3 → python → py -3
 *
 * 找不到就报错退出（并把试过的名字列出来），不做「悄悄跳过」——
 * 图标没生成还当成功，才是最坑的。
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/** 候选解释器：可执行名 + 可选参数 */
const CANDIDATES = [
  { cmd: "python3", args: [] },
  { cmd: "python", args: [] },
  { cmd: "py", args: ["-3"] },
];

/** 跑一下 --version，退出码 0 就算能用 */
function works(cmd, args) {
  return new Promise((done) => {
    let p;
    try {
      p = spawn(cmd, [...args, "--version"], { stdio: "ignore" });
    } catch {
      done(false);
      return;
    }
    p.on("error", () => done(false));
    p.on("exit", (code) => done(code === 0));
  });
}

/** 找到解释器：$PYTHON 优先，其次按候选顺序试 */
async function findPython() {
  const tried = [];
  const envPy = process.env.PYTHON?.trim();
  if (envPy) {
    const parts = envPy.split(/\s+/);
    if (await works(parts[0], parts.slice(1))) return { cmd: parts[0], args: parts.slice(1) };
    tried.push(`$PYTHON=${envPy}`);
  }
  for (const c of CANDIDATES) {
    if (await works(c.cmd, c.args)) return { cmd: c.cmd, args: c.args, tried };
    tried.push(c.cmd);
  }
  return { tried };
}

function spawnAndWait(cmd, args) {
  const child = spawn(cmd, args, { stdio: "inherit" });
  child.on("error", (e) => {
    console.error(`启动 ${cmd} 失败：${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.exit(1);
    process.exit(code ?? 0);
  });
}

const argv = process.argv.slice(2);
if (argv.length === 0) {
  console.error("用法：node scripts/python.mjs <脚本.py> [参数...]");
  process.exit(2);
}

const script = resolve(fileURLToPath(new URL("..", import.meta.url)), argv[0]);
if (!existsSync(script)) {
  console.error(`找不到脚本：${script}`);
  process.exit(2);
}

const found = await findPython();
if (!found.cmd) {
  console.error("找不到可用的 Python。依次试过：");
  for (const t of found.tried ?? []) console.error(`  - ${t}`);
  console.error("装一个 Python，或者设 $env:PYTHON 指向可执行文件。");
  process.exit(1);
}

spawnAndWait(found.cmd, [...found.args, script, ...argv.slice(1)]);
