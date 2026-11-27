---
name: office-base
description: OOXML 共享底座（校验/归一化/内容断言/几何）。供 docx、pptx、xlsx、pdf 技能内部调用，不直接面向用户，用户不应单独触发。
---

# office-base

OOXML 文档四类确定性工具的共享底座。**这不是用户技能**，docx / pptx / xlsx / pdf
技能通过相对路径调用本目录脚本，避免各技能重复携带同一份 XSD 与校验器。

## 何时使用

只有当某个上层技能需要以下能力时才调用：

| 需求 | 入口 |
|---|---|
| 交付前校验 XML 是否合规 | `validate.py` |
| 修 XSD sequence 顺序错误 | `normalize_ooxml.py` |
| 防止「空包假通过」 | `content_assert.py` |
| 存盘前查 WPS 单元格图片会不会丢 | `xlsx_probe.py` |
| 算版心尺寸、查 rels 指向 | `geometry.py`（import） |

## 脚本清单

### validate.py — 统一校验入口

```bash
python validate.py <file>                 # 按扩展名自动分发
python validate.py <file> -v              # 附带逐文件统计
python validate.py <file> --auto-repair   # 自动修 xml:space / 非法 ID（原地写回）
python validate.py <docx> --original <orig> --author "名字"   # 修订痕迹校验
```

按扩展名的能力边界（**不要误以为全都做了 XSD 校验**）：

| 家族 | 实际检查 |
|---|---|
| `.docx` / `.dotx` | 13 项：XML 良构、命名空间、唯一 ID、文件引用、内容类型、XSD、空白保留、增删痕迹、关系 ID 完整性、ID 约束、批注标记、样式 ID；加 `--author` 再做修订比对 |
| `.pptx` / `.potx` | 15 项：XML 良构、命名空间、唯一 ID、UUID、文件引用、slide 布局 ID、内容类型、XSD、备注页引用、关系 ID、布局重复、母版主题唯一性、tags、chart、slide |
| `.xlsx` / `.xltx` | **仅 XML 良构检查**，会明确打印 NOTE |
| `.pdf` | **仅 %PDF- 头 + %%EOF 尾**，会明确打印 NOTE |

退出码：0 通过 / 1 校验失败 / 2 用法或文件错误。

### normalize_ooxml.py — 子元素顺序归一化

```bash
python normalize_ooxml.py <in.docx> <out.docx>
```

针对 html-to-docx 一类生成器的通病：XSD `sequence` 子元素顺序错乱。
用 lxml 做真实树操作（正则会被嵌套同名块截断）。同时丢弃 zip 目录条目，
并把 body 下的 `sectPr` 归位到末尾。输出一行 JSON 统计。

**它不修任何非顺序问题**，schema 类型错误、非法属性值仍需自行修。

### content_assert.py — 内容量断言

```bash
python content_assert.py <file> [--min-parts N] [--min-paragraphs N] [--min-text-chars N]
python content_assert.py <out.xlsx> --baseline <orig.xlsx>   # 包完整性（仅 xlsx 族）
```

**必须与 validate.py 配套使用。** 上游校验器对骨架完整的空包仍输出
`All validations PASSED!`（Paragraphs: 0），只有这一道能拦住。

默认阈值：docx/pptx `parts≥8, paragraphs≥1, text_chars≥1`；xlsx `parts≥5, text_chars≥1`。

输出单行 JSON，退出码 0/1（不达标）/2（用法错误）：

```json
{"passed": true,  "actual": {"parts": 11, "paragraphs": 42, "text_chars": 1830}}
{"passed": false, "reason": "paragraphs 0 < min_paragraphs 1", "actual": {...}}
```

### xlsx_probe.py — 存盘前探查（WPS 单元格图片）

```bash
python xlsx_probe.py <file.xlsx>
```

WPS 把单元格图片存成 `DISPIMG` 公式 + 全局 `xl/cellimages.xml` + `xl/media/*`。
openpyxl / SheetJS **全量重写保存会把这些 part 全部丢掉**（实测 738 张图归零，
文件仍能正常打开 → 无声失效）。动任何保存之前先探查。

输出单行 JSON，退出码 0（有风险也在 `warnings` 里）/ 1（打不开）：

```json
{"file": "a.xlsx", "parts": 13, "sheets": [{"name": "商品图册", "part": "xl/worksheets/sheet1.xml"}],
 "cellimages_part": true, "dispimg_cells": 738, "media_count": 738,
 "drawings_count": 0, "charts_count": 1, "warnings": ["检测到 WPS 私有单元格图片……"]}
```

`warnings` 非空 → 只能走保 part 路径（应用内编辑器 / zip 级只增不改），
且保存后必须跑 `content_assert.py --baseline <原文件>`。

### content_assert.py --baseline — 保存后包完整性

```bash
python content_assert.py <产物.xlsx> --baseline <原文件.xlsx>
```

断言 `media` 文件数、`xl/drawings/drawing*.xml` 数、`xl/charts/chart*.xml` 数
相对原文件**只增不减**，且原文件有 `cellimages.xml` 时产物也必须仍有。任一减少 →
`passed:false`，`actual.baseline_diff` 给出 baseline/actual 明细，退出码 1。
计数口径与 `xlsx_probe.py` 共用 `xlsx_facts.py`（同一份实现，不会漂移）。
**仅 xlsx 族有效**，docx/pptx 传了直接报错退出 2。可与 `--min-parts` /
`--expect-title` 叠加，全部通过才算 PASS。

### geometry.py — 几何与只读访问

```python
import sys; sys.path.insert(0, "<此目录>")
from geometry import Docx, read_page_box, EMU_PER_CM, q, para_text, cells_text

with Docx("a.docx") as d:
    print(d.page.as_dict())        # 版心尺寸，全部从 sectPr 实算
    print(d.rels("document"))      # {rId: (类型, 包内绝对路径)}
```

不硬编码 14.65cm 一类魔法数字。缺 sectPr 时 `d.page` 为 `None` 而非抛错。

## 依赖

- Python 3.12
- `lxml`（必需，XSD 与树操作都靠它）
- defusedxml —— **已随包 vendored 在 `vendor/`**，无需 pip 安装。
  `validate.py` 会在 import 前把 `vendor/` 插入 `sys.path`。

若自行调用 `validators/` 或 `helpers/` 子模块，需同样确保 `vendor/` 在
`sys.path` 中，否则 import defusedxml 会去找系统包。

## 推荐调用顺序

```
生成 → normalize_ooxml.py → validate.py → content_assert.py → 交付
```

顺序不可颠倒：归一化可能改变结构，断言必须在最后一次写盘之后。

## 目录

```
office-base/
├── validate.py            统一入口
├── normalize_ooxml.py     顺序归一化
├── content_assert.py      内容量断言（--baseline 包完整性）
├── xlsx_probe.py          xlsx 存盘前探查（WPS 单元格图片风险）
├── xlsx_facts.py          xlsx 包结构计数（上面两个脚本共用口径）
├── geometry.py            几何与只读访问
├── validators/            上游 XSD 校验器（base/docx/pptx/redlining）
├── helpers/               上游辅助（安全解包、pptx chart/slide/theme）
├── schemas/               全套 OOXML XSD（39 文件，1.1 MB）
├── vendor/defusedxml/     随包 defusedxml 0.7.1
├── LICENSE.txt            Apache-2.0
└── NOTICE                 来源与本地修改声明
```

## 注意

- 上游校验器对**空包假通过**，永远不要只跑 validate.py 就交付。
- `--auto-repair` 会**原地修改**输入文件（打包文件直接写回）。批量处理前先备份。
- xlsx 与 pdf 分支的能力远弱于 docx/pptx，报告里不要声称「已 XSD 校验」。
- 本目录所有 schema 与校验器来自 anthropics/skills（Apache-2.0），修改处见 NOTICE。