/**
 * 深拷贝
 *
 * 优先用 structuredClone（Node 17+ / Chrome 98+），没有就退回 JSON 往返
 * （我们的 DB / 卡片 / 节点数据全是 JSON 安全的）。裸调 structuredClone 会在
 * Chrome 80 的老 WebView 上抛 ReferenceError（A5）。含不可克隆内容时也退回 JSON。
 *
 * 全项目只保留这一份实现：store 与合并导入共用，避免两份兜底逻辑各自漂移。
 */
export function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // 含不可克隆内容时退回 JSON
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}
