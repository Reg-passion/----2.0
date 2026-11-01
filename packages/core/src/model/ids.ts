/**
 * ID 生成
 *
 * 原版用 "n" + Math.random().toString(36).slice(2,8)（6 位随机），
 * 理论上会撞，而且看不出类型。这里加类型前缀 + 时间戳，便于调试时辨认。
 */

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomPart(len: number): string {
  let out = "";
  const bytes = new Uint8Array(len);
  // crypto 在浏览器和 Node 20+ 都有
  globalThis.crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

export function makeNodeId(): string {
  return `n_${randomPart(10)}`;
}

export function makeNoteId(): string {
  return `nt_${randomPart(10)}`;
}

export function makeBlockId(): string {
  return `b_${randomPart(8)}`;
}

export function makeFileId(): string {
  return `f_${randomPart(10)}`;
}

export function makeSubjectId(): string {
  return `s_${randomPart(8)}`;
}

export function makeChapterId(): string {
  return `c_${randomPart(10)}`;
}

/** 随身记章节 id：和导图的章 id 分开前缀，日志里一眼能分清 */
export function makeNoteChapterId(): string {
  return `nc_${randomPart(8)}`;
}

export function makeReaderPageId(): string {
  return `r_${randomPart(10)}`;
}
