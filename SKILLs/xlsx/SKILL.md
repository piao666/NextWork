---
name: xlsx
description: "Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .xltx, .csv, or .tsv file (e.g., adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources; or convert between tabular file formats. Trigger especially when the user references a spreadsheet file by name or path — even casually (like \"the xlsx in my downloads\") — and wants something done to it or produced from it. Also trigger for cleaning or restructuring messy tabular data files (malformed rows, misplaced headers, junk data) into proper spreadsheets. The deliverable must be a spreadsheet file. Do NOT trigger when the primary deliverable is a Word document, HTML report, standalone Python script, database pipeline, or Google Sheets API integration, even if tabular data is involved."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# XLSX creation, editing, and analysis

| Task | Approach |
|---|---|
| **Create** or **edit** with formulas/formatting | `openpyxl` — see gotchas below |
| **Bulk data** in or out | `pandas` (`read_excel`, `to_excel`) |
| **Quick look** at a sheet | `markitdown file.xlsx` — `## SheetName` per sheet; reads `.xlsm` too. No cell coordinates, so don't plan edits from it |
| **Read** a model (formulas *and* values) | two `load_workbook` passes — see gotchas |

> `openpyxl`, `pandas`, and `markitdown` are preinstalled — do not run `pip install` first; write the script and import directly. Only if an import fails (or the `markitdown` command is missing): `pip install` the missing package.

> Script paths below are relative to this skill's directory.
>
> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端执行引擎的 cwd 是用户工作目录，不是仓库根。凡指向技能目录的路径都要写成 `$SKILLS_ROOT/xlsx/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` 展开）。裸 `scripts/...` / `SKILLs/...` 只有 cd 到技能目录或仓库根时才成立。 -->

## Requirements for every output

- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise.
- **Zero formula errors.** Never ship while `recalc.py` reports `errors_found`; the one exception is under `not_computed` below. If you think an error predates you, prove it: load the *original* with `data_only=True` and look at that cell. An error you introduced looks exactly like one you inherited.
- **Use formulas, never hardcoded results.** Write `sheet['B10'] = '=SUM(B2:B9)'`, not the Python-computed total. The sheet must recalculate when its inputs change.
- **Follow the user's spec literally.** Exact tab names, exact column headers, and the formula they spelled out. A redesign that computes something else fails, however elegant.
- **Document every assumption and hardcoded number** where the reader will see it — a cell comment, or an adjacent cell at a table's end. Cite a real source when one exists (`Source: Company 10-K, FY2024, Page 45, Revenue Note, [SEC EDGAR URL]`); when the number came from the user, say so plainly.
- **A workbook *you create* for someone to fill in** needs a short legend naming which cells to edit, and one example row of realistic values showing the expected format. Never add such a row to a file you were asked to edit.
- **不要原地覆盖用户源文件。** <!-- nextclaw-mod: 2026-11-27 实测：脚本 wb.save(PATH) 直接写回
  E:\N-log\out\Q3全渠道销售分析报表.xlsx（用户原始素材），无备份、无告知。openpyxl 保存是
  全量重写，会丢它不认识的部件（WPS 的 xl/cellimages.xml、DISPIMG、部分绘图锚点）。 -->
  默认另存到工作目录的**新文件**（`<原名>_<说明>.xlsx`）。用户明确要求改原文件时，
  先复制一份 `<原名>.备份-<日期>.xlsx` 再写，并在回复里告知备份路径。
- **Editing an existing file: match its conventions exactly.** They override every guideline here. Find its designated input cells first — a distinct font color, fill, or shading marks them — write only there, and leave every existing formula untouched.

## Recalculate (mandatory whenever the file contains formulas)

openpyxl writes formulas as strings with **no cached values**. Until you recalculate, every
formula cell reads back as `None` to anything reading cached values — `pandas`,
`load_workbook(data_only=True)`, and most previewers.

<!-- nextclaw-mod: 2026-11-26 本客户端此命令不可执行，先看这里再往下读。recalc.py 通过 soffice 驱动 LibreOffice，本机没有 LibreOffice，装不上 —— 执行必然失败。公式缓存值的实际方案见文末「公式重算：这条路是死的」。保留上游原文供换环境参考。 -->

```bash
# ⚠️ 本客户端不可执行（无 LibreOffice / soffice）：以下命令仅供有 LibreOffice 的环境参考
# python scripts/recalc.py output.xlsx [timeout_seconds]   # default 30
```

LibreOffice computes the formulas **on a copy**, only their values go into your file, and you get JSON:
`status` (`success` | `errors_found`), `total_formulas`, `total_errors`, and an
`error_summary` naming up to 100 cells per error type (`locations_truncated` says how many it
withheld — trust `total_errors`, not the length of the list). Fix what it names and run it
again. **JSON with an `error` key instead of a `status` means nothing was recalculated**, and
only that case exits non-zero — `errors_found` exits 0, so never treat a clean exit as a clean
workbook.

<!-- nextclaw-mod: 2026-11-26 下面两段都是在描述 recalc.py 的输出，本客户端跑不到这一步；公式校验改走文末「校验替代」的读回自检。 -->

**A green recalc proves your formulas *evaluate*, not that they are *right*.** An off-by-one
range or a reference to the wrong row yields a clean, error-free file with wrong numbers.
Write 2–3 formulas first and check they pull the values you expect, before building out a grid.

**`not_computed` lists formulas LibreOffice cannot evaluate, even on `success`**: a function it lacks
(`_xlfn.XLOOKUP`, `_xlfn.LET`…) or a link to another workbook (`='[1]Returns Analysis'!$B$2`). They
keep what they held: after an openpyxl save, nothing until Excel opens it. For their numbers sooner,
read the original with `data_only=True`; keep the formulas. A sound formula depending on a listed one,
directly or not, reports `#NAME?` too: leave it and tell the user. A cell that tests one
(`IFERROR(B1,0)`) gets LibreOffice's fallback, and a kept value may be stale: say so. After editing
sheet XML, delete each changed formula's `<v>`: a mistake that keeps its value is listed, not reported.

## Choosing formulas that survive verification

LibreOffice implements fewer functions than Excel, and a formula it cannot evaluate has no value
until Excel opens the file.

- **Prefer Excel-2007-era functions** — `SUMIFS`, `INDEX`, `MATCH`, `IFERROR`, `SUMPRODUCT` — which need no prefix.
- **Six post-2007 functions work, but only with an `_xlfn.` prefix**, because openpyxl writes your formula into the XML verbatim and Excel stores post-2007 names prefixed (its UI hides the prefix): `_xlfn.TEXTJOIN`, `_xlfn.CONCAT`, `_xlfn.IFS`, `_xlfn.SWITCH`, `_xlfn.MAXIFS`, `_xlfn.MINIFS`. Written bare, each yields `#NAME?`.
- **Never use `XLOOKUP`, `XMATCH`, `SORT`, `FILTER`, `UNIQUE`, or `SEQUENCE`.** The runtime's LibreOffice cannot evaluate them, and one that can fills only the top-left cell of their result, since an openpyxl-written file has no spill metadata. Use `INDEX`/`MATCH` for lookups, and sort, filter, and de-duplicate in Python before writing the cells.
- A missing `)` is reported as `unbalanced brackets`. Too few arguments (`=ROUND(A1)`) is not: LibreOffice returns a value, and Excel may offer to repair the file.

## openpyxl gotchas

- **Reading a model takes two loads.** `data_only=True` yields cached values with the formulas gone; the default yields formula strings with no values. One pass cannot give you both.
- **`data_only=True` is destructive if you save.** That workbook has no formulas left, so saving replaces every one with a literal — permanently.
- **`data_only=True` on a file openpyxl just wrote returns `None` everywhere** — run `recalc.py` first. (A formula whose result is `""` also reads back as `None`.)
- **Merged cells: write the top-left anchor only.** Every other cell in the range is a `MergedCell` whose `.value` is read-only.
- **`.xlsm` loses its macros unless you pass `keep_vba=True`** to `load_workbook`.
- **A sheet name containing a space must be quoted** in a cross-sheet reference: `='Assumptions Inputs'!$B$5`. Unquoted, it evaluates to `#VALUE!`.
- **Saving an upload drops its text boxes, shapes and slicers.** First search `xl/drawings/` for `<xdr:sp ` (with the space) and look for an `xl/slicers/` part; if found, tell the user or edit the sheet XML directly.
- **Nothing mends a malformed workbook**: an unclosed quote in a number format (`'0.00 "USD'`), a defined name starting with `=`, or duplicate or empty table headers are saved as written, and Excel may offer to repair the file.
- **Partly bold or italic cell text is flattened** unless `load_workbook(rich_text=True)`; such a `.value` is then a `CellRichText`, not a `str`.
- **Every new formula needs its own `number_format`** (date, %, currency): nothing infers it, so a date shows as `45337` and 30% as `0.3`.
- **On every new chart set `chart.roundedCorners = False`, `.overlay = False` on its legend and on each title you gave it (`chart.legend`, `chart.title`, `chart.x_axis.title`…), and, if it has axes (not pie or doughnut), `chart.x_axis.delete = False` and `chart.y_axis.delete = False`**, or Excel may draw the title or legend over the plot, round the frame, or draw no axes.
- **With a `DateAxis`, set `chart.y_axis.crossAx = 500`**, or Excel may offer to repair the file.

## Financial models

Unless the user says otherwise, or the existing file already does something else.

**Color:** blue text (`0,0,255`) for hardcoded inputs and scenario levers · black for formulas ·
green (`0,128,0`) for links to another sheet · red (`255,0,0`) for links to another file ·
yellow fill (`255,255,0`) for key assumptions and cells the user should fill in.

**Numbers:** currency `$#,##0`, with the unit named in the header (`Revenue ($mm)`) · zeros
render as `-`, including in percentages (`$#,##0;($#,##0);-`) · negatives in parentheses ·
percentages `0.0%`, **stored as fractions** (`0.15` renders `15.0%`; storing `15` renders
`1500.0%`) · valuation multiples `0.0x` · years as text (`"2024"`, never `2,024`).

**Structure:** every assumption in its own labeled cell, referenced by the formulas that use it
(`=B5*(1+$B$6)`, never `=B5*1.05`) · formulas consistent across every projection period, since a
lone edited cell mid-row is the commonest silent error · guard denominators that can be zero.

## Dependencies

`openpyxl`, `pandas`, `markitdown` (pip, preinstalled — install only if an import fails or the command is missing) · LibreOffice (`soffice`, auto-configured for sandboxed environments via `scripts/office/soffice.py`)

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `openpyxl` / `pandas` / `markitdown` / LibreOffice 都已装好；本客户端**一个都没有**，且在客户机上装不上（常离线，`pip install` / `apt-get` 均不可用）。下面写清死路与替代路径。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Excel.Application` / `Word.Application` / `PowerPoint.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Excel 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的工作簿和未保存改动全部丢失。

正确做法：

- 改文件内容用 `xlsx`（SheetJS），Excel 不需要运行。
- 真需要 COM 时：只对你打开的那个工作簿调 `Workbook.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')` 探测，已存在实例时只操作自己的工作簿。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 本机实测可用 / 不可用（2026-11-27 复测更正）

<!-- nextclaw-mod: 2026-11-27 更正上一版的错误陈述。原文写「openpyxl/pandas 全部缺席」，
     实测客户端默认解释器（%APPDATA%/NextWorkTest/runtimes/python-win）里
     openpyxl 3.1.5 / pandas 3.1.0 / xlsxwriter 3.3.1 **全部可用**。
     错误陈述会把模型推离正路：本轮 xlsx 任务模型既没用 openpyxl 也没用 SheetJS，
     而是自己写 PowerShell 直接拆 OOXML zip（create-price-filter-workbook.ps1），
     绕过全部读回自检。判断可用性一律以**实际调用的解释器**为准，不要照抄清单。 -->

可用（`node` 可直接 `require`）：

- **`xlsx`**（SheetJS）— 建表、读写、公式字符串、中文表名与单元格文本。

可用（客户端默认 Python，2026-11-27 实测 `import` 成功）：

- **`openpyxl` 3.1.5**、**`pandas` 3.1.0**、**`xlsxwriter` 3.3.1**。
  用 `"$PYTHON"` 或 `%APPDATA%/<产品>/runtimes/python-win/python.exe` 调，**不要裸 `python`**
  （PATH 上可能是别的解释器，那份确实没这些包）。

不可用，且**装不上** —— 不要浪费时间探测：

- **`markitdown`** — 命令与包均缺席。
- **LibreOffice / `soffice`** — 没有公式重算能力。

### 首选 `lobster-excel` MCP 工具，但它有硬前提

若工具面板里有 `lobster-excel__excel_read` / `excel_*`，**优先用它**：它走应用内 Univer 编辑器，
按字节保留原文件结构（图片、`xl/cellimages.xml`、DISPIMG、绘图锚点都不丢）。

<!-- nextclaw-mod: 2026-11-27 实测事故：同一文件 excel_read 连调 5 次，
     100% 超时 60000ms（[SheetAgent] Tool excel_read timed out）。
     根因不是文件太大，而是 officeAgentBridge 把调用转发给渲染进程里**活着的编辑器**，
     文件没在应用内打开就没有应答方，必然等到超时。原文档零处提及这条前提。 -->

**硬前提：目标工作簿必须已在应用内打开、编辑器处于活动状态。** 桥接层
（`officeAgentBridge`）把调用转发给渲染进程的编辑器，没有应答方就会一直等到 60s 超时。

- **超时一次就不要再重试同一个文件**。它不是「文件大/还在加载」，而是没有编辑器接管。
  反复重试只会白烧 5 分钟（本轮实测烧了 5×60s）。
- 正确做法：要么请用户在应用内打开该工作簿后再走 MCP，要么**直接降级到 openpyxl / SheetJS**。
- **禁止自己写 PowerShell / `System.IO.Compression` 拆 OOXML zip 改表**。那等于手工重写
  工作簿，丢样式、丢图片、丢公式缓存，且绕过下面全部读回自检 —— 本轮就是这么翻车的。

### 用 Node + SheetJS，不要用 Python

```js
const XLSX = require('xlsx');

const ws = XLSX.utils.aoa_to_sheet([
  ['排名', '城市', '售票量'],
  [1, '北京', 1234567],
  [2, '广州', 1100000],
]);
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, '热门城市');
XLSX.writeFile(wb, 'report.xlsx');

// 读回：XLSX.readFile('report.xlsx').Sheets['热门城市']['B2'].v
```

存成 `.js` 用 `node your-script.js` 跑。SheetJS 对中文表名和单元格文本无需额外配置。

### 公式重算：这条路是死的

上游 `scripts/recalc.py` 通过 `soffice` 驱动 LibreOffice。本机没有 `soffice`，**装不上**，所以缓存值算不出来 —— **不要运行它，也不要找替代 curl 脚本**。

<!-- nextclaw-mod: 2026-11-27 推翻本节原有的「能写死值就写死值」。那条建议与上游红线
     「Use formulas, never hardcoded results」直接冲突，且把「没有缓存值」误当成
     「不能用公式」。实测事故：新增「单价明细」sheet 全表 0 个公式，单价列写死
     371/398/41（=13727/37 算好后填的），用户改销量或销售额后单价不更新 —— 交付即废。
     没有 LibreOffice 只影响**缓存值**，不影响写公式本身；Excel/WPS 打开会自动重算。 -->

**没有 LibreOffice ≠ 可以写死值。派生列一律写公式，这条红线不因环境降级而放宽。**

- **派生值必须写公式**：单价 `=H4/G4`、毛利率 `=J4/H4`、合计 `=SUM(...)`。
  写死数字等于交付一张不会更新的死表，用户改输入后结果不动，属**不合格产物**。
- 缺的只是**缓存值**（openpyxl 写公式后 `data_only=True` 读回是 `None`）。
  Excel / WPS 打开时会自动重算并显示正确结果，**这不是缺陷**。
- 因此：**不要为了"读回能看到数"而改写死值**，也不要因此判定公式失败。
  读回自检改为校验**公式字符串本身**（见下），而不是校验缓存值。
- 分母可能为 0 时用 `=IFERROR(H4/G4,"")` 或 `=IF(G4=0,"",H4/G4)`，别留 `#DIV/0!`。
- 交付时向用户说明一句：公式单元格需用 Excel/WPS 打开一次才显示计算结果。
- 只有**本来就是常量**的列（原始录入的销量、销售额）才写值。

### 校验替代

上游靠 `recalc.py` 的 JSON 报告检查错误。本机改为**读回自检**。
因为没有缓存值，**自检对象是公式字符串本身，不是读回的数值**：

```python
# openpyxl：默认 data_only=False，读到的就是公式字符串
import openpyxl
wb = openpyxl.load_workbook('output.xlsx')
ws = wb['单价明细']
fs = [(c.coordinate, c.value) for row in ws.iter_rows() for c in row
      if isinstance(c.value, str) and c.value.startswith('=')]
print('公式单元格数:', len(fs))   # 派生列全写死时这里会是 0 —— 那就是不合格
print(fs[:5])
assert ws['I4'].value == '=H4/G4', ws['I4'].value
```

**若派生列的公式数为 0，说明写死了值，产物不合格，必须改成公式重出。**
（本机实测踩过：单价明细整表 0 公式。）

错误码（`#REF!` / `#DIV/0!` / `#VALUE!` / `#NAME?`）本机算不出来，只能靠核对引用范围与分母保护。
交付前把每个公式的引用范围再读一遍。

### 上游脚本与文档的可用性说明

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「validate.py 本机跑不起来」不成立；recalc.py 确实不可用（依赖 soffice）。
     2026-11-27 再次更正：上一版写「openpyxl 仅随包有、pandas 两份都未装」也不成立 ——
     客户端默认解释器实测 openpyxl 3.1.5 / pandas 3.1.0 / xlsxwriter 3.3.1 全部可用。
     该错误陈述导致模型放弃 openpyxl 正路，改自写 PowerShell 拆 OOXML zip。 -->
- **校验可用**：走 `$SKILLS_ROOT/office-base/validate.py`（xlsx 分支做 XML 良构检查并明示未做 XSD 校验）+ `content_assert.py`，两份客户端运行时均实测可直连。上游 `scripts/office/validate.py` 保留但不再推荐。
  <!-- nextclaw-mod: 2026-11-27 第 4 道门禁 --expect-title 对 xlsx 的口径说明（实测假阴性修复）：
       xlsx 的开头文本按「工作簿 sheet 顺序 + 行列序」取（首 sheet 通常是总览，不是明细），
       与 docx 取首段同理。多 sheet 工作簿传首 sheet 标题片段（如「销售分析报表」），
       不要传只出现在后面 sheet 的词（如「单价」在单价明细表）——那会按串写误杀真品。
       旧实现只读 sharedStrings，xlsxwriter 产物无该 part 时恒空串误报，已修。 -->
  多 sheet 工作簿跑标题断言时，`--expect-title` 传**首 sheet（总览）的标题片段**：
  `"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.xlsx --expect-title "销售分析报表"`
- **`scripts/recalc.py` 不可用**：依赖 LibreOffice（`soffice`），本机没有。**但这不影响写公式**，见上文「公式重算」节。
- **`openpyxl` / `pandas` 可用**（2026-11-27 实测，客户端默认运行时）：上游示例可以照用，
  只需用 `"$PYTHON"` 调解释器，不要裸 `python`。SheetJS 仍是 Node 侧的等价选择，二者按手边环境择一。
