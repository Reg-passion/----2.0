/**
 * 用给定节点整体替换 el 的子节点（替代 Element.replaceChildren）。
 *
 * replaceChildren 是 Chrome 86+ 的 API，Android WebView 80 上不存在（整方法 undefined），
 * 调用即抛 TypeError。`textContent = ""` + `append` 在 Chrome 54 起就有，语义相同：
 * 不带参数时清空子节点，带节点时清空后按顺序插入。
 */
export function replaceChildren(el: Element, ...nodes: Array<Node | string>): void {
  el.textContent = "";
  if (nodes.length > 0) el.append(...nodes);
}
