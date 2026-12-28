"""Draws build/icon.png (512 px) and build/icon.ico for Sales Import, the same mark as build/logo.svg:
a graphite square, a paper sheet with two lines and a blue arrow going out (a sale).
Run: python3 scripts/make-icon.py"""
from pathlib import Path
from PIL import Image, ImageDraw
root = Path(__file__).resolve().parent.parent / 'build'
S = 2  # the svg's viewBox is 256; the png is 512
img = Image.new('RGBA', (512, 512), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
bg, paper, line, blue = (242, 241, 238, 255), (11, 11, 12, 255), (98, 100, 106, 255), (116, 170, 255, 255)
r = lambda x, y, w, h, c: d.rectangle([x * S, y * S, (x + w) * S - 1, (y + h) * S - 1], fill=c)
r(8, 8, 240, 240, paper)
r(58, 44, 140, 168, bg)
r(78, 70, 70, 10, line); r(78, 94, 100, 10, line)
r(121, 142, 14, 46, blue)
d.polygon([(98 * S, 146 * S), (128 * S, 116 * S), (158 * S, 146 * S)], fill=blue)
img.save(root / 'icon.png')
img.save(root / 'icon.ico', sizes=[(s, s) for s in (16, 20, 24, 32, 40, 48, 64, 128, 256)])
print('icon.png and icon.ico written')
