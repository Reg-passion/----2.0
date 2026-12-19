/**
 * scripts/build-stamp.mjs 的类型声明
 *
 * 脚本本身是 .mjs（node 直接跑，不参与 tsc 编译），但测试要 import 它，
 * 在 strict + 没有 @types/node 的环境里，没有声明就是 TS7016。
 */

/** 一份构建指纹存档 */
export interface BuildStamp {
  /** 存档格式版本（只有 1 是认识的） */
  schema: number;
  /** 构建时间（ISO 串） */
  builtAt: string;
  /** 源文件相对路径 → 内容 sha256 */
  sources: Record<string, string>;
  /** 产物相对路径 → 构建时的内容 sha256 与来源 */
  artifacts: Record<string, { hash: string | null; kind: "compiled" | "copied" }>;
}

/** 检查结果：problems 是人话，直接拼进报错 */
export interface BuildStampVerdict {
  ok: boolean;
  problems: string[];
}

/** 存档相对仓库根的位置（放在 dist/ 根下，不进 dist/web，不进 APK） */
export declare const STAMP_REL: string;

/**
 * 源文件对应的产物文件（相对 dist/web 的路径）
 *   .ts → 同名 .js；.css → 同名同路径；配置文件 → null
 */
export declare function artifactRelOf(rel: string): string | null;

/** 写一份构建指纹存档（编译成功后立刻调），返回写进去的内容 */
export declare function writeBuildStamp(
  root: string,
  options?: { dist?: string },
): BuildStamp;

/** 读存档；没有 / 读不懂 / 版本不对都返回 null（宁可报错拦住） */
export declare function readBuildStamp(root: string): BuildStamp | null;

/** 拿当前源码与当前产物去和存档对一遍 */
export declare function verifyBuildStamp(
  root: string,
  options?: { dist?: string },
): BuildStampVerdict;
