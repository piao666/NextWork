# `recalc.py` 与 LibreOffice 函数兼容性（本机不可用，仅供换环境参考）

> **本文是 `xlsx/SKILL.md` 的附录，且本文描述的主路径在本客户端不可用。**
>
> **客户机上没有 LibreOffice，且装不上**，所以 `recalc.py` 永远跑不起来。
> 主文档的「公式重算：这条路是死的」已给出本机的替代方案（读回自检）。
> **本文只在两种情况有用**：① 你换到一个装了 LibreOffice 的环境；
> ② 你想理解「为什么有些函数在 LibreOffice 下会失败」。
>
> **不要因为读了本文就去找 `recalc.py` 跑。** 本机跑不通。

---

## 在本机应该怎么做（先说结论）

- **派生列照样写公式**，不要因为无法重算就写死值。
- 缓存值由 Excel / WPS 打开时自动生成，交付说明里写明这一点。
- 交付前的核对走「读回自检」：重开产物、核公式字符串是否完整、引用范围是否正确、
  有没有 `#REF!` / `#NAME?` 的静态痕迹，并抽样 2–3 个算式手算核对。

---

## 以下为上游原文（有 LibreOffice 时适用）

`openpyxl` 写出的公式只是字符串，**没有缓存值**。在重算之前，任何按缓存值读的方式
（`pandas`、`load_workbook(data_only=True)`、多数预览器）读到的都是 `None`。

```bash
# ⚠️ 本客户端不可执行（无 LibreOffice / soffice）：以下命令仅供有 LibreOffice 的环境参考
python scripts/recalc.py output.xlsx [timeout_seconds]   # default 30
```

LibreOffice 会在**副本**上计算公式，只把算出来的值写回你的文件，并给出 JSON：
`status`（`success` | `errors_found`）、`total_formulas`、`total_errors`，
以及 `error_summary` —— 每种错误最多列 100 个单元格
（`locations_truncated` 说明被省略了多少——**信 `total_errors`，别信列表长度**）。
修掉它点名的，再跑一遍。

**返回 `error` 键而不是 `status` 键，说明什么都没重算**，且只有这种情况退出码非零；
`errors_found` 的退出码是 0，所以**别把干净的退出码当成干净的工作簿**。

**重算通过只证明公式能*算出来*，不证明算得*对*。**
范围差一行、引用到错误的行，都能得到一个无错但数字错误的文件。
先写 2–3 个公式验证它们取出的是你期望的值，再铺开整张表。

**`not_computed` 列出 LibreOffice 算不了的公式**（即使 `status` 是 `success`）：
它不支持的函数（`_xlfn.XLOOKUP`、`_xlfn.LET`…）或跨工作簿链接
（`='[1]Returns Analysis'!$B$2`）。
这些公式保留原有内容：`openpyxl` 保存后是空的，直到 Excel 打开它。
想早点拿到它们的值，就用 `data_only=True` 读原始文件；公式保留不动。
依赖它们的公式（直接或间接）也会报 `#NAME?`：留着，并告知用户。
测试它们的单元格（`IFERROR(B1,0)`）会拿到 LibreOffice 的兜底值，而这个值可能是旧的：要说明。
改完 sheet XML 后，删掉每个被改公式的 `<v>`：保留了值的错误会被列出，而不是被报告。

## 能通过验证的公式（LibreOffice 兼容性）

LibreOffice 支持的函数比 Excel 少，算不出来的函数在 Excel 打开前没有值。

- **优先用 Excel 2007 时代的函数** —— `SUMIFS`、`INDEX`、`MATCH`、`IFERROR`、`SUMPRODUCT` ——
  它们不需要前缀。
- **六个 2007 之后的函数可以用，但必须加 `_xlfn.` 前缀**，因为 `openpyxl` 把公式原样写进 XML，
  而 Excel 存储 2007 后的函数名带前缀（它的界面隐藏了前缀）：
  `_xlfn.TEXTJOIN`、`_xlfn.CONCAT`、`_xlfn.IFS`、`_xlfn.SWITCH`、
  `_xlfn.MAXIFS`、`_xlfn.MINIFS`。写成裸名，每个都得到 `#NAME?`。
- **不要用 `XLOOKUP`、`XMATCH`、`SORT`、`FILTER`、`UNIQUE`、`SEQUENCE`。**
  运行时的 LibreOffice 算不了它们，而能算的也只填结果的左上角一格
  （`openpyxl` 写的文件没有溢出元数据）。
  查找用 `INDEX`/`MATCH`，排序、筛选、去重在写单元格之前用 Python 做掉。
- 少一个 `)` 会被报成 `unbalanced brackets`。参数太少（`=ROUND(A1)`）不会：
  LibreOffice 返回一个值，而 Excel 可能提示修复文件。