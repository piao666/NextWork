---
name: pdf
description: 'PDF files: extract text and tables, create, merge, split, fill forms. Do not use for Word, spreadsheet, or presentation files.'
license: Proprietary. LICENSE.txt has complete terms
official: true
---

# PDF Processing Guide

## Overview

This guide covers essential PDF processing operations using Python libraries and command-line tools. For advanced features, JavaScript libraries, and detailed examples, see reference.md. If you need to fill out a PDF form, read forms.md and follow its instructions.

## Generating a PDF in this environment

**Use `pdf-lib` from a Node script.** The Python libraries and command-line tools this
guide describes are not installed here, and nothing can be installed — customer machines
are often offline, and `pip install`, `apt-get` and `npm install -g` are all unavailable.

`pdf-lib` and `@pdf-lib/fontkit` are bundled and resolve from any script run with `node`:

```js
const fs = require('fs');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');

(async () => {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  // Chinese/Japanese/Korean text needs an embedded Unicode font, and it MUST be a
  // single-file .ttf/.otf: .ttc collections (msyh.ttc, simsun.ttc, PingFang.ttc, …)
  // cannot be embedded and fail with "this.font.layout is not a function".
  const fontPath = [
    'C:/Windows/Fonts/simhei.ttf',            // Windows
    '/Library/Fonts/Arial Unicode.ttf',       // macOS
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttf',
  ].find((f) => fs.existsSync(f));
  if (!fontPath) throw new Error('No single-file CJK font on this machine');

  // subset: true is required — pdf-lib defaults to false, which embeds the entire
  // font and turns every report into a ~5 MB file (subsetting brings it to a few KB).
  // Draw everything before save(): the subset is generated on save().
  const font = await pdf.embedFont(fs.readFileSync(fontPath), { subset: true });

  const page = pdf.addPage([595, 842]); // A4
  page.drawText('2026年十一出行数据盘点', { x: 50, y: 780, size: 20, font, color: rgb(0, 0, 0) });

  fs.writeFileSync('report.pdf', await pdf.save());
})();
```

### Layout discipline for pdf-lib drawing

A PDF that "compiles" can still be unreadable. Follow these rules for anything
beyond a single line of text:

1. **`drawCircle` takes `size` (= the RADIUS). There is no `radius` option.**
   Passing `radius:` is silently ignored; with no valid `size` pdf-lib draws a
   ~200 pt circle that swallows half the page. Always write
   `page.drawCircle({ x, y, size: r, ... })`.
2. **Measure, then draw.** Size every box from the text it must hold:
   `lines = wrap(text)` → `boxH = lines.length * lineHeight + padding`. Never
   hard-code box heights or table row heights — a fixed-height box overflows
   and overlaps neighbouring rows as soon as the content is longer than you
   guessed. pdf-lib has `font.heightAtSize(size)` (no `heightOfTextAtSize`).
3. **Draw backgrounds first, text last.** Later draws paint over earlier
   ones; a rectangle drawn after its text covers the text.
4. **Center text inside a circle by metrics, not by guessed offsets:**
   `x = cx - font.widthOfTextAtSize(t, size) / 2`,
   baseline `y ≈ cy - size * 0.36`.
5. **Wrap CJK text character by character** (no spaces to break on), and
   never drop lines silently at the page bottom — start a new page instead.
6. **A table of contents needs page numbers.** Track the page number as you
   add pages, and put dotted leaders + the number on each TOC row. Stripe
   rows by row index (`i % 2`), never by y-coordinate modulo.

Save it as a `.js` file and run it with `node your-script.js`. For the full font-scan
helper, text wrapping, tables and more drawing APIs, read
[reference.md](reference.md) before building anything non-trivial.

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

#### Non-Latin and CJK Text Requirement

When creating PDFs that contain Chinese, Japanese, Korean, or other non-Latin
text, do not use ReportLab's default Helvetica fonts. They do not contain CJK
glyphs and will often render as square boxes in WPS, Preview, Acrobat, or
browser PDF viewers.

Always register a Unicode font before drawing text or building Platypus
stories. Prefer an installed TrueType/OpenType CJK font and fall back to
ReportLab's built-in `STSong-Light` CID font only when no local font file is
available.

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

#### Basic PDF Creation
```python
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas

font_name = register_cjk_font()
c = canvas.Canvas("hello.pdf", pagesize=letter)
width, height = letter

# Add text
c.setFont(font_name, 12)
c.drawString(100, height - 100, "Hello World!")
c.drawString(100, height - 120, "This PDF can render CJK text correctly.")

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

font_name = register_cjk_font()
doc = SimpleDocTemplate("report.pdf", pagesize=letter)
styles = getSampleStyleSheet()
for style in styles.byName.values():
    style.fontName = font_name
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
| Fill PDF forms | pdf-lib or pypdf (see forms.md) | See forms.md |

## Next Steps

- For advanced pypdfium2 usage, see reference.md
- For JavaScript libraries (pdf-lib), see reference.md
- If you need to fill out a PDF form, follow the instructions in forms.md
- For troubleshooting guides, see reference.md
