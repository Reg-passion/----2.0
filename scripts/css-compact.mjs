/**
 * 保守压缩 CSS：只去注释、把连续空白折成一个空格、去 `{ } ; , : >` 后/两侧的安全空格。
 *
 * 刻意不动 `:` 前的空格、`calc` 里的 `+`/`-` 空格：后代选择器 `.a .b :hover`、
 * `calc(100% - 20px)` 全靠这些空格区分语义；引号字符串里的内容原样保留。
 */
export function compactCss(src) {
  const out = [];
  const n = src.length;
  let i = 0;
  let pendingSpace = false;
  const flushSpace = () => {
    if (!pendingSpace || out.length === 0) { pendingSpace = false; return; }
    const prev = out[out.length - 1];
    if (!"{};,:>".includes(prev)) out.push(" ");
    pendingSpace = false;
  };
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      pendingSpace = true;
      continue;
    }
    if (c === '"' || c === "'") {
      flushSpace();
      out.push(c);
      i++;
      while (i < n) {
        out.push(src[i]);
        if (src[i] === "\\" && i + 1 < n) { out.push(src[i + 1]); i += 2; continue; }
        if (src[i] === c) { i++; break; }
        i++;
      }
      continue;
    }
    if (/\s/.test(c)) { pendingSpace = true; i++; continue; }
    if ("{};,".includes(c)) {
      pendingSpace = false;
      while (out.length > 0 && out[out.length - 1] === " ") out.pop();
      out.push(c);
      i++;
      continue;
    }
    flushSpace();
    out.push(c);
    i++;
  }
  return out.join("").trim();
}
