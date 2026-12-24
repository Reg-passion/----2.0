// 测试用到的少量 Node 内置模块声明（仓库不装 @types/node）
// 独立成「脚本」声明文件：test-globals.d.ts 是模块（export {}），
// 在模块里的 declare module "node:fs" 会变成模块扩展而不是环境声明。

declare module "node:fs" {
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function mkdtempSync(prefix: string): string;
  export function writeFileSync(path: string, data: string): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function utimesSync(path: string, atime: Date, mtime: Date): void;
  export function existsSync(path: string): boolean;
  export function readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): Array<{ name: string; isDirectory(): boolean }>;
  export function readFileSync(path: string): Uint8Array;
  export function readFileSync(path: string, encoding: "utf8"): string;
}
declare module "node:os" {
  export function tmpdir(): string;
}
declare module "node:path" {
  export function join(...parts: string[]): string;
}

declare const process: { cwd(): string; argv: string[]; env: Record<string, string | undefined> };

declare module "node:vm" {
  export class Script {
    constructor(code: string);
  }
  export function runInNewContext(code: string, sandbox?: Record<string, unknown>): unknown;
}
