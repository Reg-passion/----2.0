/**
 * 弹层可访问性小工具：焦点循环
 *
 * 模态框打开后 Tab 只能在框内转，Shift+Tab 反向循环；
 * 不做这一步，键盘用户 Tab 两下就跑到背后的页面上，看不见焦点也不知道自己在哪。
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 收集容器内可聚焦且没被隐藏的元素（不用布局接口：jsdom 测试里 offsetParent 恒为 null） */
export function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.hidden) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    return true;
  });
}

/**
 * 拦住 Tab / Shift+Tab，让焦点在 container 里首尾循环。
 * 返回 true 表示这是 Tab 键（调用方应直接 return，不再走回车/Esc 判断）。
 */
export function trapTabKey(container: HTMLElement, e: KeyboardEvent): boolean {
  if (e.key !== "Tab") return false;
  const list = focusableIn(container);
  if (list.length === 0) {
    e.preventDefault();
    return true;
  }
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const active = document.activeElement;
  const inside = active instanceof Node && container.contains(active);
  if (e.shiftKey) {
    if (!inside || active === first) {
      e.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    e.preventDefault();
    first.focus();
  }
  return true;
}
