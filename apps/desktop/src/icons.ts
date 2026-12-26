export type IconName =
| "undo"
| "redo"
| "back"
| "more"
| "plus"
| "minus"
| "fit"
| "layout"
| "shape"
| "eye"
| "rail"
| "center"
| "sun"
| "moon"
| "menu"
| "play"
| "book"
| "settings"
| "check"
| "close"
| "search";

const ICONS: Record<IconName, string[]> = {
undo: ["M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
redo: ["m15 14 5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
// 直箭头：和弧形的撤销箭头拉开，不会被当成「退一步操作」
back: ["M19 12H5", "m11 18-6-6 6-6"],
more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
plus: ["M12 5v14", "M5 12h14"],
minus: ["M5 12h14"],
fit: [
  "M8 3H5a2 2 0 0 0-2 2v3",
  "M16 3h3a2 2 0 0 1 2 2v3",
  "M8 21H5a2 2 0 0 1-2-2v-3",
  "M16 21h3a2 2 0 0 0 2-2v-3",
],
layout: [
  "M3 3h7v9H3z",
  "M14 3h7v5h-7z",
  "M14 12h7v9h-7z",
  "M3 16h7v5H3z",
],
// 一级缩进的三行：排版方式的入口
shape: ["M4 6h8", "M8 12h11", "M12 18h7"],
eye: [
  "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z",
  "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
],
sun: [
  "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
  "M12 2v2.5",
  "M12 19.5V22",
  "M2 12h2.5",
  "M19.5 12H22",
  "M4.9 4.9l1.8 1.8",
  "M17.3 17.3l1.8 1.8",
  "M17.3 6.7l1.8-1.8",
  "M4.9 19.1l1.8-1.8",
],
moon: ["M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"],
rail: ["M3.5 6.5A2.5 2.5 0 0 1 6 4h12a2.5 2.5 0 0 1 2.5 2.5v11A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5Z", "M9.5 4v16"],
center: ["M12 3.5V6", "M12 18v2.5", "M3.5 12H6", "M18 12h2.5", "M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z"],
search: ["M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z", "m15 15 4.5 4.5"],
menu: ["M4 6.5h16", "M4 12h16", "M4 17.5h16"],
play: ["M8 5.5v13l10-6.5-10-6.5Z"],
book: ["M12 6.5C10.5 5 8 4.5 4.5 4.5v13C8 17.5 10.5 18 12 19.5 13.5 18 16 17.5 19.5 17.5v-13C16 4.5 13.5 5 12 6.5Z", "M12 6.5v13"],
settings: [
  "M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z",
  "M19.4 13.2c.05-.4.05-.8 0-1.2l1.8-1.4-1.8-3.1-2.1.8c-.6-.5-1.3-.9-2-1.1L15 5h-3.6l-.3 2.2c-.8.2-1.5.6-2.1 1.1l-2.1-.8-1.8 3.1 1.8 1.4c-.05.4-.05.8 0 1.2l-1.8 1.4 1.8 3.1 2.1-.8c.6.5 1.3.9 2.1 1.1l.3 2.4H15l.3-2.4c.8-.2 1.5-.6 2-1.1l2.1.8 1.8-3.1-1.8-1.4Z",
],
check: ["m5 12.5 4.5 4.5L19 7.5"],
close: ["m6 6 12 12", "M18 6 6 18"],
};

export function icon(name: IconName): SVGSVGElement {
const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
svg.setAttribute("viewBox", "0 0 24 24");
svg.setAttribute("fill", "none");
svg.setAttribute("stroke", "currentColor");
svg.setAttribute("stroke-width", "1.8");
svg.setAttribute("stroke-linecap", "round");
svg.setAttribute("stroke-linejoin", "round");
svg.setAttribute("aria-hidden", "true");
for (const d of ICONS[name]) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
}
return svg;
}
