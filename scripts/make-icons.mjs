#!/usr/bin/env node
/**
 * 生成安卓启动图标 —— 紫粉渐变的软枕头造型，白底
 *
 * 为什么手写 PNG 而不是放一张设计稿：
 *   项目零运行时依赖，也没有图像工具链；把造型写成纯函数（SDF + 渐变场），
 *   尺寸只是缩放参数，以后调色、改形都改这里一处，15 个文件一次重出。
 *
 * 产出（Capacitor 安卓工程的全部图标位，mipmap-<密度> 目录下）：
 *   ic_launcher.png            旧版方图 48..192（白圆角方块底）
 *   ic_launcher_round.png      旧版圆图 48..192（同款裁圆）
 *   ic_launcher_foreground.png 自适应前景 108..432（透明底，缩放视差留边）
 *
 * 自适应背景色在 values/ic_launcher_background.xml 里（#FFFFFF），不归本脚本管。
 */

import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RES = join(ROOT, "android-app", "android", "app", "src", "main", "res");

// ─────────────────────────── 小工具 ───────────────────────────

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
/** 从 a 到 b 的 smoothstep：x≤a 为 0，x≥b 为 1（羽化边全靠它） */
const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** 超椭圆（圆润的方形 / 枕头体）隐式场：<0 在内部 */
function pillowField(x, y, cx, cy, half, n) {
  const u = Math.abs((x - cx) / half);
  const v = Math.abs((y - cy) / half);
  return Math.pow(Math.pow(u, n) + Math.pow(v, n), 1 / n) - 1;
}

/** 圆角矩形隐式场（旧版图标的白底方块） */
function roundedRectField(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - (hw - r);
  const dy = Math.abs(y - cy) - (hh - r);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - r;
}

/** 软圆斑：r0 内实心、r1 外消失，返回 0..1 */
function blob(x, y, cx, cy, r0, r1) {
  return smooth(r1, r0, Math.hypot(x - cx, y - cy));
}

// ─────────────────────────── 配色 ───────────────────────────

const PURPLE = [124, 77, 255]; // #7C4DFF
const PINK = [255, 95, 169]; // #FF5FA9
const DEEP = [110, 30, 122]; // 底部暗紫红，压出体积
const TUFT = [74, 29, 143]; // 角上凹点

// ─────────────────────────── 造型 ───────────────────────────

/**
 * 把枕头（含光影）画进 img（RGBA，straight alpha）
 *
 * opts:
 *   N 画布边长
 *   cx, cy, half 枕头中心与半宽
 *   shadow 下方软影浓度
 *   tile 可选：白圆角方块底（旧版图标用）；round 再把整个底裁成圆
 */
function drawArtwork(img, N, { cx, cy, half, shadow, tile, round }) {
  // opts 里的位置一律给画布比例，这里统一换算成像素
  cx *= N;
  cy *= N;
  half *= N;
  const put = (i, r, g, b, a) => {
    // src-over 合成到已有的 straight alpha 像素上
    const ia = img[i + 3] / 255;
    const sa = a;
    const oa = sa + ia * (1 - sa);
    if (oa <= 0) {
      img[i] = img[i + 1] = img[i + 2] = img[i + 3] = 0;
      return;
    }
    img[i] = (r * sa + img[i] * ia * (1 - sa)) / oa;
    img[i + 1] = (g * sa + img[i + 1] * ia * (1 - sa)) / oa;
    img[i + 2] = (b * sa + img[i + 2] * ia * (1 - sa)) / oa;
    img[i + 3] = oa * 255;
  };

  const tileHalf = N / 2;
  const aa = 1.5 / N; // 边缘羽化宽度（画布单位）

  // 1) 底：白圆角方块（round 版裁成圆）
  if (tile) {
    const rTile = N * 0.22;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let cov = smooth(aa, -aa, roundedRectField(x + 0.5, y + 0.5, tileHalf, tileHalf, tileHalf, tileHalf, rTile));
        if (round) {
          cov *= smooth(aa, -aa, Math.hypot(x + 0.5 - tileHalf, y + 0.5 - tileHalf) - tileHalf * 0.985);
        }
        if (cov > 0) put((y * N + x) * 4, 255, 255, 255, cov);
      }
    }
  }

  // 2) 枕头下面的软影：比本体大一圈的钝影，往下坠一点
  //    （f 是超椭圆场的无量纲值，羽化带也用无量纲宽度）
  if (shadow > 0) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const f = pillowField(x + 0.5, y + 0.5, cx, cy + half * 0.16, half * 1.02, 3.6);
        const a = (1 - smooth(-0.02, 0.12, f)) * shadow;
        if (a > 0.002) put((y * N + x) * 4, 30, 16, 46, a);
      }
    }
  }

  // 3) 枕头本体 + 光影
  const n = 3.6; // 越小越接近圆，越大越方；3.6 是「饱满的枕头」
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const f = pillowField(px, py, cx, cy, half, n);
      const cov = smooth(aa, -aa, f);
      if (cov <= 0) continue;

      // 归一到枕头本体坐标 [-1,1]
      const uu = (px - cx) / half;
      const vv = (py - cy) / half;

      // 对角渐变：左上紫 → 右下粉
      const g = clamp01((uu + vv + 2) / 4);
      let r = lerp(PURPLE[0], PINK[0], g);
      let gg = lerp(PURPLE[1], PINK[1], g);
      let b = lerp(PURPLE[2], PINK[2], g);
      let aAlpha = cov;

      const over = (cr, cg, cb, alpha) => {
        const k = clamp01(alpha) * cov;
        r = lerp(r, cr, k);
        gg = lerp(gg, cg, k);
        b = lerp(b, cb, k);
      };

      // 环境光：左上一团亮，往右下衰减 —— 鼓起来的体积感
      over(255, 255, 255, 0.3 * blob(uu, vv, -0.34, -0.38, 0.2, 1.25));
      // 落影：右下一团暗色压住，配合亮部撑出深度
      over(DEEP[0], DEEP[1], DEEP[2], 0.24 * blob(uu, vv, 0.22, 0.55, 0.15, 1.15));
      // 角上四个凹点：布面被缝住的暗示，枕头感全在这几笔
      for (const [sx, sy] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) {
        over(TUFT[0], TUFT[1], TUFT[2], 0.12 * blob(uu, vv, sx, sy, 0.02, 0.24));
      }
      // 顶部光泽面：一大片椭圆高光扫过上半
      const sheen = smooth(1.0, 0.1, Math.hypot((uu + 0.02) / 0.92, (vv + 0.5) / 0.4));
      over(255, 255, 255, 0.32 * sheen);
      // 锐一点的反光点：glossy 的那口「水光」
      over(255, 255, 255, 0.5 * blob(uu, vv, -0.42, -0.52, 0.03, 0.19));
      // 底缘反光：贴边一条微亮的回光，软材质的边
      const rim = smooth(-0.16, -0.06, f) * (1 - smooth(-0.05, -0.012, f));
      over(255, 214, 240, 0.16 * rim * clamp01((uu + vv + 0.4) / 1.2));

      put((y * N + x) * 4, r, gg, b, aAlpha);
    }
  }
}

// ─────────────────────────── 缩放（预乘面积平均） ───────────────────────────

function downscale(src, srcN, dstN) {
  const out = new Float32Array(dstN * dstN * 4);
  const scale = srcN / dstN;
  for (let dy = 0; dy < dstN; dy++) {
    const y0 = Math.floor(dy * scale);
    const y1 = Math.max(y0 + 1, Math.floor((dy + 1) * scale));
    for (let dx = 0; dx < dstN; dx++) {
      const x0 = Math.floor(dx * scale);
      const x1 = Math.max(x0 + 1, Math.floor((dx + 1) * scale));
      let sr = 0, sg = 0, sb = 0, sa = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * srcN + x) * 4;
          const a = src[i + 3] / 255;
          sr += src[i] * a;
          sg += src[i + 1] * a;
          sb += src[i + 2] * a;
          sa += a;
        }
      }
      const cnt = (y1 - y0) * (x1 - x0);
      const o = (dy * dstN + dx) * 4;
      const oa = sa / cnt;
      out[o + 3] = oa * 255;
      if (sa > 0) {
        out[o] = sr / sa;
        out[o + 1] = sg / sa;
        out[o + 2] = sb / sa;
      }
    }
  }
  return out;
}

// ─────────────────────────── PNG 编码（零依赖） ───────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function encodePNG(px, N) {
  const stride = N * 4;
  const raw = Buffer.alloc((stride + 1) * N);
  const row = Buffer.alloc(stride);
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < N; y++) {
    // 先量化成字节行：滤波必须发生在解码端能还原的字节域里，
    // 拿浮点原值当预测参考会累积误差，整行整行地糊
    for (let x = 0; x < stride; x++) {
      row[x] = Math.max(0, Math.min(255, Math.round(px[y * stride + x])));
    }
    const out = y * (stride + 1);
    raw[out] = 4; // Paeth：渐变图压缩率最好
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? row[x - 4] : 0;
      const b = prev[x];
      const c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      raw[out + 1 + x] = (row[x] - pred) & 0xff;
    }
    prev.set(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(N, 0);
  ihdr.writeUInt32BE(N, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ─────────────────────────── 出图 ───────────────────────────

const MASTER = 1024;

function render(opts, sizes) {
  const img = new Float32Array(MASTER * MASTER * 4);
  drawArtwork(img, MASTER, opts);
  return sizes.map((size) => encodePNG(downscale(img, MASTER, size), size));
}

const legacySizes = [48, 72, 96, 144, 192];
const fgSizes = [108, 162, 216, 324, 432];

const density = { 48: "mdpi", 72: "hdpi", 96: "xhdpi", 144: "xxhdpi", 192: "xxxhdpi" };
const fgDensity = { 108: "mdpi", 162: "hdpi", 216: "xhdpi", 324: "xxhdpi", 432: "xxxhdpi" };

// 旧版方图：白圆角底，枕头占七成
const squares = render(
  { cx: 0.5, cy: 0.485, half: 0.355, shadow: 0.2, tile: true, round: false },
  legacySizes,
);
// 旧版圆图：同款裁圆
const rounds = render(
  { cx: 0.5, cy: 0.485, half: 0.355, shadow: 0.2, tile: true, round: true },
  legacySizes,
);
// 自适应前景：透明底，枕头收到中央安全区（72/108）内，给遮罩留视差余量
const fgs = render({ cx: 0.5, cy: 0.47, half: 0.285, shadow: 0.16, tile: false }, fgSizes);

let written = 0;
for (const size of legacySizes) {
  const dir = join(RES, `mipmap-${density[size]}`);
  writeFileSync(join(dir, "ic_launcher.png"), squares[legacySizes.indexOf(size)]);
  writeFileSync(join(dir, "ic_launcher_round.png"), rounds[legacySizes.indexOf(size)]);
  written += 2;
}
for (const size of fgSizes) {
  const dir = join(RES, `mipmap-${fgDensity[size]}`);
  writeFileSync(join(dir, "ic_launcher_foreground.png"), fgs[fgSizes.indexOf(size)]);
  written++;
}
console.log(`[make-icons] 写出 ${written} 个 PNG（预览：android-app/android/app/src/main/res/mipmap-xxxhdpi/）`);
