# -*- coding: utf-8 -*-
"""iconfont 字形体检：把每个声明的图标渲染一遍，挑出「几乎全黑」或「几乎空白」的坏字形。

背景：iconfont.cn 的图标若是「实心外框挖空图形」的画法，内部图形的路径方向必须与外框相反；
方向反了在 nonzero 填充规则下会被填实 —— UI 里看到的就是一块黑方块（或只剩几个碎块）。
本脚本用与浏览器相同的填充规则渲染，直接量黑像素占比来判定。

用法：python scripts/perf/iconfont-glyph-audit.py
输出：异常清单 + 一张异常图标预览 PNG（路径打印在末尾）。
"""
import os
import re
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont, ImageOps

# Windows 控制台默认 GBK，中文与 ✓/✗ 会直接抛 UnicodeEncodeError。
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TTF = os.path.join(ROOT, 'public', 'iconfont', 'iconfont.ttf')
CSS = os.path.join(ROOT, 'public', 'iconfont', 'iconfont.css')
LABEL_FONT_PATH = 'C:/Windows/Fonts/arial.ttf'

CANVAS = 96
GLYPH_SIZE = 72
# 判据不是「黑得多不多」：黑底挖空的设计本来就黑一片（fenxi 就有 94% 墨色却完全正常）。
# 真正区分好坏的是「墨迹内部有没有镂空」—— 图形被填死的坏字形内部一个洞都没有。
# 所以要求两个条件同时成立：墨迹占比够大（排除细线图标）+ 内部镂空趋近于零。
SOLID_RATIO = 0.85    # 墨迹包围盒内的墨色占比下限
HOLE_RATIO = 0.005    # 内部镂空占比上限（低于此值视作没有镂空）
EMPTY_RATIO = 0.01    # 墨色占比低于此值 = 没有有效图形

with open(CSS, encoding='utf-8') as handle:
    css = handle.read()
items = [(name, int(code, 16)) for name, code in re.findall(
    r'\.icon-([\w-]+):before\s*\{\s*content:\s*"\\([0-9a-fA-F]+)"', css)]

glyph_font = ImageFont.truetype(TTF, GLYPH_SIZE)
label_font = ImageFont.truetype(LABEL_FONT_PATH, 14)

suspects = []
for name, codepoint in items:
    image = Image.new('L', (CANVAS, CANVAS), 255)
    draw = ImageDraw.Draw(image)
    char = chr(codepoint)
    box = draw.textbbox((0, 0), char, font=glyph_font)
    draw.text(
        ((CANVAS - (box[2] - box[0])) / 2 - box[0], (CANVAS - (box[3] - box[1])) / 2 - box[1]),
        char,
        font=glyph_font,
        fill=0,
    )
    ink_bbox = ImageOps.invert(image).getbbox()
    if ink_bbox is None:
        suspects.append((name, codepoint, 0.0, '几乎空白'))
        continue
    ink_area = max(1, (ink_bbox[2] - ink_bbox[0]) * (ink_bbox[3] - ink_bbox[1]))
    dark = sum(image.crop(ink_bbox).histogram()[:128])  # 墨迹包围盒内 0..127 的像素
    ratio = dark / ink_area

    # 内部镂空检测：从画布角上把「外部背景」泛洪掉，剩下还白着的就是图形内部的洞。
    binary = image.point(lambda value: 255 if value >= 128 else 0)
    ImageDraw.floodfill(binary, (0, 0), 128)
    hole = binary.crop(ink_bbox).histogram()[255]
    hole_ratio = hole / ink_area

    if ratio < EMPTY_RATIO:
        suspects.append((name, codepoint, ratio, '几乎空白'))
    elif ratio > SOLID_RATIO and hole_ratio < HOLE_RATIO:
        suspects.append((name, codepoint, ratio, '图形被填死'))

print('字体包    : %s' % os.path.relpath(TTF, ROOT))
print('受检图标  : %d 个' % len(items))
print('异常字形  : %d 个' % len(suspects))
for name, codepoint, ratio, kind in suspects:
    print('  ✗ %-34s U+%04X  %s（墨色 %.1f%%）' % (name, codepoint, kind, ratio * 100))

if not suspects:
    sys.exit(0)

CELL, LABEL_H, COLS = 130, 40, 5
ROWS = (len(suspects) + COLS - 1) // COLS
preview = Image.new('RGB', (CELL * COLS, (CELL + LABEL_H) * ROWS), 'white')
draw = ImageDraw.Draw(preview)
for index, (name, codepoint, ratio, kind) in enumerate(suspects):
    left = (index % COLS) * CELL
    top = (index // COLS) * (CELL + LABEL_H)
    char = chr(codepoint)
    box = draw.textbbox((0, 0), char, font=glyph_font)
    draw.text(
        (left + (CELL - (box[2] - box[0])) / 2 - box[0], top + (CELL - (box[3] - box[1])) / 2 - box[1]),
        char,
        font=glyph_font,
        fill='#111111',
    )
    draw.rectangle([left, top + CELL, left + CELL - 1, top + CELL + LABEL_H - 1], outline='#dddddd')
    draw.text((left + 6, top + CELL + 5), name.replace('NW_icon_', '')[:18], font=label_font, fill='#333333')
    draw.text((left + 6, top + CELL + 22), 'U+%04X' % codepoint, font=label_font, fill='#999999')

out_path = os.path.join(tempfile.gettempdir(), 'iconfont-suspects.png')
preview.save(out_path)
print('\n预览图: %s' % out_path)