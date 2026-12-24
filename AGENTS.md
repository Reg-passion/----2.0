# 思维导图2.0

零依赖 ESM + TypeScript 的本地思维导图应用（浏览器版 + 桌面壳 + 安卓壳）。

- `npm test` —— 自研 `run-tests.mjs`（`node --experimental-strip-types`），不装 vitest/Vite
- `npm run typecheck` —— `tsc --noEmit`
- `npm run build` —— `tsc -p tsconfig.build.json` + `scripts/build-assets.mjs` → `dist/web`
- `npm run serve` —— http://127.0.0.1:5273
- `npm run sync:android` —— 把 `dist/web` 同步进 `android-app/android/app/src/main/assets/public`（`android-app/app` 是已废弃的旧镜像，不再同步）

**浏览器兼容下限：Chromium / Android WebView 80（Chrome 80+）**。老 Android WebView 静默忽略新选项（如 `addEventListener` 的 `signal`）、不认新语法（`??=`）会整包起不来：
- 不用 `Object.hasOwn`（Chrome 93+），改用 `Object.prototype.hasOwnProperty.call` 或 `hasRecord`；不用运算符 `??=` / `||=` / `&&=`（Chrome 85+）
- 不用 `Element.prototype.replaceChildren`（Chrome 86+），改用 `packages/ui/src/util/dom.ts` 的 `replaceChildren`（内部 textContent 清空 + append）；兼容性由 `scripts/compat.test.ts` 守门
- 深拷贝统一用 `packages/core/src/util/clone.ts` 的 `deepClone`（内部判 `structuredClone` 回退 JSON）；`structuredClone`（Chrome 98+）不要在别处裸调
- 已知外观限制（只退化外观、不致命，别批量改写以免现代浏览器表现翻倍或错位）：
  - flex 容器的 `gap`（Chrome 84+）在 Chrome 80–83 上间距为 0（grid `gap` 正常）
  - `accent-color`（Chrome 93+）在 Chrome 80–92 上复选/单选框回落系统默认蓝
  - `scrollbar-width`（Chrome 121+）不认识时由同元素的 `::-webkit-scrollbar { display: none }` 兜底，滚动条照常隐藏
  - `dvh`（Chrome 108+）与 `oklch`：非纯外观项，必须分别带 `vh` 前置声明与 `@supports (color: oklch(...))` 包裹
- 摘监听不用 `AbortController` 的 `signal` 选项，用 `packages/ui/src/util/listeners.ts` 的 `ListenerBag`
- `:focus-visible`（Chrome 86+）必须配纯 `:focus` 兜底规则；禁止把 `:focus` 和 `:focus-visible` 混进同一个逗号选择器列表（老内核整条规则丢弃，曾导致 `.mm-rail-more` 在 Chrome 80 上 hover 也不显示）；`:focus:not(:focus-visible)` 只准写在 `@supports selector(:focus-visible)` 内。`dvh` 前面必须有同属性 `vh` 声明

<!-- kb:start -->
- 交付时分两行写清手上是哪一层，不许合成一句「测过了」：界面层直说自己点过哪些、没点过哪些（没点过就直说，别写「应该没问题」）；后端层写跑了什么、没跑什么、最可能坏在哪（来自库：验收先分清手上是哪一层，2026-11-11）
- 单元测试全绿只证明零件对，用户在界面上真点通一遍才算能用；交付时「用起来对不对」算功能、不算美化（来自库：验收先分清手上是哪一层，2026-11-11）
- 用户报「还是那样」时，先证明他跑的是哪一版：产物内嵌构建指纹、界面上能看见指纹、页面能自己比对指纹发现过期（判过期只看指纹，不看版本号）（来自库：用户跑旧版页面时先证明他跑的是哪一版，2026-12-06）
- 拆监听不用 AbortController 的 signal 选项（老 Android WebView 静默忽略它，abort() 一个都摘不掉）：自己记 (target, type, fn, opts) 原样还回去，opts 必须原样（capture 对不上就摘不掉）（来自库：摘监听别用AbortController的signal选项老AndroidWebView会静默忽略它，2026-12-18）
<!-- kb:end -->
