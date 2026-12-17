---
name: xlsx
description: "Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .xltx, .csv, or .tsv file (e.g., adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources; or convert between tabular file formats. Trigger especially when the user references a spreadsheet file by name or path — even casually (like \"the xlsx in my downloads\") — and wants something done to it or produced from it. Also trigger for cleaning or restructuring messy tabular data files (malformed rows, misplaced headers, junk data) into proper spreadsheets. The deliverable must be a spreadsheet file. Do NOT trigger when the primary deliverable is a Word document, HTML report, standalone Python script, database pipeline, or Google Sheets API integration, even if tabular data is involved."
license: Complete terms in LICENSE.txt
---

# XLSX creation, editing, and analysis

> **live 边界（证据受限）**：`excel_read→excel_edit` **非已有 XLSX 通用首选**；仅**简单独立数值/公式/基础格式**、实际接管且 `excel_edit` 操作在真实枚举内才可选 live 并读回核对。打包 App Excel 未验收；headless 仅真实仓库引擎/tracker/exporter 一次性验证≠打包验收；不承诺格式、图表或未触碰内容无退化。仅本应尝试 live、因非保护原因无法完成同一目标才叫 **allowed fallback**；成功 live 自动保存、planned 正常命名不标 fallback。文件级先探查；WPS 私有图片红线不变；占用/超时核对真实错误，不盲重试。
>
> **headless 已知限制（2026-12-17 Univer 临时复核）**：改被图表引用的值/公式后 `chart*.xml` 缓存未刷新；图表引用、DV/CF/筛选/合并/冻结跟随等未验收，插行/插列/重命名有退化风险→相关编辑默认 planned 并核对。完整限制见 [`live 参考`](references/live-mcp-and-fallback.md)。
>
> **证据口径**：仅本次修复一次性验证，非打包 App/Excel/WPS 验收；临时脚本、报告、产物已清理，仓库无可复跑附件，发布前目标宿主须重测。选 live、判降级或写模板前必读 [`live 参考`](references/live-mcp-and-fallback.md)。

## 格式闸：先定回复形态，再选表格工具

先过强制任务闸（提取、逐条核对、响应矩阵、合规审查等先走 `requirements_*`），再定**对话答复**还是 **XLSX 文件**：无文件诉求直接答复，不建占位 `.xlsx`，不因内容像表格/报表就落盘。指定 XLSX 才用；未指定格式按跨格式规则默认 DOCX，不凭体裁推定。

## 工具选择：从零新建 vs 编辑已有

| Task | Approach |
|---|---|
| **从零新建：纯数据/清单/公式**（无版式） | `openpyxl` 或 Node 社区版 `SheetJS`，按预检/已有依赖/是否需打开即算选择，不强制安装或切运行时。**SheetJS 社区版无样式/版式/图表；禁止 `XLSX.writeFile()` 覆写已有簿**。示例见 [`references/environment-and-scripts.md`](references/environment-and-scripts.md)。 |
| **从零新建：有样式/版式/图表** | `xlsxwriter` 为主（已声明依赖，先按下述预检 JSON 确认，不现场安装）；确缺时用确认可用且具备所需样式/图表能力的 `openpyxl` 等替代并说明限制，**不静默退回无样式重建**。只能新建，**不能改已有 XLSX**。 |
| **编辑已有 `.xlsx`/`.xlsm`**（文件级） | 写代码前必跑 `xlsx_probe.py`，按 `warnings` 与计数选保图或合格 `openpyxl`（live 边界见顶部）；`warnings` 非空禁丢图全量重写；`xlsxwriter` 禁改已有文件；禁 `XLSX.writeFile()` 覆写。 |
| **Bulk data** in/out | `pandas`（`read_excel`/`to_excel`）——**未预装，先探测**，缺时 `openpyxl` 逐行读写 |
| **Quick look** | `markitdown file.xlsx`——**未预装，先探测**，缺时 `openpyxl` 读回；有 `## SheetName`/`## 名`，也读 `.xlsm`；无坐标，别据此规划编辑 |
| **Read model**（公式与缓存都读） | 两次 `load_workbook`，见 [`references/openpyxl-gotchas.md`](references/openpyxl-gotchas.md) |

**环境预检（F-09）：改任何代码前只跑一次 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`**，一次探测解释器/模块/Node/系统工具；**以其 JSON 输出为准，不要自行多轮探路**。任一解释器有即算可用，用 `recommended_python_for` 路径；全缺才走替代并如实报告。**依赖不假设、不现场安装；禁止裸 `python`、禁止现场 `pip install`/`npm install`**（客户端常离线）。

**写任何 `openpyxl` 读写代码前必读 [`references/openpyxl-gotchas.md`](references/openpyxl-gotchas.md)**。红线：`data_only=True` 只读缓存值，保存会把公式永久换成字面量；新公式无缓存，`data_only=True` 读回 `None` 正常，**绝不为读数值写死值**；合并区只写左上角；`.xlsm` 用 `keep_vba=True`；新公式逐个设 `number_format`；其余必设项与会丢的形状/文本框/slicers 清单见该文件。

## 交付底线（任何通道不得跌破）

**交付保真声明按作用域**：以完整权威表 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md` 为准（`office-base` 入口同名节仅稳定速查）；S1/S2/G/SIG 源自 DOCX，不外推 XLSX。XLSX 渲染/探查/保 part/公式重算/版式签名按本文件；按 H-5 只报实做检查，结构门禁不证明看过观感。

**「用户要求优先」只适用于风格；底线维度任何通道不得跌破**。用户点名风格按用户，但：

- **可读性：数据单元格字号 ≥9pt**（屏幕交付同适用；`body.fontSizeMinPt: 9` 即此底线）。
- **打印：页边距 ≥5mm；宽表必须 fitToWidth 防切列**（签名 `page.printSetup.fitToWidth: 1`；导 PDF 设 `PageSetup.Zoom=false; FitToPagesWide=1`，只改内存副本不写回源文件）。
- **结构**：①公式不得写死值，派生列必须公式+分母保护（无 LibreOffice ≠ 可写死值）；②文件级脚本不得直接覆盖源文件，默认另存（实际接管的简单独立 live 自动保存属正常交付、不标兜底，不扩大为通用首选或全量保真）；③`media`/`cellimages`/`drawings`/`charts` 四类 part 只增不减，交付前必过 `content_assert.py --baseline`（判据与三路径见「不动原始数据」）。

**用户要求跌破底线（如全部 6pt／0 边距）不得静默照做**：①告知不可读/印不出风险②给替代（9pt／5mm）③可询问确认；告知后仍坚持的，说明写明风险。

## 轮次快照与历史保全（xlsx / docx / pptx）

多轮修改同一工作簿（含首次助手写盘）：每个交付写盘轮前按 `office-base`「轮次快照与历史保全（xlsx / docx / pptx）」留写前快照并逐轮回报实际路径，同轮多次调用不重复编号；命名/冲突/既有备份不覆盖/历史只增不删以该节为唯一规范源。**快照只保护，非版本库/回滚，不豁免文件级默认另存或明确就地改前备份**；实际接管 live 原位自动保存按真实返回读回核对，不标 `_fallback`/【兜底交付】，planned 用正常名。WPS 私有图片、保 part、公式重算不因快照或降级放宽。

## 「不动原始数据」= 范围外 sheet 字节级不动

**本节是「保 part」唯一完整定义**。合格须三条同时成立：①任务限定范围（如「只改汇总」「原始数据不许动」）外 sheet 的 XML part 与原文件**逐字节相同**（非语义无损；按 [references/part-preserving.md](references/part-preserving.md) 逐 part 比对，`--baseline` 不查）；②相对 `--baseline` 的**防丢件检查通过**（只查保全，不证明字节一致）；③**机器验证**，不靠「能打开」（丢图文件也能开）。`wb.save()`/`XLSX.writeFile()` 全量重写只留认识的 part，会丢 WPS `xl/cellimages.xml`（DISPIMG）、部分绘图锚点、图表。

**三条落地路径**：

| # | 路径 | 何时用 |
|---|---|---|
| 1 | **真实 `excel_read`→`excel_edit`（live）** | 仅简单独立数值/公式/基础格式且实际可编辑接管、操作在真实枚举内可选，按真实返回并读回核对。图表数据源、被引用公式或未验收结构默认 planned；headless≠打包 App 验收。 |
| 2 | **zip 级只增不改（保 part 文件级）** | 文件级且含私有部件、图表/绘图等须保全时（含上述 planned，及 `warnings` 为空但 `drawings_count`/`charts_count` 非 0）；验证图表缓存与实际保留。实现必读 [`references/part-preserving.md`](references/part-preserving.md)。 |
| 3 | `openpyxl` 读改写（文件级） | **仅当**探查确认 `warnings` 为空且 `drawings_count`/`charts_count` 均为 0；不适用于图表或 WPS 私有图片保护。 |

**唯一验证**：`"$PY" "$SKILLS_ROOT/office-base/content_assert.py" "E:/path/out.xlsx" --baseline "E:/path/in.xlsx"`。**`--baseline` 只查防丢件**：`media`/`drawings`/`charts` 数不减、原 `cellimages.xml` 仍在；**`EXIT` 非0不得交付**，改用保图路径重做。它**不查范围外 part 的逐字节/哈希**，不承诺字节保真；须按 [references/part-preserving.md](references/part-preserving.md) 用 zipfile 逐 part `==`/md5 核对。可加 `--expect-title`（多 sheet 取首 sheet/总览标题）。

### 与本节相邻但不属于保 part 的两条硬要求

- **筛选结果 sheet 只写命中行**，不留全表空 row 骨架；公式范围与实际数据行数一致，不圈空行（反例：留 247 空 row、区间 `$C$2:$C$301`；见 `office-base/references/e12-bid-failures.md` 与 xlsx 实测）。
- **「可筛选」是硬要求**：产物必须含 `<autoFilter>` 或 tableParts，交付前解包验证；「用户打开 Excel 后自己点筛选」不算满足（E3 真实误判）。SheetJS 社区版不写 autoFilter，用脚本补：`node "$SKILLS_ROOT/xlsx/scripts/add_autofilter.js" <in.xlsx> <out.xlsx> [--sheet 名] [--range A1:E11]`（zip 级只改目标 sheet、其余 part 字节不动、幂等；跑完仍过门禁）。

## 文件级数值/文本修复必须全 part 扫描（禁止只修当前 sheet）

**文件级修复/脚本后处理** xlsx 数值/文本错误必须扫描**全部** XML part：`xl/sharedStrings.xml` + **所有** `xl/worksheets/sheet*.xml`（不能只改活动 sheet）+ 图表缓存（`xl/charts/chart*.xml` 的 `c:numCache`/`c:strCache`）+ 批注 `xl/comments*.xml`。修后对整包重跑 `validate.py` + `content_assert.py --baseline <原文件>`（门禁不豁免），全 part 确认旧值零残留；禁止只修可见格就称「已修复」。实际接管 live 按逐条结果与读回汇报，不自动套整包复验、不得称全部 part 已清；需全包一致走文件级核验。

## Requirements for every output

- **字体**：中文正文微软雅黑 11pt，西文/数字 Arial；不用 Arial/Times 排中文（回退不可控）；用户明确指定从其指定。版式基线以 [`signatures/general-sheet.json`](signatures/general-sheet.json) 为准。
- **Zero formula errors**：本机无 LibreOffice→`recalc.py` 不可用，走「校验替代」读回自检；有 LibreOffice 环境照跑 `recalc.py` 且 `errors_found` 为空。用 `data_only=True` 读原始文件区分我引入/继承的错。
- **Use formulas, never hardcoded results**：如 `sheet["B10"]="=SUM(B2:B9)"`，绝不写 Python 算好的合计；输入变化须能重算。
- **Follow the user spec literally**：精确匹配 sheet 名、列标题与写出的公式；算成别的再优雅也算失败。
- **Document every assumption and hardcoded number** 于读者可见处（批注或表末相邻格）；有真实来源就引用（来源名称/期间/页码/URL），用户给的数字直说用户给的。
- **供人填写的模板**须有简短图例标明哪格可编辑，并加一行真实格式示例值；**编辑已有文件绝不加**示例行。
- **不原地覆盖用户源文件**：文件级脚本默认另存 `<原名>_<说明>.xlsx`；快照不是覆盖许可。用户明确要求文件级就地改，先复制 `<原名>.备份-<日期>.xlsx` 再写并告知路径；会丢 WPS 私有图片的全量重写不得写回原件。实际接管的简单独立 live 自动保存属正常交付、不标 `_fallback`/【兜底交付】，不扩大为通用首选或全量保真。
- **编辑已有文件沿用既有约定**：先找输入单元格（异色字体/填充/底纹标记），只写那里，既有公式全不动。
- **清洗/筛选/排除行必须可审计**：排除前报告每列 dtype 分布（如 `888 float / 23 int / 4 str`），点名空串、`None`、混合类型、表尾垃圾行等异常，排除规则写入回复或单元格备注；不许静默排除。**操作前必读 [`references/data-cleaning-audit.md`](references/data-cleaning-audit.md)**。
- **仅 allowed fallback** 按 `office-base`「兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）」四条硬约定（`_fallback` 命名与冲突、首行声明、路径字面一致、差距过大可拒绝）；细节/正反例见 [`references/live-mcp-and-fallback.md`](references/live-mcp-and-fallback.md)（写兜底说明或模板前必读）。财务模型先读 [`references/financial-models.md`](references/financial-models.md)，用户或既有文件另有约定从其约定。

## 交付前强制顺序与门禁（交付前必跑）

1. **任务闸+格式闸**：先定强制任务与交付载体（文件或纯对话），再选任务族；需文件才落盘。
2. **环境预检**：写代码前按上文完整命令只跑一次，以其 JSON 为准、不自行多轮探路；用 `recommended_python_for` 路径，不装依赖。
3. **选路**：从零纯数据→`openpyxl`/SheetJS；从零有版式→`xlsxwriter` 为主；编辑已有先判 live/planned，**文件级（含 allowed fallback）写代码前必探查**，按 `warnings`/部件计数选保 part 或合格 `openpyxl`。
4. **快照写盘**：每个交付写盘轮前留快照；文件级默认另存；需保 part 先读 [`references/part-preserving.md`](references/part-preserving.md)；含图片按「插图 anchor」。
5. **结构验收**：`validate.py`（xlsx 分支只查 XML 良构，**未做 XSD**；上游 `scripts/office/validate.py` 保留但不推荐）+ 文件级/修复产物 `content_assert.py --baseline`（`EXIT` 非0不得交付）+ 公式读回自检与适用版式门禁 X1–X7；可筛选产物解包核 autoFilter/tableParts。
6. **渲染目检**：有可用路径时渲染自己产物→`read` PNG逐屏目检→修生成器→重渲染；无路径跳过并披露；结构通过≠观感合格。
7. **如实交付**：按实际检查与路径读回写说明；仅 allowed fallback 用首行【兜底交付】模板。

### 产物本体渲染门禁（有可用路径时必做，与结构校验并列）

**结构 QA 通过≠观感合格**：`content_assert.py`/`xlsx_probe.py`/读回查不出压字、截断、行高裁字、插图变形、压邻格、估宽挤爆、折行错位、合并格裁字。**交付前：有可用路径则渲染自己工作簿→`read`逐屏看 PNG→修生成器→重渲染；三级均无可用路径则跳过取图并如实披露，不阻断交付**。只渲染另存的新文件，不回头渲染用户源文件（防 WPS 自动修复动原件）。

- 看图用 `read` 直接读 PNG（`view_image` 拒工作区路径即换 `read`）；**严禁手抄 base64 进参数**（见 `office-base`「渲染目检工具纪律」）。
- **三级降级（按序探测、如实报级别）**：① **Excel COM→PDF→PNG**（首选本体；Windows PowerShell 5.1 + `office-base/scripts/render_pdf.ps1` + WinRT PDF，勿用 Edge 开 PDF）；② **WPS COM**（`KET.Application`，同上）；③ **仅后台无头 CLI HTML 等价预览**（取预检 `system.headless_browser.path`；**非本体，必须标「非本体渲染」**，只作数据核对，不还原真实行高/字体/分页/图片锚点，排版仍需 Excel/WPS 确认）。**禁本地产物用交互式 `browser`/桌面工具、可见窗口或起 `http.server` 等本机 HTTP 服务截图**；三级均不可用则按上条跳过披露，不得改用可见窗口。
- **红线**：只 `Workbook.Close()`，**绝不 `Application.Quit()`**（COM 可能附着用户实例，退出会关窗丢未保存改动）；已有实例只操作自己打开的簿；并发必须 `New-Object` 新建私有实例，禁 `GetActiveObject` 抓共享实例。导 PDF 设 `PageSetup.Zoom=false; FitToPagesWide=1`，只改内存副本、不保存、不改源文件分页。
- 回复写实际渲染结论；**没渲染别称检查过观感**，声明不超实做（H-5）。**执行前必读 [`references/render-visual-qa.md`](references/render-visual-qa.md)**。

## 本客户端环境约束（nextclaw 注入）与 Office COM 红线

本节由 nextclaw 团队撰写，不属上游 anthropics/skills 原文。随包 python 有 openpyxl/xlsxwriter 等，无 pandas/markitdown/LibreOffice：`soffice` 装不上→`recalc.py` 恒不可用，公式缓存只能靠 Excel/WPS 打开生成；`markitdown` 未预装用 `openpyxl` 自读；`pandas` 预检，缺时 `openpyxl` 逐行读写。SheetJS 只从零新建纯数据。需解读预检 JSON/缺依赖替代/查脚本参数/抄 SheetJS 示例时必读 [`references/environment-and-scripts.md`](references/environment-and-scripts.md)。

**硬规则：绝不退出 Office COM**：**绝不**创建 COM 后调 `Application.Quit()`。Windows 单实例会附着用户 Excel，退出关窗丢未保存改动；共享实例（含 KET/WPS）并发互扰（E2：0x800706BA）。真需 COM 只操作自己打开的簿并 `Workbook.Close()`；并发用 `New-Object` 新建私有实例，仍不写 `Quit()`。细则/执行层拦截见上「产物本体渲染门禁」与 `office-base`「并发与 COM 实例纪律」。

### 改已有 xlsx（文件级路径）：先探查，再动手（强制）

凡**文件级**编辑/清洗/筛选已有 `.xlsx`（`openpyxl` 读改写、zip 重构、脚本另存等），写任何代码前必须先探查；仅简单独立数值/公式/基础格式且实际可接管、目标操作在真实枚举内的 live 免探查须读回核对。图表数据源/被引用公式、DV/CF/筛选/合并/冻结跟随等未验收结构、用户主动选文件级或 allowed fallback 均走本节；`xlsxwriter` 不能改已有簿。

```bash
"$PY" "$SKILLS_ROOT/office-base/xlsx_probe.py" "E:/path/in.xlsx"
```

输出单行 JSON：`file`/`parts`/`sheets`/`cellimages_part`/`dispimg_cells`/`media_count`/`drawings_count`/`charts_count`/`warnings`（中文警告数组）。`EXIT=0` 正常（含「有风险」，看 `warnings` 内容不看退出码）；`EXIT=1` 文件不可读。文件级判读：

- **`warnings` 非空**（`dispimg_cells`>0 或 `cellimages_part` 存在，即 WPS 私有图片）：**禁止** `openpyxl` `wb.save()`/SheetJS `XLSX.writeFile()` 全量重写（丢图），**禁止** `xlsxwriter` 改已有文件。仅简单独立数值/公式/基础格式、实际可接管且操作在 `excel_edit` 真实枚举内可选 live（非打包宿主全量保真，不外推图表/未验收结构）；否则走保图文件级**路径2**（zip 级只增不改，实现必读 [`references/part-preserving.md`](references/part-preserving.md)）或同类只增不改实现。
- **`warnings` 为空也必跑门禁兜底**：`drawings_count`/`charts_count` 非0时全量重写仍丢绘图锚点、图表或使缓存失真→文件级走保 part 并验证保留；**仅二者均0且 `warnings` 为空的文件级才可用路径3 `openpyxl` 读改写**。交付必过「不动原始数据」第3条；覆盖保护防写坏源文件，探查防另存已丢内容，两道都要过。

### zip 级只增不改：多 sheet 编辑的保 part 实现

判据：只加新 part 或改目标 sheet XML，其余 part 字节不变。**动手写必须先读 [`references/part-preserving.md`](references/part-preserving.md)**（可抄 `write_package()`、复用 `ZipInfo`、新增 sheet 必动9个 part、三条硬纪律、公式 `<v>` 与图表缓存核对、验证清单）。**必须走并读**：`warnings` 非空，或为空但 `drawings_count`/`charts_count` 非0；仅 `warnings` 空且二者0时文件级可 `openpyxl`（路径3），无需保 part；live 按顶部边界，不套文件级探查。

## 公式重算：这条路是死的

上游 `recalc.py` 依赖 LibreOffice（`soffice`）；本机没有且装不上，缓存值算不出，勿运行或找替代 curl 脚本。**无 LibreOffice≠可写死值：派生列一律写公式，红线不因降级放宽**（如 `=H4/G4`、`=SUM(...)`）；写死数字=不会更新的死表。openpyxl 写公式后 `data_only=True` 读回 `None` 仅缺缓存，Excel/WPS 打开会重算，勿改写死值或判失败。分母可能0用 `=IFERROR(H4/G4,"")` 或 `=IF(G4=0,"",H4/G4)`，不留 `#DIV/0!`。交付注明：公式格需用 Excel/WPS 打开一次才显示结果。只有本来常量的列（原始销量/销售额）写值。

### 读回自检（校验替代）

本机无缓存，自检公式字符串：默认 `data_only=False` 读 `=` 格，统计公式数并逐格核引用/分母保护；派生列公式数0=写死，不合格重出。`#REF!`/`#DIV/0!`/`#VALUE!`/`#NAME?` 本机算不出，只能核引用范围与分母保护；有缓存时再 `data_only=True` 核可读并抽2–3算式手算，说明「公式已读回核对，未做引擎级重算」。详见 [`references/formula-recalc-validation.md`](references/formula-recalc-validation.md)（含公式/写公式列/自检或报错时必读）；有 LibreOffice/旧缓存见 [`references/legacy-recalc.md`](references/legacy-recalc.md)。

## 插图 anchor：必须 oneCellAnchor + 显式 ext（禁止裸 twoCellAnchor）

插图须显式 `xdr:ext`，**禁止裸 twoCellAnchor**（尺寸随行列变化，改列宽即拉伸变形）。openpyxl `ws.add_image()` 天然满足；xlsxwriter `insert_image` 默认裸 twoCellAnchor，生成后必跑 `"$PY" "$SKILLS_ROOT/xlsx/scripts/fix_image_anchors.py" --input out.xlsx`（默认另存 out_anchored.xlsx 不覆盖，`--output` 可指定；JSON converted/already_ok/changed_parts；幂等），交付 `_anchored`。只处理 `xdr:pic`，图表/形状 graphicFrame/sp 与已有 ext 不动。验收：图片锚点带 ext cx/cy，改列宽±30% ext 不变；只改 drawings part、其余字节不动；WPS 私有图片包同样安全，但探查与 content_assert --baseline 不豁免。详 [`references/image-anchors.md`](references/image-anchors.md)（插图/保留图片/验收时必读）。

## 版式签名：`signatures/general-sheet.json`（QA 断言基准）

自带 [`signatures/general-sheet.json`](signatures/general-sheet.json) 是新建通用表格版式取值与 QA 断言基准。**唯一事实源**：色值/字号/列宽区间/对齐等以 json 为准；本文与 signature-code.md 只是可抄快照，json 改随之改，未写即无；写样式前先读，不编造字段。**override 优先**：既有按原约定，用户明确指定按用户；签名只用于新建且无用户口径。

### 三条最常漏：X3 网格线 / X5 隔行底纹 / X6 冻结首行

其余 X1/X2/X4/X7 通常能过；**最易漏** X3 关闭网格线（`showGridLines:false`）、X5 隔行底纹（`zebraFill:"F7F9FC"`）、X6 冻结首行（`freezeHeaderRow:true`）。判据与可抄代码见 [`references/signature-code.md`](references/signature-code.md)（新建时必读；改既有不适用）。**override 优先**：用户明确指定按 `override.userSpecWins`；改既有不适用（`override.existingFileConventionsWin`）。

### 交付前跑版式门禁（X1–X7，可执行断言）

命令：`python "$SKILLS_ROOT/office-base/assert_sheet_layout.py" out.xlsx`；公式列加 `--check-formulas --formula-column 金额`；切换基准加 `--override '{"table":{"showGridLines":true}}'`。**断言缩写**：X1 中文字体、X2 正文字号、**X2b 字号底线≥9pt（不受 override 影响，用户要6pt也不给）**、X3 关闭网格线、X4 表头底纹、X4b 表头加粗、X5 隔行底纹、X6 冻结首行、X7 指定 `--formula-column` 每格有 `<f>`（写死不重算）。表头行自动识别，不假设第1行；退出0全过/1FAIL可当CI。门禁查 XML、渲染目检查观感，互补（压字/截断/变形仅渲染能发现）。**具体判据/阈值见 [`references/layout-gates.md`](references/layout-gates.md)（新建带版式写样式前、跑断言时必读）及权威清单 [`signatures/general-sheet.json`](signatures/general-sheet.json)**。
