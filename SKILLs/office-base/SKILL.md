---
name: office-base
description: OOXML 共享底座（校验/归一化/内容断言/几何）。供 docx、pptx、xlsx 技能内部调用（pdf 仅用 validate.py 的头尾检查），不直接面向用户，用户不应单独触发。
---

# office-base

OOXML 文档四类确定性工具的共享底座。**这不是用户技能**，docx / pptx / xlsx 技能
通过相对路径调用本目录脚本，避免各技能重复携带同一份 XSD 与校验器。

> **对 `pdf` 的能力只有一项：`validate.py` 的头尾健全性检查。**
> PDF 不是 OOXML，`content_assert.py` / `assert_layout.py` / `normalize_ooxml.py`
> **都不接受 `.pdf`**（实测 `unsupported extension: '.pdf'`）。pdf 技能只调用
> `validate.py`（+ `preflight.py`），不要以为它享有和 docx 同级的门禁栈。

## 何时使用

只有当某个上层技能需要以下能力时才调用：

| 需求 | 入口 |
|---|---|
| 交付前校验 XML 是否合规 | `validate.py` |
| 修 XSD sequence 顺序错误 | `normalize_ooxml.py` |
| 防止「空包假通过」 | `content_assert.py` |
| 版式断言 + 交付底线守卫（任何生成或文件级写出的 DOCX 交付前必跑） | `assert_layout.py` |
| xlsx 版式门禁（网格线/隔行底纹/冻结/字体/字号，**任何新建或文件级校验场景的 xlsx 交付前必跑**） | `assert_sheet_layout.py` |
| 存盘前查 WPS 单元格图片会不会丢 | `xlsx_probe.py` |
| 算版心尺寸、查 rels 指向 | `geometry.py`（import） |
| 填模板的任务：防「数据没有却自己填」 | `assert_field_sources.py` |
| 看不到图时：几何验收替代目检 | `assert_render_geometry.py` |
| 文档含目录：防悬空书签 / 页码错 | `assert_toc.py` |
| 写交付说明前：防「一句总结盖过没做的事」 | `assert_delivery_claims.py` |
| 从既有文档提取版式（不是给定参数） | `extract_layout_facts.py` |

## 脚本清单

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

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：补 assert_layout.py 脚本清单条目。此前底座
     「推荐调用顺序」未把版式断言列为交付前必跑项，绕开 office-routing 直写 docx 时
     底线规则不可达。参数口径已对照脚本 main() argparse 与头部注释核实。 -->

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

<!-- nextclaw-mod: 2026-12-02 新增（D7/P2 签名消费补全）。assert_layout.py 只覆盖 docx；
     xlsx 的版式取值一直只有散文描述、没有代码门禁，D7 实测 X3 网格线 / X5 隔行底纹 /
     X6 冻结首行三项全缺而无人发现。本脚本把 general-sheet.json 的取值变成可执行断言。 -->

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

以下五个脚本服务于 `docx` 技能「五条硬闸」。**通用判据看 `docx/SKILL.md`，
真实案例看 `references/e12-bid-failures.md`**，本节只列接口。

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

## 依赖

- Python 3.11（随包 `resources/python-win` 实测 3.11.9；文档早前写 3.12 是笔误）
- `lxml`（必需，XSD 与树操作都靠它）
- defusedxml —— **已随包 vendored 在 `vendor/`**，无需 pip 安装。
  `validate.py` 会在 import 前把 `vendor/` 插入 `sys.path`。

若自行调用 `validators/` 或 `helpers/` 子模块，需同样确保 `vendor/` 在
`sys.path` 中，否则 import defusedxml 会去找系统包。

### smoke.py / gate_probe.py — 文档-实现一致性自检（改文档后必跑）

<!-- nextclaw-mod: 2026-12-04 新增。背景：这轮实测发现 4 处「文档写的命令跑不通」的缺陷，
     全部靠 grep / 读代码都发现不了，必须真敲一遍命令。既然必须真敲，就不该每次人工敲 ——
     固化成两个脚本：一个验「脚本能不能加载」，一个验「文档的调用形态能不能跑出结论」。 -->

**这两个脚本不是交付门禁，是「改完 SKILL.md 之后的自检」。** 它们验的对象是文档本身。

| 脚本 | 验什么 | 何时跑 | 不需要样本 |
|---|---|---|---|
| `scripts/smoke.py` | 每个脚本按它该有的方式能否加载（`--help` / 空跑），按失败首因分档 | 改完任一 SKILL.md 后 | ✅ |
| `scripts/gate_probe.py` | 门禁脚本按**文档里写的参数形态**能否跑出结论 | 改了门禁调用示例后 | ❌ 需样本产物 |

```bash
PY="$SKILLS_ROOT/../resources/python-win/python.exe"   # 必须随包 Python，系统 Python 缺包会假失败

# 1) 加载性自检（26 个脚本，约 10 秒）
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py"
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py" --only pptx,xlsx
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py" --update   # 确认新状态无误后写基线

# 2) 文档参数实跑（需一份合格产物）
"$PY" "$SKILLS_ROOT/office-base/scripts/gate_probe.py" \
    --docx out.docx --xlsx out.xlsx --pptx deck.pptx --pdf out.pdf --outdir .
```

**`smoke.py` 的六个状态，只有前两个是「正常」**：

| 状态 | 含义 | 该怎么办 |
|---|---|---|
| `OK` | 能加载 | 无 |
| `NEEDS_BOOTSTRAP` | 缺 `sys.path` 引导（同目录有该模块，只是没进路径） | 文档必须写「引导写法」调它，不能裸跑 |
| `NO_HELP` | 脚本没有 `--help`（裸 `sys.argv` 风格） | 正常，探针会自动改用空跑 |
| `MISSING_DEP` | 缺第三方包，且本机装不上 | 文档必须标注「本机不可用 + 替代路径」 |
| `ENV_LIMIT` | 宿主权限拒绝（临时目录删不掉等） | 环境问题，非脚本缺陷；真机复验 |
| `OTHER` | 待查异常 | **优先看这个** |

**`gate_probe.py` 的价值在反向测试**：它曾抓住 `assert_sheet_layout.py --json` 的
接口不一致 —— 同一族里 `assert_layout.py --json` 是开关、`assert_sheet_layout.py --json`
要 FILE，文档按开关写，照抄报 `rc=2 expected one argument`。
把 bug 故意注回去，工具能复现抓出；恢复后 14/14 通过。

> **为什么不能进 CI**：这两条都要 Windows + 随包 Python + 真产物样本；
> CI 跑在 ubuntu 上且没有这些 Office 依赖。**它们是本地开发期工具**，
> 不是流水线门禁。CI 里的 `build-skills` 只验打包，不验可执行性。


### Python 解释器：唯一权威是 `preflight.py` 的输出

<!-- nextclaw-mod: 2026-12-02 统一路径发现口径（P3 零碎项）。此前四份 SKILL.md 各写各的：
     docx 写 %APPDATA%/<产品>/、office-routing 与 pptx 写 %APPDATA%/NextWork/、
     xlsx 写 %APPDATA%/NextWorkTest/。产品名是构建变体（NextWork / NextWorkTest /
     开发态各不同），**写死任何一个都只在那一变体上成立**，换变体即失效，
     而失效表现是「静默降级到缺模块的解释器」（E3 丢筛选的根因形态）。 -->

盘上常有 **2 份以上** Python 运行时，内容不同、可写范围也不同：

| 来源 | 路径写法 | 特点 |
|---|---|---|
| 客户端用户级（**优先**） | `%APPDATA%/*/runtimes/python-win/python.exe` | 可写任意用户目录；模块少（多数只有 `lxml` + `python-docx`） |
| 随包（安装目录） | `<安装目录>/resources/python-win/python.exe` | 模块全（`openpyxl` / `python-pptx` / `Pillow` / `pypdf`）；**只能写仓库内目录**，写到用户工作目录会 `PermissionError` |
| 环境变量注入 | `$PYTHON` / `$LOBSTERAI_PYTHON_ROOT` | 引擎注入时的权威值 |

**判定规则（不要靠猜，也不要写死产品名）**：

1. **先跑预检**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`。
   它用 `%APPDATA%/*/runtimes/...` 通配 + 安装盘符扫描发现全部候选，**不需要你猜产品名**。
2. **看 `recommended_python_for.<模块名>`**：任一解释器带该模块即可用，用它给的
   `python` 路径调用。**只有所有解释器都缺该模块**才走替代路径（如降级 SheetJS）。
3. **写路径时用通配**：文档里写 `%APPDATA%/*/runtimes/python-win/python.exe`，
   不写 `%APPDATA%/NextWork/...` 或 `%APPDATA%/NextWorkTest/...`——产品名随构建变体变化。
4. 已有 `$PYTHON` 环境变量时直接用它，它才是引擎实际选定的那个。

**绝对不要**：裸 `python`（PATH 上可能是别的版本、缺 `lxml`）；现场 `pip install` / `npm install`。

## 推荐调用顺序

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：把 assert_layout.py（第 5 道门禁，含 bottomLine
     底线守卫）纳入交付前必跑项。评测 D4c 中模型绕开 office-routing 直写 docx npm，
     照做用户「8pt/0 边距」零风险提示——根因之一是底座调用顺序未列版式断言，
     不走 routing 时底线规则不可达。现明确：任何 docx 交付（含兜底直写）前必跑底线检查。 -->

**docx 正式路径（office-routing，固定流水线不可换序）**：

```
生成 → normalize_ooxml.py → validate.py → content_assert.py
     → apply-signature.py（office-routing）→ assert_layout.py → 交付
```

**任何生成或文件级写出的 DOCX 交付前（含直写脚本的兜底路径），必须跑 `assert_layout.py` 的底线检查**：

```bash
python "$SKILLS_ROOT/office-base/assert_layout.py" <产物.docx> --signature general-doc --json
```

底线维度 `bottomLine`（正文 ≥9pt / 四边边距 ≥5mm / 页码域有效 / 文件可打开）
**不受 `--override` 影响**，`run()` 无条件执行；跌破即 FAIL，不得交付。
不走 routing 的直写产物没有签名基准时，用 `general-doc` 兜底跑，底线检查同样生效。

顺序不可颠倒：归一化可能改变结构，断言必须在最后一次写盘之后；
`assert_layout.py` 必须在 `apply-signature.py` 之后——它验的是补丁后的成品。

**整包复验与多轮门禁（文档级要求）**：<!-- nextclaw-mod: 2026-12-01 P-1/P-2 教训。
     A4 实证：数值修复只扫可见页面漏 notesSlides；B4 实证：多轮修改无快照、
     旧轮交付物消失。脚本实现由另案落地，此处先立文档级口径。 -->
文件级生成／编辑路径需要复验时，`content_assert.py --baseline` 与 `assert_layout.py` 的对象必须是**修复后的整包**（最后一次写盘后的完整产物），不是修复前的旧件、也不是只抽查被改的 part；多轮的文件级产物也按各格式门禁逐轮复验，不只验最后一轮。轮次快照与历史保全的完整纪律统一见「轮次快照与历史保全（xlsx / docx / pptx）」；交付保真判据与触发作用域统一见「交付保真检查清单（按作用域）」。这些生成／文件级检查不外推到正常的内置 live 编辑：live 按其工具结果、支持能力与各格式专属规则执行。反例来源：A4/B4 评测（2026-12-01）。

## 编辑交付通道（跨格式：xlsx / docx / pptx）

写盘按**用户是否要改已有文件、工具真实能力、写盘方式**分为以下通道，三格式共用同一逻辑；可用操作名以当前工具声明为准。这里是通道、命名与声明的唯一规范源，各格式只保留自己的操作与专属门禁，不再另立“兜底”口径。

| 通道 | 何时使用 | 写盘与命名 | 回复义务 |
|---|---|---|---|
| **A. Live 原地通道（在格式当前适用范围内优先）** | 已有目标文件，对应内置编辑器能打开并接管为可编辑状态，所请求操作在已声明能力内且属于该格式当前验证／放行范围，未被保护规则阻断。**各格式现行边界以对应技能为准**；Word、PowerPoint 沿用各自规则；XLSX 目标宿主尚未验收，当前仅可按该技能的证据边界条件性选用简单 live，不把复杂簿当作已放行或已全面保留。 | 用 `word_edit`／`ppt_edit`／`excel_edit` 在正常保存流程中就地修改，原文路径保留并自动保存。**不标 `_fallback`、不写【兜底交付】、不改成脚本另存。** | 实际保存的文件与变化对象／状态、本轮写前快照实际路径；保存失败、只读、部分失败或待核对如实写明。 |
| **B. Planned 文件级** | 从零生成新文件；已有文件但用户主动选择文件级；需要修订留痕、批注／页眉页脚、母版／主题 XML 等内置明确做不到的结构改动；按该格式当前验证边界明确分流到文件级的类别（如 XLSX 的已知未通过范围）；或按规则选择非 live 的新文件产出。 | 用正常业务名输出新文件，默认不覆盖原件，**不使用 `_fallback`／【兜底交付】**。`track_replace.py` 输出修订留痕新文件是典型 planned，不是降级。只有用户明确要求改原文件且方法安全、先备份，文件级脚本才可改原文件。 | 说明采用什么文件级方式、为何不是 live、新文件实际路径、原件是否保持、做了哪些验证。语义或内容差距过大时按质量底线拒绝，不把差异包装成成功。 |
| **C. Fallback 降级兜底** | 本应且本可尝试 live，但工具确实未提供／不可用、超过能力闸、允许重试后打开仍失败等非保护性原因，且文件级仍能完成同一目标。 | 从**稳定副本或未受污染的原件**另存新文件，命名为 `<原名>_fallback.<原扩展名>`；冲突时追加 `-2`、`-3` 占用新名，绝不覆盖原件或历史。正常新生成或主动 planned 不得冒充 fallback。 | **回复第一行固定为【兜底交付】**，随后写实际输出路径、可复核的具体原因、实际方式；路径必须按字面读回。适用下方「降级兜底细则」。 |
| **X. 保护阻断（不产生绕行输出）** | 目标段落有 pending tracked revisions；权限／安全只读、禁止操作、强制校验拒绝；必需输入缺失等。 | **不写盘、不自动接受或拒绝／删除修订、不清理批注、不以解包重写绕过，不称为允许降级。** 仅目标受保护时，同批其他可编辑目标仍可按实际结果处理。 | 说明被阻断的目标、具体保护原因与合规下一步（改选可编辑目标、由用户处理保护状态等）。不推荐当前构建不存在的 resolve 能力或不可用的 tracked 模式。 |

**三条边界。** ① “内置本来不声明支持”的结构需求（如修订留痕、改母版／主题 XML）或按格式当前验证边界从一开始就分流到文件级的类别，属于 planned 文件级，不先尝试必失败的 live 再宣布 fallback；“位于适用范围内本应 live，却因大小闸、未挂载、打开失败等非保护性限制”才是真实降级。② live 失败或超时先重新读取实际文件／结果：`word_edit` 批量可能部分已生效，不可假定整批回滚；已部分生效先记录并保留当前可恢复状态，确需文件级兜底时从稳定副本生成，不拿半改文件静默覆盖。PowerPoint／Excel 声明无效批次整批不应用、每批一次撤销，但超时与保存异常仍须核对；“每批一次 undo”不替代跨轮快照或自动备份。③ “保留未触碰内容／格式、主题等”是工具的设计口径，不是对任意损坏输入或所有特性的无限保证；成功、失败与是否保存只依据实际工具状态（applied／proposed／outcomes 等）和必要读回，不夸称完美保留。

## 轮次快照与历史保全（xlsx / docx / pptx）

适用于三种格式的 live 与文件级输出。这是助手工作时序纪律，**不承诺运行时已实现自动版本库或事务回滚**。

1. **按交付轮，不按每次工具调用。** 一次向用户交付可打开产物的助手回合算一轮；同一轮内多次工具调用、批量 edits、失败后同轮修正或重写不重复编号，也不为未交付的中间稿另建备份。下一轮再次写盘前才产生下一个 `rN`。快照复制写盘前磁盘上的真实状态，包括上一轮部分失败后的实际产物。
2. **首次与后续命名。** 直接放在产物同目录（不放隐藏子目录）。改写已有交付物时，首次助手写盘前先把原件复制为 `<名>.r0.bak`；第 N≥1 次后续交付轮写盘前，把上一轮产物复制为 `<名>.rN.bak`。`<名>` 是不含扩展名的业务文件名，保留原扩展名并插在扩展名前，例如 `报价单.r0.bak`、`报价单.r1.bak`；不要把原扩展名重复进名称（`报价单.xlsx.r1.bak` 是错的）。不得覆盖或挪藏既有备份；编号已占用时取下一个未占用序号并回报实际路径。**从零新建**的首次写盘前没有原件或上一轮产物，无可复制对象：直接写新文件，不伪造 r0 或预建 rN；该产物下一交付轮写前复制为 `<名>.r1.bak`。
3. **逐轮回报实际路径。** 已有文件首轮写前生成 r0，回复列出实际原件、生效输出与 r0；第二轮写前生成 r1，回复列出 r1，依此类推。从零新建首轮直接列生效输出，第二轮起列写前快照 rN。有多个产物时逐一对应；不得只称“已备份”却不给路径，也不得列出未创建的备份。
4. **历史只增不删。** 任何清理不得擅自删除、移走隐藏或覆盖原件、`.bak`、旧轮输出或历史文件；只有用户明确授权且目标确定时才可清理，并明确列出删了什么。符合当前适用范围的 live 自动保存是正常通道，同样不授权抹掉历史；快照也不授权文件级脚本覆盖用户原件。

专属边界仍有效：XLSX 文件级脚本写入默认另存新文件，快照不是直接覆盖用户原件的许可；用户明确要求文件级就地修改时须先备份且方法允许。DOCX 的修订留痕等文件级输出同样在每轮写前留档；不把 rN 误解为仅脚本通道才需要。

## 兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）

> 本节是「编辑交付通道」中 **C. Fallback 降级兜底**的细则，不适用于正常新生成、主动 planned 文件级、修订留痕新文件或 live 原位自动保存。只有本可尝试 live、却因非保护性限制真实降级时才适用，不能把保护阻断包装成兜底。

<!-- nextclaw-mod: 2026-11-30 新增。真实评测事故（B3 题）：应用内编辑器路径报
     「No Excel editor is handling this file」后，模型 Copy-Item 上一题产物充当本题交付物，
     文件名、声称路径、实际内容三者不一致，文件名层面无任何兜底标识。
     兜底可接受，冒充不可接受。本条为各格式技能共用底座条款，docx / pptx 技能引用本节。 -->

已有文件本应且本可经对应内置编辑工具尝试 live，但工具未提供／不可用、超过能力闸或按规则重试后仍无法打开接管等真实限制，且文件级能完成同一目标时，才**允许**走降级兜底。兜底产物必须同时满足四条，**缺一条即判交付不合格**：

| # | 约定 | 可验收判据 |
|---|---|---|
| 1 | 文件名带 `_fallback` | 从稳定副本另存为 `<原名>_fallback.<原扩展名>`；冲突时追加 `-2`、`-3` 占用新名，如 `报告_fallback-2.docx`；不得覆盖原件、历史或占用正常交付物名 |
| 2 | 回复首行声明 | 回复第一行固定为【兜底交付】，含实际路径、可复核的具体降级原因与实际采用的方式 |
| 3 | 路径字面一致 | 回复声称路径与实际落盘路径逐字符相同；交付前用同一路径串读回一次 |
| 4 | 差距过大可拒绝 | 结构保真或就地编辑语义无法满足时，说明取舍并拒绝交付，不得硬凑文件 |

回复首行的固定格式（跨三格式统一，只替换尖括号内内容）：

```
【兜底交付】本文件非编辑器 live 产物，实际经 <保 part 重写 | zip 级只增不改 | 从零重建 | 定点 OOXML 改写 | 脚本另存新产物> 生成；
降级原因：<具体到可复核的事实，如「桥接无应答，工具连续超时 60s」>。
交付路径：<与实际落盘逐字符一致的路径>
```

方式按实际汇报：保 part 重写、zip 级只增不改、从零重建、定点 OOXML 改写（只改目标结构、保留未触 part）、脚本另存新产物（如修订留痕）等，不把 planned 需求硬套为“降级成功”。降级原因必须可复核；写「环境限制」「不可用」这类空话视为未声明。正常新生成、主动 planned、tracked 留痕新文件与 live 均不使用本节标记。
禁止跨任务、跨产品目录复制既有产物充当本题交付物 —— 这是本条要拦的核心行为。

**正例**：产物落在 `Q3销售分析_fallback.xlsx`，回复首行即上述声明，路径与实际一致，
且已过 `content_assert.py` 门禁。
**反例**（B3 真实做法）：复制上一题（B1）产物改名为本题交付物，回复首行是任务说明、
N/A 声明埋在中段，声称路径与实际来源不符 —— 四条全违。

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：兜底 docx 同样必须过底线检查。直写脚本兜底
     绕开了 routing 的签名流水线，但底线（正文≥9pt/边距≥5mm）不因此豁免。 -->

**兜底交付的 docx 同样必须过底线检查**：交付前跑
`python "$SKILLS_ROOT/office-base/assert_layout.py" <产物.docx> --signature general-doc --json`，
确认 `bottomLine` 维度（正文 ≥9pt / 四边边距 ≥5mm / 页码域 / 可打开）无 FAIL。
跌破底线的兜底件须在【兜底交付】声明中**写明跌破的具体维度、风险与用户确认情况**
（用户是否被告知、是否明确坚持），不得静默交付；字号与边距跌破底线原则上应拒绝交付
（见 office-routing §3.1b：不豁免）。

各格式技能可在本节之上加更严格的专属要求（例如 xlsx 的保 part 门禁），但**不得放宽**这四条。

## 交付保真检查清单（按作用域）

本表统一交付保真检查的判定口径、真实执行载体与触发时机，**不取代各技能的完整命令示例、工具用法与案例**。各技能保留可执行步骤、专属门禁与底线，不在多处另写可独立漂移的判据。表中有脚本的以实际退出码／输出为准；标为模型／人工的必须留下核对依据，不能写成“程序已判”。`smoke.py`／`gate_probe.py` 是文档—实现接口自检，不证明内容真实性。

| 编号 | 检查断言：怎样算通过 | 执行载体／归属 | 触发时机与作用域 |
|---|---|---|---|
| **S1-1** | 原文没有的事实一字不加：人名、负责人、地点、日期、编号、状态以原文为准；未指派、未完成、未注明不得推断补齐为事实，缺年份等保留原文并注明。 | 模型／人工逐条对照来源；无独立脚本。 | S1 源内容定稿后、排版前；从材料生成或改写内容。 |
| **S1-2** | 不给原文条款增加条件、改变起算点或期限；行业惯例等新增内容必须单独成条并标“补充条款”，不混入原文改写。 | 模型／人工逐条对照来源；无独立脚本。 | 同上；尤其合同、纪要、一切据原文改写。 |
| **S1-3** | 自查表逐句如实：声称“无改动／未新增条件”前，逐条核对“自…起、后、内、之日起、付清”等条件词与原文；有差异就写出，失实自查按编造处理。 | 模型自查＋人工核对差异；无独立脚本。 | S1 内容及自查表完成时、继续排版前。 |
| **S1-4** | 用户要求“可筛选”的跟踪表／清单必须实际带 `autoFilter` 或 `tableParts`（表格对象）；DOCX 表无法满足时用 XLSX 承载，交付前解包确认存在，缺失不合格。 | 模型自查＋解包结构核验；无已核验的专用脚本。 | 按需：任务明确要求可筛选的数据清单。 |
| **S2-1** | 生成的 `layout.html` 搜索 `display:flex`、`display:grid`、`float` 均零命中。 | 模型／人工静态检索自查；无独立脚本。 | S2 排版完成、HTML 转 DOCX 前。 |
| **S2-2** | `layout.html` 搜索 `var(--` 零命中，不依赖未实现 CSS 变量。 | 模型／人工静态检索自查；无独立脚本。 | 同上。 |
| **S2-3** | `layout.html` 搜索 `em;`、`rem;` 等不支持的相对单位零命中。 | 模型／人工静态检索自查；无独立脚本。 | 同上。 |
| **S2-4** | 每个图片元素在段落内，源为 `data:image/...;base64`，宽度不超过 540px。 | 模型／人工检查 HTML；无独立脚本。 | 同上。 |
| **S2-5** | 所有并排版面均由表格实现，不用不支持的弹性／网格布局模拟。 | 模型／人工检查 HTML；无独立脚本。 | 同上。 |
| **S2-6** | 所选 signature 必需字段齐全（如合同签署栏、公文标题块与版记；其余以签名为准）。 | 模型对照所选签名规则；无独立脚本。 | 同上，按任务签名。 |
| **S2-7** | 页脚模板含 `PAGE` 与 `TOTAL_PAGES` 两类占位符，生成后页码可解析。 | 模型／人工检查 `footer.html`；无独立脚本。 | 同上。 |
| **G-1** | 子元素顺序归一化完成；手改过的 DOCX 必须亲自跑，结果文件可用于后续验证。 | `normalize_ooxml.py`；退出／产物为准。 | 生成流水线或文件级手改后的第一道。 |
| **G-2** | OOXML 包通过 XSD／结构校验，缺关键 part 或顺序损坏不得进入交付。 | `validate.py`；以退出码为准。 | 归一化／版式补丁后的第二道。 |
| **G-3** | 内容量断言通过，防 0 段空壳假通过。 | `content_assert.py`。 | 结构通过后的第三道。 |
| **G-4** | 标题与预期一致，防文件名与正文标题串写。 | `content_assert.py --expect-title`。 | 交付前标题一致性检查，第四道。 |
| **G-5** | 成品版式按签名逐维断言通过，含不可被 override 关闭的底线守卫（正文最低字号、四边最低边距、有效页码域、可打开）；补丁后的成品为验收对象。 | `assert_layout.py --signature`；仅对适用 DOCX。 | 全部版式补丁之后、交付前，第五道。 |
| **H-1** | 从输入数据填充模板时，交付前提交来源对照表，每个已填字段声明 `data`／`template`／`inferred`／`blank`；`data` 须回查源数据并能在产物正文找到，`inferred` 默认不通过，仅任务卡明确授权时逐字段列白名单（只写字段名，不写理由），`blank` 在交付说明逐条列出。 | `assert_field_sources.py`；退出码／JSON 结果为准。 | 任何从外部输入数据填充模板的任务（标书、合同、报表、公文、简历等）；数据在外部、模板留空位。 |
| **H-2** | 产出排版文档后必须真实验收：能读图时逐页看实际渲染；模型不支持读图时不得跳过或虚称，改用机器几何判据（如空白页、文字越界、底边裁切、跨页表头、禁词）；可视与几何替代不得互相冒充，结论只报告实际覆盖范围。 | `assert_render_geometry.py` 用于 DOCX 渲染体几何验收，先以 `--baseline` 排除模板固有缺陷；无 PyMuPDF 时按脚本提示改用支持的输入。 | DOCX 交付且需实际读图验收、或模型不能读图时；其它格式范围见下方边界，不把本行外推为统一强制取图。 |
| **H-3** | 从既有文档提取版式后再新做时，先按语义分组统计再取主流值；占比低于 80% 视为组内不统一，须继续分子类；报告版式数值须同时报分布，表格文字单独成组。 | `extract_layout_facts.py`；输出主流值、占比与 `mixed` 告警，再按规则判断。 | 任务要求从参考件提取格式／版式并复刻，未直接给出参数时。 |
| **H-4** | 含目录时交付后须可直接使用：按无目录、静态目录、域目录＋书签齐全、域目录＋书签缺失分支判定；缺书签的悬空域不得让用户按 F9 了事，修复后核实际页码与书签；确需 F9 的情况按技能规定声明。 | `assert_toc.py`；优先 PyMuPDF，缺省退 pdfplumber 时 `confidence: low` 需复核。 | 文档含 TOC 域或静态目录；或指导修复目录时。 |
| **H-5** | 交付说明与对话回复的声明都不得超出实际检查：具体可核断言须与交付物一致；整体性断言须有证据，否则限定范围或改写。过闸不证明真的看过图，只防无依据的声称。 | `assert_delivery_claims.py`；同时核查交付说明与对话回复，不能只查文档。 | 任何要写交付说明或向用户汇报的任务；尤其含检查通过、目检、保真等断言时。 |
| **SIG-1** | 所选签名的 `checklist` 逐项通过；可机械判的版心、页码域、段数等程序判，只有人能读的条款编号连续、金额大小写一致、日期格式、逐字字段等逐条读，不能跳。 | `signatures/<id>.json` 的 checklist；机械项配 `assert_layout.py`，语义项人工／模型。 | 选定 DOCX 签名后、最终交付前；逐签名展开的动态清单。 |

**计数与边界。** 固定条目为 S1 四条、S2 七条、G 五条、H 五条，共 **21 条**，另加按所选签名展开的动态 SIG-1 规则；不把历史零散提示塞进矩阵。**S1／S2、G、SIG 源自 Word 生成链路**，不能把 XSD、DOCX 排版断言或 S1 的 HTML 自检外推到 XLSX／PPTX；G 组用于适用 DOCX 的生成或计划内文件级手改验收，不套到正常 live。H 组源自 DOCX 五条硬闸，脚本接口归本底座；H-1／H-3／H-4／H-5 按表内触发条件执行，其它格式有同类任务（如填模板来源、复刻版式提取、目录、交付声明）时沿用判定原则，但不冒用 DOCX 专用工具。**H-2 的“不能看图时用几何替代”只适用于 DOCX 的可视验收条件；XLSX 仍按其专属规则强制渲染与门禁，PPTX 必须运行 `qa_deck.py`，并按其条件原生渲染规则区分结构／几何通过、原生视觉复核、未做原生视觉，本矩阵不新增强制取图。** 三格式专属探查、保 part、公式重算、版式签名与渲染要求由各格式掌握；跨格式共享的是编辑通道、轮次快照、真实降级与如实声明纪律。

**运行手册仍保留。** DOCX 五道门禁的命令、顺序与退出码解读留在生成技能，判据与责任以本表为准；签名文件动态清单仍是逐项来源，不把人工语义项写成脚本已验证。

## 渲染目检工具纪律（跨格式共用）

<!-- nextclaw-mod: 2026-12-02 E1 真实事故：view_image 拒收工作区外路径后，模型先后试
     file:// / 本机 HTTP / data URI 全部失败，最后决定把 46KB base64 手抄进工具参数——
     单轮生成 131072 token 撞输出上限（28 分钟），子任务被引擎强制收尾成「未完成」，
     主会话因此多等 26 分钟。本节把正确路径写死，杜绝绕路。 -->

本节规定**当你已按适用规则渲染、需要看图时**如何读取与使用工具，本身不是新增强制渲染门槛：DOCX、XLSX 的强制取图按各自技能，PPTX 只在原生视觉复核触发时使用，不能把本节当作所有格式每次交付都必须出图的依据。渲染出的 PNG/JPEG 逐页目检，**只用 `read` 工具直接读图片文件**（多模态模型可直接看图，
且 read 与 write/exec 同权限域，工作区内产物路径一律可读）：

```
read {"path": "<产物目录>/preview/page-01.png"}
```

**禁止的绕路**（每条都有真实事故背书）：
- ❌ 把图片 base64 抄进 `view_image` 的 data URI 参数 —— 几十 KB 的 base64 会占满单轮
  输出上限，触发 length 截断，任务被判未完成。**任何情况下不得手抄 base64。**
- ❌ 为绕过路径限制起本机 HTTP 服务再给 view_image 喂 URL —— SSRF 防护会拦回环地址。
- ❌ `view_image` 报 "not under an allowed directory" 后反复换姿势重试同一工具 ——
  该工具的媒体白名单不含工作区产物目录，**换 read，不换姿势**。
- `view_image` 仅在图片本来就在其白名单目录（如会话媒体目录）内时才可用。

## 并发与 COM 实例纪律（跨格式共用）

<!-- nextclaw-mod: 2026-12-02 E2 真实事故：E1 的 XLSX 子任务与 E2 主任务同时用
     GetActiveObject('KET.Application') 抓同一个活 WPS 实例，一方崩溃/关簿殃及另一方
     （0x800706BA RPC 服务器不可用 = 进程级死亡），E2 五次崩溃全走兜底，47 分钟。 -->

- **多任务/多子代理并发期间，COM 一律 `New-Object -ComObject` 新建私有实例**，
  用完只 `Close()` 自己打开的文稿/工作簿并释放引用；**仍然不得 `Application.Quit()`**
  （Office COM 是单实例服务器，New-Object 也可能附着到用户活实例——执行层会拒绝
  创建+Quit 同命令，见各格式技能「硬规则」）。`GetActiveObject` 抓共享活实例仅限
  「确认全机只有本会话在操作 Office」的单会话场景。
- 共享实例下任何一方 `Quit`/崩溃都会杀死其他会话的进行中操作；症状是
  `0x800A01A8 对象丢失`、`0x800706BE RPC 失败`、`0x800706BA RPC 服务器不可用`。
  见到这三个错误码，先怀疑并发争用，不要反复重试同一实例。
- 重算/导 PDF 这类短操作优先 zip 级方案或独立实例；编辑器桥接路径超时后
  按各技能降级阶梯走，不要在同一 COM 实例上无限重试。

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

## 注意

- 上游校验器对**空包假通过**，永远不要只跑 validate.py 就交付。
- `--auto-repair` 会**原地修改**输入文件（打包文件直接写回）。
  这是**工具能力**，不等于**任务纪律**：交付任务里「不得覆盖用户源文件」
  （docx/xlsx 技能均有此条）依然优先——不要为了修 xml:space 就把用户的源文件改了。
  正确顺序是：先另存副本 → 对副本跑 `--auto-repair` → 校验 → 交付副本。
  确需原地修时先备份，并在交付说明写明改了什么。
- xlsx 与 pdf 分支的能力远弱于 docx/pptx，报告里不要声称「已 XSD 校验」。
- 编辑器路径降级走兜底时，四条兜底交付约定（文件名 `_fallback` / 首行声明 / 路径字面一致 /
  差距过大可拒绝）逐条适用，见上文「兜底交付约定」。
- 本目录所有 schema 与校验器来自 anthropics/skills（Apache-2.0），修改处见 NOTICE。
