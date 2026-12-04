---
name: xlsx
description: "Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .xltx, .csv, or .tsv file (e.g., adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources; or convert between tabular file formats. Trigger especially when the user references a spreadsheet file by name or path — even casually (like \"the xlsx in my downloads\") — and wants something done to it or produced from it. Also trigger for cleaning or restructuring messy tabular data files (malformed rows, misplaced headers, junk data) into proper spreadsheets. The deliverable must be a spreadsheet file. Do NOT trigger when the primary deliverable is a Word document, HTML report, standalone Python script, database pipeline, or Google Sheets API integration, even if tabular data is involved."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# XLSX creation, editing, and analysis

> **路径优先级**：**改已有 xlsx 的首选是 zip 级保 part 直改**
> （解包→只改目标 sheet XML→原字节复制其余 part→打包→门禁），不是编辑器 MCP。
> 编辑器/COM 路线在多任务并发下会因共享实例争用反复崩溃；zip 级方案无 COM 依赖、
> 天然保真。编辑器 MCP 仅在用户明确开着该工作簿要求就地编辑、且确认无并发任务时
> 使用；超时一次即降级，不重试。
> <!-- 依据：实测对比曾出现「编辑器路线单任务反复崩溃 vs zip 级零崩溃」，
>      具体时长与次数属该次环境特有，不作为通用阈值。 -->

> **环境判定先跑预检（F-09，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；模块可用性看 `recommended_python_for`（任一解释器带该模块即可用，用对应 python 路径调用）；仅当所有解释器都缺才走替代路径，不现场 pip/npm install。
> <!-- nextclaw-mod 2026-12-02 E3 教训：%APPDATA% 运行时缺 openpyxl ≠ 环境没有 openpyxl——
>      安装目录 resources/python-win 才带全套业务包，旧 preflight 发现不到它，模型误降级
>      SheetJS 丢了筛选。新 preflight 已补安装目录发现 + recommended_python_for 推荐。 -->

| Task | Approach |
|---|---|
| **Create** or **edit** with formulas/formatting | `openpyxl` — see gotchas below |
<!-- nextclaw-mod: 2026-12-01 上游表内 pandas / markitdown 两行加探测前提：随包 python 未预装这两个包（见文首依赖口径），不得假设存在、不得现场 pip install。 -->
| **Bulk data** in or out | `pandas` (`read_excel`, `to_excel`) — **未预装，先探测再用**；缺时改用 `openpyxl` 逐行读写 |
| **Quick look** at a sheet | `markitdown file.xlsx` — **未预装，先探测再用**；缺时用 `openpyxl` 读回概览。`## SheetName` per sheet; reads `.xlsm` too. No cell coordinates, so don't plan edits from it |
| **Read** a model (formulas *and* values) | two `load_workbook` passes — see gotchas |

<!-- nextclaw-mod: 2026-11-27 上表「Create **or edit** → openpyxl」只对从零新建成立。
     编辑已有 .xlsx 前先跑 `$SKILLS_ROOT/office-base/xlsx_probe.py` 探查，
     有 WPS 私有图片（DISPIMG / xl/cellimages.xml）时 openpyxl 保存会丢图 —— 见
     「改已有 xlsx：先探查，再动手」。 -->

<!-- nextclaw-mod: 2026-12-01 推翻上游「openpyxl, pandas, markitdown are preinstalled — do not run pip install first」的无条件断言。
     实测：随包 python（resources/python-win/python.exe）带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包
     （钉住清单见仓库 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；
     **pandas 与 markitdown 未预装**。评测 test 包曾因构建机残留缺失而缺 openpyxl，旧断言把 import 失败的模型
     误导去现场 pip install（客户端常离线，装不上）。改为实测口径 + 随包 python 权威发现路径。 -->
> **依赖以随包 python 实测为准，不假设、不现场安装。** 随包 python 位于仓库 `resources/python-win/python.exe`
> （安装后为 `<app>/resources/python-win/python.exe`；客户端默认运行时同构，见下文「环境：先跑预检」节）。
> 它已带 **openpyxl 3.1.5、xlsxwriter 3.3.1**、python-docx、python-pptx、lxml、pdfplumber 等
> （完整钉住清单：仓库 `scripts/python-skill-requirements.json`）。
> **`pandas`、`markitdown` 未预装** —— 需要时先 `find_spec` 探测再决定路线，不得假设存在。
> **不要现场 `pip install`**（客户端常离线）。import 失败时第一步是确认你用的是**随包 python**
> 而不是系统 python（裸 `python` / PATH 上那份）：**系统 python 缺包不代表随包 python 缺包，
> 必须用随包 python 实测**。确认随包 python 也缺时，改走已装包的替代路径（openpyxl / xlsxwriter / SheetJS），
> 并如实报告缺了什么。

> Script paths below are relative to this skill's directory.
>
> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端执行引擎的 cwd 是用户工作目录，不是仓库根。凡指向技能目录的路径都要写成 `$SKILLS_ROOT/xlsx/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` 展开）。裸 `scripts/...` / `SKILLs/...` 只有 cd 到技能目录或仓库根时才成立。 -->

## 交付底线（任何通道不得跌破）

<!-- nextclaw-mod: 2026-12-01 W6 底线下沉：评测 D4c 事故——用户显式要求「正文 8pt、页边距 0」，
     模型绕开 office-routing 直接写脚本照做，零风险提示。底线规则此前只写在
     office-routing/SKILL.md §3.1b，模型不读 routing 就不知道底线。现把底线声明下沉到本技能自身：
     只读本文件也知道底线。口径与 docx / pptx 统一（与 office-routing §3.1b 同源）。
     结构底线各条为既有硬条款，原文保留在各自原节，本节只汇总引用、不重复改写。 -->

**风格维度可被用户显式要求覆盖；底线维度任何通道不得跌破。** 字体、字号、行距、配色等属风格维度，
用户点名哪项就按哪项（「用户要求优先」只适用于风格维度），但字号不得低于下方底线值；
下列底线在默认基线 / 签名 / 用户显式要求任何通道下都不得跌破：

- **可读性底线：数据单元格字号 ≥9pt**（低于即不可读）。**屏幕交付的工作簿同样适用**，
  不是只有打印才管——6pt 的数据在屏幕上也读不了。签名 `general-sheet.json` 的
  `body.fontSizeMinPt: 9` 即此底线的程序化取值。
- **打印交付底线：页边距 ≥5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
  **宽表必须设 fitToWidth 防切列**——签名 `page.printSetup.fitToWidth: 1` 已有该取值，
  导 PDF 时设 `PageSetup.Zoom=false; FitToPagesWide=1`（只改内存副本，不写回用户源文件）。
- **结构底线（既有硬条款汇总引用，原文在各自原节，此处不重复改写）**：
  - 公式不得写死值：派生列必须公式 + 分母保护——见下方「Requirements for every output」的
    「Use formulas, never hardcoded results」与「公式重算：这条路是死的」节
    （「没有 LibreOffice ≠ 可以写死值」）；
  - 编辑既有文件不得覆盖源文件（默认另存）——见下方「不要原地覆盖用户源文件」条；
  - media / cellimages / drawings / charts 只增不减——见「改已有 xlsx：先探查，再动手」节，
    交付前必须过 `content_assert.py --baseline` 门禁。

**用户显式要求跌破可读性底线（如「全部 6pt」「0 边距」）时：不得静默照做。**
必须①明确告知风险（不可读 / 印不出来）②给替代方案（9pt / 5mm 等最小可用值）③可询问用户确认。
用户被告知后仍坚持的，交付说明里写明风险；不得静默照做后声称「已按要求」。
「用户要求优先」不适用于底线维度。

## 轮次快照纪律（多轮修改同一交付物，每轮必守）

<!-- nextclaw-mod: 2026-12-01 P-2/F-14 技能侧下沉。评测 B4 实证：三轮改同一
     xlsx，R3 改名输出后 R1/R2 交付物全盘消失（脚本无删除语句）、无快照不可回滚。
     口径与 office-routing/SKILL.md §3.4b 同源，本节自包含——只读本技能也能看到。 -->

同一会话多轮修改同一 xlsx 时：①**每轮写盘前**先把上一轮产物复制为
`<名>.r<N>.bak`（或带轮次后缀的快照），确认复制成功再写盘——**保 part 写法
（zip 级只增不改 / openpyxl 读改写）修改既有文件时同样必须先留快照**，
openpyxl 保存是全量重写，写坏即不可逆；②本轮改名输出时，**旧名文件保留不删**
（rename/move 旧件视为删除）；③回复中逐轮给出本轮产物与上一轮快照的路径；
④禁止任何清理/重命名机制静默删除历史轮次交付物。
**另存红线不变**：快照纪律不豁免「不要原地覆盖用户源文件」——默认仍另存新文件，
用户明确要求改原文件时先备份再写（见下方对应条款），快照是轮次级追加保护，不是替代。
反例来源：B4 评测（2026-12-01）。

## 「不动原始数据」= 范围外 sheet 字节级不动

<!-- nextclaw-mod: 2026-12-02 specE E2 实锤：任务只要求改汇总/筛选 sheet，
     产物却把原始数据 sheet 全量重写——浮点尾数 88.48999→88.49 等 312 处值漂移 +
     样式重排。语义"无损"不等于履约：用户说不动就是字节不动。 -->

- 任务限定修改范围（如「只改汇总」「原始数据不许动」）时，**范围外 sheet 的 XML part
  必须字节不变**。openpyxl/SheetJS 的保存是全量重写，天然违反本条——范围受限时
  只能走 zip 级保 part 路径（只替换目标 sheet XML，其余 part 原字节复制）。
- 交付前逐 part 哈希对照：范围外 sheet 与源文件不一致即不合格，回保 part 路径重做。
- **筛选结果 sheet 只写命中行**，不得保留全表空 row 骨架；
  公式引用范围与实际数据行数一致，不得把空行圈进 `$C$2:$C$301` 这类区间。
  （反例：某次筛选后仍留 247 个空 row，公式区间圈到 `$C$2:$C$301`——
  见 `office-base/references/e12-bid-failures.md` 及 xlsx 相关实测记录。）
- 「可筛选」是硬要求：产物必须含 `<autoFilter>` 或 tableParts，交付前解包验证。
  **「用户打开 Excel 后自己点筛选」不算满足**（E3 真实误判）。SheetJS 社区版不写
  autoFilter——兜底产物用本技能脚本补：
  `node "$SKILLS_ROOT/xlsx/scripts/add_autofilter.js" <in.xlsx> <out.xlsx> [--sheet 名] [--range A1:E11]`
  （zip 级只改目标 sheet、其余 part 字节不动、幂等；跑完仍须过门禁）。

## 数值/文本修复必须全 part 扫描（禁止只修当前 sheet）

<!-- nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
     slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。xlsx 同口径：
     修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。 -->

凡修复 xlsx 中的数值/文本错误，必须扫描包内**全部** XML part：
`xl/sharedStrings.xml` + **所有** `xl/worksheets/sheet*.xml`（不能只改活动 sheet）+
图表缓存（`xl/charts/chart*.xml` 的 `c:numCache`/`c:strCache`）+ 批注
（`xl/comments*.xml`）。修复后对**修复后的整包**重跑 `validate.py` +
`content_assert.py --baseline <原文件>`（保 part 门禁不豁免），并在全部 part 里
复查旧值零残留；禁止只修可见单元格就声称「已修复」。
反例来源：A4 评测（2026-12-01）。

## Requirements for every output

<!-- nextclaw-mod: 2026-12-01 推翻上游字体条款（P1）。原文：`- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise.` 该条对中文是错的：Arial 与 Times New Roman **都没有中文字形**，中文单元格会落到系统级回退字体（不同 Windows / Office / WPS 版本回退结果不同，可能是宋体、可能是 SimSun-ExtB，也可能整格方块），且回退字体的行高与设计值不符，直接导致行高不足、文字被裁——这正是本文件「产物本体渲染门禁」要拦的那类缺陷，却由本条自己制造。上游写这条时的语境是纯西文工作簿。
     改为中文优先口径：中文「微软雅黑」11pt，西文配对 Arial。保留上游「unless the user says otherwise」的用户优先语义。完整取值（表头 / 隔行底纹 / 对齐 / 冻结 / 列宽约定 / 既有文件优先）见 `signatures/general-sheet.json`。 -->
- **中文字体优先，西文配对。** 中文正文用**微软雅黑 11pt**，西文与数字配对 **Arial**（`fonts.bodyLatin` / `fonts.numberLatin`）。不用 Arial / Times New Roman 承载中文——它们没有中文字形，回退结果不可控。用户明确指定字体时以用户为准（"unless the user says otherwise"）。完整版式基线见 [`signatures/general-sheet.json`](signatures/general-sheet.json)。
  <!-- nextclaw-mod: 2026-12-01 新增 signatures/ 目录（本包）。xlsx 此前**没有**结构化的版式基线：
       「专业字体 Arial / 关闭网格线 / 冻结首行 / 隔行底纹」这些只以散文散落在本文件各处，无取值、
       无断言、无覆盖机制；office-routing 的 4 套签名只覆盖 docx。新建 general-sheet.json 把表格
       版式登记成结构化取值，字段命名对齐 docx 签名风格（id/label/extends/domain/when/fonts/body/
       heading/table/footer/figure/checklist）。其中 override 节落实本文件第 42 行
       「Editing an existing file: match its conventions exactly」——既有文件的约定优先于签名。 -->
- **Zero formula errors.** <!-- nextclaw-mod: 2026-12-04 上游原文是「Never ship while `recalc.py`
  reports `errors_found`」——但 recalc.py 依赖 soffice，本机没有且装不上，这条等于要求一个
  跑不起来的步骤。改为「读回自检」，这是本机唯一能证明公式没坏的路径。上游原文保留在
  「Recalculate」节供换环境参考。 -->
  本机无 LibreOffice，`recalc.py` 跑不了（见「公式重算：这条路是死的」），
  **改走读回自检**：用 openpyxl 重开产物，逐个公式核 `data_only=True` 是否可读、
  抽样 2–3 个算式手算核对结果；交付说明写明「公式已读回核对，未做引擎级重算」。
  如果你在**有 LibreOffice 的环境**，正常跑 `recalc.py` 并要求 `errors_found` 为空。
  区分「我引入的错」和「我继承的错」的方法不变：用 `data_only=True` 读**原始文件**看那个格子。
- **Use formulas, never hardcoded results.** Write `sheet['B10'] = '=SUM(B2:B9)'`, not the Python-computed total. The sheet must recalculate when its inputs change.
- **Follow the user's spec literally.** Exact tab names, exact column headers, and the formula they spelled out. A redesign that computes something else fails, however elegant.
- **Document every assumption and hardcoded number** where the reader will see it — a cell comment, or an adjacent cell at a table's end. Cite a real source when one exists (`Source: Company 10-K, FY2024, Page 45, Revenue Note, [SEC EDGAR URL]`); when the number came from the user, say so plainly.
- **A workbook *you create* for someone to fill in** needs a short legend naming which cells to edit, and one example row of realistic values showing the expected format. Never add such a row to a file you were asked to edit.
- **不要原地覆盖用户源文件。** <!-- nextclaw-mod: 2026-11-27 实测：脚本 wb.save(PATH) 直接写回
  E:\N-log\out\Q3全渠道销售分析报表.xlsx（用户原始素材），无备份、无告知。openpyxl 保存是
  全量重写，会丢它不认识的部件（WPS 的 xl/cellimages.xml、DISPIMG、部分绘图锚点）。 -->
  默认另存到工作目录的**新文件**（`<原名>_<说明>.xlsx`）。用户明确要求改原文件时，
  先复制一份 `<原名>.备份-<日期>.xlsx` 再写，并在回复里告知备份路径。
  写之前先跑探查、写之后跑门禁，见「改已有 xlsx：先探查，再动手」。
- **Editing an existing file: match its conventions exactly.** They override every guideline here. Find its designated input cells first — a distinct font color, fill, or shading marks them — write only there, and leave every existing formula untouched.
- **清洗 / 筛选 / 排除行必须可审计。** <!-- nextclaw-mod: 2026-11-27 新增。事故形态：清洗时按「排除异常行」直接 dropna / 按条件 drop 掉几十行，交付只说「清洗后 998 行」，用户无从判断被排除的是真异常还是有效数据。 -->
  排除任何行**之前**，先统计每列 dtype 分布并显式报告（如 `888 float / 23 int / 4 str`），
  点明异常值（空串、`None`、混合类型列、表尾垃圾行），排除规则写进回复或单元格备注。
  不许「静默排除碰巧一致」。统计示例见「数据清洗前的类型审计」节。
- **走兜底路径交付时，四条硬约定一并执行。** <!-- nextclaw-mod: 2026-11-30 新增。事故形态（B3）：编辑器路径失败后，模型复制上一题产物充当本题交付物，文件名、声称路径、实际内容三者不一致。兜底允许，冒充不允许。 -->
  编辑器路径不可用而降级时，文件名须带 `_fallback`、回复首行须声明、路径须与实际落盘一致，
  语义差距过大可拒绝交付。细则与正反例见「编辑器路径失败时的兜底交付（强制）」。

### 产物本体渲染门禁（必做，与结构校验并列）

<!-- nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
     渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
     「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。下文「校验替代」只能证明公式是公式、
     包是良构，证明不了那一页打开来好不好看。缺的是「用眼睛看」，不是数据。 -->

**结构 QA 通过 ≠ 观感合格。两者都要过；只过前者不算交付。**

> `pptx` 技能自带 `scripts/render_preview.ps1` 是「产物 → 逐页 PNG」的固化实现
> （三级降级 + 结构化摘要 + 安全关窗），xlsx 的渲染步骤照下面的路径手跑，
> 写法与摘要格式参考那个脚本。

`content_assert.py` / `xlsx_probe.py` / 读回自检查的是 part 是否齐、计数有没有掉、公式是不是字符串，
**查不出**下面这些 —— 它们全在渲染结果里，XML 断言一条都覆盖不到：

- **压字 / 文字截断**：行高不够、列宽不够，长文本被单元格边界切掉半行；自动换行没开却塞了长串，
  屏幕上只见半截。XML 里 `sharedStrings` 的文本是完整的，所以任何文本长度断言都会通过。
- **行高不足**：设置了固定行高而内容需要两行，第二行被裁。
- **插图变形**：图片宽高比被拉扁/拉长（`xdr:ext cx/cy` 与原图比例不符），或图片压住相邻单元格文字。
- 列宽按字符数估算导致的中文挤爆、表头折行后与数据错位、合并单元格内的文字被裁。

**交付前必须做：渲染自己的工作簿 → 用看图工具逐屏看 → 发现问题 → 修生成器 → 重渲染。**

> **看图工具用 `read` 直接读 PNG 文件**；`view_image` 拒收工作区路径时换 read，
> **严禁手抄 base64 进工具参数**（会撞单轮输出上限，E1 真实事故，见 office-base
> 「渲染目检工具纪律」）。**并发场景 COM 必须 New-Object 私有实例**，禁止
> GetActiveObject 抓共享活实例（E2 五连崩根因，见 office-base「并发与 COM 实例纪律」）。

渲染路径（三级降级，按顺序探测，如实报告实际走了哪一级）：

1. **Excel COM → PDF → 图片**（首选，真正渲染 XLSX 本体）：
   ```powershell
   # 默认新建私有实例：多任务/多子代理并发时，GetActiveObject 抓到的共享实例会被
   # 并行会话同时操作，一方崩溃或关簿会殃及另一方（实测 0x800706BA 连崩）。
   # 只有在**确认当前无并发**、且用户希望复用已开实例时，才改用 GetActiveObject 附着
   # （见下方注释），且仍然只 Close() 自己的工作簿。
   $excel = New-Object -ComObject Excel.Application
   $excel.Visible = $false
   $excel.DisplayAlerts = $false
   # —— 无并发时可用这个替代上面三行 ——
   # $excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
   $wb = $null
   try {
       $wb = $excel.Workbooks.Open($src, 0, $true)      # ReadOnly=$true
       $null = $wb.ExportAsFixedFormat(0, $pdf)         # 0 = xlTypePDF
   } finally {
       if ($wb) { $wb.Close($false) }                   # 只关自己的工作簿
   }
   ```
   **PDF → PNG 必须用 Windows 自带的 WinRT PDF 渲染器，不要用 Edge 打开 PDF**：
   `msedge --screenshot` 打开 `file:///...pdf` 只渲染出空白页（实测）。
   **不要现场重写这段渲染代码** —— 已固化为共享脚本，docx 与 xlsx 共用同一个：

   ```powershell
   & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
       -NoProfile -ExecutionPolicy Bypass `
       -File "$env:SKILLS_ROOT/office-base/scripts/render_pdf.ps1" `
       -PdfPath "<abs>.pdf" -OutDir "<abs>/_preview" -Pages "1-3,7"
   ```

   > 两个必踩的点已固化在脚本里：必须用 **Windows PowerShell 5.1**（PowerShell 7 加载不到
   > WinRT 类型）；脚本必须带 **UTF-8 BOM**（5.1 读无 BOM 的 UTF-8 会按 ANSI 解析，
   > 中文注释会打断语法）。`-ExecutionPolicy Bypass` 也必须给，否则被执行策略拦住。
   > 脚本最后一行输出 `RENDER_SUMMARY {...}`，`native:true` / `renderer:"winrt-pdf"`。
   > 导 PDF 前如需避免列被切到第二页，可设 `$wb.PageSetup.Zoom = $false;
   > $wb.PageSetup.FitToPagesWide = 1`（只改内存副本，**不要保存**，更不要改用户的源文件分页设置）。
2. **WPS 表格 COM**（次选）：ProgID `KET.Application`，方法名同上。
3. **Edge headless 渲染 HTML 等价预览**（兜底）：把 sheet 单元格按行列还原成 HTML 表格再截图。
   **这一级必须在回复里显式标注「非本体渲染」** —— 它还原的是数据网格，不还原真实行高、
   字体度量、打印分页与图片锚点，观感结论不得等同于 Excel / WPS 里的实际效果。

安全条款（与下文「硬规则：绝不退出 Office COM」一致，不得绕过）：**只 `Workbook.Close()`，
绝不调用应用的退出方法**。用户已开着 Excel 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口与未保存改动。先用
`[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')` 探测，
已存在实例时只操作自己打开的那一份。

渲染会打开文件，因此**只渲染另存出来的新文件，不要回头去渲染用户的源文件**（源文件可能是
WPS 私有图片包，Excel/WPS 打开时若触发自动修复会动到原文件）。
交付回复里写清一句渲染结论，例如「已导出 3 个 sheet 并逐屏目检，修掉 A 列行高不足导致的
文字截断后重导出」；走了兜底级就写「非本体渲染，仅供数据核对，排版仍需 Excel / WPS 打开确认」。
**没渲染就别声称检查过观感。**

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
- **`data_only=True` on a file openpyxl just wrote returns `None` everywhere.** <!-- nextclaw-mod: 2026-12-04 上游原文是「run `recalc.py` first」，本机没有 soffice 跑不了，改为本机可行的读回自检。 -->
  刚写完的文件里只有公式字符串、没有缓存值，所以任何按缓存值读的方式都得到 `None`。
  本机没有 LibreOffice，无法靠引擎重算填缓存 —— **正确的做法是重开产物做结构核对**
  （公式字符串在不在、引用范围对不对、有没有 `#REF!`/`#NAME?` 的静态痕迹），
  并把「缓存值需在 Excel / WPS 打开后自动生成」写进交付说明。**不要自己算好再写死值**
  （见上条「Use formulas, never hardcoded results」）。
  （顺带一提：公式结果为 `""` 的格子同样读回 `None`，别把它当缺失。）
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

<!-- nextclaw-mod: 2026-12-01 与文首口径同步：删除「preinstalled — install only if an import fails」断言。
     pandas/markitdown 随包 python 未装；openpyxl/xlsxwriter 等已带（清单 scripts/python-skill-requirements.json）；
     不得现场 pip install（客户端常离线）。LibreOffice 本机没有，见「公式重算：这条路是死的」。 -->

随包 python（`resources/python-win/python.exe`，安装后 `<app>/resources/python-win/python.exe`）已带
`openpyxl` 3.1.5、`xlsxwriter` 3.3.1、python-docx、python-pptx、lxml、pdfplumber 等（钉住清单：仓库
`scripts/python-skill-requirements.json`）。**`pandas`、`markitdown` 未预装**：需要时先用随包 python
`find_spec` 探测再决定，不得假设存在，**不要现场 `pip install`**。import 失败先确认用的是随包 python
而非系统 python。LibreOffice（`soffice`）本机不可用，公式缓存值口径见「公式重算：这条路是死的」。

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `openpyxl` / `pandas` / `markitdown` / LibreOffice 都已装好。<!-- nextclaw-mod: 2026-12-01 更正旧版「本客户端一个都没有」：随包 python 实测已带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包（清单 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；pandas / markitdown / LibreOffice 确实没有，且客户机常离线装不上（`pip install` / `apt-get` 均不可用）。 -->实测口径：**随包 python 有 openpyxl / xlsxwriter 等，没有 pandas / markitdown / LibreOffice**，缺的在客户机上装不上。下面写清死路与替代路径。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Excel.Application` / `Word.Application` / `PowerPoint.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Excel 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的工作簿和未保存改动全部丢失。

正确做法：

- <!-- nextclaw-mod: 2026-12-01 原「改文件内容用 xlsx（SheetJS）」一刀切改为分流：社区版 xlsx ^0.18.5 无样式能力，编辑已有文件全量重写丢样式/公式/私有部件。 -->改文件内容按「SheetJS 与 Python 的分流」节走：纯数据从零新建可用 `xlsx`（SheetJS）；**涉及样式或编辑已有文件必须走随包 Python（openpyxl / xlsxwriter）**。两条路都不需要 Excel 运行。
- 真需要 COM 时：只对你打开的那个工作簿调 `Workbook.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')` 探测，已存在实例时只操作自己的工作簿。
- **多子代理/多任务并发期间例外**：共享实例（含 KET/WPS）会被并行会话同时操作，一方崩溃/关簿殃及另一方（E2 真实事故：0x800706BA 五连崩）。并发时改用 `New-Object -ComObject` 新建私有实例，仍只 `Close()` 自己的工作簿、不写 `Quit()`。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 环境：先跑预检，不要照抄清单

<!-- nextclaw-mod: 2026-12-04 重写本节，删除手工维护的「本机实测可用/不可用」快照表。
     原因：该表在 2026-11-27 与 2026-12-01 两次被环境变化打脸（pandas 先说可用后说未装、
     Pillow 在不同运行时上结论相反），每次都要回改文档。preflight.py 每次现算，
     输出的 available 字段才是权威。表会过期，预检不会。 -->

改任何代码前先跑一次，**以其 JSON 输出为准**，不要自行多轮探路：

```bash
"$PY" "$SKILLS_ROOT/office-base/scripts/preflight.py" --json
```

判读方式：

| 字段 | 用途 |
|---|---|
| `python_modules[<解释器>][<模块>].available` | 该解释器上这个包能不能 import |
| `recommended_python_for` | 哪个解释器带这个模块（**直接给出路径，用那个解释器调用**） |
| `node.modules` | `xlsx`(SheetJS) / pptxgenjs / jszip / sharp / react 的 `require` 实测 |
| `system` | `soffice` / `msedge` / `pdftoppm` / 三套 Office COM 注册表 |

- **任一解释器可用即算可用**，用 `recommended_python_for` 给的那条路径调用；
  只有全部解释器都缺，才走替代路径。
- **不要裸 `python`**（PATH 上可能是别的解释器）。**系统 python 缺包不代表随包 python 缺包。**
- **不要现场 `pip install` / `npm install`** —— 客户机常离线。
- `available:false` 时按替代路径走（见「公式重算：这条路是死的」与「校验替代」）。

**已知的固有限制**（这些不随环境变，可以写死）：

- **`soffice` / LibreOffice 在客户机上不存在，且装不上** —— 所以 `recalc.py` 这条重算路径
  恒不可用，公式缓存值只能靠 Excel / WPS 打开时生成。见「公式重算：这条路是死的」。
- **`markitdown` 未预装**，需要时用 openpyxl 自己读。
- **`pandas` 不在随包依赖清单里**，用前必须按预检结果判断，缺时改走 openpyxl 逐行读写。

### 改已有 xlsx：先探查，再动手（强制）

<!-- nextclaw-mod: 2026-11-27 新增强制条款。实测事故：WPS 表格用 DISPIMG 公式 +
     全局 xl/cellimages.xml 存单元格图片，openpyxl wb.save / SheetJS writeFile 全量重写后
     738 张图全部消失，图片列退化成 #NAME? / #REF!，产物直接报废。
     这类风险**在文件里看不出来**（图片不在 cell 里，而在独立 part 中），必须先用
     xlsx_probe.py 探查计数，保存后再用 content_assert.py --baseline 比对，
     否则「看起来正常」的产物其实已经丢了一半内容。 -->

凡**编辑 / 清洗 / 筛选已有 `.xlsx`**，第一步（写任何代码之前）必须探查。

<!-- nextclaw-mod: 2026-11-27 解释器变量沿用文末 content_assert 示例的 `"$PY"` 写法；
     若当前环境只注入了 `$PYTHON`，同义替换即可 —— 两者都指客户端默认 python-win 解释器，
     不要退化成裸 `python`（PATH 上那份没有 openpyxl/pandas）。 -->

```bash
# 1) 探查：先看清包里有什么，warnings 非空即有 WPS 私有图片风险
"$PY" "$SKILLS_ROOT/office-base/xlsx_probe.py" "E:/path/in.xlsx"
```

输出单行 JSON：`file` / `parts` / `sheets` / `cellimages_part` / `dispimg_cells` /
`media_count` / `drawings_count` / `charts_count` / `warnings`（中文警告串数组）。
`EXIT=0` 正常（含「有风险」，风险看 `warnings` 内容不看退出码）；`EXIT=1` 文件不可读。

判读规则：

- **`warnings` 非空**（`dispimg_cells` > 0 或 `cellimages_part` 存在，即 WPS 私有图片）：
  **禁止** `openpyxl` 的 `wb.save()`、**禁止** SheetJS 的 `XLSX.writeFile()` —— 两者都是
  全量重写，只保留自己认识的部件，`xl/cellimages.xml`、DISPIMG、media 全部丢失。
  正路只有两条：
  1. 走**应用内编辑器 MCP**（`lobster-excel`，硬前提见下一节：文件必须已在应用内打开）；
  2. **zip 级只增不改** —— 只往包里加新 part 或改目标 sheet XML，绝不重打包整个工作簿。
     （不是让你自己写 PowerShell 拆 zip，那被**下一节**明令禁止；此路仅在确有必要且能保证
     其余 part 字节不变时使用。**可抄的实现见下下节「zip 级只增不改：多 sheet 编辑的
     保 part 实现」**，含 `write_package()` 与必动的 part 清单。）
- **`warnings` 为空**也**建议**跑门禁兜底：`drawings_count` / `charts_count` 非 0 时，
  全量重写同样会丢绘图锚点与图表（见「openpyxl gotchas」中「Saving an upload drops its
  text boxes, shapes and slicers」）。
- 只要动过文件，交付前必须门禁：

```bash
# 2) 门禁：相对原文件，media / cellimages / drawings / charts 只增不减
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" "E:/path/out.xlsx" --baseline "E:/path/in.xlsx"
```

相对 `--baseline` 指定的原文件，`media` / `cellimages` / `drawings` / `charts` 四类计数
**只增不减**；任何一类减少即 `EXIT=1`。**`EXIT` 非 0 不得交付**，先回退到保 part 路径重做。
本条可与第 4 道门禁叠加，一次调用同时校验结构完整性与标题：
`--expect-title "首 sheet 标题片段"`（口径见下文「上游脚本与文档的可用性说明」）。

> 与既有条款的关系：本节是「不要原地覆盖用户源文件」的**前置检查**——覆盖保护防的是
> 「写坏源文件」，本节防的是「另存的新文件已经丢内容」。两道都要过。

### zip 级只增不改：多 sheet 编辑的保 part 实现

<!-- nextclaw-mod: 2026-12-03 新增。E2 跑次（12-03 14:16）实测：模型自行发明了这个模式，
     30 分钟交付 4 轮文件，300 张产品图 **300/300 字节一致**、原始两个 sheet 字节不变、
     R2→R3 仅 4 个部件变更，Excel 真机重算通过。但这是模型临场想的 —— 换模型很可能退回
     openpyxl 全量重写、把 300 张图全丢掉。这里把它固化成可抄的实现。 -->

上一节说「zip 级只增不改」但只给了一句话。**它的具体做法就是本文这一段**——
`openpyxl` 保存必然丢 DISPIMG，那就绕开它：**以原文件为 zip 底，只替换需要改的 part 字节，
其余 part 原样复制（连 `ZipInfo` 元数据一起）**。

**核心函数（直接抄，不要重写）**：

```python
import zipfile
from copy import deepcopy

def write_package(base: Path, output: Path, replacements: dict[str, bytes]) -> None:
    """以 base 为底包，用 replacements 覆盖指定 part，其余字节原样复制。
    replacements 里不存在于 base 的 key 视为新增 part。"""
    if output.exists():
        raise FileExistsError(f"拒绝覆盖已有交付文件: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(base, "r") as zin, \
         zipfile.ZipFile(output, "w", allowZip64=True) as zout:
        original = set(zin.namelist())
        for info in zin.infolist():
            # 关键：复用原 ZipInfo，保留时间戳/压缩方式/属性；
            # 用 writestr(name, data) 会重置元数据，某些校验器会因此报包损坏。
            zout.writestr(deepcopy(info), replacements.get(info.filename, zin.read(info.filename)))
        for name, data in replacements.items():
            if name not in original:          # 新增 part
                zout.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED)
```

**为什么必须这样写**（每条都是实测踩出来的）：

| 做法 | 后果 |
|---|---|
| `openpyxl.load_workbook()` + `wb.save()` | `xl/cellimages.xml` 整个 part 消失，DISPIMG 全部退化成 `#NAME?`，300 张图归零 |
| `zipfile.ZipFile(...).writestr(name, data)` | 元数据被重置，部分校验器判「包损坏」；必须传 `ZipInfo` 对象 |
| 用 `shutil.copy` 复制整包再改 | 无法只改单个 part，只能整包重写 |
| 自己用 PowerShell `System.IO.Compression` 拆包 | **明令禁止**（见上一节），手工会丢样式/公式缓存 |

**多 sheet 新增要动的 part 清单**（少一个就打不开或丢内容）：

```
[Content_Types].xml               # 新增 sheet 必须声明 Override，否则 Excel 报错
xl/workbook.xml                   # <sheets> 加 <sheet name shetId r:id>
xl/_rels/workbook.xml.rels        # 加 relationship 指向新 sheet
xl/worksheets/sheetN.xml          # 新 sheet 本体
xl/worksheets/_rels/sheetN.xml.rels  # 若新 sheet 有 drawing，指向它
xl/drawings/drawingN.xml          # 图表锚点（复制原 drawing 改引用）
xl/drawings/_rels/drawingN.xml.rels  # 指向 chart
xl/charts/chartN.xml              # 图表本体
xl/styles.xml                     # 新单元格样式（如汇总行的数字格式）
```

**三条硬纪律**：

1. **改哪个 part 就只放哪个进 `replacements`**。不要为了省事把「读出来又写回去」的 part
   塞进去——字节相同也白占，还会掩盖真实变更范围。E2 的 R2→R3 只动了 4 个 part
   （`workbook.xml` / `sheet3` / `sheet4` / `chart2.xml`），这就是正确粒度。
2. **公式的 `<v>` 缓存必须一起写**。zip 级替换不经过 Excel 计算引擎，只写 `<f>` 不写 `<v>`，
   `data_only=True` 读出来是 `None`，`pandas` / 预览器全部空白。要么自己算好填 `<v>`，
   要么交付前用真 Excel 重算一次（见「公式重算」节）。
3. **交付前必跑门禁**，这是唯一能证明「没丢内容」的手段：

```bash
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" "E:/path/out.xlsx" --baseline "E:/path/in.xlsx"
```

**验证清单（E2 实测口径，逐条可复现）**：

```python
# 1) 原始 sheet 字节不变
zipfile.ZipFile(tgt).read("xl/worksheets/sheet1.xml") == zipfile.ZipFile(src).read("xl/worksheets/sheet1.xml")
# 2) 媒体文件逐个 md5 一致（E2 实测 300/300）
# 3) cellimages.xml 与 _rels 字节一致（DISPIMG 机制完好）
# 4) 真 Excel 重算：B3 总数、各品牌数量/均价与源数据独立复算一致
```

> **判断依据**：`content_assert.py --baseline` 四类计数只增不减 + 上面第 1/2/3 条字节比对，
> 全部通过才算保 part 成功。只看「文件能打开」不算——丢图的文件照样能打开。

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
- 正确做法：要么请用户在应用内打开该工作簿后再走 MCP，要么按上节「改已有 xlsx：先探查，
  再动手」降级 —— 但降级不等于可以全量重写：`warnings` 非空时 `openpyxl` / SheetJS 的
  保存同样丢图片，只能走保 part 路径，且保存后必须 `content_assert.py --baseline` 过门禁。
- **禁止自己写 PowerShell / `System.IO.Compression` 拆 OOXML zip 改表**。那等于手工重写
  工作簿，丢样式、丢图片、丢公式缓存，且绕过下面全部读回自检 —— 本轮就是这么翻车的。
  （探查条款里的「zip 级只增不改」不是这个意思：它只改目标 sheet XML、其余 part 字节不动，
  且必须过门禁；手工重打包整个包仍然禁止。）

> **两者怎么区分**（容易混，一句话记）：**zip 级只增不改 = Python `zipfile` 按 part 复制、
> 复用原 `ZipInfo`、只替换点名的那几个 part，且过 `content_assert.py`**；
> **禁止的是 PowerShell 手搓 zip 条目或整包重新压缩**。前者其余 part 字节可证不变，
> 后者无法证明。实现见上面「zip 级只增不改：多 sheet 编辑的保 part 实现」。

### 编辑器路径失败时的兜底交付（强制）

<!-- nextclaw-mod: 2026-11-30 新增。真实评测事故（B3 题）：编辑器路径报
     「No Excel editor is handling this file」后，模型用 Copy-Item 把上一题（B1，技能链路径）
     的产物复制成本题交付物，回复里声明 N/A，但文件名、声称路径、实际内容三者互不一致 ——
     用户拿到名为 B3 产物的文件，内容却是 B1 的副本，文件名层面零标识。
     「兜底」本身可接受（总比不交付强），「冒充」不可接受。以下四条是硬约定，不是倡议。 -->

编辑器路径（`lobster-excel` MCP / 应用内 Univer 编辑器）不可用，或用尽上一节允许的
重试与降级后仍无法在该路径产出时，**允许**改走其他链路（openpyxl 保 part、zip 级只增不改、
从零重建等）交付。但兜底产物必须满足下列四条，缺一条即**交付不合格**。

**1. 文件名必须带 `_fallback` 标识。** 兜底产物不得占用正常交付物的文件名；
`<原名>_fallback.<扩展名>`（如 `Q3销售分析_fallback.xlsx`）。同目录已有同名文件时
追加序号（`_fallback-2`），不得覆盖既有产物。目的只有一个：**在文件名层面就能看出
这不是编辑器路径的产物**，无需打开文件、无需读回复。
禁止把兜底产物存成正常名字再用回复「补一句说明」——回复会先于文件被遗忘。

**2. 回复首行必须声明。** 回复的**第一行**写清三件事：本文件非编辑器产物、实际走的是哪条
路径、为什么降级。格式固定，不得后置到正文中段或末尾：

```
【兜底交付】本文件非编辑器路径产物，实际经 <保 part 重写 | zip 级只增不改 | 从零重建> 生成；
降级原因：<编辑器桥接无应答 / 60s 超时 / 文件未在应用内打开>。
```

「降级原因」必须具体到可复核的事实，不许写「环境限制」「不可用」这类空话。

**3. 路径必须字面一致。** 交付物实际落盘路径与回复中声称的路径必须**逐字符相同**。
禁止跨任务、跨产品目录复制已有产物充当本题交付物；禁止在回复里声称
`E:/.../B3.xlsx` 而文件实际来自 `E:/.../B1.xlsx` 的副本。交付前用同一路径字符串
**读回一次**产物（见「校验替代」），确认存在且内容属于本题。

**4. 语义差距过大时，允许拒绝交付。** 若用户要的是「在编辑器里改这个已打开的文件」，
而兜底只能「按另一条链路重做一份」，两者在**结构保真**（WPS 私有图片、DISPIMG、
绘图锚点、公式缓存）或**就地编辑语义**上差距不可接受时，**允许不交付文件**，
改为说明：哪条路径不可用、为什么、有哪些选项（请用户在应用内打开后重试 /
接受一份从零重建的近似产物 / 提供原始数据另做）。拒绝交付要说清取舍，不是静默失败。

#### 正例

```
【兜底交付】本文件非编辑器路径产物，实际经 保 part 重写 生成；
降级原因：lobster-excel 桥接无应答，excel_read 连续超时 60s，文件未在应用内打开。
交付路径：E:/N-log/out/Q3销售分析_fallback.xlsx
```

产物即落在该路径，文件名带 `_fallback`，`content_assert.py --baseline` 已过门禁。

#### 反例（禁止复现）：复制上一份产物改名为本次交付

- 用 `Copy-Item` 把上一题（B1）产物复制成本题交付物。
- 回复里以本题产物名声称交付（如「B3 交付：`…/本题产物.xlsx`」），**首行**却是任务说明，
  N/A 声明埋在中段。
- 文件名、声称路径、实际内容三者不一致，且**文件名层面没有任何兜底标识** ——
  用户以为拿到的是 B3 产物，打开是 B1 的副本。

反例的每一处都违反上面的约定：第 1 条（无 `_fallback`）、第 2 条（声明未居首）、
第 3 条（声称路径与实际来源不一致）、第 4 条（该场景本应评估是否拒绝交付而非硬凑）。

### SheetJS 与 Python 的分流（纯数据新建可用 Node；样式 / 编辑已有必须 Python）

<!-- nextclaw-mod: 2026-12-01 改写原标题「用 Node + SheetJS，不要用 Python」的一刀切锁死。
     事实依据：SKILLs/xlsx/package.json 只有社区版 xlsx ^0.18.5，**无样式能力**——不能写字体、
     填充、边框、数字格式、列宽行高、冻结窗格、合并单元格样式。原一刀切把模型锁死在无样式的
     SheetJS 上，凡版式需求必然不合格。改为分流：纯数据从零新建仍可用 SheetJS（下方示例保留）；
     凡涉及样式或编辑已有文件，必须走随包 Python + openpyxl / xlsxwriter。
     保留 2026-11-27 的两条正确约束：本节示例只适用于从零新建；禁止 XLSX.writeFile() 覆写已有文件。 -->

**分流规则（先判任务再选工具）：**

- **从零新建纯数据工作簿**（无版式要求，只要数据网格 / 公式字符串）：可用 Node + SheetJS，见下方示例。
- **凡涉及样式** —— 字体、填充、边框、数字格式、列宽行高、冻结窗格、合并单元格 ——
  **必须走 Python**：**从零带样式新建用 `xlsxwriter`**；**编辑已有文件用 `openpyxl`**
  （`load_workbook` 读改写，保既有样式与公式；WPS 私有图片风险仍受「改已有 xlsx：先探查，再动手」节约束）。
  两者都用**随包 python**（`resources/python-win/python.exe`，见文首依赖口径）。
- **社区版 `xlsx` ^0.18.5（本技能 package.json 唯一依赖）无样式能力**：写不了上述任何一项。
  用它交付带版式要求的工作簿必然不合格，不要尝试。
- **禁止 `XLSX.writeFile()` 覆写已有文件**（全量重写丢样式 / 公式 / 私有部件），此禁令不变。

> **⚠️ 限定：下方 SheetJS 示例只适用于从零新建纯数据工作簿。** <!-- nextclaw-mod: 2026-11-27 新增限定。
>      实测依据：SheetJS 0.18.5 用 `XLSX.readFile` 读入含 `xl/cellimages.xml` 的 WPS 包，
>      再 `XLSX.writeFile` 写出后，该 part 与整个 `xl/media/` 全部消失，DISPIMG 公式退化为
>      `#NAME?`；样式、图表、绘图锚点同样不保留。-->
> 编辑**已有**文件时**禁止** `XLSX.writeFile()` 全量重写。改走应用内编辑器 MCP、
> openpyxl 读改写（先探查），或按「改已有 xlsx：先探查，再动手」的保 part 路径。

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

### 数据清洗前的类型审计

<!-- nextclaw-mod: 2026-11-27 新增（P3）。上游只要求「文档化假设」，没要求审计被排除的行。
     本轮教训：清洗时 dropna 顺手去掉几十行，交付只说「清洗后行数」，用户无法复核。
     清洗的每一步都必须是别人能重放的。 -->

清洗 / 筛选 / 排除行之前，先看清每列到底是什么类型，并把分布写进回复：

```python
import openpyxl, collections
wb = openpyxl.load_workbook('in.xlsx', data_only=True)
ws = wb[wb.sheetnames[0]]
rows = list(ws.iter_rows(values_only=True))
header, body = rows[0], rows[1:]
for j, name in enumerate(header):
    c = collections.Counter(type(r[j]).__name__ for r in body)
    print(f'{name}: {dict(c)}')      # 例：{'float': 888, 'int': 23, 'str': 4}
# 定位异常：空串 / None / 数字列里混入的 str / 表尾垃圾行
bad = [(i + 2, r) for i, r in enumerate(body)
       if any(v is None or (isinstance(v, str) and not v.strip()) for v in r[:len(header)])]
print('空值行:', bad[:10], '共', len(bad))
```

pandas 侧等价（<!-- nextclaw-mod: 2026-12-01 pandas 随包 python 未预装，本段仅在探测确认 pandas 存在时可用；缺 pandas 时用上面的 openpyxl 版本，不要现场 pip install -->先 `find_spec('pandas')` 探测确认存在再跑）：

```python
import pandas as pd
df = pd.read_excel('in.xlsx')
print(df.dtypes.to_string(), df.notna().sum().to_string(), sep='\n\n')
print(df.map(type).apply(lambda s: s.value_counts()).to_string())  # 逐列 dtype 明细
```

报告要求：

- 写出每列分布（`888 float / 23 int / 4 str` 这种形式），不要只写总行数。
- 显式点名异常：空串、`None`、混合类型列、表尾垃圾行（合计行/备注行被当成数据）。
- **排除规则写进回复**（或落在产物单元格备注里）：按什么条件排除、排除了多少行、为什么。
- 不许「静默排除碰巧一致」—— 结果对上了不代表清洗过程正确。
  与「Requirements for every output」中「清洗 / 筛选 / 排除行必须可审计」一条呼应。

### 上游脚本与文档的可用性说明

<!-- nextclaw-mod: 2026-12-04 精简本节：删掉「哪个包可用/不可用」的论断（那属于环境事实，
     以 preflight.py 输出为准，见「环境：先跑预检」）。本节只保留「上游脚本的行为与
     本仓替代」——这些是固定事实，不随环境变。
     历史教训：本节曾三次写错可用性结论（「validate.py 跑不起来」「openpyxl 仅随包有」
     「pandas 两份都未装」），每次都导致模型放弃正路、自写 PowerShell 拆 OOXML zip。 -->
- **校验** —— 用 `$SKILLS_ROOT/office-base/validate.py`（xlsx 分支做 XML 良构检查，
  并**明示未做 XSD 校验**）+ `content_assert.py`。上游 `scripts/office/validate.py` 保留但不推荐。
  <!-- nextclaw-mod: 2026-11-27 第 4 道门禁 --expect-title 对 xlsx 的口径说明（实测假阴性修复）：
       xlsx 的开头文本按「工作簿 sheet 顺序 + 行列序」取（首 sheet 通常是总览，不是明细），
       与 docx 取首段同理。多 sheet 工作簿传首 sheet 标题片段（如「销售分析报表」），
       不要传只出现在后面 sheet 的词（如「单价」在单价明细表）——那会按串写误杀真品。
       旧实现只读 sharedStrings，xlsxwriter 产物无该 part 时恒空串误报，已修。 -->
  多 sheet 工作簿跑标题断言时，`--expect-title` 传**首 sheet（总览）的标题片段**：
  `"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.xlsx --expect-title "销售分析报表"`
- **`scripts/recalc.py` 本机恒不可用** —— 它依赖 `soffice`，而客户机上没有 LibreOffice 且装不上。
  **这不影响写公式**：派生列照样写公式，只是缓存值要等 Excel / WPS 打开才生成。
  见「公式重算：这条路是死的」。
- **上游 openpyxl 示例可以照用** —— 只需用预检给出的那个解释器路径调用，不要裸 `python`。
- **上游 pandas 示例要先探测** —— `pandas` 不在随包依赖清单里，缺时改走 openpyxl 逐行读写。
- **SheetJS 只用于「从零新建纯数据工作簿」** —— 社区版无样式能力；openpyxl / SheetJS 的
  「全量重写」都保不住 WPS 私有部件，编辑已有文件前先看「改已有 xlsx：先探查，再动手」。

### 插图 anchor：必须 oneCellAnchor + 显式 ext（禁止裸 twoCellAnchor）

<!-- nextclaw-mod: 2026-12-02 F-07 新增。C3 评测实证：xlsxwriter 默认插图写
     twoCellAnchor 且无 xdr:ext（产物实测 twoCell×10 / ext×0），图片尺寸由 from/to
     两个单元格锚点推导——用户改列宽/行高，图片跟着拉伸变形。object_position:1
     只防 UI 手动拖拽，防不住行列尺寸变化。修复脚本 scripts/fix_image_anchors.py
     把无 ext 的 twoCellAnchor 原位转为 oneCellAnchor + 显式 ext（尺寸优先取
     pic/spPr/a:xfrm/a:ext 的生成器设计值，无则按当前行列尺寸反算），幂等、
     只改 drawings part、默认另存不覆盖源。 -->

**插图必须带显式尺寸（`xdr:ext`），禁止裸 twoCellAnchor。** 裸 twoCellAnchor 的宽高由
行列尺寸推导，用户改列宽即拉伸——这是「产物本体渲染门禁」里「插图变形」缺陷的结构性来源。

- **openpyxl 路径天然满足**：`ws.add_image()` 写的就是 oneCellAnchor + ext，无需后处理。
- **xlsxwriter 路径生成后必跑**（`insert_image` 默认写裸 twoCellAnchor）：

```bash
"$PY" "$SKILLS_ROOT/xlsx/scripts/fix_image_anchors.py" --input out.xlsx
# 默认另存 out_anchored.xlsx（不覆盖源）；--output 可指定路径。
# 输出 JSON：converted / already_ok / changed_parts；幂等，重跑 converted=0。
```

- 脚本只处理图片锚点（`xdr:pic`）；图表/形状（`xdr:graphicFrame` / `xdr:sp`）保持原样。
  已有显式 ext 的锚点一律不动（幂等）。转换后交付的是 `_anchored` 件。
- 验收口径：产物 drawings XML 里图片锚点为 oneCellAnchor 且带 `ext cx/cy`；
  改列宽 ±30% 后 ext 不变（2026-12-02 fixture 实测通过，见 `.dev-tmp/f07_anchor_fixture.py`）。
- 本脚本是 zip 级只改 drawings part 的后处理，其余 part 字节不动；对含 WPS 私有图片
  （DISPIMG/cellimages）的包同样安全，但「改已有 xlsx：先探查，再动手」节的探查与
  `content_assert.py --baseline` 门禁不豁免。

### 版式签名：`signatures/general-sheet.json`（QA 断言基准）

<!-- nextclaw-mod: 2026-12-01 新增引导小节。general-sheet.json 已随包存在（版式签名），
     但正文此前只在字体条款处顺带链接过，没有说明它是 QA 断言基准、要先读再写。 -->

本技能自带 [`signatures/general-sheet.json`](signatures/general-sheet.json)：通用表格的**结构化版式签名**，
是版式取值与 QA 断言的基准。字段覆盖 `fonts`（中文微软雅黑 11pt / 西文数字 Arial）、`body`、
`heading`（表头加粗 + F2F2F2 底）、`table`（关网格线、隔行底纹 F7F9FC、冻结首行、列宽 8–50 字符、
对齐与 number_format）、`figure`、`dataQuality`、`override`（既有文件约定优先）、`checklist`、`qaProfile`。

- **写版式代码前先读该 json 确认字段与取值，不要编造字段**；生成器按签名取值实现，交付前按 `checklist` 逐项自检。
- **override 优先**：编辑既有文件时以原文件约定为准，用户明确指定版式时以用户为准（签名只在新建且无用户口径时生效）。
- 观感项（字体 / 行高 / 截断）靠「产物本体渲染门禁」目检，签名 `qaProfile` 登记了三道结构门禁的口径。

#### 三条最常漏的签名项（只读本文不读 json 就会漏）

<!-- nextclaw-mod: 2026-12-02 新增。D7 跑次实测：模型读了本文件、没读 general-sheet.json 全文，
     结果 X3 网格线 / X5 隔行底纹 / X6 冻结首行三条全缺（其余 X1/X2/X4/X7 都过）。
     根因不是「不知道有签名」，而是「签名里这三项的具体取值没有出现在它读到的上下文里」。
     这里把取值 + 可直接抄的代码写死在正文，不再依赖模型去翻 json。 -->

签名里这三项各有明确取值，**新建工作簿且用户没指定版式时必须全部落地**。
下表右列是可以直接抄的代码（openpyxl 与 xlsxwriter 两条路径都给）：

| 断言 | 判据（OOXML） | 签名取值 | openpyxl | xlsxwriter |
|---|---|---|---|---|
| **X3 关闭网格线** | `sheet1.xml` 的 `sheetView/@showGridLines == "0"` | `table.showGridLines: false` | `ws.sheet_view.showGridLines = False` | `ws.hide_gridlines(2)` |
| **X5 隔行底纹** | 存在 `fgColor rgb` 含 `F7F9FC` 的 fill，且被偶数数据行引用 | `table.zebraFill: "F7F9FC"` | `PatternFill("solid", fgColor="F7F9FC")` 逐行交替 | `fmt_zebra = wb.add_format({"bg_color": "#F7F9FC"})` 逐行交替 |
| **X6 冻结首行** | `<pane ySplit="1" topLeftCell="A2" state="frozen"/>` | `table.freezeHeaderRow: true` | `ws.freeze_panes = "A2"` | `ws.freeze_panes(1, 0)` |

**多级表头**冻结到表头最后一行之下（两行表头 → `freeze_panes = "A3"`），不是一律 `A2`。

落地模板（openpyxl，逐行交替底纹 + 关网格 + 冻结，一次写完）：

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

**判定顺序很重要**：`zebra` 用 `r % 2 == 0`（r 从 2 起，即第 1 条数据行不打底纹）。
若从第 1 条数据行就开始打底纹，X5 的「被偶数数据行引用」判据会对不上——
判据看的是**工作表行号**（表头是第 1 行，第一条数据是第 2 行）。

xlsxwriter 路径同样是三行：

```python
ws.hide_gridlines(2)                                   # X3
ws.freeze_panes(1, 0)                                  # X6
fmt_zebra = wb.add_format({"bg_color": "#F7F9FC", "font_name": "微软雅黑", "font_size": 11})
# 数据行逐行：if r % 2 == 0: ws.write_row(r - 1, 0, row, fmt_zebra)
```

**这三项都不受「用户指定版式」影响吗？** 受影响。用户明确说「要显示网格线」「不要冻结」
「不要隔行色」时，按用户来（`override.userSpecWins`）。用户没说就必须落地——
这是「没说」不是「不要」，签名默认值生效。

**改既有文件时不适用**：既有工作簿沿用其原有约定（`override.existingFileConventionsWin`），
不要因为签名要求关网格线就把用户原有文件的网格线关掉。判据看 `sheet_view.showGridLines`
原值——它是什么就保持什么。

#### 交付前跑版式门禁（X1–X7，可执行断言）

<!-- nextclaw-mod: 2026-12-02 新增（P2/D7 签名消费补全）。此前 xlsx 的版式取值
     只有散文描述、没有任何代码门禁，D7 里 X3/X5/X6 三项缺失无人发现——「写了规则
     但没写检查」等于没写。本门禁与 docx 的 assert_layout.py 并列，是 xlsx 侧的第 5 道门禁。 -->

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
