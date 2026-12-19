import { artifactRelOf, readBuildStamp, verifyBuildStamp, writeBuildStamp } from "./build-stamp.mjs";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 构建指纹存档（内容指纹版）的测试
 *
 * ★ 这个文件为什么值得存在：
 *   「产物是不是当前源码编译出来的」这道闸门，是这个项目最容易骗过用户的地方 ——
 *   页面看着是新版、实际跑的是旧代码。以前这道闸门看文件时间戳，而时间戳会骗人：
 *   拷贝文件、git checkout 会把源码 mtime 顶到「现在」（源码没变却被判过期），
 *   把产物 mtime 往回拨又能让源码改了也不报（发出去的是旧代码）。
 *   现在改成比内容，判据只认字节，不再看时间。
 *
 *   这些用例把「时间戳不动也能查出来」钉死，别让以后有人改回 mtime。
 *
 * ★ 放在 scripts/ 而不是 packages/core/src/：
 *   测的是构建脚本本身，不是核心库；仓库根的 run-tests.mjs 会自动发现 scripts 下的
 *   *.test.ts，tsconfig.json 也把 scripts 下的测试文件纳入了类型检查。
 */

function makeTree(): { r: string; dist: string } {
  const r = mkdtempSync(join(tmpdir(), "mm-stamp-"));
  const dist = join(r, "dist/web");
  const files: Record<string, string> = {
    "packages/core/src/a.ts": `export const one = 1;\n`,
    "apps/desktop/src/main.ts": `import { one } from "../../../packages/core/src/a.js";\nexport function boot() { return one; }\nconsole.log(boot());\n`,
  };
  for (const [rel, src] of Object.entries(files)) {
    const jsRel = rel.replace(/\.ts$/, ".js");
    mkdirSync(join(r, rel, ".."), { recursive: true });
    writeFileSync(join(r, rel), src);
    mkdirSync(join(dist, jsRel, ".."), { recursive: true });
    writeFileSync(join(dist, jsRel), src);
  }
  return { r, dist };
}

describe("构建指纹存档", () => {
  it("源文件 → 产物文件的对应关系：.ts 变 .js，.css 原样拷贝，配置文件没有产物", () => {
    expect(artifactRelOf("packages/core/src/a.ts")).toBe("packages/core/src/a.js");
    expect(artifactRelOf("packages/ui/src/styles/main.css")).toBe("packages/ui/src/styles/main.css");
    expect(artifactRelOf("package.json")).toBe(null);
    expect(artifactRelOf("tsconfig.json")).toBe(null);
  });

  it("写完存档就能读回来，源文件都在里面", () => {
    const { r, dist } = makeTree();
    try {
      const stamp = writeBuildStamp(r, { dist });
      expect(Object.keys(stamp.sources).length).toBeGreaterThanOrEqual(2);
      const back = readBuildStamp(r);
      expect(back !== null).toBe(true);
      expect(back!.sources["packages/core/src/a.ts"]).toBe(stamp.sources["packages/core/src/a.ts"]);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("没写存档就报「缺少构建指纹」，不是放行", () => {
    const { r, dist } = makeTree();
    try {
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("缺少构建指纹");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("写完存档、内容没动 → 通过", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      expect(verifyBuildStamp(r, { dist }).ok).toBe(true);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("源码内容变了 → 报出来，并且点名是哪个文件", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      // 关键：时间戳往前拨，让「看 mtime」的老判据查不出来
      const old = new Date(Date.now() - 60_000);
      writeFileSync(join(r, "packages/core/src/a.ts"), `export const one = 2;\n`);
      utimesSync(join(r, "packages/core/src/a.ts"), old, old);
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("packages/core/src/a.ts");
      expect(verdict.problems.join("；")).toContain("内容变了");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("产物内容被改过 → 报「与构建时不一致」", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      writeFileSync(join(dist, "packages/core/src/a.js"), `export const one = 999;\n`);
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("与构建时不一致");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("产物缺了 → 报「缺失」", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      rmSync(join(dist, "packages/core/src/a.js"));
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("缺失");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("构建之后才新增的源文件 → 报「没进过产物」", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      writeFileSync(join(r, "packages/core/src/b.ts"), `export const two = 2;\n`);
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("没进过产物");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("源码删了 → 报出来（产物里还留着它编出来的东西）", () => {
    const { r, dist } = makeTree();
    try {
      writeBuildStamp(r, { dist });
      rmSync(join(r, "packages/core/src/a.ts"));
      const verdict = verifyBuildStamp(r, { dist });
      expect(verdict.ok).toBe(false);
      expect(verdict.problems.join("；")).toContain("已删掉");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
});
