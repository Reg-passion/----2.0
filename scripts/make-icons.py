#!/usr/bin/env python3
"""
生成安卓图标 —— 墨底节点星图（纸白节点 + 紫罗兰重点）

一套母版派生：
- 旧版方形 / 圆形 mipmap（48–192）
- 自适应前景（透明底，缩进 33dp 安全圈）
- Android 13 主题单色层（白色星图，紫点挖成圆环）
- Android 12 启动图标（288–1152）
- scripts/.out/app-mark.png（透明圆角方块母版，供 make-splash 合成字标）

需要 Pillow：python -m pip install pillow
"""

from pathlib import Path
import sys

try:
    from PIL import Image, ImageDraw
except ImportError:
    sys.exit("缺少 Pillow：python -m pip install pillow")

sys.stdout.reconfigure(encoding="utf-8")

BASE = Path(__file__).resolve().parent.parent
RES = BASE / "android-app" / "android" / "app" / "src" / "main" / "res"
OUT = BASE / "scripts" / ".out"

TILE = (23, 24, 26)
PAPER = (245, 243, 237)
VIOLET = (169, 139, 252)
TILE_RADIUS = 0.225

# 节点：中心、半径、颜色（参考已选概念实测）
V = ((0.268, 0.253), 0.0770)
C = ((0.442, 0.526), 0.0752)
TR = ((0.745, 0.390), 0.0758)
BR = ((0.730, 0.720), 0.0749)
NODES = [(V[0], V[1], VIOLET), (C[0], C[1], PAPER),
         (TR[0], TR[1], PAPER), (BR[0], BR[1], PAPER)]

# 三次贝塞尔：控制点由参考图中心线拟合
CURVES = [
    (V[0], (0.2537, 0.3769), (0.3477, 0.4724), C[0]),
    (C[0], (0.5329, 0.4596), (0.6295, 0.4000), TR[0]),
    (C[0], (0.4927, 0.6330), (0.5966, 0.7348), BR[0]),
]
STROKE = 0.026
MONO_HOLE = 0.036

ADAPTIVE_SCALE = 0.72
MASTER = 1024
MARK_MASTER = 1024
SPLASH_MASTER = 1152

LEGACY_SIZES = [48, 72, 96, 144, 192]
ADAPTIVE_SIZES = [108, 162, 216, 324, 432]
SPLASH_SIZES = [288, 432, 576, 864, 1152]

DENSITY = {48: "mdpi", 72: "hdpi", 96: "xhdpi", 144: "xxhdpi", 192: "xxxhdpi"}
ADAPTIVE_DENSITY = {108: "mdpi", 162: "hdpi", 216: "xhdpi", 324: "xxhdpi", 432: "xxxhdpi"}
SPLASH_DENSITY = {288: "mdpi", 432: "hdpi", 576: "xhdpi", 864: "xxhdpi", 1152: "xxxhdpi"}


def make_tile(n: int, round_: bool = False) -> Image.Image:
    img = Image.new("RGBA", (n, n), TILE + (255,))
    mask = Image.new("L", (n, n), 0)
    md = ImageDraw.Draw(mask)
    if round_:
        md.ellipse((0, 0, n - 1, n - 1), fill=255)
    else:
        md.rounded_rectangle((0, 0, n - 1, n - 1), radius=n * TILE_RADIUS, fill=255)
    img.putalpha(mask)
    return img


def bezier(p0, p1, p2, p3, steps: int = 420):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        mt = 1 - t
        pts.append((mt**3*p0[0] + 3*mt*mt*t*p1[0] + 3*mt*t*t*p2[0] + t**3*p3[0],
                    mt**3*p0[1] + 3*mt*mt*t*p1[1] + 3*mt*t*t*p2[1] + t**3*p3[1]))
    return pts


def glyph_layer(n: int, scale: float, mono: bool = False) -> Image.Image:
    ss = 3
    S = n * ss
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)

    def P(p):
        return (S * (0.5 + (p[0] - 0.5) * scale), S * (0.5 + (p[1] - 0.5) * scale))

    rr = STROKE * S * scale / 2
    for p0, p1, p2, p3 in CURVES:
        for x, y in (P(q) for q in bezier(p0, p1, p2, p3)):
            d.ellipse((x - rr, y - rr, x + rr, y + rr), fill=(255, 255, 255, 255) if mono else PAPER + (255,))

    for (x, y), r, color in NODES:
        cx, cy = P((x, y))
        nr = r * S * scale
        d.ellipse((cx - nr, cy - nr, cx + nr, cy + nr),
                  fill=(255, 255, 255, 255) if mono else color + (255,))
        if mono and color == VIOLET:
            hole = Image.new("L", (S, S), 0)
            hr = MONO_HOLE * S * scale
            ImageDraw.Draw(hole).ellipse((cx - hr, cy - hr, cx + hr, cy + hr), fill=255)
            alpha = layer.getchannel("A")
            alpha.paste(0, (0, 0), hole)
            layer.putalpha(alpha)

    return layer.resize((n, n), Image.LANCZOS)


def compose_tile(n: int, round_: bool = False) -> Image.Image:
    img = make_tile(n, round_)
    img.alpha_composite(glyph_layer(n, 1.0))
    return img


def render_sizes(master: Image.Image, sizes: list) -> list:
    return [master.resize((size, size), Image.LANCZOS) for size in sizes]


def main() -> None:
    global RES
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "--out":
        RES = Path(args[1]).resolve()
    elif len(args) > 0:
        sys.exit("用法：python scripts/make-icons.py [--out <res目录>]")
    square_master = compose_tile(MASTER)
    round_master = compose_tile(MASTER, round_=True)
    fg = glyph_layer(MASTER, ADAPTIVE_SCALE)
    mono = glyph_layer(MASTER, ADAPTIVE_SCALE, mono=True)
    splash_master = compose_tile(SPLASH_MASTER)

    squares = render_sizes(square_master, LEGACY_SIZES)
    rounds = render_sizes(round_master, LEGACY_SIZES)
    foregrounds = render_sizes(fg, ADAPTIVE_SIZES)
    monochromes = render_sizes(mono, ADAPTIVE_SIZES)
    splash_icons = render_sizes(splash_master, SPLASH_SIZES)

    written = 0
    for size in LEGACY_SIZES:
        target = RES / f"mipmap-{DENSITY[size]}"
        target.mkdir(parents=True, exist_ok=True)
        squares[LEGACY_SIZES.index(size)].save(target / "ic_launcher.png", optimize=True)
        rounds[LEGACY_SIZES.index(size)].save(target / "ic_launcher_round.png", optimize=True)
        written += 2
    for size in ADAPTIVE_SIZES:
        target = RES / f"mipmap-{ADAPTIVE_DENSITY[size]}"
        target.mkdir(parents=True, exist_ok=True)
        foregrounds[ADAPTIVE_SIZES.index(size)].save(target / "ic_launcher_foreground.png", optimize=True)
        monochromes[ADAPTIVE_SIZES.index(size)].save(target / "ic_launcher_monochrome.png", optimize=True)
        written += 2
    for size in SPLASH_SIZES:
        target = RES / f"drawable-{SPLASH_DENSITY[size]}"
        target.mkdir(parents=True, exist_ok=True)
        splash_icons[SPLASH_SIZES.index(size)].save(target / "splash_icon.png", optimize=True)
        written += 1

    OUT.mkdir(parents=True, exist_ok=True)
    square_master.resize((MARK_MASTER, MARK_MASTER), Image.LANCZOS).save(OUT / "app-mark.png", optimize=True)
    mark_path = (OUT / "app-mark.png").resolve()
    print(f"[make-icons] 写出 {written} 个图标 PNG 到 {RES.resolve()}")
    print(f"[make-icons] 母版：{mark_path}")


if __name__ == "__main__":
    main()
