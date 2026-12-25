import { alertDialog } from "../../../packages/ui/src/ui/dialogs.ts";
import { icon, type IconName } from "./icons.ts";

export function setText(el: HTMLElement, next: string): void {
  if (el.textContent !== next) el.textContent = next;
}

export function setDisplay(el: HTMLElement, next: string): void {
  if (el.style.display !== next) el.style.display = next;
}

export function setDisabled(el: HTMLButtonElement, next: boolean): void {
  if (el.disabled !== next) el.disabled = next;
}

export function mobileBtn(name: IconName, label: string, extra = ""): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = extra ? `mm-mobile-btn ${extra}` : "mm-mobile-btn";
  btn.setAttribute("aria-label", label);
  const text = document.createElement("span");
  text.className = "mm-mobile-label";
  text.textContent = label;
  btn.append(icon(name), text);
  return btn;
}

export function phoneNavBtn(name: IconName, label: string, on: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "mm-phone-nav-btn";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(icon(name));
  b.addEventListener("click", on);
  return b;
}

export function railAddRow(label: string, onPick: () => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "mm-rail-item mm-rail-add";
  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = "mm-rail-pick";
  const text = document.createElement("span");
  text.className = "mm-rail-text";
  text.textContent = label;
  pick.append(icon("plus"), text);
  pick.addEventListener("click", onPick);
  row.append(pick);
  return row;
}

export function noBranchCardsAlert(scopeText: string): void {
  void alertDialog(
    `${scopeText}还没有可抽背的挂卡。\n先在普通编辑模式右键节点「关联笔记卡」，把本科卡库里的笔记卡挂到节点上再来。`,
    "没有挂卡",
  );
}
