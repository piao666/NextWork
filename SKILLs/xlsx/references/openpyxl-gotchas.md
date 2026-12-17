# openpyxl gotchas（完整清单）

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：凡用 openpyxl 读写工作簿（尤其读公式与缓存值、保存、带图表/合并/富文本/.xlsm、写新公式或新图表）之前必读；入口已保留最关键的禁止项。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

- **Reading a model takes two loads.** `data_only=True` yields cached values with the formulas gone; the default yields formula strings with no values. One pass cannot give you both.
- **`data_only=True` is destructive if you save.** That workbook has no formulas left, so saving replaces every one with a literal — permanently.
- **`data_only=True` on a file openpyxl just wrote returns `None` everywhere.**
  刚写完的文件里只有公式字符串、没有缓存值，所以任何按缓存值读的方式都得到 `None`。
  本机没有 LibreOffice，无法靠引擎重算填缓存 —— **正确的做法是重开产物做结构核对**
  （公式字符串在不在、引用范围对不对、有没有 `#REF!`/`#NAME?` 的静态痕迹），
  并把「缓存值需在 Excel / WPS 打开后自动生成」写进交付说明。**不要自己算好再写死值**
  （见上条「Use formulas, never hardcoded results」）。
  （顺带一提：公式结果为 `""` 的格子同样读回 `None`，别把它当缺失。）
- **Merged cells: write the top-left anchor only.** Every other cell in the range is a `MergedCell` whose `.value` is read-only.
- **`.xlsm` loses its macros unless you pass `keep_vba=True`** to `load_workbook`.
- **A sheet name containing a space must be quoted** in a cross-sheet reference: `='Assumptions Inputs'!$B$5`. Unquoted, it evaluates to `#VALUE!`.
- **Saving an upload drops its text boxes, shapes and slicers.** First search `xl/drawings/` for `<xdr:sp ` (with the space) and look for an `xl/slicers/` part; if found, tell the user or edit the sheet XML directly. （这条是「[不动原始数据](../SKILL.md#不动原始数据-范围外-sheet-字节级不动)」判据的具体表现之一：读改写路径丢的部件清单。）
- **Nothing mends a malformed workbook**: an unclosed quote in a number format (`'0.00 "USD'`), a defined name starting with `=`, or duplicate or empty table headers are saved as written, and Excel may offer to repair the file.
- **Partly bold or italic cell text is flattened** unless `load_workbook(rich_text=True)`; such a `.value` is then a `CellRichText`, not a `str`.
- **Every new formula needs its own `number_format`** (date, %, currency): nothing infers it, so a date shows as `45337` and 30% as `0.3`.
- **On every new chart set `chart.roundedCorners = False`, `.overlay = False` on its legend and on each title you gave it (`chart.legend`, `chart.title`, `chart.x_axis.title`…), and, if it has axes (not pie or doughnut), `chart.x_axis.delete = False` and `chart.y_axis.delete = False`**, or Excel may draw the title or legend over the plot, round the frame, or draw no axes.
- **With a `DateAxis`, set `chart.y_axis.crossAx = 500`**, or Excel may offer to repair the file.
