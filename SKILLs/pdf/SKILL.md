---
name: pdf
description: Use this skill whenever the user wants to do anything with PDF files. This includes reading or extracting text/tables from PDFs, combining or merging multiple PDFs into one, splitting PDFs apart, rotating pages, adding watermarks, creating new PDFs, filling PDF forms, encrypting/decrypting PDFs, extracting images, and OCR on scanned PDFs to make them searchable. If the user mentions a .pdf file or asks to produce one, use this skill.
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# PDF Processing Guide

> **任务分类第一步（先于一切操作）**：用户要「提取要求 / 逐条核对规范 / 做响应矩阵 / 合规审查」
> （招标、合同、投稿规范等）——这是**要求提取任务**，必须读 `$SKILLS_ROOT/office-routing/SKILL.md`
> 的「要求提取任务」节与领域包（招标 → `$SKILLS_ROOT/office-routing/domain/bid/workflow.md`），
> 用 `requirements_*` 工具建结构化台账（有 taskId 与 report 才算完成）。
> **禁止直接抽文本作答，禁止 exec/脚本手工解析替代台账。**
> 只有纯内容阅读/转换（「总结这份 PDF」「合并页面」）才走常规流程。

> **先定格式与文件诉求（强制任务闸之后、常规任务路线之前）**：确认用户要的是**对话答复**还是 **PDF 文件**，再选任务路线；格式只决定交付载体，不决定是否必须产出文件。只要文字回复且没有文件诉求（如「总结这份 PDF」）就直接回答，不创建占位 `.pdf`，不因内容体裁推定要文件。确实需要文件时按用户指定格式交付：指定 PDF 就用 PDF；未指定格式按跨格式规则默认 DOCX，见 `$SKILLS_ROOT/office-routing/SKILL.md` 的「先定格式与文件诉求」与 `office-base`。阅读/提取既有 PDF 也不等于必须产出 PDF。

## 交付底线（任何通道、任何生成方式都不得跌破）

<!-- nextclaw-mod: 2026-12-04 补齐底线节。此前 docx / xlsx / pptx 各有交付底线，
     唯独 pdf 没有 —— 但 PDF 同样是「发出去的正式文件」，一样会有 8pt 正文、
     0 边距、印不出来的问题。口径与 office-routing §3.1b 同源，本节自包含。 -->

**本节自包含，不依赖先读 office-routing。** 生成或编辑 PDF 产出时一律适用：

- **正文字号 ≥ 9pt**（低于即不可读，屏幕与打印都看不清）；
- **页边距四边 ≥ 5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
- **文件可打开**（PDF 头尾完整、页数非 0）。

**用户显式要求跌破底线时（如「8pt」「0 边距」）：不得静默照做。**
必须①告知风险 ②给替代方案（9pt / 5mm 最小可用值）③可询问确认；
用户坚持时在交付说明写明风险，不得照做后只说「已按要求」。
**「用户要求优先」只适用于风格维度，不适用于底线维度。**

> **pdf-lib 绘图时的具体落点**：字号在 `drawText({ size })`，边距由
> `x` / `y` 与页面尺寸算（A4 = 595×842 pt，5mm ≈ 14.2pt）。见下文「pdf-lib 排版纪律」。

### PDF 的交付前门禁（唯一可用的一条）

<!-- nextclaw-mod: 2026-12-04 补。此前 pdf 是唯一没有任何门禁调用的格式技能 —— docx/xlsx/pptx
     都有机器断言，pdf 全靠人工目检。但「文件可打开」这条底线本身是可机器判的，
     office-base 的 validate.py 已有 .pdf 分支（%PDF- 头 + %%EOF 尾 + 版本号），无需新脚本。 -->

**PDF 不走 OOXML，XSD 校验不适用；能做且必须做的是「包结构健全性」检查**：

```bash
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.pdf
```

**通过标志**：末行 `All validations PASSED!`，且中间打印
`PDF header/trailer OK (version …, N bytes)`；退出码 0。
**失败标志**：`missing %%EOF trailer in last 2KB (file may be truncated)` → 说明写出过程被截断
（常见于生成脚本没 flush / 没 close，或磁盘写失败），必须重出，不得交付。

**这条门禁只覆盖「文件可打开」**。字号与边距仍是**人工/脚本自查**（见上），
`content_assert.py` **不支持 `.pdf`**（只收 OOXML 扩展名），不要拿它验 PDF。

## Overview

This guide covers essential PDF processing operations using Python libraries and command-line tools. For advanced features, JavaScript libraries, and detailed examples, see REFERENCE.md. If you need to fill out a PDF form, read FORMS.md and follow its instructions.

## 要求提取类任务（招标/合同/投稿规范 PDF）

「提取这份招标文件的要求」「逐条核对规范」「做响应矩阵」——先读
`$SKILLS_ROOT/office-routing/SKILL.md` 的「要求提取任务」节与领域包
（招标 → `$SKILLS_ROOT/office-routing/domain/bid/workflow.md`），用 `requirements_start_task` /
`requirements_submit_requirements` 工具建带原文证据（页码锚点）的结构化台账。
**必须走工具（有 taskId 与 report 才算完成），禁止 exec/脚本手工解析替代，不要只输出散文总结。**
扫描件无 OCR 时如实标注待复核；截断/缺页缺口必须展示。单次任务数据存任务工作区，禁止写回共享基线。

## Quick Start

```python
from pypdf import PdfReader, PdfWriter

# Read a PDF
reader = PdfReader("document.pdf")
print(f"Pages: {len(reader.pages)}")

# Extract text
text = ""
for page in reader.pages:
    text += page.extract_text()
```

## Python Libraries

### pypdf - Basic Operations

#### Merge PDFs
```python
from pypdf import PdfWriter, PdfReader

writer = PdfWriter()
for pdf_file in ["doc1.pdf", "doc2.pdf", "doc3.pdf"]:
    reader = PdfReader(pdf_file)
    for page in reader.pages:
        writer.add_page(page)

with open("merged.pdf", "wb") as output:
    writer.write(output)
```

#### Split PDF
```python
reader = PdfReader("input.pdf")
for i, page in enumerate(reader.pages):
    writer = PdfWriter()
    writer.add_page(page)
    with open(f"page_{i+1}.pdf", "wb") as output:
        writer.write(output)
```

#### Extract Metadata
```python
reader = PdfReader("document.pdf")
meta = reader.metadata
print(f"Title: {meta.title}")
print(f"Author: {meta.author}")
print(f"Subject: {meta.subject}")
print(f"Creator: {meta.creator}")
```

#### Rotate Pages
```python
reader = PdfReader("input.pdf")
writer = PdfWriter()

page = reader.pages[0]
page.rotate(90)  # Rotate 90 degrees clockwise
writer.add_page(page)

with open("rotated.pdf", "wb") as output:
    writer.write(output)
```

### pdfplumber - Text and Table Extraction

#### Extract Text with Layout
```python
import pdfplumber

with pdfplumber.open("document.pdf") as pdf:
    for page in pdf.pages:
        text = page.extract_text()
        print(text)
```

#### Extract Tables
```python
with pdfplumber.open("document.pdf") as pdf:
    for i, page in enumerate(pdf.pages):
        tables = page.extract_tables()
        for j, table in enumerate(tables):
            print(f"Table {j+1} on page {i+1}:")
            for row in table:
                print(row)
```

#### Advanced Table Extraction
```python
import pandas as pd

with pdfplumber.open("document.pdf") as pdf:
    all_tables = []
    for page in pdf.pages:
        tables = page.extract_tables()
        for table in tables:
            if table:  # Check if table is not empty
                df = pd.DataFrame(table[1:], columns=table[0])
                all_tables.append(df)

# Combine all tables
if all_tables:
    combined_df = pd.concat(all_tables, ignore_index=True)
    combined_df.to_excel("extracted_tables.xlsx", index=False)
```

### reportlab - Create PDFs

#### Basic PDF Creation
```python
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

c = canvas.Canvas("hello.pdf", pagesize=letter)
width, height = letter

# Add text
c.drawString(100, height - 100, "Hello World!")
c.drawString(100, height - 120, "This is a PDF created with reportlab")

# Add a line
c.line(100, height - 140, 400, height - 140)

# Save
c.save()
```

#### Create PDF with Multiple Pages
```python
from reportlab.lib.pagesizes import letter
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.lib.styles import getSampleStyleSheet

doc = SimpleDocTemplate("report.pdf", pagesize=letter)
styles = getSampleStyleSheet()
story = []

# Add content
title = Paragraph("Report Title", styles['Title'])
story.append(title)
story.append(Spacer(1, 12))

body = Paragraph("This is the body of the report. " * 20, styles['Normal'])
story.append(body)
story.append(PageBreak())

# Page 2
story.append(Paragraph("Page 2", styles['Heading1']))
story.append(Paragraph("Content for page 2", styles['Normal']))

# Build PDF
doc.build(story)
```

#### Subscripts and Superscripts

**IMPORTANT**: Never use Unicode subscript/superscript characters (₀₁₂₃₄₅₆₇₈₉, ⁰¹²³⁴⁵⁶⁷⁸⁹) in ReportLab PDFs. The built-in fonts do not include these glyphs, causing them to render as solid black boxes.

Instead, use ReportLab's XML markup tags in Paragraph objects:
```python
from reportlab.platypus import Paragraph
from reportlab.lib.styles import getSampleStyleSheet

styles = getSampleStyleSheet()

# Subscripts: use <sub> tag
chemical = Paragraph("H<sub>2</sub>O", styles['Normal'])

# Superscripts: use <super> tag
squared = Paragraph("x<super>2</super> + y<super>2</super>", styles['Normal'])
```

For canvas-drawn text (not Paragraph objects), manually adjust font the size and position rather than using Unicode subscripts/superscripts.

## Command-Line Tools

### pdftotext (poppler-utils)
```bash
# Extract text
pdftotext input.pdf output.txt

# Extract text preserving layout
pdftotext -layout input.pdf output.txt

# Extract specific pages
pdftotext -f 1 -l 5 input.pdf output.txt  # Pages 1-5
```

### qpdf
```bash
# Merge PDFs
qpdf --empty --pages file1.pdf file2.pdf -- merged.pdf

# Split pages
qpdf input.pdf --pages . 1-5 -- pages1-5.pdf
qpdf input.pdf --pages . 6-10 -- pages6-10.pdf

# Rotate pages
qpdf input.pdf output.pdf --rotate=+90:1  # Rotate page 1 by 90 degrees

# Remove password
qpdf --password=mypassword --decrypt encrypted.pdf decrypted.pdf
```

### pdftk (if available)
```bash
# Merge
pdftk file1.pdf file2.pdf cat output merged.pdf

# Split
pdftk input.pdf burst

# Rotate
pdftk input.pdf rotate 1east output rotated.pdf
```

## Common Tasks

### Extract Text from Scanned PDFs
```python
# Requires: pip install pytesseract pdf2image
import pytesseract
from pdf2image import convert_from_path

# Convert PDF to images
images = convert_from_path('scanned.pdf')

# OCR each page
text = ""
for i, image in enumerate(images):
    text += f"Page {i+1}:\n"
    text += pytesseract.image_to_string(image)
    text += "\n\n"

print(text)
```

### Add Watermark
```python
from pypdf import PdfReader, PdfWriter

# Create watermark (or load existing)
watermark = PdfReader("watermark.pdf").pages[0]

# Apply to all pages
reader = PdfReader("document.pdf")
writer = PdfWriter()

for page in reader.pages:
    page.merge_page(watermark)
    writer.add_page(page)

with open("watermarked.pdf", "wb") as output:
    writer.write(output)
```

### Extract Images
```bash
# Using pdfimages (poppler-utils)
pdfimages -j input.pdf output_prefix

# This extracts all images as output_prefix-000.jpg, output_prefix-001.jpg, etc.
```

### Password Protection
```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
writer = PdfWriter()

for page in reader.pages:
    writer.add_page(page)

# Add password
writer.encrypt("userpassword", "ownerpassword")

with open("encrypted.pdf", "wb") as output:
    writer.write(output)
```

## Quick Reference

| Task | Best Tool | Command/Code |
|------|-----------|--------------|
| Merge PDFs | pypdf | `writer.add_page(page)` |
| Split PDFs | pypdf | One page per file |
| Extract text | pdfplumber | `page.extract_text()` |
| Extract tables | pdfplumber | `page.extract_tables()` |
| Create PDFs | reportlab | Canvas or Platypus |
| Command line merge | qpdf | `qpdf --empty --pages ...` |
| OCR scanned PDFs | pytesseract | Convert to image first |
| Fill PDF forms | pdf-lib or pypdf (see FORMS.md) | See FORMS.md |

## Next Steps

- For advanced pypdfium2 usage, see REFERENCE.md
- For JavaScript libraries (pdf-lib), see REFERENCE.md
- If you need to fill out a PDF form, follow the instructions in FORMS.md
- For troubleshooting guides, see REFERENCE.md

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。**
>
> 上游正文假定 `pypdf` / `pdfplumber` / `reportlab` / `pdftotext` / `qpdf` 都可用。
> **本客户端的实际情况与那个假设有出入，但并不是「一个都没有」** ——
> 具体哪个可用**不要看本文，跑预检**：
>
> ```bash
> "$PY" "$SKILLS_ROOT/office-base/scripts/preflight.py" --json
> ```
>
> 读 `python_modules[<解释器>][<模块>].available` 与 `recommended_python_for`。
> **任一解释器带该模块即可用**，用 `recommended_python_for` 给的路径调用。
>
> <!-- nextclaw-mod: 2026-12-04 修正本节的重大错误。原文写「上游正文假定 pypdf/pdfplumber/
>      reportlab/pdftotext/qpdf 都可用；本客户端**一个都没有**」——这与实测直接矛盾：
>      2026-12-04 实测 pypdf 6.21.4/7.0.1 两份运行时都有、pdfplumber 0.11.x 两份都有、
>      reportlab 5.1.0 随包有。更糟的是同一节下方「不可用的路径」里自己写着「pypdf 可用，
>      实测读取中文合同 PDF 成功」——**同一节内自相矛盾**，读者会按开头那句放弃全部 PDF 能力。
>      这是本次通读发现的最严重一处。 -->
>
> **已知的固有限制**（不随环境变）：`pdftotext` / `qpdf` / `pdftk` / `pdfimages` 等 CLI 全缺；
> `soffice` / `pdftoppm` 全缺；`pdf-lib` 未装且装不上。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Word.Application` / `Excel.Application` / `PowerPoint.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Office 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文档和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

对 PDF 任务而言这条尤其相关：`soffice` 不可用时，很容易想到「让 Word/Excel 导出 PDF」。可以做，但**只能对你自己新开的文档操作，只调 `Document.Close()`，绝不 `Application.Quit()`**；先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')` 探测，已存在实例时只操作自己的文档。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 可用与不可用：以预检为准

<!-- nextclaw-mod: 2026-12-04 删除原「本机实测可用/不可用（2026-11-26）」表。
     该表把 pypdf / pdfplumber / reportlab 全列为「全部 Python 三方库缺席」，
     与实测直接矛盾（pypdf 两份都有、pdfplumber 两份都有、reportlab 随包有）。
     改为只写「不随环境变的固有限制」，其余交给 preflight。 -->

**固有限制（不随环境变，可以写死）**：

| 项 | 状态 | 影响 |
|---|---|---|
| `pdf-lib` / `@pdf-lib/fontkit` | 未装，装不上 | 下文 pdf-lib 写法本机执行不了，仅作换环境参考 |
| `pytesseract` / `pdf2image` | 未装 | OCR、PDF→图片不可用 |
| `pdftotext` / `qpdf` / `pdftk` / `pdfimages` | CLI 全缺 | 合并拆分走 `pypdf` |
| `LibreOffice` / `pdftoppm` | 全缺 | 无 PDF→图片渲染自检能力 |

**Python 侧（pypdf / pdfplumber / reportlab）哪个能用，跑预检看 `available`，本文不列。**
按 2026-12-04 实测，`pypdf` 与 `pdfplumber` 在默认运行时可读可用；
但**这是快照，不是承诺** —— 环境变了就看预检。

**需要产出 PDF、而 Python 侧都不合适时**，可绕开：由 `docx` / `xlsx` / `pptx` 技能产出源文件，
用 Edge headless 打印成 PDF —— `msedge` 不在 PATH 里，必须用绝对路径：

```bash
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --print-to-pdf="out.pdf" "file:///C:/abs/page.html"
```

若必须用 pdf-lib 精细绘图，先向用户说明依赖缺失、需要联网安装，不要假装能跑。

### 生成 PDF 用 pdf-lib（本机不可用，仅供参考）

```js
const fs = require('fs');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

(async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  // 中文/日文/韩文必须嵌入 Unicode 字体，且必须是单文件 .ttf/.otf：
  // .ttc 字体集合（msyh.ttc、simsun.ttc、PingFang.ttc …）无法嵌入，
  // 会报 "this.font.layout is not a function"。
  const fontPath = [
    'C:/Windows/Fonts/simhei.ttf',            // Windows
    '/Library/Fonts/Arial Unicode.ttf',       // macOS
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
  ].find((f) => fs.existsSync(f));
  if (!fontPath) throw new Error('No single-file CJK font on this machine');

  // subset: true 必须显式给 —— pdf-lib 默认 false，会把整个字体嵌进去，
  // 每份报告变成 ~5 MB；子集化后只有几 KB。
  // 所有绘制必须在 save() 之前完成：子集在 save() 时生成。
  const font = await pdf.embedFont(fs.readFileSync(fontPath), { subset: true });

  const page = pdf.addPage([595, 842]); // A4
  page.drawText('2026年十一出行数据盘点', { x: 50, y: 780, size: 20, font, color: rgb(0, 0, 0) });

  fs.writeFileSync('report.pdf', await pdf.save());
})();
```

### pdf-lib 排版纪律

PDF「能生成」不等于「能看」。超出单行文本时必须遵守：

1. **`drawCircle` 取 `size`（= 半径），没有 `radius` 选项。** 传 `radius:` 会被静默忽略；没有合法 `size` 时 pdf-lib 画一个约 200 pt 的圆，吞掉半页。一律写 `page.drawCircle({ x, y, size: r, ... })`。
2. **先量后排。** 每个盒子按内容算：`lines = wrap(text)` → `boxH = lines.length * lineHeight + padding`。绝不硬编码盒高或表格行高 —— 固定高度的盒子在内容超预期时会溢出并压住相邻行。pdf-lib 的方法是 `font.heightAtSize(size)`（没有 `heightOfTextAtSize`）。
3. **先画背景，最后画文字。** 后画的覆盖先画的；矩形画在文字之后会把文字盖住。
4. **圆内居中用度量算，不靠猜偏移：** `x = cx - font.widthOfTextAtSize(t, size) / 2`，基线 `y ≈ cy - size * 0.36`。
5. **CJK 逐字符换行**（没有空格可断），页底不要静默丢行 —— 另起一页。
6. **目录必须带页码。** 加页时记录页码，每行目录写点线引导 + 页码。隔行底色按行号取模（`i % 2`），不要按 y 坐标取模。

存成 `.js` 用 `node your-script.js` 跑。更完整的字体扫描、文本换行、表格与绘制 API 见 `REFERENCE.md`。

### 不可用的路径（不要尝试）

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「pypdf/pdfplumber 全不可用」不成立。两份客户端 embeddable Python 均有 pypdf（随包 6.21.4 / 用户级 7.0.1），已实测真实读取中文 PDF 成功。pdfplumber 仅随包运行时有。 -->
- **读 PDF 文本 / 合并 / 拆分 / 旋转 / 加密** —— **`pypdf` 可用**（两份运行时都有，实测读取中文合同 PDF 成功）。调用注意：本机 Python 是 Windows embeddable（`_pth`），`pypdf` 是 site-packages 包可直接 import，无需引导；但上游示例若 import 脚本同目录模块则需 runpy 引导（见 docx 技能同款写法）。
- **抽取表格** —— `pdfplumber` **两份运行时都有**（2026-12-04 实测 0.11.10 / 0.11.11）。
  用 `recommended_python_for.pdfplumber` 给的路径调用。缺时退回用 `pypdf` 抽文本，
  表格结构化受限时向用户说明。<!-- nextclaw-mod: 2026-12-04 原句写「仅随包可用、
  用户级没有」，实测用户级也有。这类结论必须实测，不能沿用。 -->
- **`qpdf` / `pdftk` 命令行** —— 不存在，合并拆分一律走 `pypdf`。
- **OCR 扫描件** —— `pytesseract` + `pdf2image` 都缺。
- **PDF 转图片** —— `pdftoppm` / `pdf2image` 都缺，无法做渲染自检。
- **PDF 表单填写** —— `pypdf` 的表单读写 API 可用（两份运行时）；上游 `FORMS.md` 里依赖额外分析脚本的部分需逐个验证，不要整段照抄。

### CJK 文本渲染注意（上游无此内容，中文必需）

上游在「reportlab - Create PDFs」一节教的是 ReportLab 默认 Helvetica，**它对中日韩文字不含字形，会渲染成方框**。本机虽没有 ReportLab，但同样的陷阱平移到了 pdf-lib：**必须嵌入含 CJK 字形的单文件 `.ttf`**（如 `C:/Windows/Fonts/simhei.ttf`），不能用 `.ttc` 集合，也不能依赖默认字体。

在仍装有 ReportLab 的环境里，正确做法是先注册 Unicode 字体：

```python
from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont

def register_cjk_font():
    candidates = [
        # Windows
        ("CJK", "C:/Windows/Fonts/msyh.ttc"),
        ("CJK", "C:/Windows/Fonts/simsun.ttc"),
        ("CJK", "C:/Windows/Fonts/simhei.ttf"),
        # macOS
        ("CJK", "/System/Library/Fonts/PingFang.ttc"),
        ("CJK", "/System/Library/Fonts/STHeiti Light.ttc"),
        # Linux / common OSS fonts
        ("CJK", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
        ("CJK", "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"),
        ("CJK", "/usr/share/fonts/truetype/arphic/uming.ttc"),
    ]
    for font_name, font_path in candidates:
        if Path(font_path).exists():
            try:
                pdfmetrics.registerFont(TTFont(font_name, font_path))
                return font_name
            except Exception:
                continue

    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    return "STSong-Light"
```

另注：ReportLab 里**不要用 Unicode 下标/上标字符**（₀₁₂₃₄₅₆₇₈₉、⁰¹²³⁴⁵⁶⁷⁸⁹），内置字体没有这些字形，会渲染成实心黑块；用 `<sub>` / `<super>` 标签代替。
