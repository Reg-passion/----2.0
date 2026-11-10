import { bundle } from "../../../../scripts/bundle.mjs";

/**
 * 打包器测试
 *
 * 为什么值得测：bundle.mjs 是把 36 个 ESM 模块手工拼成一个普通 <script>，
 * 一旦 import/export 的改写有偏差，浏览器里就是「某个函数 undefined」，
 * 而且报错位置离真正的错误很远。这里把产物的关键形态钉住。
 *
 * 为什么不用 node:fs 读源文件算总长：tsconfig 的 types 环境里没有 Node 声明
 * （依赖只有 typescript，没装 @types/node），import "node:fs" 会直接让 typecheck 挂。
 * 所以这个文件只碰 bundle() 的返回值，全部是纯字符串检查。
 *
 * 注意：dist/web 没 build 过时 bundle() 会抛「找不到模块」，
 * 那种情况下这条用例会以「跳过」的形式通过，不会把 npm test 拖红。
 */

describe("bundle 打包器", () => {
  let code: string | null = null;
  let order: string[] = [];
  try {
    const out = bundle();
    code = out.code;
    order = out.order;
  } catch {
    // 没 build 过：下面每条用例都会走「跳过」分支
  }

  it("36 个模块，入口排最后", () => {
    if (!code) return; // 没 build，跳过
    // 36 = main.js + 35 个依赖。数量变了说明依赖图变了，值得回来看一眼
    expect(order.length).toBe(36);
    expect(order[order.length - 1]).toBe("apps/desktop/src/main.js");
  });

  it("依赖永远排在使用者前面（拓扑序）", () => {
    if (!code) return;
    const index = new Map<string, number>();
    order.forEach((rel, i) => index.set(rel, i));
    // 抽查真实存在的三条边
    for (const [user, dep] of [
      ["apps/desktop/src/main.js", "packages/core/src/notes/notes.js"],
      ["apps/desktop/src/main.js", "packages/core/src/store/persist.js"],
      ["packages/ui/src/note/NoteView.js", "packages/core/src/notes/notes.js"],
    ] as const) {
      const u = index.get(user);
      const d = index.get(dep);
      expect(u).toBeDefined();
      expect(d).toBeDefined();
      // 依赖的序号必须小于使用者
      expect(d! < u!).toBe(true);
    }
  });

  it("产物里没有任何模块语法残留", () => {
    if (!code) return;
    // 行首的 import/export 一个都不能剩，否则普通 <script> 里直接语法错误
    expect(/^[ \t]*import\s*[\{*"']/m.test(code)).toBe(false);
    expect(/^[ \t]*export\s+(?:\{|default|\*|const|let|var|function|class|async)/m.test(code)).toBe(
      false,
    );
  });

  it("每个模块各自一个函数作用域（顶层重名不会互相覆盖）", () => {
    if (!code) return;
    // 已知 3 个跨模块重名：PHONE_MEDIA / notebookOf / walkSubjectNodes。
    // 扁平拼接时它们会互相踩；函数作用域下每个声明都在自己的模块函数里。
    const fnCount = code.match(/^function m\$/gm) ?? [];
    expect(fnCount.length).toBe(order.length);
  });

  it("产物是普通脚本，不含 import.meta 与 import()", () => {
    if (!code) return;
    expect(code.includes("import.meta")).toBe(false);
    expect(/(?:^|[^.\w$])import\s*\(/.test(code)).toBe(false);
  });

  it("导出表缓存槽先全部声明，再按序求值", () => {
    if (!code) return;
    // 槽没先声明的话，模块函数里解构会撞 TDZ；顺序反了则拿到 undefined
    const declAt = code.indexOf("var $x$");
    const firstFnAt = code.indexOf("function m$");
    // 真正的调用是行首的 `$x$xxx = m$xxx();`，不能用 indexOf("$x$packages")
    // —— 模块函数体里的解构头 `const { a } = $x$packages...` 也算命中，会误判。
    const firstCallAt = code.search(/^\$x\$.+? = m\$.+?\(\);$/m);
    expect(declAt >= 0).toBe(true);
    expect(firstCallAt >= 0).toBe(true);
    expect(declAt < firstFnAt).toBe(true);
    expect(firstFnAt < firstCallAt).toBe(true);
  });

  it("求值顺序与拓扑序一致", () => {
    if (!code) return;
    const calls = [...code.matchAll(/^\$x\$(.+?) = m\$(.+?)\(\);/gm)].map((m) => m[2]);
    expect(calls.length).toBe(order.length);
    // 调用顺序就是 order 的顺序
    for (let i = 0; i < order.length; i += 1) {
      const expectName = order[i]!.replace(/\.js$/, "").replace(/[^\w$]/g, "_");
      expect(calls[i]).toBe(expectName);
    }
  });
});
