/**
 * ID 生成
 *
 * 原版用 "n" + Math.random().toString(36).slice(2,8)（6 位随机），
 * 理论上会撞，而且看不出类型。这里加类型前缀 + 密码学随机串，便于调试时辨认。
 */

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

function randomPart(len: number): string {
  let out = "";
  const bytes = new Uint8Array(len);
  // 36 不整除 256：直接取模会有模偏差，先拒绝掉 >= 252 的字节（252 = 36 × 7）
  const limit = 256 - (256 % ALPHABET.length);
  // crypto 在浏览器和 Node 20+ 都有
  let filled = 0;
  while (filled < len) {
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && filled < len; i++) {
      const b = bytes[i]!;
      if (b >= limit) continue;
      out += ALPHABET[b % ALPHABET.length];
      filled++;
    }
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
