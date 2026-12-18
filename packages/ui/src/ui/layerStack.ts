/**
 * 浮层栈 —— Esc 与安卓返回键共用的「关最上层」入口
 *
 * 以前每一层自己监听 Esc：对话框（document 冒泡）、卡背浮层 / 手机「＋」弹层（document 捕获）、
 * 右键菜单（window 冒泡）。捕获先跑 → 叠了两层时 Esc 关的是下面那层；
 * 而返回键走另一套固定顺序。两个入口关的不是同一层，用户只会觉得「Esc 坏了」。
 *
 * 现在只有这一个栈：谁后开谁在栈顶，Esc 和返回键都只关栈顶，顺序永远一致。
 * 往栈里放东西的规矩：
 *   1. 开的时候 pushLayer(怎么关它)，关的时候 removeLayer(拿到的号)；
 *   2. 一层只登记一次，别把同一层登记两遍（否则关一次还剩一层）；
 *   3. 关掉之后不要再往栈里塞东西（dismiss 回调里关自己时 removeLayer 是空操作，安全）。
 */

/** 一层浮层：dismiss = 怎么把它收掉 */
type Dismiss = () => void;

interface LayerEntry {
  id: number;
  dismiss: Dismiss;
}

const layers: LayerEntry[] = [];
let seq = 0;
let listening = false;

function onKey(e: KeyboardEvent): void {
  // 输入法组合中的按键（含回车上屏）不当成收层
  if (e.isComposing || e.key === "Process" || e.keyCode === 229) return;
  if (e.key !== "Escape") return;
  if (layers.length === 0) return;
  e.preventDefault();
  // 一次 Esc 只收一层：别让它继续跑到画布快捷键/背诵翻页那里去
  e.stopImmediatePropagation();
  closeTopLayer();
}

/** 开一层浮层；返回的号用来关它（按号认，不认函数引用） */
export function pushLayer(dismiss: Dismiss): number {
  const id = ++seq;
  layers.push({ id, dismiss });
  if (!listening) {
    listening = true;
    // 捕获阶段：抢在各层自己的监听之前收层，免得两处同时响应一次 Esc
    document.addEventListener("keydown", onKey, true);
  }
  return id;
}

/** 这层已经关掉了：从栈里摘掉 */
export function removeLayer(id: number): void {
  const at = layers.findIndex((l) => l.id === id);
  if (at < 0) return;
  layers.splice(at, 1);
  if (layers.length === 0 && listening) {
    listening = false;
    document.removeEventListener("keydown", onKey, true);
  }
}

/** 关掉栈顶那层；没有层 = false（返回键据此决定要不要退出应用） */
export function closeTopLayer(): boolean {
  const top = layers[layers.length - 1];
  if (!top) return false;
  // dismiss 一般会顺手调 close() → 那里面会 removeLayer，这里再摘一次是空操作
  top.dismiss();
  removeLayer(top.id);
  return true;
}

/** 栈里还有几层（调试用） */
export function layerCount(): number {
  return layers.length;
}
