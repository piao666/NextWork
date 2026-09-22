# -*- coding: utf-8 -*-
"""iconfont 字形预览：把 css 里声明的图标码点用字体渲染成 PNG，一眼看清画的是什么。

用途：UI 里挂了 `icon-xxx` 类、字形也确实在字体里，但不确定「这个图形是不是我要的那个」——
此时靠类名猜没用，直接把码点画出来看。

用法：
  python scripts/perf/iconfont-glyph-preview.py duihua        # 只列名字含 duihua 的
  python scripts/perf/iconfont-glyph-preview.py              # 全部 174 个
输出：PNG 路径打印在最后一行（默认落在系统临时目录）。
"""
import os
import re
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
TTF = os.path.join(ROOT, 'public', 'iconfont', 'iconfont.ttf')
CSS = os.path.join(ROOT, 'public', 'iconfont', 'iconfont.css')
LABEL_FONT_PATH = 'C:/Windows/Fonts/arial.ttf'

keyword = sys.argv[1] if len(sys.argv) > 1 else ''

with open(CSS, encoding='utf-8') as handle:
    css = handle.read()
pairs = re.findall(r'\.icon-([\w-]+):before\s*\{\s*content:\s*"\\([0-9a-fA-F]+)"', css)
items = [(name, int(code, 16)) for name, code in pairs if keyword in name]

if not items:
    print('没有匹配的图标')
    sys.exit(1)

CELL = 150
LABEL_H = 38
COLS = 5
ROWS = (len(items) + COLS - 1) // COLS

glyph_font = ImageFont.truetype(TTF, 104)
name_font = ImageFont.truetype(LABEL_FONT_PATH, 15)
code_font = ImageFont.truetype(LABEL_FONT_PATH, 13)

image = Image.new('RGB', (CELL * COLS, (CELL + LABEL_H) * ROWS), 'white')
draw = ImageDraw.Draw(image)

for index, (name, codepoint) in enumerate(items):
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
    draw.text((left + 6, top + CELL + 4), name.replace('NW_icon_', '').replace('NC_icon_', ''), font=name_font, fill='#333333')
    draw.text((left + 6, top + CELL + 21), 'U+%04X' % codepoint, font=code_font, fill='#999999')

out_path = os.path.join(tempfile.gettempdir(), 'iconfont-preview%s.png' % ('-' + keyword if keyword else ''))
image.save(out_path)
print(out_path)
print('共 %d 个：%s' % (len(items), ', '.join('%s=U+%04X' % (n, c) for n, c in items)))