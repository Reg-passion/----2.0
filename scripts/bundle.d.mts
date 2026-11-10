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

export declare function bundle(): BundleResult;
