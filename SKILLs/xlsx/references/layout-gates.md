# 版式签名与交付前版式门禁 X1–X7（完整清单与命令）

> 本文件是 [SKILL.md](../SKILL.md) 的按需参考，不要求默认先读。适用条件：新建带版式工作簿写样式代码前、交付前运行 assert_sheet_layout.py、或核对签名取值/X1–X7 断言与 override 边界时必读；权威数值仍以 [general-sheet.json](../signatures/general-sheet.json) 为准，X3/X5/X6 落地代码另见 [signature-code.md](signature-code.md)。入口已保留全部硬规则与默认路径；这里只展开操作细节、示例或历史记录。

本技能自带 [`../signatures/general-sheet.json`](../signatures/general-sheet.json)：通用表格的**结构化版式签名**，
是版式取值与 QA 断言的基准。字段覆盖 `fonts`（中文 / 西文数字配对）、`body`、
`heading`（表头样式）、`table`（网格线 / 隔行底纹 / 冻结 / 列宽 / 对齐 / number_format）、
`figure`、`dataQuality`、`override`（既有文件约定优先）、`checklist`、`qaProfile`。

> **唯一事实源声明**：**具体数值（色值 / 字号 / 列宽区间 / 对齐）一律以该 json 为准。**
> 本文与 [`signature-code.md`](signature-code.md) 里出现的色值（如 `F7F9FC`、`F2F2F2`、
> 微软雅黑 11pt）只是**为了能直接抄而写下的当次快照** —— 若 json 改了，
> 那些地方要跟着改；反之 json 里没写的，以本文没有为准。
> **改了签名文件不必回来同步本文的散文描述**，因为散文只讲字段用途、不承担取值权威。
>

- **写版式代码前先读该 json 确认字段与取值，不要编造字段**；生成器按签名取值实现，交付前按 `checklist` 逐项自检。
- **override 优先**：编辑既有文件时以原文件约定为准，用户明确指定版式时以用户为准（签名只在新建且无用户口径时生效）。
- 观感项（字体 / 行高 / 截断）靠「产物本体渲染门禁」目检，签名 `qaProfile` 登记了三道结构门禁的口径。

#### 三条最常漏的签名项（只读本文不读 json 就会漏）

**X3 关闭网格线 / X5 隔行底纹 / X6 冻结首行** —— 实测这三项最容易被漏
（其余 X1/X2/X4/X7 通常都能过），因为签名里它们的具体取值不显眼。

**判据与可直接抄的落地代码在**
[`signature-code.md`](signature-code.md)**，
新建工作簿时读它；改既有文件时不适用。**

三条的要点（完整代码见参考文件）：

| 断言 | 判据 | 签名取值 |
|---|---|---|
| **X3 关闭网格线** | `sheetView/@showGridLines == "0"` | `table.showGridLines: false` |
| **X5 隔行底纹** | 存在 `fgColor` 含 `F7F9FC` 的 fill，且被**偶数数据行**引用 | `table.zebraFill: "F7F9FC"` |
| **X6 冻结首行** | `<pane ySplit="1" topLeftCell="A2" state="frozen"/>` | `table.freezeHeaderRow: true` |

**边界**：用户明确指定版式时按用户（`override.userSpecWins`）；
改既有文件时不适用（`override.existingFileConventionsWin`，既有文件约定优先）。

>

#### 交付前跑版式门禁（X1–X7，可执行断言）

```bash
python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" out.xlsx
# 带公式列检查（派生的金额/合计列必须是公式，不能写死值）
python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" out.xlsx \
    --check-formulas --formula-column 金额
# 用户显式指定版式时切换断言基准（否则用户口径会被基线判 FAIL 再被「修回去」）
python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" out.xlsx \
    --override '{"table":{"showGridLines":true}}'
```

| 代号 | 检查 | 说明 |
|---|---|---|
| `X1` | 中文字体 | 正文首格 `fonts.name` 必须等于签名 `fonts.body`（默认微软雅黑）。用 Arial/Times 承载中文会落到系统级回退 |
| `X2` | 正文字号 | 必须等于签名 `body.fontSizePt`（默认 11pt） |
| `X2b` | **字号底线** | ≥ `body.fontSizeMinPt`（9pt）。**底线维度不受 `--override` 影响**——用户要 6pt 也不能给 |
| `X3` | 关闭网格线 | `showGridLines == "0"`。漏设时 Excel 显示全部灰色网格线 |
| `X4` | 表头底纹 | 表头行存在 `headerFill`（F2F2F2）的 fill |
| `X4b` | 表头加粗 | 表头行字体带 `<b/>` |
| `X5` | 隔行底纹 | `zebraFill`（F7F9FC）命中**偶数数据行**（表头是第 1 行，第一条数据是第 2 行）。漏做则整表无底纹 |
| `X6` | 冻结首行 | `<pane state="frozen" ySplit≥1/>`。漏设则向下滚动丢失列名 |
| `X7` | 派生列是公式 | 指定列（`--formula-column`）每格必须有 `<f>`。写死值在源数据变动后不重算 |

**表头行是自动识别的**（同一行 ≥2 个非空单元格的最上面一行），不再假设「第 1 行就是表头」——
真实产物常见「第 1 行大标题、第 3 行表头」的仪表盘式布局。

**退出码 0 = 全过 / 1 = 有 FAIL**，可直接当 CI 门禁。**X1–X6 与渲染目检是互补的**：
本门禁查 XML 里写没写对，渲染目检查看起来对不对（压字、截断、变形只有渲染能发现）。
