---
name: xlsx
description: "Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .xltx, .csv, or .tsv file (e.g., adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources; or convert between tabular file formats. Trigger especially when the user references a spreadsheet file by name or path — even casually (like \"the xlsx in my downloads\") — and wants something done to it or produced from it. Also trigger for cleaning or restructuring messy tabular data files (malformed rows, misplaced headers, junk data) into proper spreadsheets. The deliverable must be a spreadsheet file. Do NOT trigger when the primary deliverable is a Word document, HTML report, standalone Python script, database pipeline, or Google Sheets API integration, even if tabular data is involved."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# XLSX creation, editing, and analysis

> **路径优先级（证据受限，勿扩大承诺）**：`excel_read → excel_edit` **不是所有已有 XLSX 的通用首选**，也不承诺全簿格式、图表或未触碰内容无退化。目标打包 App 的 Excel 端到端尚未验收；现有 `excel-validation` 证据仅来自真实仓库的 Univer headless 引擎/tracker/exporter，不能冒充目标打包宿主验收。仅在**简单、独立的数值／公式／基础格式**改动（不涉及图表数据源、公式驱动图表缓存或未验收结构），且 `excel_read` 实际可编辑接管、目标操作在 `excel_edit` 真实枚举内时，才可选用 live；必须按实际返回并读回核对，不把 headless 证据写成打包验收。仅符合通道规则且本可且本应尝试 live、却因非保护性原因无法由 live 完成同一目标时，才叫 **allowed fallback**；成功 live 自动保存与按规则选择的 **planned 文件级**正常命名输出均不标 fallback。文件级写代码前先探查，WPS 私有图片保护红线不变；并发／共享实例占用仍是真风险，遇 in-use／busy／超时按真实错误核对，不盲重试。
>
> **已知图表限制（仅有 Univer headless 证据）**：现有 `excel-validation` 的 headless 复现中，改被图表引用的数据或公式后底层公式缓存会刷新，但三张图的 `chart*.xml` 数值缓存仍为旧值（原始 ZIP/OOXML 与 openpyxl 独立核验确认；文件保留 `fullCalcOnLoad=1`，真实 Excel/WPS 打开后是否重绘未验收）。此类任务默认走 **planned 文件级路线**，先按「改已有 xlsx（文件级路径）：先探查，再动手（强制）」探查，再选能保住图表等部件的实现，并按目标核对图表缓存／保真；没有可验证方法时如实说明限制，不得声称 live 已刷新图表。数据验证（DV）、条件格式（CF）、筛选、合并、冻结跟随等结构不承诺 live 后全部保留。仅有 headless 证据的插入行／列／重命名还发现：插入行后 DV／CF／筛选／批注及图表锚点会跟随，但冻结 `ySplit` 未随表头下移；插入列后 DV／CF／筛选跟随，但依赖列位置的 VLOOKUP 业务结果可能变化（样本 `54→华东`）、新列宽轻微取整；重命名保留主要结构，却丢失 `docProps/app.xml` 的辅助元数据。这些风险已登记，相关结构编辑默认 planned 文件级，以实际保留与业务读回为准；不能宣传为无损或所有公式结果不变。
> <!-- 历史观察（特定环境，不构成通用首选或保证）：曾出现「编辑器路线单任务反复崩溃 vs zip 级零崩溃」，具体时长与次数属该次环境特有，不作为通用阈值；编辑通道以上面的证据受限口径与 MCP 节为准。 -->

> **环境判定先跑预检（F-09，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；模块可用性看 `recommended_python_for`（任一解释器带该模块即可用，用对应 python 路径调用）；仅当所有解释器都缺才走替代路径，不现场 pip/npm install。
> <!-- nextclaw-mod 2026-12-02 E3 教训：%APPDATA% 运行时缺 openpyxl ≠ 环境没有 openpyxl——
>      安装目录 resources/python-win 才带全套业务包，旧 preflight 发现不到它，模型误降级
>      SheetJS 丢了筛选。新 preflight 已补安装目录发现 + recommended_python_for 推荐。 -->

> **先定回复形态，再选表格工具（格式闸）**：先过强制任务闸（要求提取、逐条核对、响应矩阵、合规审查等强制任务仍先走 `requirements_*`），再确认用户要的是**对话答复**还是 **XLSX 文件**，最后才判任务族。格式只决定交付载体，不决定是否必须产出文件：只要文字回复且没有文件诉求，直接在对话中回答，不创建占位 `.xlsx`；不要因为内容像表格、报表、清单、合同或演示就自动落盘。确实需要文件时按用户指定格式交付：指定 XLSX 就用 XLSX；未指定格式按跨格式规则默认 DOCX，不凭内容体裁自行推定要 XLSX。像「把这页数据整理成表格回复」这类纯文字诉求，按用户需要的对话形态处理，不自动写文件。

| Task | Approach |
|---|---|
| **从零新建：纯数据 / 清单 / 公式**（不需要底纹、字体、冻结、列宽、表头样式、图表等版式） | `openpyxl` 或 Node 社区版 `SheetJS` 均可；按环境预检、已有依赖与任务是否需要打开即计算等选择，无需为纯数据强制安装或切换运行时。**SheetJS 社区版不支持样式、版式、图表**，有这类要求转下一行；**不得用 `XLSX.writeFile()` 覆写已有工作簿**。 |
| **从零新建：需要样式 / 版式 / 图表**（底纹、字体、冻结、列宽行高、表头样式、图表等） | 以 `xlsxwriter` 为主：它是本技能已声明的依赖，先以 `preflight.py --json` 为准，确认当前可用且不现场安装。若预检表明当前环境确无该模块，按既有替代路径选用预检确认可用、且具备所需样式／图表写入能力的 `openpyxl` 等实现并说明限制，**不静默退回没有样式的纯重建**。`xlsxwriter` 只能创建新工作簿／新文件，**不能读取后修改已有 XLSX**。 |
| **编辑已有 `.xlsx` / `.xlsm` 等工作簿** | **按证据边界判断，不把 live 当通用首选**：目标打包 App 端到端尚未验收（现有仅为 Univer headless 证据）。仅**简单、独立的数值／公式／基础格式**，且 `excel_read` 实际可编辑接管、`excel_edit` 目标操作在真实枚举内时，才可选用 live；按实际返回与读回核对，不承诺全簿格式／图表无退化。**改图表数据源／公式**（headless 复现已独立确认底层公式缓存刷新但图表 XML 缓存仍旧）或涉及 DV／CF／筛选／合并／冻结跟随等未验收结构时，**默认 planned 文件级路线**并验证缓存与实际保留，不声称 live 已刷新。文件级路径（含正常 planned 与仅符合规则的 allowed fallback）、用户主动选择文件级或 live 不适用时，写代码前按「改已有 xlsx（文件级路径）：先探查，再动手（强制）」跑 `xlsx_probe.py`，再按 `warnings` 选择保图实现或满足条件的 `openpyxl` 路径；`warnings` 非空禁止会丢图的全量重写。`xlsxwriter` 禁止用于改已有文件；禁止 `XLSX.writeFile()` 覆盖已有工作簿。 |
<!-- nextclaw-mod: 2026-12-01 上游表内 pandas / markitdown 两行加探测前提：随包 python 未预装这两个包（见文首依赖口径），不得假设存在、不得现场 pip install。 -->
| **Bulk data** in or out | `pandas` (`read_excel`, `to_excel`) — **未预装，先探测再用**；缺时改用 `openpyxl` 逐行读写 |
| **Quick look** at a sheet | `markitdown file.xlsx` — **未预装，先探测再用**；缺时用 `openpyxl` 读回概览。`## SheetName` per sheet; reads `.xlsm` too. No cell coordinates, so don't plan edits from it |
| **Read** a model (formulas *and* values) | two `load_workbook` passes — see gotchas |

<!-- nextclaw-mod: 2026-11-27 初版；2026-12-17 随任务表拆分同步：
     原「Create or edit → openpyxl」混合行已拆为「从零新建纯数据」「从零新建带样式」「编辑已有工作簿」三行。
     xlsxwriter 只能从零新建，不能改已有文件；编辑已有工作簿按顶部证据受限规则判断：
     仅简单、独立的数值／公式／基础格式且实际可编辑接管、目标操作在真实枚举内时可选用 live（excel_read → excel_edit），
     并按实际返回与读回核对；图表数据源／公式及未验收结构默认 planned 文件级并验证缓存／保留。
     只有选择文件级路径（openpyxl 读改写 / zip 重构 / 脚本另存等，含正常 planned 与仅符合规则的 allowed fallback）才在写代码前跑
     `$SKILLS_ROOT/office-base/xlsx_probe.py` 探查；实际接管成功的 live 按真实返回判断，不需先解包探查，但不等于打包宿主验收。
     文件级探查若发现 WPS 私有图片（DISPIMG / xl/cellimages.xml），openpyxl 保存会丢图 —— 见
     「改已有 xlsx（文件级路径）：先探查，再动手（强制）」。 -->

<!-- nextclaw-mod: 2026-12-01 推翻上游「openpyxl, pandas, markitdown are preinstalled — do not run pip install first」的无条件断言。
     实测：随包 python（resources/python-win/python.exe）带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包
     （钉住清单见仓库 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；
     **pandas 与 markitdown 未预装**。评测 test 包曾因构建机残留缺失而缺 openpyxl，旧断言把 import 失败的模型
     误导去现场 pip install（客户端常离线，装不上）。改为实测口径 + 随包 python 权威发现路径。 -->
> **依赖不假设、不现场安装；以 `preflight.py --json` 的实测输出为准**（见下文「环境：先跑预检」节）。
> 判读三步：①看 `recommended_python_for.<模块>` 拿到**带该模块的解释器路径**，用它调用；
> ②**任一解释器有即算可用**，不是「默认那个必须有」；③只有全部解释器都缺，才走替代路径
> （`openpyxl` 逐行读写 / `xlsxwriter` / SheetJS），并如实报告缺了什么。
> **不要现场 `pip install`**（客户端常离线）。
> **系统 python 缺包不代表随包 python 缺包** —— 但也不必自己去猜哪份有，预检已经替你测完。

> Script paths below are relative to this skill's directory.
>
> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端执行引擎的 cwd 是用户工作目录，不是仓库根。凡指向技能目录的路径都要写成 `$SKILLS_ROOT/xlsx/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` 展开）。裸 `scripts/...` / `SKILLs/...` 只有 cd 到技能目录或仓库根时才成立。 -->

## 交付底线（任何通道不得跌破）

<!-- nextclaw-mod: 2026-12-01 W6 底线下沉：评测 D4c 事故——用户显式要求「正文 8pt、页边距 0」，
     模型绕开 office-routing 直接写脚本照做，零风险提示。底线规则此前只写在
     office-routing/SKILL.md §3.1b，模型不读 routing 就不知道底线。现把底线声明下沉到本技能自身：
     只读本文件也知道底线。口径与 docx / pptx 统一（与 office-routing §3.1b 同源）。
     结构底线各条为既有硬条款，原文保留在各自原节，本节只汇总引用、不重复改写。 -->

> **交付保真声明按作用域。** 检查项、触发时机与真实执行载体统一见 `office-base` 的「交付保真检查清单（按作用域）」，本文件不另抄一份清单。S1/S2/G/SIG 源自 DOCX 生成链路，不外推到 XLSX；XLSX 的产物本体强制渲染看图、探查与 warnings 判读、保 part／`content_assert.py --baseline`、公式重算、版式签名按本文件执行。交付说明与对话回复中的声明按 H-5 如实表述，只报告实际执行过的检查；过结构门禁不证明看过渲染观感。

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
  - 文件级脚本编辑既有文件不得直接覆盖源文件（默认另存）——见下方「不要原地覆盖用户源文件」条；在证据允许的简单独立改动范围内，经 `excel_read` → `excel_edit` 实际接管成功的 live 自动保存属正常交付，不在此限，也不标为兜底；不扩大为通用首选或全量保真承诺；
  - `media` / `cellimages` / `drawings` / `charts` 四类 part 只增不减，
    交付前必须过 `content_assert.py --baseline` 门禁。
    **完整判据与三条落地路径见「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」节。**

**用户显式要求跌破可读性底线（如「全部 6pt」「0 边距」）时：不得静默照做。**
必须①明确告知风险（不可读 / 印不出来）②给替代方案（9pt / 5mm 等最小可用值）③可询问用户确认。
用户被告知后仍坚持的，交付说明里写明风险；不得静默照做后声称「已按要求」。
「用户要求优先」不适用于底线维度。

## 轮次快照纪律（多轮修改同一交付物，每轮必守）

<!-- nextclaw-mod: 2026-12-01 初版下沉（B4 评测：三轮改同一 xlsx，R3 改名输出后 R1/R2 交付物全盘消失、无快照不可回滚）；
     2026-12-17 WP-04 收敛：完整规范统一见 office-base「轮次快照与历史保全（xlsx / docx / pptx）」，
     本节不再复制四条全文，也不另立旧的 `.r<N>.bak` 命名或清理许可。保留 XLSX 另存红线与 live 非兜底边界。 -->

多轮修改同一工作簿时（含首次助手写盘），每个交付写盘轮前按 `office-base` 的「轮次快照与历史保全（xlsx / docx / pptx）」保留写前快照，并在回复中逐轮给出实际路径；同轮多次调用不重复编号，轮次以该节为准；轮次定义、`.r0.bak`／`.rN.bak` 命名与冲突处理、既有备份不得覆盖、历史只增不删的完整纪律以该节为唯一规范源，本节不另写一套。

**另存红线不变（XLSX 专属边界）**：快照是轮次级的写前保护，不是运行时自动版本库或事务回滚，也不豁免「不要原地覆盖用户源文件」。**文件级脚本写入**默认另存新文件，快照不是直接覆盖用户原件的许可；用户明确要求文件级就地修改时，必须先备份且所用方法允许。在证据允许的简单独立改动范围内，经 `excel_read` → `excel_edit` 实际接管成功的 **live 原位自动保存**属正常交付，按真实工具结果与读回核对回报，不标 `_fallback`、不写【兜底交付】；它不扩大为所有已有工作簿的通用首选或全量保真承诺。按规则选择的 planned 文件级输出用正常文件名，也不因未用 live 而标 fallback。WPS 私有图片、保 part 与公式重算等 XLSX 专属保护不因快照或降级而放宽。

<!-- 专属边界仍有效：B4 只说明不保留历史会丢交付物；它不授权文件级脚本覆盖用户原件。xlsx 的 `openpyxl` 全量重写风险与 WPS 私有图片保护仍见「不动原始数据」及「openpyxl gotchas」。 -->

## 「不动原始数据」= 范围外 sheet 字节级不动

<!-- nextclaw-mod: 2026-12-04 S-01 判据单点定义。此前「只增不减 / 不得全量重写」
     这条判据在文件里被复述了 12 次（Requirement / 探查 / SheetJS 分流 / gotchas /
     zip 级实现 / 兜底交付 …），改一处要改 12 处，且没有一处是「定义」。
     现在在这里给出唯一完整定义，其余位置只引用本节。 -->

**本节是「保 part」类判据的唯一完整定义。** 后面各节只引用，不再重述。

**判据（三条同时成立才算合格）**：

1. **范围外必须字节不变。** 任务限定修改范围（如「只改汇总」「原始数据不许动」）时，
   范围外 sheet 的 XML part 必须与源文件**逐字节相同**——不是「语义无损」，是字节不动。
2. **四类 part 只增不减。** 相对 `--baseline` 原文件，
   `media` / `cellimages` / `drawings` / `charts` 四类计数任何一类减少即不合格。
3. **必须机器验证，不能靠「文件能打开」。** 丢图的文件照样能打开。

**为什么这条非有不可**：`openpyxl` 的 `wb.save()` 和 SheetJS 的 `XLSX.writeFile()`
都是**全量重写**——只写自己认识的 part，其余原样丢弃。WPS 的 `xl/cellimages.xml`（DISPIMG
单元格图片）、部分绘图锚点、图表都会消失。
<!-- nextclaw-mod: 2026-12-02 specE E2 实锤：任务只要求改汇总/筛选 sheet，
     产物却把原始数据 sheet 全量重写——浮点尾数 88.48999→88.49 等 312 处值漂移 +
     样式重排。语义"无损"不等于履约：用户说不动就是字节不动。 -->

**三条落地路径（按证据范围选择，不把 live 设为通用首选）**：

| # | 路径 | 何时用 |
|---|---|---|
| 1 | **真实 `excel_read` → `excel_edit`（live）** | 仅简单、独立的数值／公式／基础格式且实际可编辑接管、操作在真实枚举内时可选用；按真实返回并读回核对。涉及图表数据源、被图表引用的公式或未验收结构不在通用保证范围，默认 planned 文件级；headless 证据不等于目标打包 App 验收。 |
| 2 | **zip 级只增不改（保 part 文件级实现）** | 文件级编辑已有文件且含私有部件、图表／绘图等必须保全时（含图表数据源、被图表引用的公式等 planned 改动）。先探查 `warnings` 与部件计数，再验证图表缓存和实际保留；实现见 [`references/part-preserving.md`](references/part-preserving.md) |
| 3 | `openpyxl` 读改写（文件级） | **仅当**探查确认 `warnings` 为空且 `drawings_count`／`charts_count` 为 0；不适用于含图表工作簿或 WPS 私有图片保护。 |

**唯一验证手段**：

```bash
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" "E:/path/out.xlsx" --baseline "E:/path/in.xlsx"
```

四类计数只增不减 + 范围外 part 哈希一致，全过才合格。**`EXIT` 非 0 不得交付**，
文件级产物应改用能保图的路径（如路径 2）重做。可叠加 `--expect-title "首 sheet 标题片段"` 一次校验两件事。

**其余各节对这条判据的引用**：
- 「改已有 xlsx（文件级路径）：先探查，再动手（强制）」→ 判读规则里说明文件级路径何时必须走保图路径 2
- 「SheetJS 与 Python 的分流」→ 说明从零新建与文件级实现如何选，以及已有文件为何不能用 SheetJS 全量重写
- 「openpyxl gotchas」→ 列出 `wb.save()` 具体丢哪些部件
- 降级兜底交付 → 说明 XLSX 降级后仍不得全量重写丢图（见「降级兜底交付（仅 allowed fallback；XLSX 专属提示与示例）」）

### 与本节相邻但**不属于**保 part 的两条要求

这两条同样是「改已有 xlsx」时的硬要求，但判的是别的事，**不要混进上面的三条判据**：

- **筛选结果 sheet 只写命中行**，不得保留全表空 row 骨架；
  公式引用范围与实际数据行数一致，不得把空行圈进 `$C$2:$C$301` 这类区间。
  （反例：某次筛选后仍留 247 个空 row，公式区间圈到 `$C$2:$C$301`——
  见 `office-base/references/e12-bid-failures.md` 及 xlsx 相关实测记录。）
- **「可筛选」是硬要求**：产物必须含 `<autoFilter>` 或 tableParts，交付前解包验证。
  **「用户打开 Excel 后自己点筛选」不算满足**（E3 真实误判）。SheetJS 社区版不写
  autoFilter——所得产物用本技能脚本补：
  `node "$SKILLS_ROOT/xlsx/scripts/add_autofilter.js" <in.xlsx> <out.xlsx> [--sheet 名] [--range A1:E11]`
  （该脚本内部走 zip 级只改目标 sheet、其余 part 字节不动、幂等；跑完仍须过门禁）。

<!-- nextclaw-mod: 2026-12-04 这两条原本混排在「不动原始数据」节末尾，容易被读成
     「保 part 判据的一部分」。实际它们判的是「内容完整性」与「功能可用性」，
     与「字节是否不变」是三件不同的事。移为独立小节，标题写明不属于保 part。 -->

## 文件级数值/文本修复必须全 part 扫描（禁止只修当前 sheet）

<!-- nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
     slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。xlsx 同口径：
     修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。 -->

**文件级修复或脚本后处理** xlsx 中的数值/文本错误时，必须扫描包内**全部** XML part：
`xl/sharedStrings.xml` + **所有** `xl/worksheets/sheet*.xml`（不能只改活动 sheet）+
图表缓存（`xl/charts/chart*.xml` 的 `c:numCache`/`c:strCache`）+ 批注
（`xl/comments*.xml`）。修复后对**修复后的整包**重跑 `validate.py` +
`content_assert.py --baseline <原文件>`（保 part 门禁不豁免），并在全部 part 里
复查旧值零残留；禁止只修可见单元格就声称「已修复」。经 `excel_read` → `excel_edit` 实际接管的简单 live 改动按工具逐条结果与读回核对汇报，不自动套用本节整包脚本复验，也不得据此宣称全部 part 旧值已清除；需要全包一致时按文件级路线核验并如实说明范围。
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
- **文件级脚本不要原地覆盖用户源文件。** <!-- nextclaw-mod: 2026-11-27 实测：脚本 wb.save(PATH) 直接写回
  E:\N-log\out\Q3全渠道销售分析报表.xlsx（用户原始素材），无备份、无告知。openpyxl 保存是
  全量重写，会丢它不认识的部件（WPS 的 xl/cellimages.xml、DISPIMG、部分绘图锚点）。 -->
  **文件级读写**默认另存到工作目录的**新文件**（`<原名>_<说明>.xlsx`）；快照不是直接覆盖用户原件的许可。用户明确要求文件级就地修改时，先复制一份 `<原名>.备份-<日期>.xlsx` 再写，并在回复里告知备份路径；所用方法不允许就地改写时（如会丢 WPS 私有图片的全量重写）不得直接写回原件。
  文件级脚本写之前先跑探查、写之后跑门禁，见「改已有 xlsx（文件级路径）：先探查，再动手（强制）」。
  在证据允许的简单独立改动范围内，经 `excel_read` → `excel_edit` 实际接管成功的 live 原位自动保存属正常交付，不标 `_fallback`、不写【兜底交付】；不扩大为通用首选或全量保真承诺，也不授权文件级脚本覆盖原件。
- **Editing an existing file: match its conventions exactly.** They override every guideline here. Find its designated input cells first — a distinct font color, fill, or shading marks them — write only there, and leave every existing formula untouched.
- **清洗 / 筛选 / 排除行必须可审计。** <!-- nextclaw-mod: 2026-11-27 新增。事故形态：清洗时按「排除异常行」直接 dropna / 按条件 drop 掉几十行，交付只说「清洗后 998 行」，用户无从判断被排除的是真异常还是有效数据。 -->
  排除任何行**之前**，先统计每列 dtype 分布并显式报告（如 `888 float / 23 int / 4 str`），
  点明异常值（空串、`None`、混合类型列、表尾垃圾行），排除规则写进回复或单元格备注。
  不许「静默排除碰巧一致」。统计示例见「数据清洗前的类型审计」节。
- **仅 allowed fallback 时按规范源执行四条硬约定。** <!-- nextclaw-mod: 2026-11-30 新增（B3：编辑器路径失败后模型复制上一题产物充当本题交付物，文件名/声称路径/实际内容不一致；兜底允许，冒充不允许）；2026-12-17 WP-04 改为引用 office-base，不再本地复制四条全文。 -->
  仅当目标属于证据允许尝试 live 的简单独立改动（非图表数据源／公式、非未验收结构、非用户主动文件级、非保护阻断），本可且本应尝试 live，却因非保护性原因确实无法由 live 完成同一目标时，才按 `office-base`「兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）」执行四条硬约定；XLSX 专属注意、降级输出流程与正反例见「降级兜底交付（仅 allowed fallback；XLSX 专属提示与示例）」。图表数据源／公式、未验收结构等按规则一开始就走 planned 文件级，正常命名输出；正常 planned 文件级输出与成功 live 自动保存均不标 `_fallback`、不写【兜底交付】。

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
3. **Edge headless 渲染 HTML 等价预览**（第三级，非本体预览；不是交付通道的 fallback）：把 sheet 单元格按行列还原成 HTML 表格再截图。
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
文字截断后重导出」；只做到第三级预览就写「非本体渲染，仅供数据核对，排版仍需 Excel / WPS 打开确认」。
**没渲染就别声称检查过观感；交付说明与回复中的声明都不得超出实际检查，按 `office-base`「交付保真检查清单（按作用域）」H-5 如实表述。**

## Recalculate (mandatory whenever the file contains formulas)

openpyxl writes formulas as strings with **no cached values**. Until you recalculate, every
formula cell reads back as `None` to anything reading cached values — `pandas`,
`load_workbook(data_only=True)`, and most previewers.

**本机没有 LibreOffice，`recalc.py` 跑不了 —— 这条重算路径在客户端恒不可用。**
正确做法见下文「公式重算：这条路是死的」：仍写公式，缓存值交给 Excel / WPS 打开时生成；
交付前走「读回自检」核对公式完整性。

<!-- nextclaw-mod: 2026-12-04 本节原含 45 行 recalc.py 的 JSON 输出说明
     （status / total_errors / error_summary / locations_truncated / not_computed /
     _xlfn 前缀白名单）。这些在本机永远不会产生，通读时纯属噪声。
     已迁至 references/legacy-recalc.md，仅在「换到有 LibreOffice 的环境」时需要读。
     主文档只保留一句：无缓存值这个事实 + 本机怎么办。 -->

`recalc.py` 的输出格式、`not_computed` 语义、以及「哪些函数 LibreOffice 算不了、
哪些必须加 `_xlfn.` 前缀」的完整清单，见
[`references/legacy-recalc.md`](references/legacy-recalc.md)。
**本机不需要读它**；换到有 LibreOffice 的环境时再查。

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
- **Saving an upload drops its text boxes, shapes and slicers.** First search `xl/drawings/` for `<xdr:sp ` (with the space) and look for an `xl/slicers/` part; if found, tell the user or edit the sheet XML directly. （这条是「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」判据的具体表现之一：读改写路径丢的部件清单。）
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

**依赖能力一律以 `preflight.py --json` 实测为准**（口径见文首「环境判定先跑预检」与「环境：先跑预检」节），
本文件不维护包清单。唯一例外是**固有限制**，可以写死：

- **LibreOffice / `soffice` 在客户机上不存在且装不上** —— 所以 `recalc.py` 恒不可用，
  公式缓存值只能靠 Excel / WPS 打开时生成，见「公式重算：这条路是死的」。
- **`markitdown` 未预装**，需要时用 `openpyxl` 自己读。

> <!-- nextclaw-mod: 2026-12-04 原句列了「已带 openpyxl 3.1.5 / xlsxwriter 3.3.1 / …」
>      与「pandas/markitdown 未预装」，是第 3 份包清单（文首已有一份）。已收敛为
>      「以 preflight 为准」+ 只保留两条不随环境变的固有限制。 -->

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `openpyxl` / `pandas` / `markitdown` / LibreOffice 都已装好。<!-- nextclaw-mod: 2026-12-01 更正旧版「本客户端一个都没有」：随包 python 实测已带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包（清单 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；pandas / markitdown / LibreOffice 确实没有，且客户机常离线装不上（`pip install` / `apt-get` 均不可用）。 -->实测口径：**随包 python 有 openpyxl / xlsxwriter 等，没有 pandas / markitdown / LibreOffice**，缺的在客户机上装不上。下面写清死路与替代路径。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Excel.Application` / `Word.Application` / `PowerPoint.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Excel 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的工作簿和未保存改动全部丢失。

正确做法：

- <!-- nextclaw-mod: 2026-12-01 原「改文件内容用 xlsx（SheetJS）」一刀切改为分流：社区版 xlsx ^0.18.5 无样式能力，编辑已有文件全量重写丢样式/公式/私有部件。 -->改文件内容按「SheetJS 与 Python 的分流」节走：从零新建纯数据可用 `xlsx`（SheetJS）或 `openpyxl`；从零新建带样式以 `xlsxwriter` 为主（可用性以预检为准，缺时按技能规定的既有替代路径处理并说明）；编辑已有工作簿按顶部证据受限口径判断：仅简单、独立数值／公式／基础格式且实际可接管、目标操作在真实枚举内时可选用 live（`excel_read` → `excel_edit`）并读回核对，图表数据源／公式及未验收结构默认 planned 文件级并验证缓存／保留。选择文件级路径时才先探查再用 `openpyxl`／保 part 等实现，`xlsxwriter` 不能改已有文件。这些路径都不需要 Excel 运行。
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

### 改已有 xlsx（文件级路径）：先探查，再动手（强制）

<!-- nextclaw-mod: 2026-11-27 新增强制条款；2026-12-17 限定为文件级路径。实测事故：WPS 表格用 DISPIMG 公式 +
     全局 xl/cellimages.xml 存单元格图片，openpyxl wb.save / SheetJS writeFile 全量重写后
     738 张图全部消失，图片列退化成 #NAME? / #REF!，产物直接报废。
     这类风险**在文件里看不出来**（图片不在 cell 里，而在独立 part 中），文件级路径必须先用
     xlsx_probe.py 探查计数，保存后再用 content_assert.py --baseline 比对，
     否则「看起来正常」的产物其实已经丢了一半内容。 -->

凡选择**文件级路径**编辑 / 清洗 / 筛选已有 `.xlsx`（例如 `openpyxl` 读改写、zip 重构、脚本另存等），第一步（写任何代码之前）必须探查。按顶部证据边界：只有简单、独立的数值／公式／基础格式且 `excel_read` 实际可编辑接管、`excel_edit` 目标操作在真实枚举内时，才可选 live 并读回核对，该 live 分支不需要先解包探查；涉及图表数据源或被图表引用的公式（图表缓存确认可能陈旧）、DV／CF／筛选／合并／冻结跟随等未验收结构、用户主动选择文件级实现，或符合规则的 allowed fallback，均进入本节。`xlsxwriter` 不能修改已有工作簿，不属于这里的编辑工具。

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

判读规则（只用于上述文件级路径）：

- **`warnings` 非空**（`dispimg_cells` > 0 或 `cellimages_part` 存在，即 WPS 私有图片）：
  文件级路径下**禁止**用 `openpyxl` 的 `wb.save()` 和 SheetJS 的 `XLSX.writeFile()`，两者都是全量重写，会丢图。
  若目标是证据允许的简单独立改动、`excel_read` 实际可编辑接管且目标操作在 `excel_edit` 真实枚举内，才可选 live 并按真实返回与读回核对（这不代表已验证打包宿主对 WPS 私有图片等全量保真，也不能外推到图表或未验收结构）；否则走保图的文件级路径：
  「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」节里的**路径 2（zip 级只增不改，实现见
  [`references/part-preserving.md`](references/part-preserving.md)）**或同类只增不改的保图实现。
  不能因为 `warnings` 非空就转去会丢图的 `openpyxl`／SheetJS 全量重写，也不得改用 `xlsxwriter` 改已有工作簿。
- **`warnings` 为空**也**必须**跑门禁兜底：`drawings_count` / `charts_count` 非 0 时，
  全量重写同样会丢绘图锚点、图表或使其缓存失真（具体丢哪些见「openpyxl gotchas」；图表缓存核对见顶部已知限制）。文件级应走能保全这些部件的路径（如路径 2 的 zip 级只增不改），并验证实际保留；**只有 `warnings` 为空且 `drawings_count`／`charts_count` 为 0 时，文件级才可用路径 3（`openpyxl` 读改写）**。
- 凡走本节的文件级路径动了文件，交付前必须过判据第 3 条的门禁（命令见上节）。

> 与既有条款的关系：本节是「不要原地覆盖用户源文件」在**文件级写入**上的前置检查——覆盖保护防的是
> 「写坏源文件」，本节防的是「另存的新文件已经丢内容」，两道都要过；证据允许且实际接管成功的 live 在限定范围内按顶部通道规则、真实返回与读回核对处理，不在此列。

### zip 级只增不改：多 sheet 编辑的保 part 实现

**判据**（上一节「改已有 xlsx（文件级路径）：先探查，再动手」已给出）：只往包里加新 part 或改目标 sheet XML，
其余 part 字节不变。

**实现代码不在本文 —— 需要动手写时读**
[`references/part-preserving.md`](references/part-preserving.md)，
里面有可直接抄的 `write_package()`（含复用 `ZipInfo` 的关键点）、
新增 sheet 必动的 9 个 part 清单、三条硬纪律与可复现的验证清单。

**什么时候必须走保 part 文件级实现并读它**：探查显示 `warnings` 非空（WPS 私有部件，如 `xl/cellimages.xml`／DISPIMG），
或 `warnings` 为空但 `drawings_count`／`charts_count` 非 0 时，`openpyxl` 保存的全量重写有丢失部件或使图表缓存失真的风险，
文件级编辑必须走保 part 路径并验证实际保留。只有探查确认 `warnings` 为空且 `drawings_count`／`charts_count` 均为 0，
文件级才可直接用 `openpyxl`（路径 3），无需为保 part 读本节；证据允许且实际接管成功的 live 按顶部证据边界处理，不套用文件级探查。

> <!-- nextclaw-mod: 2026-12-04 本节原为 85 行内联实现代码，已迁至 references/part-preserving.md。
>      理由：判据（「只增不改」）留在主文档，实现（write_package + part 清单）属细节，
>      只在特定场景需要，通读全文时是噪声。 -->


### `lobster-excel` MCP（live）：证据受限的编辑通道，不是所有已有工作簿的通用首选

工具面板里出现 `lobster-excel__excel_read` / `excel_*`，不代表可以无条件走 live。工具声明自动保存、批量一次 undo、公式重算，并保留格式、图表与未触碰内容；这份保留承诺**尚未完成目标打包宿主的复杂件验收**，不能写成「已实测保留所有特性」。现有 `excel-validation` 证据仅来自真实仓库的 Univer headless 引擎/tracker/exporter，不是目标打包 App／Excel 的端到端保存、重开验收。**全局限制：目标 App 端到端尚未测试**；不得把 headless 结果冒充打包验收，也不得承诺全簿格式、图表或未触碰内容无退化。

**可用范围（暂定有限规则）**：

- **可选用 live**：仅简单、独立的数值／公式／基础格式改动，且 `excel_read` 实际能可编辑接管、`excel_edit` 对目标操作在真实枚举与上限内；调用后必须以真实返回为准并读回核对目标值／公式、修改是否生效及实际保留，不以「工具已列出」或 headless 通过代替核对。
- **图表数据源／公式：默认 planned 文件级**。现有 Univer headless 复现中，改被图表引用的数据或公式后底层公式缓存虽刷新，`chart*.xml` 的缓存仍为旧值（三图均已独立核验确认；`fullCalcOnLoad=1` 是否令真实 Excel/WPS 打开后重绘尚未验收）。不要用 live 后声称图表已更新；默认走 planned 文件级路线，按探查与保 part 规则处理，并核对公式文本／结果、图表系列引用、XML 缓存及整体保真。无可验证方法时如实说明限制，不宣称已刷新或已保真。
- **未验收结构不作 live 通用保证**：数据验证（DV）、条件格式（CF）、筛选、合并、冻结跟随等结构类别尚未完成目标宿主验收，不写入 live 通用保证；默认按 planned 文件级处理，交付前按实际保留验证（含 `content_assert.py --baseline`、相关结构与缓存核对）。若文件级也无法验证，如实说明限制。
- **通道命名**：以上按规则选择文件级的情形一开始就是正常 **planned 文件级**，用正常文件名，不标 `_fallback`、不写【兜底交付】；实际接管成功的 live 自动保存也不是 fallback。只有属于可尝试 live 的简单独立改动、因非保护性原因确实无法由 live 完成同一目标时，才按 allowed fallback 处理。

**接管、占用与失败处理**：

`officeAgentBridge` 把调用转发给编辑器；能否接管取决于当前宿主实际状态。并发或共享实例占用是真风险，遇到 `in-use`／`busy`／超时等，以真实错误为准，先核对是否实际接管、是否已有部分写入或保存异常，再决定是否重试、请用户让编辑器接管或改走允许路径，**不盲重试**。旧环境曾观测到约 60s 超时（历史记录，非通用阈值或永久禁令）；不要为一个调用无限等待。

<!-- nextclaw-mod: 历史事故记录（旧环境观测，非通用阈值/禁令）：同一文件 excel_read 曾连调 5 次，超时 60000ms（[SheetAgent] Tool excel_read timed out）；原因与 officeAgentBridge 转发到渲染进程里活着的编辑器、没有应答方有关。当前接管状态以宿主与工具真实返回为准。 -->

- **失败或无法接管时**：先重新读取核对实际状态，再决定下一步；无法由 live 完成且属于允许范围的，按 planned 或 allowed fallback 的规则处理；权限／安全只读、Forbidden、强制校验拒绝等保护阻断不绕行、不伪装成 fallback。
- **文件级保护**：无论 planned 还是 allowed fallback，写代码前按「改已有 xlsx（文件级路径）：先探查，再动手（强制）」探查；`warnings` 非空（WPS 私有图片等）时仍只能走保图路径（如 zip 级只增不改），不得转去会丢图的 `openpyxl`／SheetJS 全量重写或从零重建；保存后必须过 `content_assert.py --baseline` 并核对目标保留。局部 live 证据也不豁免 WPS 私有图片、保 part 与公式重算等交付门禁。
- **禁止自己写 PowerShell / `System.IO.Compression` 拆 OOXML zip 改表**。那等于手工重写
  工作簿，丢样式、丢图片、丢公式缓存，且绕过下面全部读回自检 —— 本轮就是这么翻车的。
  （探查条款里的「zip 级只增不改」不是这个意思：它只改目标 sheet XML、其余 part 字节不动，
  且必须过门禁；手工重打包整个包仍然禁止。）

> **两者怎么区分**（容易混，一句话记）：**zip 级只增不改 = Python `zipfile` 按 part 复制、
> 复用原 `ZipInfo`、只替换点名的那几个 part，且过 `content_assert.py`**；
> **禁止的是 PowerShell 手搓 zip 条目或整包重新压缩**。前者其余 part 字节可证不变，
> 后者无法证明。实现见上面「zip 级只增不改：多 sheet 编辑的保 part 实现」。

### 降级兜底交付（仅 allowed fallback；XLSX 专属提示与示例）

<!-- nextclaw-mod: 2026-11-30 新增 B3 真实评测事故（No Excel editor is handling this file 后，模型 Copy-Item 复制 B1 产物充当 B3 交付，文件名/声称路径/实际内容互不一致）；
     2026-12-17 WP-04 改为引用 office-base 规范源，删除四条硬约定与固定首行模板的重复全文，只保留 XLSX 专属注意、正反例与降级输出流程，避免两处规则漂移。 -->

**规范源**：降级兜底的通道判定、四条硬约定（`_fallback` 命名与冲突处理、回复首行声明、路径字面一致、差距过大可拒绝）、固定模板与跨格式正反例，唯一以 `office-base` 的「编辑交付通道（跨格式：xlsx / docx / pptx）」C. Fallback 与「兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）」为准。本节不另立标识、格式或放宽条件，只说明 XLSX 怎样按规范执行。

**仅 allowed fallback**：只有目标按顶部证据口径属于可尝试 live 的简单独立数值／公式／基础格式改动（非图表数据源或被图表引用的公式、非未验收结构、非用户主动选择文件级、非保护阻断），本可且本应尝试 `excel_read` → `excel_edit` live，却因非保护性原因确实无法由 live 完成同一目标时，才按 C 的允许范围走降级；原因必须是可复核的具体事实。从零新建、按规则一开始即走 planned 的图表／未验收结构等、用户主动选择文件级，以及成功 live 自动保存，均按各自正常通道命名交付，不标 `_fallback`、不写【兜底交付】。权限／安全只读、强制校验拒绝、必需输入缺失等保护阻断按 X 处理：不写盘、不绕行、不包装成降级。B/C/X 的边界以 `office-base` 该节三条为准。

**XLSX 降级输出流程（按序执行）：**

1. **先判通道再留证**：按上面规范源确认属于 C 而非 B/X，记录真实的具体原因；不为凑 fallback 先调用注定失败或本不属于 live 证据范围的路径，也不对属于可尝试 live 的简单独立改动为走文件级而跳过允许的 live 尝试或直接标成降级。
2. **保全与选路**：每个交付写盘轮前按「轮次快照与历史保全（xlsx / docx / pptx）」留快照；从稳定副本或未受污染的原件另存。文件级写前先按「改已有 xlsx（文件级路径）：先探查，再动手（强制）」跑 `xlsx_probe.py`：`warnings` 非空（WPS 私有图片等）时只能走保留这些部件的路径（如 zip 级只增不改／同类只增不改的保图实现），不得因降级改用会丢图的全量重写或从零重建；`xlsxwriter` 不能修改已有工作簿。若只能从零重建、且在结构保真（WPS 私有图片、DISPIMG、绘图锚点、公式缓存）或就地编辑语义上差距不可接受，按规范第 4 条说明取舍并拒绝交付，不硬凑。
3. **另存并验收**：稳定副本另存为 `<原名>_fallback.<原扩展名>`，同名冲突追加 `-2`、`-3` 占新名，绝不覆盖原件、既有备份、历史或正常交付物名。写后过 `content_assert.py --baseline` 与本技能的读回／适用的版式门禁；不通过先修复或按第 4 条拒绝，不得带 FAIL 交付。
4. **按实际声明并读回**：真实降级才在回复**第一行**按规范固定模板声明【兜底交付】与实际方式（按 office-base 枚举据实选择，如 `zip 级只增不改`、`保 part 重写`、`从零重建`、`定点 OOXML 改写`、`脚本另存新产物`），紧随实际落盘路径与可复核原因；交付前用回复中的同一路径字符串读回产物，路径逐字符一致。不得跨任务或跨产品目录复制既有产物充当本题交付物。

#### XLSX 正例

```
【兜底交付】本文件非编辑器 live 产物，实际经 zip 级只增不改 生成；
降级原因：目标为简单独立数值修改且属于可尝试 live 的范围，但当前宿主 bridge 无应答（excel_read 超时）；已核对未由 live 写入，无法完成同一目标。
交付路径：E:/N-log/out/Q3销售分析_fallback.xlsx
```

产物确在该路径，文件名带 `_fallback`，已按探查 warnings 选择保图路径并过 `content_assert.py --baseline` 门禁。

#### 反例（禁止复现）：复制上一份产物改名为本次交付

- 用 `Copy-Item` 把上一题（B1）产物复制成本题交付物。
- 回复里以本题产物名声称交付（如「B3 交付：`…/本题产物.xlsx`」），**首行**却是任务说明，
  N/A 声明埋在中段。
- 文件名、声称路径、实际内容三者不一致，且**文件名层面没有任何兜底标识** ——
  用户以为拿到的是 B3 产物，打开是 B1 的副本。

它同时违反 `office-base`「兜底交付约定」四条硬约定（无 `_fallback`、声明未居首、声称路径与实际来源不一致、该拒绝时硬凑），并触碰禁止跨任务复制产物的红线；不得用「补说明」「N/A」包装冒充。

### SheetJS 与 Python 的分流（只管从零新建与文件级实现；证据允许并实际接管的 live 不在此列）

<!-- nextclaw-mod: 2026-12-01 改写原标题「用 Node + SheetJS，不要用 Python」的一刀切锁死。
     事实依据：SKILLs/xlsx/package.json 只有社区版 xlsx ^0.18.5，**无样式能力**——不能写字体、
     填充、边框、数字格式、列宽行高、冻结窗格、合并单元格样式。原一刀切把模型锁死在无样式的
     SheetJS 上，凡版式需求必然不合格。改为分流：纯数据从零新建仍可用 SheetJS（下方示例保留）。
     2026-12-17 随新建/编辑分流同步修订：本节只覆盖「从零新建」与「已有文件的文件级实现选择」；
     证据允许的简单独立改动若实际经 excel_read → excel_edit 接管，live 不在此列；也不再写「编辑已有必须 Python」。
     保留 2026-11-27 的两条正确约束：本节示例只适用于从零新建；禁止 XLSX.writeFile() 覆写已有文件。 -->

**分流规则（只决定从零新建与文件级实现选择，不决定也不代表所有已有工作簿都走 live）：**

- **从零新建纯数据 / 公式清单**（无版式要求，只要数据网格 / 公式字符串）：`openpyxl` 或 Node + SheetJS 均可（示例见下）；按预检结果、已有依赖与是否需要打开即计算等选择，不为纯数据强制安装或切换运行时。
- **从零新建需要样式 / 版式 / 图表**（底纹、字体、冻结、列宽行高、表头样式、图表等）：以 `xlsxwriter` 为主——它是本技能已声明的依赖，先用 `preflight.py --json` 确认当前解释器可用，不现场安装。若预检表明当前环境确无该模块，按既有替代路径选用预检确认可用且具备所需样式／图表写入能力的 `openpyxl` 等实现，并如实说明限制；**不静默退回无样式纯重建**。`xlsxwriter` 只能创建新工作簿／新文件，**不能读取后修改已有 XLSX**。
- **文件级编辑已有文件**：凡按顶部证据边界选择文件级实现的任务（含图表数据源／公式等默认 planned、DV／CF／筛选／合并／冻结跟随等未验收结构、live 不适用或无法完成、用户主动选择文件级），先按「改已有 xlsx（文件级路径）：先探查，再动手（强制）」跑 `xlsx_probe.py`。`warnings` 非空（WPS 私有图片等）时，文件级只能用保图路径（如 [`references/part-preserving.md`](references/part-preserving.md) 的 zip 级只增不改），不得转去 `openpyxl` 全量保存或 SheetJS 全量重写；`warnings` 为空但存在 drawings/charts 时仍须走保 part 路径并验证缓存／实际保留；只有 `warnings` 为空且 `drawings_count`／`charts_count` 为 0 时，文件级才可用 `openpyxl` 读改写（`load_workbook`）。`xlsxwriter` 不能用于改已有文件；planned 文件级用正常文件名，不因未走 live 而标 `_fallback`。
- **社区版 `xlsx` ^0.18.5（本技能 package.json 唯一依赖）无样式能力**：写不了上述任何字体、填充、边框、数字格式、列宽行高、冻结、表头样式或图表。用它交付带版式要求的新工作簿必然不合格，不要尝试。
- **禁止 `XLSX.writeFile()` 覆写已有文件** —— SheetJS 的保存是全量重写，丢样式 / 公式 / 私有部件。这是「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」判据在 Node 侧的体现；从零新建的示例也必须写到新文件，不指向任何已有工作簿。

> **⚠️ 限定：下方 SheetJS 示例只适用于从零新建纯数据工作簿。** <!-- nextclaw-mod: 2026-11-27 新增限定。
>      实测依据：SheetJS 0.18.5 用 `XLSX.readFile` 读入含 `xl/cellimages.xml` 的 WPS 包，
>      再 `XLSX.writeFile` 写出后，该 part 与整个 `xl/media/` 全部消失，DISPIMG 公式退化为
>      `#NAME?`；样式、图表、绘图锚点同样不保留。-->
> 编辑**已有**文件时**禁止** `XLSX.writeFile()` 全量重写。文件级可行路径按顶部证据边界与
> 「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」节的三条落地路径选；图表数据源／公式与未验收结构按 planned 文件级处理并验证缓存／实际保留。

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

pandas 侧等价（`pandas` 未预装 —— 先用 `find_spec('pandas')` 探测，
确认存在再跑；缺时用上面的 openpyxl 版本，不要现场 pip install。判据见「环境：先跑预检」节）：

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
- **SheetJS 只用于「从零新建纯数据工作簿」** —— 社区版无样式能力；编辑已有文件时按
  「[不动原始数据](#不动原始数据-范围外-sheet-字节级不动)」判据选路径。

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
  （DISPIMG/cellimages）的包同样安全，但选择文件级路径时「改已有 xlsx（文件级路径）：先探查，再动手」节的探查与
  `content_assert.py --baseline` 门禁不豁免。

### 版式签名：`signatures/general-sheet.json`（QA 断言基准）

<!-- nextclaw-mod: 2026-12-01 新增引导小节。general-sheet.json 已随包存在（版式签名），
     但正文此前只在字体条款处顺带链接过，没有说明它是 QA 断言基准、要先读再写。 -->

本技能自带 [`signatures/general-sheet.json`](signatures/general-sheet.json)：通用表格的**结构化版式签名**，
是版式取值与 QA 断言的基准。字段覆盖 `fonts`（中文 / 西文数字配对）、`body`、
`heading`（表头样式）、`table`（网格线 / 隔行底纹 / 冻结 / 列宽 / 对齐 / number_format）、
`figure`、`dataQuality`、`override`（既有文件约定优先）、`checklist`、`qaProfile`。

> **唯一事实源声明**：**具体数值（色值 / 字号 / 列宽区间 / 对齐）一律以该 json 为准。**
> 本文与 `references/signature-code.md` 里出现的色值（如 `F7F9FC`、`F2F2F2`、
> 微软雅黑 11pt）只是**为了能直接抄而写下的当次快照** —— 若 json 改了，
> 那些地方要跟着改；反之 json 里没写的，以本文没有为准。
> **改了签名文件不必回来同步本文的散文描述**，因为散文只讲字段用途、不承担取值权威。
> <!-- nextclaw-mod: 2026-12-04 S-02 唯一事实源。此前取值在正文 7 处重复（字体条款 /
>      签名节 / X4+X5 门禁表 / references 落地码），改一次签名要改 7 处。 -->

- **写版式代码前先读该 json 确认字段与取值，不要编造字段**；生成器按签名取值实现，交付前按 `checklist` 逐项自检。
- **override 优先**：编辑既有文件时以原文件约定为准，用户明确指定版式时以用户为准（签名只在新建且无用户口径时生效）。
- 观感项（字体 / 行高 / 截断）靠「产物本体渲染门禁」目检，签名 `qaProfile` 登记了三道结构门禁的口径。

#### 三条最常漏的签名项（只读本文不读 json 就会漏）

**X3 关闭网格线 / X5 隔行底纹 / X6 冻结首行** —— 实测这三项最容易被漏
（其余 X1/X2/X4/X7 通常都能过），因为签名里它们的具体取值不显眼。

**判据与可直接抄的落地代码在**
[`references/signature-code.md`](references/signature-code.md)**，
新建工作簿时读它；改既有文件时不适用。**

三条的要点（完整代码见参考文件）：

| 断言 | 判据 | 签名取值 |
|---|---|---|
| **X3 关闭网格线** | `sheetView/@showGridLines == "0"` | `table.showGridLines: false` |
| **X5 隔行底纹** | 存在 `fgColor` 含 `F7F9FC` 的 fill，且被**偶数数据行**引用 | `table.zebraFill: "F7F9FC"` |
| **X6 冻结首行** | `<pane ySplit="1" topLeftCell="A2" state="frozen"/>` | `table.freezeHeaderRow: true` |

**边界**：用户明确指定版式时按用户（`override.userSpecWins`）；
改既有文件时不适用（`override.existingFileConventionsWin`，既有文件约定优先）。

> <!-- nextclaw-mod: 2026-12-04 本节原为 70 行（含 openpyxl + xlsxwriter 两套落地码，
>      色值硬编码在代码里）。已迁至 references/signature-code.md：
>      判据与边界留在主文档，落地代码属细节。 -->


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
