#!/usr/bin/env python3
"""
合成安卓启动页字标 —— 纸底 + 墨底节点星图 + 字标

Android 11 及以下的窗口背景是固定尺寸位图，直接铺满会把图形和文字按屏幕
长宽比拉伸（全面屏尤其明显）。这里改成「纯纸底 + 居中透明字标」：
drawable/splash.xml 用 layer-list 铺满纸色，再把按 dp 定尺的 splash_lockup
居中放上去，任何屏幕比例都不变形。

图标母版由 `npm run icons` 产出（scripts/.out/app-mark.png，透明方块），
字标固定 160dp 画布；Android 12+ 的系统启动屏另走 values-v31 主题
（纸底 + splash_icon）。需要 Pillow：python -m pip install pillow
"""

from pathlib import Path
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    sys.exit("缺少 Pillow：python -m pip install pillow")

BASE = Path(__file__).resolve().parent.parent
RES = BASE / "android-app" / "android" / "app" / "src" / "main" / "res"
MARK = BASE / "scripts" / ".out" / "app-mark.png"

# 纸与墨，紫罗兰只做一道细分隔
INK = (23, 24, 26)
DIM = (110, 103, 91)
VIOLET = (91, 50, 217)

# 字标按 dp 排：画布 160dp，字标 62dp，标题 26dp
LOCKUP_DP = 160
MARK_DP = 62
TITLE_DP = 26
VERSION_DP = 14
TEXT_GAP_DP = 13
RULE_DP = 22
RULE_GAP_DP = 13
WORD_GAP_DP = 6

DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}

FONT_CANDIDATES = [
    "C:/Windows/Fonts/Noto Sans SC Medium (TrueType).otf",
    "C:/Windows/Fonts/Noto Sans SC Bold (TrueType).otf",
    "C:/Windows/Fonts/NotoSansSC-VF.ttf",
    "C:/Windows/Fonts/msyhbd.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
    "/System/Library/Fonts/PingFang.ttc",
]


def find_font() -> str:
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return path
    sys.exit("找不到中文字体：请把 Noto Sans SC / 微软雅黑 Bold 放到系统字体目录")


def load_mark() -> Image.Image:
    if not MARK.exists():
        sys.exit("缺少图标母版：先运行 npm run icons 生成 scripts/.out/app-mark.png")
    src = Image.open(MARK).convert("RGBA")
    alpha_bbox = src.split()[3].getbbox()
    if not alpha_bbox:
        sys.exit("图标母版是空的，重新运行 npm run icons")
    return src.crop(alpha_bbox)


def draw_lockup(px: int, mark_src: Image.Image, font_path: str) -> Image.Image:
    unit = px / LOCKUP_DP
    img = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    mark_h = round(MARK_DP * unit)
    mark_w = max(1, round(mark_src.width / mark_src.height * mark_h))
    mark = mark_src.resize((mark_w, mark_h), Image.LANCZOS)
    title_font = ImageFont.truetype(font_path, max(12, round(TITLE_DP * unit)))
    version_font = ImageFont.truetype(font_path, max(9, round(VERSION_DP * unit)))

    title = "思维导图"
    version = "2.0"
    title_box = draw.textbbox((0, 0), title, font=title_font)
    version_box = draw.textbbox((0, 0), version, font=version_font)
    title_w = title_box[2] - title_box[0]
    version_w = version_box[2] - version_box[0]
    word_gap = max(2, round(WORD_GAP_DP * unit))
    total_w = title_w + word_gap + version_w

    ascent, descent = title_font.getmetrics()
    text_gap = round(TEXT_GAP_DP * unit)
    rule_gap = round(RULE_GAP_DP * unit)
    rule_w = round(RULE_DP * unit)
    rule_h = max(1, round(1 * unit))
    block_h = mark_h + text_gap + rule_h + rule_gap + ascent + descent
    top = (px - block_h) // 2

    img.paste(mark, ((px - mark_w) // 2, top), mark)
    rule_y = top + mark_h + text_gap
    draw.rectangle(((px - rule_w) // 2, rule_y, (px + rule_w) // 2, rule_y + rule_h),
                   fill=VIOLET + (255,))
    baseline = rule_y + rule_h + rule_gap + ascent
    left = (px - total_w) // 2
    draw.text((left, baseline), title, font=title_font, fill=INK, anchor="ls")
    draw.text((left + title_w + word_gap, baseline), version, font=version_font, fill=DIM, anchor="ls")
    return img


def main() -> None:
    mark = load_mark()
    font_path = find_font()
    for name, scale in DENSITIES.items():
        target = RES / f"drawable-{name}" / "splash_lockup.png"
        target.parent.mkdir(parents=True, exist_ok=True)
        draw_lockup(round(LOCKUP_DP * scale), mark, font_path).save(target, optimize=True)
    print(f"[make-splash] 写出 {len(DENSITIES)} 档 splash_lockup（160dp 居中字标）")


if __name__ == "__main__":
    main()
