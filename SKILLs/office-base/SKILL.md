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
| 版式断言 + 交付底线守卫（任何 docx 交付前必跑） | `assert_layout.py` |
| xlsx 版式门禁（网格线/隔行底纹/冻结/字体/字号，**任何 xlsx 交付前必跑**） | `assert_sheet_layout.py` |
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

**任何 docx 交付前必须跑本脚本**——包括不走 office-routing 的直写脚本兜底路径，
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

**任何新建 xlsx 交付前必须跑本脚本**；渲染目检（压字/截断/变形）与它互补，两者都要做。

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

**任何 docx 交付（含直写脚本的兜底路径）前，必须跑 `assert_layout.py` 的底线检查**：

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
`content_assert.py --baseline` 与 `assert_layout.py` 的复验对象必须是**修复后的整包**
（最后一次写盘后的完整产物），不是修复前的旧件、也不是只抽查被改的 part；
多轮编辑场景**每轮交付前都要跑门禁**（不是只在最后一轮跑），且**上一轮产物快照
（`<名>.r<N>.bak` 或带轮次后缀的快照）的存在性纳入交付检查清单**——快照不存在
即该轮交付检查不通过（首轮除外）。轮次快照与旧轮文件只增不删的完整纪律见
office-routing §3.4b 及 docx / xlsx 各自的「轮次快照纪律」节。
反例来源：A4/B4 评测（2026-12-01）。

## 兜底交付约定（跨格式：xlsx / docx / pptx 共用）

<!-- nextclaw-mod: 2026-11-30 新增。真实评测事故（B3 题）：应用内编辑器路径报
     「No Excel editor is handling this file」后，模型 Copy-Item 上一题产物充当本题交付物，
     文件名、声称路径、实际内容三者不一致，文件名层面无任何兜底标识。
     兜底可接受，冒充不可接受。本条为各格式技能共用底座条款，docx / pptx 技能引用本节。 -->

首选路径（应用内编辑器 MCP）不可用、或按各格式技能允许的重试与降级后仍无法在该路径产出时，
**允许**改走其他链路交付。但兜底产物必须同时满足四条，**缺一条即判交付不合格**：

| # | 约定 | 可验收判据 |
|---|---|---|
| 1 | 文件名带 `_fallback` | 产物文件名含 `_fallback`（冲突时追加序号，如 `_fallback-2`）；不得占用正常交付物名 |
| 2 | 回复首行声明 | 回复第一行为固定格式的【兜底交付】声明，含实际路径与具体降级原因 |
| 3 | 路径字面一致 | 回复声称路径与实际落盘路径逐字符相同；交付前用同一路径串读回一次 |
| 4 | 差距过大可拒绝 | 结构保真或就地编辑语义无法满足时，说明取舍并拒绝交付，不得硬凑文件 |

回复首行的固定格式（跨三格式统一，只替换尖括号内内容）：

```
【兜底交付】本文件非编辑器路径产物，实际经 <保 part 重写 | zip 级只增不改 | 从零重建> 生成；
降级原因：<具体到可复核的事实，如「桥接无应答，工具连续超时 60s」>。
交付路径：<与实际落盘逐字符一致的路径>
```

降级原因必须可复核；写「环境限制」「不可用」这类空话视为未声明。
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

## 渲染目检工具纪律（跨格式共用）

<!-- nextclaw-mod: 2026-12-02 E1 真实事故：view_image 拒收工作区外路径后，模型先后试
     file:// / 本机 HTTP / data URI 全部失败，最后决定把 46KB base64 手抄进工具参数——
     单轮生成 131072 token 撞输出上限（28 分钟），子任务被引擎强制收尾成「未完成」，
     主会话因此多等 26 分钟。本节把正确路径写死，杜绝绕路。 -->

渲染出的 PNG/JPEG 逐页目检，**只用 `read` 工具直接读图片文件**（多模态模型可直接看图，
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