# 版式签名落地代码：三条最常漏的项

> **本文是 `xlsx/SKILL.md` 的附录，不是独立规则。**
> **权威取值一律以 `signatures/general-sheet.json` 为准**；本文的代码里硬编码的色值
> 是为了能直接抄，若 json 改了，这里的代码要跟着改（或用 json 回填）。
>
> **什么时候要读本文**：新建工作簿、且用户没有指定版式时。
> 改既有文件时**不适用**（既有文件的约定优先，见主文档「版式签名」节）。

---

## 为什么单列这三项

实测发现：模型读了主文档、没读 `general-sheet.json` 全文时，
**X3 关闭网格线 / X5 隔行底纹 / X6 冻结首行**这三项会全部缺失
（其余 X1 字体 / X2 字号 / X4 表头底 / X7 数字格式都过了）。

根因不是「不知道有签名」，而是「签名里这三项的具体取值没有出现在它读到的上下文里」。
所以把取值 + 可直接抄的代码写在这里。

## 三条的判据与取值

| 断言 | 判据（OOXML） | 签名取值 | openpyxl | xlsxwriter |
|---|---|---|---|---|
| **X3 关闭网格线** | `sheetN.xml` 的 `sheetView/@showGridLines == "0"` | `table.showGridLines: false` | `ws.sheet_view.showGridLines = False` | `ws.hide_gridlines(2)` |
| **X5 隔行底纹** | 存在 `fgColor rgb` 含 `F7F9FC` 的 fill，且被偶数数据行引用 | `table.zebraFill: "F7F9FC"` | `PatternFill("solid", fgColor="F7F9FC")` 逐行交替 | `fmt_zebra = wb.add_format({"bg_color": "#F7F9FC"})` 逐行交替 |
| **X6 冻结首行** | `<pane ySplit="1" topLeftCell="A2" state="frozen"/>` | `table.freezeHeaderRow: true` | `ws.freeze_panes = "A2"` | `ws.freeze_panes(1, 0)` |

**多级表头**冻结到表头最后一行之下（两行表头 → `freeze_panes = "A3"`），不是一律 `A2`。

## 落地模板（openpyxl）

逐行交替底纹 + 关网格 + 冻结，一次写完：

```python
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment

wb = Workbook()
ws = wb.active

HEADER_FILL = PatternFill("solid", fgColor="F2F2F2")   # X4 表头底
ZEBRA_FILL  = PatternFill("solid", fgColor="F7F9FC")   # X5 隔行底纹
HEADER_FONT = Font(name="微软雅黑", size=11, bold=True) # X1/X2/X4
BODY_FONT   = Font(name="微软雅黑", size=11)            # X1/X2

ws.sheet_view.showGridLines = False                    # X3 关网格线（漏了 Excel 里全是灰格）
ws.freeze_panes = "A2"                                 # X6 冻结首行（漏了往下一滚就丢列名）

for c, title in enumerate(headers, start=1):           # 表头行
    cell = ws.cell(row=1, column=c, value=title)
    cell.font, cell.fill = HEADER_FONT, HEADER_FILL
    cell.alignment = Alignment(horizontal="center", vertical="center")

for r, row in enumerate(rows, start=2):                # 数据行
    zebra = (r % 2 == 0)                               # 偶数数据行 → 底纹
    for c, v in enumerate(row, start=1):
        cell = ws.cell(row=r, column=c, value=v)
        cell.font = BODY_FONT
        if zebra:
            cell.fill = ZEBRA_FILL
```

**判定顺序很重要**：`zebra` 用 `r % 2 == 0`（`r` 从 2 起，即第 1 条数据行不打底纹）。
若从第 1 条数据行就开始打底纹，X5 的「被**偶数**数据行引用」判据会对不上——
判据看的是**工作表行号**（表头是第 1 行，第一条数据是第 2 行）。

## 落地模板（xlsxwriter）

同样是三行：

```python
ws.hide_gridlines(2)                                   # X3
ws.freeze_panes(1, 0)                                  # X6
fmt_zebra = wb.add_format({"bg_color": "#F7F9FC",
                           "font_name": "微软雅黑", "font_size": 11})
# 数据行逐行：if r % 2 == 0: ws.write_row(r - 1, 0, row, fmt_zebra)
```

## 边界：什么时候不按签名来

- **用户明确指定版式时按用户**（`override.userSpecWins`）。
  用户说「要显示网格线」「不要冻结」「不要隔行色」→ 照用户做。
  用户**没说**就必须落地——「没说」不等于「不要」，签名默认值生效。
- **改既有文件时不适用**（`override.existingFileConventionsWin`）。
  既有工作簿沿用其原有约定，不要因为签名要求关网格线就去关用户原文件的网格线。
  判据看 `sheet_view.showGridLines` 原值——它是什么就保持什么。

## 相关

- 断言执行：见主文档「交付前跑版式门禁（X1–X7）」
- 签名全量取值：`signatures/general-sheet.json`