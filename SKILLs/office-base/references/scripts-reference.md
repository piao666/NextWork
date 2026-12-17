# office-base 脚本手册与目录（完整参数/输出/示例，按需查阅）

> **何时必读**：仅当需要某个脚本的完整命令参数、输出/JSON 示例、`validate.py` 的 13/15 项能力边界明细、`assert_sheet_layout.py` X1–X7 各项失败含义、五件套调用示例、`geometry.py` import 示例，或核对 `office-base/` 目录结构时，按节读本文件。**不要默认先读全文**；高频默认路径与全部硬门槛已自包含在 `$SKILLS_ROOT/office-base/SKILL.md` 入口。依赖、预检与 `smoke.py`/`gate_probe.py` 细则见 `$SKILLS_ROOT/office-base/references/environment-and-selfcheck.md`；完整交付保真断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`；真实案例见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`；历史注记见 `$SKILLS_ROOT/office-base/references/history-and-incidents.md`。

> 以下脚本小节保留原 `SKILL.md` 的完整命令与示例；入口只保留硬门槛速查，遇参数语义/接口差异/失败解释时以本文件对应节为准。

## 脚本清单完整手册

### validate.py — 统一校验入口

```bash
python validate.py <file>                 # 按扩展名自动分发
python validate.py <file> -v              # 附带逐文件统计
python validate.py <file> --auto-repair   # 自动修 xml:space / 非法 ID（原地写回，见「注意」）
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

XSD 全部随包离线加载（含 Dublin Core dc/dcterms/dcmitype/xml.xsd，位于
`schemas/dublincore/`），校验器禁网络取 schema——**断网环境校验结果不变**。
若见 `Failed to parse the XML resource 'http://dublincore.org/...'` 说明装的是旧包。

### normalize_ooxml.py — 子元素顺序归一化

```bash
python normalize_ooxml.py <in.docx> <out.docx>
```

针对 html-to-docx 一类生成器的通病：XSD `sequence` 子元素顺序错乱。
用 lxml 做真实树操作（正则会被嵌套同名块截断）。同时丢弃 zip 目录条目，
并把 body 下的 `sectPr` 归位到末尾。输出一行 JSON 统计。

**它不修任何非顺序问题**，schema 类型错误、非法属性值仍需自行修。
**输入输出必须是不同路径**（同路径会边读边截断成品包，脚本已加守卫直接拒绝，exit 2）。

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

### assert_layout.py — 版式断言 + 底线守卫（第 5 道门禁）


```bash
python assert_layout.py <file.docx> --signature general-doc            # 按签名逐维度断言
python assert_layout.py <file.docx> --signature general-doc --json     # 单行 JSON（上层程序读）
python assert_layout.py <file.docx> --signature general-doc --override '{"body":{"fontSizePt":12}}'
```

断言维度：字体（docDefaults + 各级标题）、字号、行距、段距、首行缩进、页面几何，
外加**底线守卫 `bottomLine`**（正文 ≥9pt / 四边边距 ≥5mm / 页码域有效 / 文件可打开）。

- `--signature` **必填**：`general-doc` / `contract` / `bid` / `gongwen`。
- `--override`：签名补丁（**仅 JSON 字符串**，本脚本不认 .json 文件路径），用户显式指定版式时切换
  **风格断言基准**，与 office-routing `apply-signature.py --override` 必须传同一补丁。
  **底线维度不接收 override**：`assert_bottom_line()` 在 `run()` 中无条件执行，
  不看签名、不看通道，任一底线 FAIL 必使整体 `passed:false`，跌破即不得交付。
- `--tolerance MM`：页面几何容差，覆盖签名 `margins.toleranceMm`；
  `--allow-missing-styles`：允许缺 styles.xml（跳过字体/字号断言给 WARN），默认缺则报错。
- 退出码：0 全过 / 1 有 FAIL / 2 用法错误或包结构损坏。SKIP 不是失败，`FAIL 0` 即可交付。

**任何生成或文件级写出的 DOCX 交付前必须跑本脚本**——包括不走 office-routing 的直写脚本与降级路径，
底线检查是唯一不受签名/通道影响的强制项。

### assert_sheet_layout.py — xlsx 版式门禁（X1–X7）


```bash
python assert_sheet_layout.py <file.xlsx>                              # 默认基线 general-sheet
python assert_sheet_layout.py <file.xlsx> --signature general-sheet --json result.json
python assert_sheet_layout.py <file.xlsx> --check-formulas --formula-column 金额
python assert_sheet_layout.py <file.xlsx> --override '{"table":{"showGridLines":true}}'
```

> **`--json` 必须带文件路径**（`--json result.json`），它把结构化结果**另存**到该文件，
> stdout 仍打印人读摘要。**与 `assert_layout.py --json` 不同**——后者是不带值的开关，
> 直接把单行 JSON 打到 stdout。两个同族脚本参数语义不一致，照抄会报
> `argument --json: expected one argument`（exit 2）。

| 代号 | 断言 | 失败意味着 |
|---|---|---|
| `X1` | 中文字体 = `fonts.body`（微软雅黑） | 用西文字体承载中文，字形回退不可控 |
| `X2` | 正文字号 = `body.fontSizePt`（11pt） | 与签名基线不符 |
| `X2b` | 字号 ≥ `body.fontSizeMinPt`（9pt 底线） | 跌破可读底线。**不受 override 影响** |
| `X3` | `showGridLines == "0"` | 网格线没关，整表灰格 |
| `X4` / `X4b` | 表头 fill = F2F2F2 / 加粗 | 表头与数据无视觉区分 |
| `X5` | `zebraFill`（F7F9FC）命中偶数数据行 | 没做隔行底纹（D7 高频漏项） |
| `X6` | `pane state=frozen` 且 `ySplit≥1` | 没冻结首行，下滚丢列名（D7 高频漏项） |
| `X7` | 指定列每格有 `<f>`（需 `--check-formulas`） | 派生列写死值，源数据变动不重算 |

- **表头行自动识别**：同一行 ≥2 个非空单元格的最上面一行，兼容「第 1 行大标题、第 3 行表头」。
- `--override` **仅收 JSON 字符串**（与 `assert_layout.py` 同口径，不认文件路径）。
- **改既有文件时**以原文件约定为准（`override.existingFileConventionsWin`），
  不要把用户原有的网格线/冻结强制改掉。用户显式要求某项时用 `--override` 切基准。
- 退出码：0 全过 / 1 有 FAIL / 2 用法或包结构错误。

**任何新建 xlsx 交付前必须跑本脚本**；文件级产出按其专属规则执行，渲染目检（压字/截断/变形）与它互补。实际使用 `excel_edit` 的 live 编辑，只在该格式当前已放行且适用的能力边界内按工具结果与 XLSX 技能规则执行，不把新建版式门禁自动套用；XLSX 的强制渲染规则也不因编辑通道分流而取消。

### geometry.py — 几何与只读访问

```python
import sys; sys.path.insert(0, "<此目录>")
from geometry import Docx, read_page_box, EMU_PER_CM, q, para_text, cells_text

with Docx("a.docx") as d:
    print(d.page.as_dict())        # 版心尺寸，全部从 sectPr 实算
    print(d.rels("document"))      # {rId: (类型, 包内绝对路径)}
```

不硬编码 14.65cm 一类魔法数字。缺 sectPr 时 `d.page` 为 `None` 而非抛错。

### 交付自检五件套（2026-12-04 新增）

以下五个脚本服务于 `docx` 技能「五条硬闸」。**完整通用判据见完整权威表 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md` 的 H-1~H-5，
真实案例见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`**，本节只列接口。

| 脚本 | 用途 | 关键参数 |
|---|---|---|
| `assert_field_sources.py` | 字段来源硬闸：`inferred` 类默认不通过 | `--data` `--doc` `--allow-inferred` |
| `assert_render_geometry.py` | 渲染体几何验收（读图不可用时的替代） | `--baseline` `--check-table-continuation` `--forbid-text` |
| `assert_toc.py` | 目录可用性（悬空 PAGEREF / 静态页码） | `--pdf` `--toc-pages` `--allow-dangling` |
| `assert_delivery_claims.py` | 交付声明不得超出实际检查 | `--doc` `--render-dir` `--reply` |
| `extract_layout_facts.py` | 按语义分组统计模板版式 | `--from-chapter` `-o` |

```bash
python assert_field_sources.py out.sources.json --data in.json --doc out.docx
python assert_render_geometry.py out.pdf --baseline tpl.pdf --check-table-continuation
python assert_toc.py out.docx --pdf out.pdf
python assert_delivery_claims.py 交付说明.md --doc out.docx --render-dir work --reply reply.md
python extract_layout_facts.py 模板.docx --from-chapter 第六章 -o layout-facts.json
```

**共同约定**：退出码 0 通过 / 1 不达标 / 2 用法或文件错误；stdout 单行 JSON
（`{"passed":bool,"code":"...","actual":{...}}`），**判据是退出码不是文字**。

**几何验收的 PDF 后端**：优先 `pymupdf`，缺它时 `assert_toc.py` 退回 `pdfplumber`
（结论会带 `confidence: low`），`assert_render_geometry.py` 则返回
`PDF_SUPPORT_MISSING` 并提示改传 `.docx` 走文本级回落。
`pymupdf` **已实测可用**（锁定 1.26.6，见 `python-skill-requirements.json` 的 `_comment`：
2.x 会连带 onnxruntime 等约 190MB 无用 ML 依赖，1.26.6 提供同样的几何 API 但只占 49MB）。

## 目录

```
office-base/
├── validate.py                 统一入口
├── normalize_ooxml.py          顺序归一化
├── content_assert.py           内容量断言（--baseline 包完整性）
├── assert_layout.py            版式断言 + bottomLine 底线守卫（docx 第 5 道门禁）
├── assert_sheet_layout.py      xlsx 版式门禁 X1–X7
├── xlsx_probe.py               xlsx 存盘前探查（WPS 单元格图片风险）
├── xlsx_facts.py               xlsx 包结构计数（上面两个脚本共用口径）
├── geometry.py                 几何与只读访问
├── assert_field_sources.py     【补】字段来源闸：防「数据没有却自己填」
├── assert_render_geometry.py   【补】渲染体几何验收（读图不可用时的替代）
├── assert_toc.py               【补】目录可用性（悬空书签 / 静态页码）
├── assert_delivery_claims.py   【补】交付声明不得超出实际检查
├── extract_layout_facts.py     【补】按语义分组统计模板版式
├── scripts/
│   ├── preflight.py            环境预检（解释器/模块/Node/系统工具，唯一权威）
│   ├── smoke.py                【补】脚本加载性自检（改 SKILL.md 后跑）
│   ├── smoke-baseline.json     【补】smoke.py 的已知状态基线
│   ├── gate_probe.py           【补】门禁「文档参数」实跑探针（需样本）
│   └── render_pdf.ps1          WinRT PDF→PNG（docx/xlsx 共用，需 PS 5.1 + BOM）
├── references/
│   └── e12-bid-failures.md     标书任务实录（few-shot，非规则）
├── validators/                 上游 XSD 校验器（base/docx/pptx/redlining）
├── helpers/                    上游辅助（安全解包、pptx chart/slide/theme）
├── schemas/                    全套 OOXML XSD（39 文件，1.1 MB）
├── vendor/defusedxml/          随包 defusedxml 0.7.1
├── LICENSE.txt                 Apache-2.0
└── NOTICE                      来源与本地修改声明
```
