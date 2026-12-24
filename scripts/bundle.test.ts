import { runInNewContext, Script } from "node:vm";
import { bundle, compactBundleCode, compactCss, encodeModulePath, findResidualModuleSyntax } from "./bundle.mjs";
import { writeBuildStamp } from "./build-stamp.mjs";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 打包器测试
 *
 * 为什么值得测：bundle.mjs 是把所有 ESM 模块手工拼成一个普通 <script>，
 * 一旦 import/export 的改写有偏差，浏览器里就是「某个函数 undefined」，
 * 而且报错位置离真正的错误很远。
 *
 * 以前这里直接调 bundle() 读仓库的 dist/web，没 build 时 catch 掉异常、
 * 每条用例 `if (!code) return` 静默通过 —— 干净 clone 上打包器安全网一条都没跑。
 * 现在在临时目录里现搭一棵小模块树，不依赖 dist/web，也不吞异常。
 *
 * ★ 这个文件为什么放在 scripts/ 而不是 packages/core/src/：
 *   它测的是打包脚本本身，不是 core 运行时。放在运行时包里等于让「核心库」
 *   背上一个跟自己无关的测试依赖；构建产物里也不该混进打包器的测试。
 *   （scripts/ 下的 .test.ts 由仓库根的 run-tests.mjs 自动发现，
 *     tsconfig.json 也把 scripts 下的测试文件纳入了类型检查。）
 */

const root = mkdtempSync(join(tmpdir(), "mm-bundle-"));
const SOURCES: Record<string, string> = {
  "packages/core/src/a.ts": `const note = "export function fake() {}";
/* import { nope } from "./x.js"; */
const tpl = \`line one
export function notReal() {}
import { nope2 } from "./z.js";
\`;
export function greet(name) { return \`hi \${name}\` + tpl.length; }
`,
  "packages/core/src/b.ts": `const val = "world";
export { val as x };
`,
  "apps/desktop/src/main.ts": `import { greet } from "../../../packages/core/src/a.js";
import { x as y } from "../../../packages/core/src/b.js";
export function boot() { return greet(y); }
console.log(boot());
`,
};

let code = "";
let order: string[] = [];
let thrown: unknown = null;
try {
  const dist = join(root, "dist/web");
  for (const [rel, src] of Object.entries(SOURCES)) {
    const jsRel = rel.replace(/\.ts$/, ".js");
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), src);
    mkdirSync(join(dist, jsRel, ".."), { recursive: true });
    writeFileSync(join(dist, jsRel), src);
  }
  // 记一份构建指纹：相当于 tsc 编完、写存档那一步（没它，新鲜度校验会直接拦下）
  writeBuildStamp(root, { dist });
  const out = bundle({ root, dist, verifyManifest: false });
  code = out.code;
  order = out.order;
} catch (e) {
  thrown = e;
}
rmSync(root, { recursive: true, force: true });

describe("bundle 打包器", () => {
  it("fixture 能打包成功（不再静默跳过）", () => {
    if (thrown) throw thrown;
    expect(code.length > 0).toBe(true);
  });

  it("3 个模块，入口排最后", () => {
    expect(order.length).toBe(3);
    expect(order[order.length - 1]).toBe("apps/desktop/src/main.js");
  });

  it("依赖永远排在使用者前面（拓扑序）", () => {
    const index = new Map<string, number>();
    order.forEach((rel, i) => index.set(rel, i));
    for (const [user, dep] of [
      ["apps/desktop/src/main.js", "packages/core/src/a.js"],
      ["apps/desktop/src/main.js", "packages/core/src/b.js"],
    ] as const) {
      const u = index.get(user);
      const d = index.get(dep);
      expect(u).toBeDefined();
      expect(d).toBeDefined();
      expect(d! < u!).toBe(true);
    }
  });

  it("产物里没有任何模块语法残留（整包按代码区检查）", () => {
    // 模板文本里有合法的 import / export 行，但按代码区遮罩后不得误报
    expect(findResidualModuleSyntax(code)).toBe(null);
    // 真的漏了模块语句时安全网仍要报出来
    expect(findResidualModuleSyntax(`${code}\nexport function leaked() {}\n`)).toBe("export 语句");
    expect(findResidualModuleSyntax(`${code}\nimport { a } from "./x.js";\n`)).toBe("静态 import");
    expect(findResidualModuleSyntax('const s = `\nexport function ok() {}\n`;')).toBe(null);
  });

  it("每个模块各自一个函数作用域", () => {
    const fnCount = code.match(/^function m\$/gm) ?? [];
    expect(fnCount.length).toBe(order.length);
  });

  it("产物不含 import.meta 与 import()", () => {
    expect(code.includes("import.meta")).toBe(false);
    expect(/(?:^|[^.\w$])import\s*\(/.test(code)).toBe(false);
  });

  it("导出表缓存槽先全部声明，再按序求值", () => {
    const declAt = code.indexOf("var $x$");
    const firstFnAt = code.indexOf("function m$");
    const firstCallAt = code.search(/^\$x\$.+? = m\$.+?\(\);$/m);
    expect(declAt >= 0).toBe(true);
    expect(firstCallAt >= 0).toBe(true);
    expect(declAt < firstFnAt).toBe(true);
    expect(firstFnAt < firstCallAt).toBe(true);
  });

  it("求值顺序与拓扑序一致", () => {
    const calls = [...code.matchAll(/^\$x\$(.+?) = m\$(.+?)\(\);/gm)].map((m) => m[2]);
    expect(calls.length).toBe(order.length);
   for (let i = 0; i < order.length; i += 1) {
      const expectName = encodeModulePath(order[i]!);
      expect(calls[i]).toBe(expectName);
    }
  });

  it("字符串/注释/模板文本里的 export/import 文本不被改坏、也不误报残留", () => {
    expect(code.includes('"export function fake() {}"')).toBe(true);
    expect(code.includes('/* import { nope } from "./x.js"; */')).toBe(true);
    expect(code.includes("export function notReal() {}")).toBe(true);
  });

  it("行首块注释紧贴 export 的形态：export 前缀被剥掉、不残留（18 日白屏就是它）", () => {
    // tsc 会把块注释和声明挤到同一行：`/* test-only */ export function f`
    const out = bundleFixture({
      "packages/core/src/parse.ts": `/* test-only */ export function helper(a) { return a + 1; }\n`,
      "packages/core/src/b.ts": `export const val = 1;\n`,
      "apps/desktop/src/main.ts": `import { helper } from "../../../packages/core/src/parse.js";\nimport { val } from "../../../packages/core/src/b.js";\nconsole.log(helper(val));\n`,
    });
    expect(findResidualModuleSyntax(out.code)).toBe(null);
    // 注释原样留在产物里，export 前缀没了
    expect(out.code.includes("/* test-only */ export")).toBe(false);
    expect(out.code.includes("/* test-only */ function helper")).toBe(true);
  });

  it("模板表达式里的动态 import / import.meta 仍会被检出", () => {
    for (const bad of [
      'export const s = `a${import("./y.js")}b`;\n',
      'export const u = `a${import.meta.url}b`;\n',
    ]) {
      const r = mkdtempSync(join(tmpdir(), "mm-bundle-bad-"));
      let err: unknown = null;
      try {
        for (const rel of ["packages/core/src/x.ts", "apps/desktop/src/main.ts"]) {
          const jsRel = rel.replace(/\.ts$/, ".js");
          mkdirSync(join(r, rel, ".."), { recursive: true });
          writeFileSync(join(r, rel), bad);
          mkdirSync(join(r, "dist/web", jsRel, ".."), { recursive: true });
          writeFileSync(join(r, "dist/web", jsRel), bad);
        }
        bundle({ root: r, dist: join(r, "dist/web"), verifyManifest: false });
      } catch (e) {
        err = e;
      } finally {
        rmSync(r, { recursive: true, force: true });
      }
      expect(err !== null).toBe(true);
    }
  });

  it("导出列表 as 别名生成正确的导出表", () => {
    expect(code.includes("return { x: val };")).toBe(true);
    expect(code.includes(`const { x: y } = $x$${encodeModulePath("packages/core/src/b.js")};`)).toBe(
      true,
    );
  });

  /** 现搭一棵模块树并打包；失败时把错误原样抛出来给用例断言 */
  function bundleFixture(files: Record<string, string>): { code: string; order: string[] } {
    const r = mkdtempSync(join(tmpdir(), "mm-bundle-fix-"));
    try {
      const dist = join(r, "dist/web");
      for (const [rel, src] of Object.entries(files)) {
        const jsRel = rel.replace(/\.ts$/, ".js");
        mkdirSync(join(r, rel, ".."), { recursive: true });
        writeFileSync(join(r, rel), src);
        mkdirSync(join(dist, jsRel, ".."), { recursive: true });
        writeFileSync(join(dist, jsRel), src);
      }
      writeBuildStamp(r, { dist });
      return bundle({ root: r, dist, verifyManifest: false });
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  }

  it("模块名编码是单射：a-b 与 a_b 不撞名，两个模块各自一个函数", () => {
    expect(encodeModulePath("packages/core/src/a-b.js")).not.toBe(
      encodeModulePath("packages/core/src/a_b.js"),
    );
    const out = bundleFixture({
      "packages/core/src/a-b.ts": `export const one = 1;\n`,
      "packages/core/src/a_b.ts": `export const two = 2;\n`,
      "apps/desktop/src/main.ts": `import { one } from "../../../packages/core/src/a-b.js";\nimport { two } from "../../../packages/core/src/a_b.js";\nexport function boot() { return one + two; }\nconsole.log(boot());\n`,
    });
    expect(out.code).toContain("function m$packages_2f_core_2f_src_2f_a_2d_b()");
    expect(out.code).toContain("function m$packages_2f_core_2f_src_2f_a_ub()");
  });

  it("再导出会被提前拦下：报的是「再导出」，不是「产物里还有残留」", () => {
    let err: unknown = null;
    try {
      bundleFixture({
        "packages/core/src/a.ts": `export const one = 1;\n`,
        "apps/desktop/src/main.ts": `export { one } from "../../../packages/core/src/a.js";\n`,
      });
    } catch (e) {
      err = e;
    }
    expect(err instanceof Error).toBe(true);
    expect(String((err as Error).message)).toContain("再导出");
  });

  it("导入越出产物目录会被拦下", () => {
    let err: unknown = null;
    try {
      bundleFixture({
        "packages/core/src/a.ts": `export const one = 1;\n`,
        "apps/desktop/src/main.ts": `import { one } from "../../../../../../etc/hosts.js";\n`,
      });
    } catch (e) {
      err = e;
    }
    expect(err instanceof Error).toBe(true);
    expect(String((err as Error).message)).toContain("越出了产物目录");
  });
});

/**
 * 产物新鲜度校验
 *
 * 这道闸门的作用：拦住「源码改了但产物没重跑」——那种产物页面看着是新版、
 * 实际跑的是旧代码，最难查。
 *
 * ★ 判据换过：以前看文件时间戳（源码 mtime 比产物 mtime 新 = 过期），
 *   现在看内容指纹（scripts/build-stamp.mjs）：
 *   - 时间戳靠不住：拷贝文件 / git checkout 会把源码 mtime 顶到「现在」，
 *     源码没变却被判成过期；把产物的 mtime 往回拨，源码改了又会被判成「新鲜」。
 *   - 比内容两种错法都没有，而且能点名到具体是哪个文件。
 *
 * 现在堵住的漏法：
 *   1. 源码内容变了（.ts 与 .css 都查，哪怕时间戳一动没动）；
 *   2. 产物内容与构建时不一致（被手改过 / 不是这次编译出来的）；
 *   3. 产物缺失；
 *   4. 没有构建指纹存档（宁可拦住，也不发一份说不清来路的产物）；
 *   5. 产物里多出源文件已删的孤儿 .js。
 */
describe("产物新鲜度校验", () => {
  /** 搭一棵最小可打包的树，返回根目录 */
  function freshTree(): { r: string; dist: string } {
    const r = mkdtempSync(join(tmpdir(), "mm-fresh-"));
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

  /** 给这棵树记一份构建指纹（相当于 tsc 编完、写存档那一步） */
  function stampTree(r: string, dist: string): void {
    writeBuildStamp(r, { dist });
  }

  it("内容指纹对得上就放行（正常构建后的状态）", () => {
    const { r, dist } = freshTree();
    try {
      stampTree(r, dist);
      const out = bundle({ root: r, dist, verifyManifest: false });
      expect(out.code.length > 0).toBe(true);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("源码内容变了就报错（哪怕时间戳一动没动）", () => {
    const { r, dist } = freshTree();
    try {
      const src = join(r, "packages/core/src/a.ts");
      stampTree(r, dist);
      // 改一个字，并把时间戳拨到「比产物还早」——
      // 以前那关看 mtime，这样能骗过去（页面跑的还是旧代码）；现在看内容，改了就报出来
      const old = new Date(Date.now() - 60_000);
      writeFileSync(src, `export const one = 2;\n`);
      utimesSync(src, old, old);
      let err: unknown = null;
      try {
        bundle({ root: r, dist, verifyManifest: false });
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error).toBe(true);
      expect(String((err as Error).message)).toContain("已过期");
      expect(String((err as Error).message)).toContain("内容变了");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("样式内容变了也报错（样式是拷进产物的，不比内容就会发旧样式）", () => {
    const { r, dist } = freshTree();
    try {
      const cssRel = "packages/ui/src/styles/main.css";
      mkdirSync(join(r, cssRel, ".."), { recursive: true });
      writeFileSync(join(r, cssRel), ".a{}\n");
      mkdirSync(join(dist, cssRel, ".."), { recursive: true });
      writeFileSync(join(dist, cssRel), ".a{}\n");
      stampTree(r, dist);
      // 样式也只看内容：改了样式又不重跑构建，发出去的还是旧样式
      const old = new Date(Date.now() - 60_000);
      writeFileSync(join(r, cssRel), ".b{}\n");
      utimesSync(join(r, cssRel), old, old);
      let err: unknown = null;
      try {
        bundle({ root: r, dist, verifyManifest: false });
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error).toBe(true);
      expect(String((err as Error).message)).toContain("已过期");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("产物内容被改过也报错（这份产物不是构建出来的那份）", () => {
    const { r, dist } = freshTree();
    try {
      stampTree(r, dist);
      // 手改产物：源码一个字没动，但产物已经不是构建出来的那份了
      writeFileSync(join(dist, "packages/core/src/a.js"), `export const one = 999;\n`);
      let err: unknown = null;
      try {
        bundle({ root: r, dist, verifyManifest: false });
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error).toBe(true);
      expect(String((err as Error).message)).toContain("已过期");
      expect(String((err as Error).message)).toContain("与构建时不一致");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("没有构建指纹存档就报错（宁可拦住，也不发说不清来路的产物）", () => {
    const { r, dist } = freshTree();
    try {
      let err: unknown = null;
      try {
        bundle({ root: r, dist, verifyManifest: false });
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error).toBe(true);
      expect(String((err as Error).message)).toContain("已过期");
      expect(String((err as Error).message)).toContain("缺少构建指纹");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("产物里留着源文件已删的孤儿 .js 就报错（这份产物已经和源码不是一份了）", () => {
    const { r, dist } = freshTree();
    try {
      const orphanRel = "packages/core/src/gone.js";
      mkdirSync(join(dist, orphanRel, ".."), { recursive: true });
      writeFileSync(join(dist, orphanRel), `export const ghost = 1;\n`);
      stampTree(r, dist);
      let err: unknown = null;
      try {
        bundle({ root: r, dist, verifyManifest: false });
      } catch (e) {
        err = e;
      }
      expect(err instanceof Error).toBe(true);
      expect(String((err as Error).message)).toContain("孤儿");
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });

  it("bundle.js 本身不算孤儿（它是拼出来的产物，不是编译出来的模块）", () => {
    const { r, dist } = freshTree();
    try {
      writeFileSync(join(dist, "bundle.js"), `console.log(1);\n`);
      stampTree(r, dist);
      const out = bundle({ root: r, dist, verifyManifest: false });
      expect(out.code.length > 0).toBe(true);
    } finally {
      rmSync(r, { recursive: true, force: true });
    }
  });
});

describe("compactBundleCode（去注释/缩进但保留 ASI 换行）", () => {
  it("去掉注释和缩进后运行结果完全一致（含模板字符串空行、a/*c*/b、return 换行）", () => {
    const src = [
      "// 顶部注释",
      "function f(a) {",
      "  /* 块注释",
      "     跨两行 */",
      "  const s = `第一行",
      "",
      "  第三行（前面两个空格）${a + 1}`;",
      "  const re = /a\\/b/g;",
      "  if (a < 0)",
      "    return",
      "      42;",
      "  return s + '|' + re.source;",
      "}",
      "globalThis.__out = f(-1) + '##' + f(1);",
    ].join("\n");
    const compact = compactBundleCode(src);
    expect(compact.length < src.length).toBe(true);
    expect(compact.includes("顶部注释")).toBe(false);
    expect(compact.includes("第一行\n\n  第三行")).toBe(true);
    const sandbox1: Record<string, unknown> = {};
    const sandbox2: Record<string, unknown> = {};
    runInNewContext(src, sandbox1);
    runInNewContext(compact, sandbox2);
    expect(sandbox2.__out).toBe(sandbox1.__out);
  });

  it("压缩 fixture 拼接产物：语法可编译、模块函数数量与求值结果不变", () => {
    expect(compactBundleCode("function a(){ return 1; }\n")).toBe(compactBundleCode("function a(){ return 1; }\n"));
    if (!code) throw thrown;
    const compact = compactBundleCode(code);
    expect(compact.length < code.length).toBe(true);
    expect(new Script(compact) instanceof Script).toBe(true);
    expect((compact.match(/^function m\$/gm) ?? []).length).toBe((code.match(/^function m\$/gm) ?? []).length);
    expect(findResidualModuleSyntax(compact)).toBe(null);
    const s1: Record<string, unknown> = { console: { log() {} } };
    const s2: Record<string, unknown> = { console: { log() {} } };
    runInNewContext(code, s1);
    runInNewContext(compact, s2);
    expect(Object.keys(s2).length).toBe(Object.keys(s1).length);
  });

  it("compactCss 去注释与排版空白，但保留字符串、calc 运算符与后代选择器空格", () => {
    const css = [
      "/* 顶部注释 */",
      ".a .b { width: calc(100% - 20px); color: red; content: \"/*keep*/\"; }",
      ".c:hover { inset: 0; background: color-mix(in srgb, red 10%, blue); }",
    ].join("\n");
    const mini = compactCss(css);
    expect(mini.includes("顶部注释")).toBe(false);
    expect(mini.includes('content:"/*keep*/"')).toBe(true);
    expect(mini.includes("calc(100% - 20px)")).toBe(true);
    expect(mini.includes(".a .b{")).toBe(true);
    expect(mini.includes(".c:hover{")).toBe(true);
    expect(mini.endsWith("}")).toBe(true);
  });
});
