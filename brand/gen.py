#!/usr/bin/env python3
"""从 brand/*.svg 生成各平台的应用图标（安卓 / iOS / macOS / Windows / 下载站）。
需要 cairosvg + pillow：brand/gen.sh 会在临时 venv 里装好再跑。"""
import io, json, os, sys
import cairosvg
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
B = os.path.join(ROOT, "brand")
APP = os.path.join(ROOT, "flutter_proto")
SHELL, KERNEL, NIGHT, PAPER = "#D08A3C", "#F0B56A", "#16110D", "#F3E9DC"

# 果实 + 壳帽 + 播放键；颜色参数化
def mark(body, cap, play, extra=""):
    return (f'<path d="M100 44c36 0 58 34 58 70 0 36-26 62-58 62s-58-26-58-62c0-36 22-70 58-70z" fill="{body}"/>'
            f'<path d="M46 82c8-30 30-48 54-48s46 18 54 48c-14-8-28-3-36-12-6 8-30 8-36 0-8 9-22 4-36 12z" fill="{cap}"/>'
            f'<path d="M100 34l5-18" stroke="{cap}" stroke-width="7" stroke-linecap="round"/>'
            f'<path d="M88 102l36 21-36 21z" fill="{play}"/>{extra}')

def svg(inner, vb=200):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}">{inner}</svg>'

ICON_MARK = mark(NIGHT, PAPER, SHELL)
# 标志在 200 方框里的范围约是 y 14–176、x 42–158：往下挪 4 让它视觉居中
def placed(scale, inner=ICON_MARK):
    s = scale
    return f'<g transform="translate({100 - 100 * s} {100 - 96 * s - 4 * s}) scale({s})">{inner}</g>'

def png(svgtext, size):
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=svgtext.encode(), output_width=size, output_height=size))).convert("RGBA")

def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)

# 满版方形（iOS 自己切圆角）、圆角方形（安卓旧版 / Windows / 下载站）、macOS 规范的带边距圆角
full = svg(f'<rect width="200" height="200" fill="{SHELL}"/>' + placed(0.82))
rounded = svg(f'<rect width="200" height="200" rx="44" fill="{SHELL}"/>' + placed(0.82))
circle = svg(f'<circle cx="100" cy="100" r="100" fill="{SHELL}"/>' + placed(0.78))
# macOS：1024 画布里 824 的圆角方形（Big Sur 以后的网格），带一点投影
mac = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><filter id="s" x="-10%" y="-10%" width="120%" height="130%">'
       '<feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000" flood-opacity=".3"/></filter></defs>'
       f'<rect x="100" y="100" width="824" height="824" rx="185" fill="{SHELL}" filter="url(#s)"/>'
       f'<g transform="translate(100 100) scale(4.12)">{placed(0.82)}</g></svg>')
# 安卓自适应图标前景：108dp 画布，安全区 66dp（≈ 0.61）
fg = svg(placed(0.5))
# 单色版：播放键挖空（evenodd：三角形和果实同一条路径）
MONO = ('<path fill-rule="evenodd" fill="#FFFFFF" d="M100 44c36 0 58 34 58 70 0 36-26 62-58 62s-58-26-58-62c0-36 22-70 58-70z M88 102l36 21-36 21z"/>'
        '<path d="M46 82c8-30 30-48 54-48s46 18 54 48c-14-8-28-3-36-12-6 8-30 8-36 0-8 9-22 4-36 12z" fill="#FFFFFF"/>'
        '<path d="M100 34l5-18" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round"/>')
mono = svg(placed(0.5, MONO))

open(os.path.join(B, "icon.svg"), "w").write(rounded + "\n")
open(os.path.join(B, "mono.svg"), "w").write(mono + "\n")

# —— 安卓 ——
res = os.path.join(APP, "android/app/src/main/res")
for d, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    save(png(rounded, px), f"{res}/mipmap-{d}/ic_launcher.png")
    save(png(circle, px), f"{res}/mipmap-{d}/ic_launcher_round.png")
    save(png(fg, px * 108 // 48), f"{res}/mipmap-{d}/ic_launcher_foreground.png")
    save(png(mono, px * 108 // 48), f"{res}/mipmap-{d}/ic_launcher_monochrome.png")
    # 启动画面中间的标志（windowBackground 里居中显示）
    save(png(svg(mark(SHELL, KERNEL, NIGHT)), px * 2), f"{res}/drawable-{d}/launch_mark.png")

# —— iOS ——
ios = os.path.join(APP, "ios/Runner/Assets.xcassets/AppIcon.appiconset")
for im in json.load(open(f"{ios}/Contents.json"))["images"]:
    if "filename" not in im: continue
    w = float(im["size"].split("x")[0]) * int(im["scale"].rstrip("x"))
    save(png(full, round(w)).convert("RGB"), f"{ios}/{im['filename']}")   # App Store 要求不透明
lim = os.path.join(APP, "ios/Runner/Assets.xcassets/LaunchImage.imageset")
for name, px in [("LaunchImage.png", 96), ("LaunchImage@2x.png", 192), ("LaunchImage@3x.png", 288)]:
    save(png(svg(mark(SHELL, KERNEL, NIGHT)), px), f"{lim}/{name}")

# —— macOS ——
macd = os.path.join(APP, "macos/Runner/Assets.xcassets/AppIcon.appiconset")
for px in [16, 32, 64, 128, 256, 512, 1024]:
    save(png(mac, px), f"{macd}/app_icon_{px}.png")

# —— Windows ——
big = png(rounded, 256)
big.save(os.path.join(APP, "windows/runner/resources/app_icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

print("ok")
