import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Chrome / Android WebView 80 兼容守门测试
 *
 * 老 WebView 的兼容事故分三种形态，普通 typecheck / 单元测试全都测不出来：
 *   1. 语法太新：私有方法（Chrome 84+）编进产物 → 整包 SyntaxError 白屏；
 *   2. DOM API 太新：replaceChildren（Chrome 86+）→ 点到对应界面才抛 TypeError；
 *   3. CSS 特性太新：:has（Chrome 105+）整条规则被静默忽略，界面照样开但样式悄悄不对。
 * 这里直接扫源码代码区、样式规则与（存在时的）dist 产物，谁再写进来就在测试阶段拦住。
 */

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      walk(p, out);
    } else out.push(p);
  }
  return out;
}

function isRegexStart(src: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j]!)) j--;
  if (j < 0) return true;
  if ("=(:,[!&|?{};>~+-*%^`".includes(src[j]!)) return true;
  if (/[\w$]/.test(src[j]!)) {
    let k = j;
    while (k >= 0 && /[\w$]/.test(src[k]!)) k--;
    return [
      "return", "typeof", "case", "delete", "in", "of", "void",
      "instanceof", "new", "do", "else", "yield", "await",
    ].includes(src.slice(k + 1, j + 1));
  }
  return false;
}

/**
 * 把字符串、模板文本、正则与注释换成空格（换行保留），只留可执行代码。
 * 模板 `${...}` 里的表达式保留。这样正则匹配不会撞上注释或文案里的示例写法。
 */
export function codeOnly(src: string): string {
  const out = src.split("");
  let i = 0;
  const n = src.length;

  function blank(a: number, b: number): void {
    for (let k = a; k < b; k++) {
      if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
    }
  }
  function skipString(q: string): void {
    const start = i++;
    while (i < n) {
      if (src[i] === "\\") { i += 2; continue; }
      if (src[i] === q) { i++; break; }
      i++;
    }
    blank(start, i);
  }
  function skipRegex(): void {
    const start = i++;
    let inClass = false;
    while (i < n) {
      const c = src[i];
      if (c === "\\") { i += 2; continue; }
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) { i++; break; }
      i++;
    }
    blank(start, i);
  }
  function scanTemplate(): void {
    const start = i++;
    blank(start - 1, i);
    while (i < n) {
      if (src[i] === "\\") { blank(i, i + 2); i += 2; continue; }
      if (src[i] === "`") { blank(i, i + 1); i++; return; }
      if (src[i] === "$" && src[i + 1] === "{") {
        i += 2; // ${ 留着
        scanCode(true);
        blank(i, i + 1); // 收尾 }
        i++;
        continue;
      }
      blank(i, i + 1);
      i++;
    }
  }
  function scanCode(stopAtBrace: boolean): void {
    let depth = 0;
    while (i < n) {
      const c = src[i]!;
      if (c === "/" && src[i + 1] === "/") {
        const start = i;
        i += 2;
        while (i < n && src[i] !== "\n") i++;
        blank(start, i);
        continue;
      }
      if (c === "/" && src[i + 1] === "*") {
        const start = i;
        i += 2;
        while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
        i = Math.min(n, i + 2);
        blank(start, i);
        continue;
      }
      if (c === "/" && isRegexStart(src, i)) { skipRegex(); continue; }
      if (c === '"' || c === "'") { skipString(c); continue; }
      if (c === "`") { scanTemplate(); continue; }
      if (c === "{") { depth++; i++; continue; }
      if (c === "}") {
        if (stopAtBrace && depth === 0) return;
        if (depth > 0) depth--;
        i++;
        continue;
      }
      i++;
    }
  }
  scanCode(false);
  return out.join("");
}

function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "");
}

interface CssRuleBlock {
  selector: string;
  ownBody: string;
  ancestors: string[];
  start: number;
}

/** 把字符串字面量内容抹成空格（保留长度与引号），避免花括号扫描撞上 content/url 里的括号 */
function maskCssStrings(src: string): string {
  const out = src.split("");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'") {
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          out[i] = " ";
          out[i + 1] = " ";
          i += 2;
          continue;
        }
        if (src[i] === c) break;
        out[i] = " ";
        i++;
      }
    }
  }
  return out.join("");
}

/** 按顶层逗号切选择器列表（忽略括号/方括号/引号内的逗号） */
function splitSelectorList(header: string): string[] {
  const parts: string[] = [];
  let paren = 0;
  let bracket = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < header.length; i++) {
    const c = header[i]!;
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "(") paren++;
    else if (c === ")") paren = Math.max(0, paren - 1);
    else if (c === "[") bracket++;
    else if (c === "]") bracket = Math.max(0, bracket - 1);
    else if (c === "," && paren === 0 && bracket === 0) {
      parts.push(header.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = header.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

/** 用花括号栈解析样式规则（不依赖换行，压缩成单行的 dist CSS 同样适用） */
function parseCssRuleBlocks(rawCss: string): CssRuleBlock[] {
  const css = maskCssStrings(rawCss);
  const rules: CssRuleBlock[] = [];
  const stack: Array<{ header: string; parts: string[]; ancestors: string[]; start: number }> = [];
  let lastBoundary = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    if (c === "{") {
      stack.push({
        header: css.slice(lastBoundary, i).trim(),
        parts: [],
        ancestors: stack.map((f) => f.header),
        start: lastBoundary,
      });
      lastBoundary = i + 1;
    } else if (c === ";") {
      const top = stack[stack.length - 1];
      if (top) top.parts.push(css.slice(lastBoundary, i + 1));
      lastBoundary = i + 1;
    } else if (c === "}") {
      const frame = stack.pop();
      if (!frame) { lastBoundary = i + 1; continue; }
      frame.parts.push(css.slice(lastBoundary, i));
      if (frame.header && !frame.header.startsWith("@")) {
        rules.push({
          selector: frame.header,
          ownBody: frame.parts.join(" "),
          ancestors: frame.ancestors,
          start: frame.start,
        });
      }
      lastBoundary = i + 1;
    }
  }
  return rules.sort((a, b) => a.start - b.start);
}

const normSel = (s: string): string => s.replace(/\s+/g, "");

/** 检查 :focus-visible 兜底、:focus:not(:focus-visible) 位置、dvh 与 oklch 的 Chrome 80 兼容约束 */
export function findModernCssIssues(rawCss: string): string[] {
  const css = stripCssComments(rawCss);
  const rules = parseCssRuleBlocks(css);
  const issues: string[] = [];
  for (const r of rules) {
    const parts = splitSelectorList(r.selector);
    const fvParts = parts.filter((p) => p.includes(":focus-visible"));
    if (fvParts.length > 0) {
      if (fvParts.length !== parts.length) {
        issues.push(`${r.selector}: 把 :focus-visible 与其他选择器混在同一逗号列表（Chrome 80 会丢整条规则）`);
      }
      if (!r.selector.includes(":not(")) {
        const expected = normSel(r.selector.replace(/:focus-visible/g, ":focus"));
        const hasFallback = rules.some(
          (o) => o.start < r.start && !o.selector.includes(":focus-visible") && normSel(o.selector) === expected,
        );
        if (!hasFallback) issues.push(`${r.selector}: 前面缺少纯 :focus 兜底规则`);
      }
    }
    if (/:focus\s*:\s*not\(\s*:focus-visible\s*\)/.test(r.selector)) {
      const guarded = r.ancestors.some(
        (a) => /^@supports\b/.test(a) && /selector\(\s*:focus-visible\s*\)/.test(a),
      );
      if (!guarded) issues.push(`${r.selector}: :focus:not(:focus-visible) 必须包在 @supports selector(:focus-visible) 内`);
    }

    const decls = r.ownBody.split(";").map((d) => {
      const at = d.indexOf(":");
      return at < 0 ? ["", ""] : [d.slice(0, at).trim(), d.slice(at + 1).trim()];
    });
    decls.forEach(([prop, val], idx) => {
      if (/[0-9.]dvh\b/.test(val!)) {
        const hasVh = decls.slice(0, idx).some(([p, v]) => p === prop && /[0-9.]vh\b/.test(v!));
        if (!hasVh) issues.push(`${r.selector}: ${prop} 的 dvh 前缺同属性 vh 兜底`);
      }
      if (val!.includes("oklch(")) {
        const guarded = r.ancestors.some((a) => /^@supports\b/.test(a) && a.includes("oklch"));
        if (!guarded) issues.push(`${r.selector}: oklch 必须包在 @supports (color: oklch(...)) 内`);
      }
    });
  }
  return issues;
}

const srcFiles = [
  ...walk(join(ROOT, "packages")),
  ...walk(join(ROOT, "apps")),
].filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

const cssFiles = [
  ...walk(join(ROOT, "packages")),
].filter((f) => f.endsWith(".css"));

describe("Chrome 80 兼容守门", () => {
  it("tsc 构建目标不超过 ES2020（保证私有方法被降级）", () => {
    const cfg = JSON.parse(readFileSync(join(ROOT, "tsconfig.build.json"), "utf8"));
    const target = String(cfg.compilerOptions?.target ?? "").toUpperCase();
    expect(["ES3", "ES5", "ES2015", "ES2016", "ES2017", "ES2018", "ES2019", "ES2020"]).toContain(target);
  });

  it("源码代码区无 Chrome 80 不支持的 JS / DOM API 与语法", () => {
    const badRules: Array<[string, RegExp, string[]]> = [
      [".replaceChildren（Chrome 86+，改用 util/dom.ts 的 replaceChildren）", /\.replaceChildren\s*\(/, []],
      ["Object.hasOwn（Chrome 93+，改用 hasOwnProperty.call）", /\bObject\.hasOwn\s*\(/, []],
      ["逻辑赋值 ??= / ||= / &&=（Chrome 85+）", /(\?\?=|\|\|=|&&=)/, []],
      ["裸 structuredClone（只允许在 util/clone.ts 内带判存调用）", /\bstructuredClone\s*\(/, ["packages/core/src/util/clone.ts"]],
    ];
    const failures: string[] = [];
    for (const f of srcFiles) {
      const rel = f.slice(ROOT.length + 1).replace(/\\/g, "/");
      const code = codeOnly(readFileSync(f, "utf8"));
      for (const [label, re, allow] of badRules) {
        if (allow.includes(rel)) continue;
        if (re.test(code)) failures.push(`${rel}: ${label}`);
      }
      // addEventListener 第三参 signal（老 WebView 静默忽略，监听摘不掉）
      if (/addEventListener\s*\([\s\S]{0,160}?\bsignal\s*:/.test(code)) {
        failures.push(`${rel}: addEventListener 使用了 signal 选项（改用 ListenerBag）`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("CSS 无裸 :has / :is / :where / inset 简写，color-mix 必带静态兜底色", () => {
    const failures: string[] = [];
    for (const f of cssFiles) {
      const rel = f.slice(ROOT.length + 1).replace(/\\/g, "/");
      const css = stripCssComments(readFileSync(f, "utf8"));
      if (/:has\s*\(/.test(css)) failures.push(`${rel}: 含 :has()`);
      if (/:is\s*\(/.test(css)) failures.push(`${rel}: 含 :is()`);
      if (/:where\s*\(/.test(css)) failures.push(`${rel}: 含 :where()`);
      // inset 简写（不是 inset-inline / inset-block 等长名，也不是 text-shadow 里的 inset 值）
      if (/(?:^|[;{]\s*|\n\s*)inset\s*:/.test(css)) failures.push(`${rel}: 含 inset 简写属性（展开为 top/right/bottom/left）`);

      // color-mix：要求同一条声明紧前面有一条非 color-mix 的 background 兜底
      const lines = css.split("\n");
      lines.forEach((line, idx) => {
        if (!line.includes("color-mix(")) return;
        let prev = (lines[idx - 1] ?? "").trim();
        if (prev === "" || prev.startsWith("/*")) prev = (lines[idx - 2] ?? "").trim();
        if (!/^\s*background\s*:\s*(rgba?\(|#)/.test(prev) || prev.includes("color-mix(")) {
          failures.push(`${rel}:${idx + 1}: color-mix 前缺静态 background 兜底`);
        }
      });
      for (const issue of findModernCssIssues(css)) failures.push(`${rel}: ${issue}`);
    }
    expect(failures).toEqual([]);
  });

  it("现代 CSS 守门函数自身能识别坏写法并放行合规写法", () => {
    expect(findModernCssIssues(".a:hover, .b:focus-visible { opacity: 1 }").length).toBeGreaterThan(0);
    expect(findModernCssIssues(".b:focus-visible { opacity: 1 }").length).toBeGreaterThan(0);
    expect(findModernCssIssues(".b:focus:not(:focus-visible) { outline: none }").length).toBeGreaterThan(0);
    expect(findModernCssIssues(".h { height: 100dvh }").length).toBeGreaterThan(0);
    expect(findModernCssIssues(".x { color: oklch(0.5 0.1 200) }").length).toBeGreaterThan(0);
    // 合规写法（含压缩成单行后的形态）
    const good = [
      ".b:focus{opacity:1}.b:focus-visible{opacity:1}",
      "@supports selector(:focus-visible){.b:focus:not(:focus-visible){outline:none}}",
      ".h{height:100vh;height:100dvh}",
      "@supports (color: oklch(0 0 0)){@media (min-width: 600px){.x{color:oklch(0.5 0.1 200)}}}",
      ".a:hover,.a:focus{opacity:1}",
    ].join("");
    expect(findModernCssIssues(good)).toEqual([]);
  });

  it("若存在 dist 产物，产物里无残留私有方法调用、replaceChildren 或危险 CSS", () => {
    const bundlePath = join(ROOT, "dist/web/bundle.js");
    if (!existsSync(bundlePath)) return; // 干净 checkout 没 build 时跳过产物断言（不静默放行源码项，上面已测源码）
    const code = codeOnly(readFileSync(bundlePath, "utf8"));
    expect(/#[A-Za-z_$][\w$]*\s*\(/.test(code)).toBe(false);
    expect(/\.replaceChildren\s*\(/.test(code)).toBe(false);

    for (const cssRel of [
      "packages/ui/src/styles/main.css",
      "packages/ui/src/styles/notes.css",
      "packages/ui/src/styles/overlay.css",
    ]) {
      const p = join(ROOT, "dist/web", cssRel);
      if (!existsSync(p)) continue;
      const css = stripCssComments(readFileSync(p, "utf8"));
      expect(/:has\s*\(/.test(css)).toBe(false);
      expect(/:is\s*\(/.test(css)).toBe(false);
      expect(/:where\s*\(/.test(css)).toBe(false);
      expect(/(?:^|[;{]\s*|\n\s*)inset\s*:/.test(css)).toBe(false);
      const lines = css.replace(/;/g, ";\n").split("\n");
      lines.forEach((line, idx) => {
        if (!line.includes("color-mix(")) return;
        const prev = (lines[idx - 1] ?? "").trim();
        if (!/^\s*background\s*:\s*(rgba?\(|#)/.test(prev) || prev.includes("color-mix(")) {
          throw new Error(`${cssRel}: dist 中 color-mix 前缺静态 background 兜底`);
        }
      });
      expect(findModernCssIssues(css)).toEqual([]);
    }
  });
});
