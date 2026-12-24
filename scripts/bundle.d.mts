/**
 * scripts/bundle.mjs 的类型声明
 *
 * 脚本本身是 .mjs（node 直接跑，不参与 tsc 编译），但测试要 import 它，
 * 在 strict + 没有 @types/node 的环境里，没有声明就是 TS7016。
 */
export interface BundleResult {
  /** 拼好的单文件源码（普通 script，非 module） */
  code: string;
  /** 模块相对路径，拓扑序（依赖在前，入口在最后） */
  order: string[];
}

export interface BundleOptions {
  /** 项目根（默认 process.cwd()），测试用临时 fixture */
  root?: string;
  /** 编译产物目录（默认 join(root, "dist/web")） */
  dist?: string;
  /** false = 跳过 build.json 清单比对（配合 root/dist 覆盖做 fixture 测试） */
  verifyManifest?: boolean;
}

export declare function bundle(options?: BundleOptions): BundleResult;

/** 检查产物代码区是否残留模块语法（模板文本 / 字符串里的不算）；干净返回 null */
export declare function findResidualModuleSyntax(code: string): string | null;

/**
 * 把模块路径编码成一个合法且唯一的标识符片段
 *
 * 单射：不同路径不会撞出同一个名字（老做法把所有非 [\w$] 换成 "_"，
 * "a-b.js" 与 "a_b.js" 会撞）。
 */
export declare function encodeModulePath(rel: string): string;

/** 保守压缩 bundle 产物（去注释/缩进/空行、保留代码换行，vm.Script 校验失败自动回退） */
export function compactBundleCode(src: string): string;

/** 保守压缩 CSS（只去注释、折叠空白、去 `{ } ; ,` 两侧空格，不动 `calc` 与选择器空格） */
export function compactCss(src: string): string;
