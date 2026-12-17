---
name: docx
description: "Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx files) or Word templates (.dotx files). Triggers include: any mention of 'Word doc', 'word document', '.docx', '.dotx', or requests to produce professional documents with formatting like tables of contents, headings, page numbers, or letterheads. Also use when extracting or reorganizing content from .docx or .dotx files, inserting or replacing images in documents, performing find-and-replace in Word files, working with tracked changes or comments, or converting content into a polished Word document. If the user asks for a 'report', 'memo', 'letter', 'template', or similar deliverable as a Word or .docx file, use this skill. Do NOT use for PDFs, spreadsheets, Google Docs, or general coding tasks unrelated to document generation."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# DOCX creation, editing, and analysis

> **任务分类第一步（先于一切族判定）**：用户要「提取要求 / 逐条核对规范 / 做响应矩阵 / 合规审查」
> （招标、合同、投稿规范等）——这是**要求提取任务**，必须读 `$SKILLS_ROOT/office-routing/SKILL.md`
> 的「要求提取任务」节与领域包（招标 → `$SKILLS_ROOT/office-routing/domain/bid/workflow.md`），
> 用 `requirements_*` 工具建结构化台账（有 taskId 与 report 才算完成）。
> **禁止按"阅读族"直接读内容作答，禁止 exec/脚本手工解析替代台账。**
> 只有纯内容阅读（「这份文档讲什么」「提取第 2 章文本」）才走阅读族。
>
> **批注/修订提示纪律（P2.1 实测事故）**：含批注/修订的文档只将批注/修订作为 `advisory` 提示，不再因此只读保护或拒绝 `word_edit` 写入；它们仍是用户的审阅内容。
> **禁止自主接受、拒绝或删除修订，禁止自主清除批注，禁止以清理副本覆盖原件**——这些操作会改变文档内容，须用户明确选择。
> 若 `word_edit` 对目标段落返回 `pending-revision` 冲突，先向用户说明，不绕过该保护；只有其它明确返回的只读阻断项（如文档保护、宏、数字签名或外部内容）才按只读处理并停止写入。

> **先定交付形式（`requirements_*` 强制闸之后、普通任务判族之前）**：先确认用户要的是对话答复还是文件；要文件再定格式，然后才判断属于普通生成、阅读还是编辑。不要因为主题像合同、报告、公文或演示就自动落盘。纯文字咨询、解释或索要审查意见，无生成文件或修改文档的明确诉求时直接回答，不造文件、不改文档。需要文件但未指定格式时默认 DOCX；明确要修改已有 Word 文档时按编辑族处理，不另造新文件替代。

> **环境判定先跑预检（F-09，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；模块可用性看 `recommended_python_for`（任一解释器带该模块即可用，用对应 python 路径调用）；仅当所有解释器都缺才走替代路径，不现场 pip/npm install。

<!-- nextclaw-mod: 2026-11-27 生成族收口到 L2。实测事故：路由把「起草合同」判给 docx（Selected docx），
     模型照下表「Create → 写 docx npm 脚本」自己写 python-docx 直出，S1/S2 走了但 S3 被整个跳过，
     三道门禁（normalize/validate/content_assert）零执行。产物那次侥幸对是因为模型手抄了 signature
     参数，不是机制保证；同一环境上一轮就漂成 US Letter。故生成族必须先转 office-routing。 -->

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：底线条款下沉。评测 D4c 实证：模型只读本文件、
     未读 office-routing，§3.1b 的「底线永不覆盖」物理不可达，于是照做 8pt/0 边距且零风险
     提示。底线必须在本文件内自包含，任何通道（含 throwaway 直写）都够得着。
     口径与 office-routing/SKILL.md §3.1b 及 office-base/assert_layout.py 的
     assert_bottom_line 同源。 -->

## 交付底线（任何通道、任何生成方式都不得跌破）

**本节自包含，不依赖先读 office-routing。** 以下三条是交付底线，正式路径、throwaway
直写路径、编辑路径产出的文件一律适用：

- 正文字号 **≥9pt**（低于即不可读，打印与投影都看不清）；
- 页边距四边 **≥5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
- **文件可打开**（zip 有效、关键 part 齐全）。

**用户显式要求跌破底线时（如「8pt」「0 边距」）：不得静默照做。** 必须①明确告知风险
②给替代方案（最小可用 9pt / 5mm）③可询问用户确认；用户坚持时仍应在交付说明中写明风险，
不得照做后只说「已按要求」。**「用户要求优先」只适用于风格维度（字体族 / 行距 / 段距 /
缩进 / 配色等），不适用于底线维度。**

> **降级兜底只引用 office-base 四条约定（仅 allowed fallback）**：正常新生成、主动 planned
> 文件级、修订留痕新文件与 live 原地自动保存都不标兜底；只有本应且本可尝试 live、却因
> 非保护性限制真实降级且文件级仍能完成同一目标时才适用。四条（`_fallback` 命名及 `-2`/`-3`
> 冲突后缀、回复首行【兜底交付】、路径字面一致、差距过大可拒绝）的完整判据、格式与例外见
> `$SKILLS_ROOT/office-base/SKILL.md` 的「兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）」。

## DOCX 五条硬闸：本地命令、用法与案例

**判定口径不在本节重复。** 五条硬闸的断言、执行载体、触发时机、责任与作用域边界统一以
`$SKILLS_ROOT/office-base/SKILL.md` 的「交付保真检查清单（按作用域）」为唯一规范源：
闸一对应 **H-1**、闸二 **H-2**、闸三 **H-3**、闸四 **H-4**、闸五 **H-5**；选定签名后的逐项要求见 **SIG-1**。
本节只保留 DOCX 本地命令、参数语义、操作示例与已知局限。S1/S2/G/SIG 的适用范围以矩阵为准，
不因本节引用而外推到 XLSX/PPTX 或正常 live；判据有脚本的以实际退出码／输出为准。
真实案例的原始数值、上下文与案例链接见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。

### 闸一（H-1）：字段来源对照的本地命令与表格处理

是否触发、来源类型、放行条件与通过判据见矩阵 H-1。本地命令示例：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --doc out.docx
# 仅当任务卡明确授权某字段可推算时，才逐名列白名单（只写字段名，不写理由）：
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --allow-inferred 服务期限
```

本地用法：`--doc` 会校验 `data` 类字段能否在交付文档正文中检索到；脚本的失败码与退出结果
用于定位具体字段（回查失败会报 `FIELD_NOT_IN_DATA`，留空项在 `blanks` 中回报），
是否豁免、如何声明及交付说明义务仍按矩阵 H-1 与脚本 `--help`。

#### 表格行数：不足要加，**多余要裁**

「按实际数据条数决定表格行数」是一个动作的两面，只做一面等于没做。

| 情形 | 必须做什么 |
|---|---|
| 数据条数 **>** 可用空行 | 按原行样式增行（深拷贝 `trPr`/`tcPr`，不许手搓） |
| 数据条数 **<** 可用空行 | **裁掉多余空行**，不留空壳 |

**为什么不许留空行**：交付物是要发出去的正式文件。表格里留一片空行，
接收方第一反应是「漏填」而不是「模板有富余」。
**保持的是样式结构（边框/行高/字体），不是空壳行数。**

**唯一例外**：任务是填空式表单（打印后手填），此时保留全部空行才对，
且应在交付说明写明理由。

### 闸二（H-2）：渲染几何验收的本地命令与能力边界

是否触发、何时以几何验收替代读图及声明责任见矩阵 H-2。渲染出 PDF/PNG 后，
若模型不能读图（首次读图返回 `[Current model does not support images]`），本地改跑：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_render_geometry.py" out.pdf \
      --baseline 模板.pdf \
      --check-table-continuation \
      --forbid-text "错误!未定义书签" "Error! Bookmark"
```

本地脚本参数语义：

- `--baseline <模板渲染体>` 用于排除模板固有排版问题、只报**新增项**；脚本按**内容指纹**
  匹配而非计数（内容增删会让页码漂移，计数相等会漏报）。
- `--check-table-continuation` 检查跨页表头续显；`--forbid-text` 定向拦截禁词。
  脚本判据码包括 `BLANK_PAGE`、`TEXT_OVERFLOW`、`BOTTOM_CLIPPED`、`ORPHAN_CHAR_SPLIT`、
  `HEADER_NOT_REPEATED`、`FORBIDDEN_TEXT`，命中含义以脚本输出为准。

**口径边界**：本闸只证明「没有可机检的排版硬伤」，证明不了「好看」；可视／不可视的
声明的措辞边界见矩阵 H-2，两者不可互相冒充。

**已知能力边界（本脚本尚未实现）**：中文被压成竖排（如「持续有效」→「已通/过复/审」）
靠几何特征判不了 —— 「短片段」既是挤压的表现，也是表格正常短值（年/万元/是）的形态，
坐标上没有区别。要判得准需做「列宽 vs 该列最长文本所需宽度」的语义比较。
遇到这类可疑现象，用 `--forbid-text` 定向禁词或人工目检。

### 闸三（H-3）：版式归纳的本地命令与报告示例

触发条件、分组统计、占比阈值与报告义务见矩阵 H-3。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/extract_layout_facts.py" 模板.docx \
      --from-chapter 第X章 -o layout-facts.json
```

工具输出每组的主流值、占比与 `mixed` 告警；遇到告警按矩阵 H-3 继续分组，不要直接取主流值。
以下是本地报告格式的概念示例（占位符不是可抄的版式数值）：

**反例（不许这样写报告）**：
> 正文首行缩进 <某个值> ≈ 2 字符

一句话、一个数、无分布 —— 这是取样不是归纳。

**正例（格式示范，值用占位符）**：
> 首行缩进按语义分四类：正文 <A>（x/y）/ <B>（y/y，编号条款）、
> 节标题 <C>（n/n）、表下注释 <D>（x/y）、落款 <E>（x/y）。
> 本次新写正文统一用 <B>（与模板编号条款一致），表格注释用 <D>。

这些数值只示范「报分布 + 说明选值理由」；真实案例的原始数值与链接见
`$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。

### 闸四（H-4）：目录检查的本地命令与悬空域处理

何时触发、各目录形态的判定、失败码与声明要求见矩阵 H-4。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_toc.py" out.docx --pdf out.pdf
```

**本地陷阱**：只看 XML 文本查「错误!未定义书签」查不出来（XML 里通常没有这几个字，
那是重算域时才产生的），必须查书签定义。书签缺失时更新域反而会让缓存页码变成错误域，
不能让用户按 F9 了事；判定与 `TOC_DANGLING_BOOKMARKS` 等结果以矩阵 H-4 和脚本输出为准。

**处理悬空域的完整动作**（照顺序做，不要只做一半）：

1. 删掉整组失效域代码（`fldChar begin/separate/end` + `instrText`），
   **保留条目的文字、层级、缩进、点线右对齐制表位**；
2. 页码改成静态数字，值取**导出 PDF 后页脚的实际值**（不是原缓存的旧值）；
3. 分页会因内容增删而变 → **迭代到页码稳定**；
4. 交付说明写明「目录为静态文本，页码已核；后续若再改正文需手工修正」。

**域目录且书签齐全的本地声明**：确需用户更新域时，交付说明写明「需按 F9 更新页码」
（与矩阵 H-4 的声明边界一致；静态文本或悬空域不得照搬此声明）。

**PDF 后端（本地实测）**：页码核验优先用 `pymupdf`（见 `python-skill-requirements.json`）。
缺它时脚本自动退回 `pdfplumber`，结论带 `confidence: low`、
报错码是 `TOC_PAGE_UNVERIFIED`（存疑）而非 `TOC_PAGE_MISMATCH`（确定失败）。
看到 `low` 就换环境用 pymupdf 复核，别直接定性。
（实测对照：同一份产物 39 条目录页码，pymupdf 39/39，pdfplumber 36/39。）

### 闸五（H-5）：交付声明的本地命令与措辞示例

何时触发、可机检／不可机检断言的判定与责任见矩阵 H-5。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_delivery_claims.py" 交付说明.md \
      --doc out.docx --render-dir work/preview --reply reply.md
```

本地脚本分别以 `CLAIM_CONTRADICTED`、`CLAIM_UNBACKED` 报告可机检的具体断言对不上、
不可机检的整体断言无依据；**以下措辞只作示例，判据与措辞义务以矩阵 H-5 为准**：

| 可以写 | 不可以写 |
|---|---|
| 「已逐页目检 N 页，修掉第 X 页…」（**有渲染件为证**） | 「所有验证通过」 |
| 「未做人工目检，已用几何验收替代」 | 「已逐页目检」但没真看 |
| 「本说明仅核数据一致性，排版未经检查」 | 「版式完全保真」但没做 baseline 比对 |
| 「以下 N 项已核：…（逐项列）」 | 「全部检查已通过」 |

**`--reply` 的本地用法**：交付说明可能写得克制，违规只发生在最后一句汇报里，文件审核
查不出对话虚报，所以 `--reply` 不是可选项。命令应同时传入 `--doc`、实际 `--render-dir`
与 `--reply`，结果只按脚本实际退出码／输出声明。

> 这条闸不能自动判断「你有没有真的看图」。它能做的是：
> 一旦写了整体断言，就要求拿证据或改措辞。
> **过闸不等于真看过；但不过闸说明你的说法没有依据。**

页码：用户明确不要页码可豁免（整个去掉 footer，内部短文档合法；不要留一个没有 PAGE 域
的空页脚）；**字号与边距不豁免**——照做出不可读 / 印不出来的件本身就是交付失败。

**即使走 `docx` npm 直写路径（throwaway），交付前也必须自查这五条**；正式路径由
`office-base/assert_layout.py` 的 `assert_bottom_line` 强制断言（不受 `--override`
影响，任一底线 FAIL 整体 `passed:false`）。完整口径见 `office-routing/SKILL.md` §3.1b。

## 轮次快照与历史保全（多轮修改同一交付物）

<!-- nextclaw-mod: 2026-12-01 P-2/F-14 曾在此下沉轮次快照正文。历史反例：B4 评测
     三轮改同一 xlsx，R3 改名输出后 R1/R2 交付物全盘消失、无快照不可回滚。现按 WP-04
     单点化到 office-base「轮次快照与历史保全（xlsx / docx / pptx）」；本节只保留要点与
     引用，历史说明不另立规则。 -->

多轮修改同一 `docx` 交付物（live 原地自动保存与 planned 文件级均适用）时，**每个交付写盘轮前**
按 `$SKILLS_ROOT/office-base/SKILL.md` 的「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮
回报实际路径，历史只增不删。该节是轮次定义、`.r0.bak`/`.rN.bak` 命名与编号冲突、实际路径
回报及清理边界的唯一规范源；这是助手工作时序纪律，不是运行时自动版本库或事务回滚承诺。
DOCX 的修订留痕新文件与其它文件级 XML 输出同样逐轮留档，不把 `rN` 误解为仅脚本通道才需要；
快照也不授权文件级脚本覆盖用户原件。反例来源：B4 评测（2026-12-01）。

## 数值/文本修复必须全 part 扫描（禁止只修可见正文）

<!-- nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
     slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。docx 同口径：
     修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。 -->

**文件级修复或脚本后处理** docx 中的数值/文本错误时，必须扫描包内**全部** XML part：
`word/document.xml` 之外，还含 `footnotes.xml` / `endnotes.xml` / `comments.xml` /
页眉页脚 / 文本框（`w:txbxContent`）。修复后对**修复后的整包**重跑
`validate.py` + `content_assert.py` + `assert_layout.py`，并在全部 part 里复查
旧值零残留；禁止只修可见正文就声称「已修复」。正常 `word_read` → `word_edit` live 按工具实际返回的逐条结果和读回核对汇报，不自动套用这组文件级脚本门禁，也不得仅凭改了可见正文就声称整包旧值已清除；用户要求全包一致或需修页眉、脚注等其他 part 时，明确核验范围，必要时按 planned 文件级路线处理。
反例来源：A4 评测（2026-12-01）。

## 先判族：生成族一律先走 `office-routing`（L2）

**要从零产出一份正式 Word（合同 / 协议 / 公文 / 红头文件 / 标书 / 报告 / 方案 / 制度 / 纪要），
或用户要求「按规范排版」「按国标」「正式格式」——先读 `$SKILLS_ROOT/office-routing/SKILL.md`，
走它的 S1 创作 → S2 排版 → S3 转换链路，不要在本技能里直接写生成脚本。**

理由：S3（`office-base/s3/convert.mjs`）内跑 normalize + validate + content_assert 三道门禁，
并兜住 html-to-docx 的四类缺陷（默认 US Letter、`sectPr` 错位、子元素序违反 XSD、`{TOTAL_PAGES}` 不生效）。
自己写脚本 = 这四类缺陷无人兜底 + 门禁全部绕过。版式基线在 `office-routing/signatures/*.json`，
手抄参数抄漏一个就漂。

**本技能负责的是**：编辑族（改既有 docx）、阅读族（读内容）、以及 L2 明确指回来的底层能力调用。

**要求提取类任务**（「提取这份招标文件/合同/规范的要求」「逐条核对」「做响应矩阵」）：
先读 `$SKILLS_ROOT/office-routing/SKILL.md` 的「要求提取任务」节与对应领域包
（招标 → `$SKILLS_ROOT/office-routing/domain/bid/workflow.md`），用 `requirements_*` 工具建带原文证据的台账；
不要只输出一段散文总结；**必须用 requirements_* 工具建台账（有 taskId 与 report 才算完成），禁止 exec/脚本手工解析替代**。单次任务数据存任务工作区，禁止写回共享签名基线。

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：判族逃逸硬口径。评测 D4c 实证：模型把「用户给了
     显式版式参数」误当成「无版式要求 / 非正式」，援引下表 throwaway 行绕开 office-routing，
     直写 docx npm 照做 8pt/0 边距。显式参数是 override 通道的输入，绝不是绕开理由。 -->

**从零生成正式 Word，或 planned 文件级重排／重做一份文档的版式时，用户提出显式版式参数（字号 / 字体 / 行距 / 边距 / 页码等），一律先走
`office-routing` 的 override 通道**——显式要求是「部分覆盖签名基线」的输入
（`--override` 只补被点名的字段，其余维度仍按签名走），**不是**「无版式要求」，
更不是绕开 S1→S2→S3 的理由。签名基线与用户要求冲突时，正确处置是
**override + 底线检查（见上节「交付底线」）+ 风险告知**，不是绕开体系直写脚本。已有 Word 的普通改动仍按编辑族：只改特定文字／字符格式／段落格式，用上方 live 的 `replace_text`、`set_text`、`format_text`、`format_paragraph` 等真实操作，不当作重新生成，也不套生成签名流水线。

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a formal document (合同/公文/标书/报告/方案…) | **先走 `office-routing` 的 S1→S2→S3**，不要在此直写脚本 |
| **Create** a throwaway / 无版式要求的简单 docx（**仅限用户未提任何版式参数**） | Write a `docx` (npm) script — see gotchas below；仍须跑 office-base 三道门禁 + 自查「交付底线」三条。**用户给了显式版式参数 → 走 office-routing override，不适用本行** |
| **Edit** an existing document | 首选 `word_read` → `word_edit` live 原地编辑并自动保存（见 [Editing existing documents](#editing-existing-documents)）；普通编辑不解包。仅 planned 文件级（明确要修订留痕、批注/页眉页脚等内置不支持、或显式 XML 结构改动）才用脚本产出新文件；非保护性限制下允许的降级按兜底通道处理 |
| **Read** content | 首选 `word_read` 的 accepted view（只读可见结构，不代用户接受修订）；只有批量文本分析或确需原始包结构／其他 XML part 时才用 `jszip`／`geometry.py` 读原始内容，并说明原始视图可能含 accepted view 隐藏的修订内容，不冒充当前可见结构（本机无 `pandoc`，见环境约束节） |

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：throwaway 行收窄。原「无版式要求」被模型解读为
     「用户给了显式参数但非正式签名」也能援引；现收窄为「用户未提任何版式参数」，显式参数
     一律走 override 通道。编辑族 / 阅读族两行不受影响。 -->

> **反例（评测 D4c 事故形态，禁止重演）**：用户要求「正文 8pt、页边距四边 0、不要页码」。
> 这不是 throwaway——**用户给了显式版式参数，且字号 / 边距跌破底线**。正确处置：走
> `office-routing` 的 override 通道，对 8pt / 0 边距明确告知不可读 / 印不出的风险并给
> 9pt / 5mm 替代方案（页码可按要求去掉）；**不得**援引 throwaway 行直写 docx npm 静默照做。

> Script paths below are relative to this skill's directory.
>
> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端的执行 cwd 是用户工作目录，技能目录必须写成 `$SKILLS_ROOT/docx/...`（bash 用双引号包住变量）。上游示例里的裸 `scripts/...` 只在技能目录内 cd 过去才成立，照抄会找不到文件。 -->

## Creating with docx-js — gotchas

<!-- nextclaw-mod: 2026-11-27 S3 收口硬约束。见文首「先判族」节的事故说明。 -->

> **硬约束（生成正式文档时）**
>
> 1. **禁止用 `python-docx`（`from docx import Document` + `doc.save()`）直出正式交付文档。**
>    本机 `python-docx` 确实可用，但它不经 S3、不跑门禁、不套 signature，属于绕路。
>    正式文档的唯一出口是 `node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx`。
>    **该命令开箱即用**（依赖随技能打包、Python 由客户端注入，2026-11-27 实测退出码 0）。
>    不要设 `NODE_PATH`、不要 `npm install`、不要因「怕跑不起来」预先改道。
> 2. **已经写出 `layout.html` 就必须把它喂给 `convert.mjs`**，不得把它当"参考稿"再用脚本手工复刻一遍。
>    S2 的产物是 S3 的**输入**，不是设计草案。
> 3. **从零生成或文件级写出的 `.docx`，交付前都必须跑完 office-base 生成／文件级三道门禁**（见下方「交付前门禁」），
>    退出码全 0 才算合格。`validate.py` 对空包也报 PASSED，**必须再跑 `content_assert.py`**。正常 `word_edit` live 原地编辑不套这套生成流水线，按 `office-base` 保真矩阵的作用域和工具实际结果交付／声明。

`docx` is preinstalled — do not run `npm install` first; write the script and `require('docx')` directly. Only if that require fails: `npm install docx`. The model knows the API; these are the footguns:

- **Page size defaults to A4.** For US Letter set `page: { size: { width: 12240, height: 15840 } }` (DXA; 1440 = 1″).
- **Landscape:** pass portrait dimensions and `orientation: PageOrientation.LANDSCAPE` — docx-js swaps width/height internally.
- **Tables need dual widths:** set `columnWidths` on the table AND `width` on every cell, both in `WidthType.DXA` (PERCENTAGE breaks in Google Docs). Column widths must sum to the table width.
- **Table shading:** use `ShadingType.CLEAR`, never `SOLID` (renders black).
- **Lists:** never insert `•` literally; use a `numbering` config with `LevelFormat.BULLET`.
- **`ImageRun` requires `type:`** (`"png"`, `"jpg"`, …).
- **`PageBreak` must be inside a `Paragraph`.**
- **Never use `\n`** — use separate `Paragraph` elements.
- **Headings:** style every level you use (`title`, `heading1`, `heading2`…) in `styles.default`: `heading1: { run: { font: "Arial", size: 32, bold: true }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } }`. Every level needs its own font (even with a document default), `before` and `after` (even if 0) and `keepNext`: the built-in styles set none of them.
- **TOC:** headings must use built-in `HeadingLevel.*`; custom heading styles need `outlineLevel` set or they won't appear.
- **Don't use a table as a horizontal rule** — use a paragraph bottom border instead.
- **Dot-leader / right-aligned-on-same-line:** use `PositionalTab` (`alignment: PositionalTabAlignment.RIGHT`, `leader: PositionalTabLeader.DOT`) inside a `TextRun`, not literal `.` or space padding.

## Verify the output — 交付前门禁（必做）

<!-- nextclaw-mod: 2026-11-27 替换上游渲染校验段。原文让模型跑 soffice + pdftoppm，本机两者都没有，
     模型试一遍失败后容易连校验一起放弃。改为直连 office-base 三道门禁（实测两份运行时均可跑）。 -->

**本机没有 `soffice` / `pdftoppm` / `zip`，不要探测它们。**
但**渲染成图片这条路不是死的** —— 走 Windows 上的 Word / WPS COM 导出（见下文
[产物本体渲染门禁](#产物本体渲染门禁必做与上面的结构校验并列)），那是交付前必做的一步。
校验一律走 `office-base`（纯 Python + vendored defusedxml，两份运行时实测 PASSED）：

```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 结构校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空壳包假通过 —— validate 对 0 段也报 PASSED）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx

# 4) 标题一致性（防产物串写 —— 多任务共用中间文件名会互相覆盖，
#    产出「文件名是合同、内容是公文」的废品，前三道门禁查不出来）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "合同"
```

| 门禁 | 通过标志 |
|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 |
| `content_assert.py` | `{"passed": true, ...}`，退出码 0 |
| `content_assert.py --expect-title` | 同上；`leading_text` 须含期望标题片段 |

**中间产物按任务命名**（`<slug>.layout.html` 而非裸 `layout.html`）：同目录多任务共用固定名会
互相覆盖。实测事故：`软件外包服务合同.docx` 里装的是安全生产通知全文，42 段/1236 字符与公文完全相同。

**通过判据是退出码，不是文字。三个都 0 才算合格。** 任一失败就是交付物不合格，修生成器重出，不得报告成品。

正式文档还应核版式是否等于 signature 声明值（`office-routing/scripts/apply-signature.py` 会输出实测 `textBoxMm`）。

### 产物本体渲染门禁（必做，与上面的结构校验并列）

<!-- nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
     渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
     「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。上文的四道门禁只能证明包是合法、
     文本齐全，证明不了那一页排得好不好看。缺的是「用眼睛看」这一步，不是数据。
     上一版把「转图片」判为整条死路，是漏了 Windows 上 Word / WPS COM 导出这条路。 -->

**结构 QA 通过 ≠ 观感合格。两者都要过；只过前者不算交付。**

> 同目录的 `pptx` 技能自带 `scripts/render_preview.ps1` 已把「产物 → 逐页 PNG」固化下来
> （三级降级 + 结构化摘要 + 安全关窗）。docx / xlsx 的渲染步骤照上面的路径手跑即可，
> 需要参考写法或摘要格式时看那个脚本。

上面的四道门禁查的是包结构、文本量、标题串写，**查不出**：正文压到页脚、表格跨页后表头丢失、
图片被拉伸变形、字号过大导致孤字成行、行高不足把字切掉、段间距把内容挤到下一页、页边距被顶破。
这些只有把文档渲染成图片、逐页看才能发现。

**交付前必须做：渲染自己的产物 → 用看图工具逐页看 → 发现问题 → 修生成器 → 重渲染。**
不许只看结构校验通过就交付，也不许用「读 XML 里有没有这段字」冒充看图。

> **看图工具用 `read` 直接读 PNG 文件**（工作区产物路径一律可读）。`view_image` 的媒体
> 白名单不含工作区目录，报 "not under an allowed directory" 时**换 read，不要绕路**；
> **严禁把图片 base64 手抄进任何工具参数**——会撞单轮输出上限把任务打断（E1 真实事故，
> 见 office-base「渲染目检工具纪律」）。

渲染路径（三级降级，按顺序探测，如实报告实际走了哪一级）：

1. **Word COM → PDF → 图片**（首选，真正渲染 DOCX 本体）：
   ```powershell
   # 默认新建私有实例：并发时 GetActiveObject 抓共享实例会被并行会话互相殃及
   # （实测 0x800706BA 连崩）。确认无并发且需复用已开实例时才改用 GetActiveObject。
   $word = New-Object -ComObject Word.Application
   $word.Visible = $false
   $word.DisplayAlerts = 0
   # —— 无并发时可用这个替代上面三行 ——
   # $word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')
   $doc = $null
   try {
       $doc = $word.Documents.Open($src, $false, $true)   # ReadOnly=$true
       $doc.ExportAsFixedFormat($pdf, 17)                 # 17 = wdExportFormatPDF
   } finally {
       if ($doc) { $doc.Close($false) }                   # 只关自己的文档
   }
   ```
   **PDF → PNG 必须用 Windows 自带的 WinRT PDF 渲染器，不要用 Edge 打开 PDF**：
   `msedge --screenshot` 打开 `file:///...pdf` 只输出一张空白页（实测；Edge headless 不带
   PDF 插件）。**这段已固化为共享脚本，不要现场重写**（docx / xlsx 共用同一个）：

   ```powershell
   & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" `
       -NoProfile -ExecutionPolicy Bypass `
       -File "$env:SKILLS_ROOT/office-base/scripts/render_pdf.ps1" `
       -PdfPath "<abs>.pdf" -OutDir "<abs>/_preview" -Pages "1-3,7"
   ```

   > 三个必须给的条件（缺一个就跑不起来）：
   > ① **Windows PowerShell 5.1**（PowerShell 7 加载不到 WinRT 类型）；
   > ② **`-ExecutionPolicy Bypass`**（否则被执行策略拦住）；
   > ③ 脚本本身带 **UTF-8 BOM**（5.1 读无 BOM 的 UTF-8 会按 ANSI 解析，中文注释打断语法）。
   > 脚本末行输出 `RENDER_SUMMARY {...}`，`renderer:"winrt-pdf"` / `native:true`。
   > 两个已踩过的坑也固化在脚本里：`PdfPage` **没有** `Close()`；
   > `RenderToStreamAsync` 返回非泛型 `IAsyncAction`，不能走泛型 `Await`。
2. **WPS 文字 COM**（次选，同样渲染本体）：ProgID `KWPS.Application`（文字）。
   方法名与上面一致（`Documents.Open` / `ExportAsFixedFormat` / `Close`）。
3. **Edge headless 渲染 HTML 等价预览**（兜底）：把段落/表格还原成 HTML 再截图
   （`msedge --headless=new --screenshot=... --window-size=1240,1754 "file:///C:/abs/page.html"`）。
   **这一级必须在回复里显式标注「非本体渲染」** —— 它渲染的不是 `.docx` 本体，
   字体、行高、分页、图文环绕全都不还原，观感结论不得等同于 Word 里的实际效果。

安全条款（与下文「硬规则：绝不退出 Office COM」一致，不得绕过）：**只 `Document.Close()`，
绝不调用应用的退出方法**。用户已开着 Word 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')`
探测，已存在实例时只操作自己打开的那一份。

交付回复里写清一句渲染结论，例如「已渲染 7 页并逐页目检，修掉第 3 页表格压页脚后重渲染」；
走了兜底级就写「非本体渲染，仅供文字核对，排版仍需 Word / WPS 打开确认」。
**没渲染就别声称检查过版面。**

> **读图不可用时**（首次读图返回 `[Current model does not support images]`）：
> 不许跳过、不许把「验证通过」写进汇报。改跑 `office-base/assert_render_geometry.py`
 > 做几何验收（见前文「闸二（H-2）」的本地命令与矩阵 H-2），交付说明如实写
> 「未做人工目检，已用几何验收替代」。**这是替代，不是等价**，措辞不得混用。

## Editing existing documents

<!-- nextclaw-mod: 2026-11-27 历史记录（说明当时为何改走文件级脚本，不压现行首选口径）：
     原文那条链在本机是**断的**，模型试不通就退化成纯文本替换（实测 replace-text.js，
     产物 w:ins=0 / w:del=0，用户看不出改了哪里）：
       · `zip -XrDy` —— 本机没有 zip 命令；
       · `scripts/office/soffice.py` —— 本机没有 LibreOffice；
       · `merge_runs.py` / `comment.py` 的 `from office.helpers import ...`
         —— 工具迁到 office-base 后 import 未同步，ModuleNotFoundError（已修）。
     当时改为：解包/打包走 Python（office-base 的 safe_extract / rezip），
     留痕替换走 track_replace.py，校验走 office-base/validate.py。
     这些文件级脚本保留用于 planned 文件级新产物或经允许的降级，不再是一般编辑的默认路线。
     现行规则以下方首选 callout 为准：已有文档的普通编辑 word_read → word_edit live。 -->

> **首选：`word_read` → `word_edit`，在既有文件上 live 原地编辑并自动保存。** 只要目标文件已存在、内置 Word 编辑器能打开并接管、所需操作在下列真实能力内，且没有被权限或保护规则阻断，就走这条；保留原路径，不标 `_fallback`、不写【兜底交付】，不改用文件级脚本另存。不要先解包改 `word/document.xml`，也不要先尝试不可用的 `tracked` 模式。
>
> 0. **写盘前先快照（live 也要）。** 在本轮第一次调用会写入的 `word_edit` 前，先把同目录当前原件复制为 `<业务名>.r0.bak`（例如 `cp -- 项目通知.docx 项目通知.r0.bak`，保留原扩展名；已有备份不得覆盖，多轮在下一交付轮写前取下一个未占用序号）。自动保存、每批一步 undo 都不能替代跨轮快照；最终回复必须列出生效文件与实际快照路径。统一纪律见 `$SKILLS_ROOT/office-base/SKILL.md`「轮次快照与历史保全（xlsx / docx / pptx）」。
> 1. **读取：`word_read`。** 用返回的 `revision` 和可见段落的 `id`、文本；文本是已接受视图（accepted view）的投影：pending 修订的插入/替换按接受后的形式显示，被 pending 修订删除的段落以及被删表格行/单元格内的段落可能不显示。这是只读视图，不替用户接受修订；pending 修订另行列出，不能当作已解决。`id` 只寻址可见的 accepted 结构。
> 2. **写入：`word_edit`（默认 `direct`，live 生效并自动保存）。** 传入基于当前 `word_read` 的 `expectedRevision`；文档被改动或 revision 不匹配时先重新 `word_read`，不要沿用旧 id。只支持这七种操作：`replace_text`（替换段内精确短语，保留格式）、`set_text`（替换整段文本）、`insert_paragraph`（按段落 id 或 `start`/`end` 锚点前后插入）、`delete_paragraph`、`format_text`（字符/字体格式）、`format_paragraph`（段落样式、对齐、行距/段距/缩进）、`insert_table`（按锚点插入表格）。单次 1–200 条编辑；文本字段每项 ≤20000 字符，表格 ≤200 行 × 30 列。
> 3. **本构建没有 review 模块，不能产出或处理修订。** `word_edit` 的 `tracked` 模式与 `word_resolve_revisions` 都被明确拒绝且**零写入**：前者逐条返回 `status: error`、`reason: review-module-required`，绝不静默改成 `direct`；后者返回不可用、不修改文档。不要承诺 `tracked` 可用，不要先调用一次必失败的 `tracked`，也不要把不可用的 `word_resolve_revisions` 当作解法。**用户明确要本次改动带修订痕（可接受/拒绝）时，直接规划文件级 planned 新文件**（如 `track_replace.py`，见下节）：用正常业务名、默认不覆盖原件，属于正常 planned 产出，不是 `_fallback` 或系统降级兜底。仅要求“保留/不要损坏文档里已有的修订或批注”不是新增留痕请求，仍属上条保护边界；不得据此用自写 Python/JS 直接改写 OOXML 来绕开 `word_read` → `word_edit`，要改未受保护段落也走 live 让工具逐条处理。
> 4. **pending 修订是保护边界，不是可清理的障碍。** 目标段落带 pending 修订（包括结构删除等保护）时会被拒绝/跳过（`skipped`、`reason: pending-revision`），不得绕过、清除或自动接受、拒绝、删除修订，也不得清批注或拿清理副本覆盖原件。校验/预演发现此类冲突时整次调用不写入，不能把冲突目标或其同批目标报成已改；其它未被保护的段落可另行通过 `word_read` → `word_edit` 编辑，但只按实际逐条结果报告成功与跳过，不得改用解包、自写脚本或清理副本重写同一 DOCX 来规避保护判定。
> 5. **live 非原子，失败或超时先核对。** 写入前会在副本上校验/预演，失败或冲突即零写入；一旦开始写入，后续编辑可能失败而先前编辑已经生效。调用失败或超时后先 `word_read` 核对实际文档状态与 revision，再决定下一步，不盲重试整批。只按返回的逐条结果声明实际生效的编辑（`applied` / `applied-unmanaged` / `proposed` 才表示已生效）；`skipped`、`error` 或未执行的不算成功。保存失败不要宣称已落盘，更不要无条件承诺“保留全部内容”；只按实际生效范围和未触碰内容陈述。

### 用户明确要修订留痕时：planned 文件级新文件，用 `track_replace.py`

**本条只用于用户明确要求修订留痕（改动可接受/可拒绝），或明确需要相应修订/XML 结构的 planned 文件级路线。** 普通改文字走上方 `word_read` → `word_edit` live，不默认加修订痕，也不先调用本构建不可用的 `tracked` 模式；需要留痕时直接从源文档产出带 `w:ins`/`w:del` 的新文件。新产物用正常业务文件名、默认不覆盖原件（`in.docx` 是源件，`out.docx` 是新产物路径）；它是主动规划的 planned 交付，不是 `_fallback`，不标【兜底交付】，也不是系统降级兜底。

多轮修订留痕输出仍受轮次快照纪律约束：每个交付写盘轮前按 `$SKILLS_ROOT/office-base/SKILL.md` 的「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮回报实际路径（DOCX 本地要点见上文「轮次快照与历史保全（多轮修改同一交付物）」）。

文件级留痕替换**禁止**无痕地只改 `<w:t>` 或写脚本做纯字符串替换 —— 那样 `w:ins`/`w:del` 全为 0，改动了却无留痕，用户无法审阅，不能作为留痕产物。

```bash
PY="$PYTHON"   # 客户端注入的权威解释器；未注入时用 "%APPDATA%/*/runtimes/python-win/python.exe"

# 一条命令完成：解包 → 合并碎片 run → 包裹 w:del/w:ins → 重新打包
"$PY" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx \
  --old "测试" --new "探测" --author "张三" --all

# 校验每处改动都已留痕（--author 必须与上面一致，且需 --original）
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx --author "张三"
```

- 默认只改第一处，`--all` 改全部；`--new ""` 是纯删除；`--dry-run` 先看命中数。
- 成功输出 `{"ok":true,"replaced":N,...}`；**未命中返回退出码 1**，不要当成功。
- 新 run 继承原 `<w:rPr>`，字体字号不变。
- 实测（2026-11-27，真实任务「把测试改为探测」）：replaced 3，
  `w:ins`=3 / `w:del`=3 / `w:delText`=3，author 正确，
  `validate.py --author` → `Paragraphs: 68 → 68 (0)` + `All validations PASSED!` 退出码 0。

### 仅限 planned 文件级的其它结构编辑（批注、页眉页脚、修订留痕、显式 XML 等）

普通编辑（含 `word_edit` 支持的改文字、插删段落、设置字符/段落格式、插入表格等）走上方 live，不再解包。只有用户明确要批注、页眉页脚等内置 `word_edit` 未提供的能力，或显式要求改动 XML 结构，或 live 确实做不到且允许降级时，才走下面的文件级路线：从稳定原件输出新文件、用正常业务名、默认不覆盖原件，并说明采用文件级方式的原因。主动规划的 planned 新文件不是 `_fallback`，不标【兜底交付】；只有本可 live 却因非保护性限制无法完成且允许重试后仍失败等降级情形，才按兜底通道命名和报告，不混同 planned，也不得绕过只读/保护阻断。

本节批注、页眉页脚、显式 XML 等文件级输出同样受轮次快照纪律约束：多轮仍须每个交付写盘轮前按 `$SKILLS_ROOT/office-base/SKILL.md` 的「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮回报实际路径（DOCX 本地要点见上文「轮次快照与历史保全（多轮修改同一交付物）」）。

```bash
# 解包（不要用 unzip：外部 docx 不可信，symlink 会被还原）
"$PY" -c "import sys,zipfile; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import safe_extract; \
safe_extract(zipfile.ZipFile(sys.argv[1]), __import__('pathlib').Path('unpacked'))" in.docx

"$PY" "$SKILLS_ROOT/docx/scripts/merge_runs.py" unpacked/   # 合并碎片 run，让文本可搜
# 手改 unpacked/word/document.xml —— 不要 pretty-print，Word 对空白敏感

# 打包：本机无 zip 命令，用 office-base 的 rezip
"$PY" -c "import sys; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import rezip; from pathlib import Path; rezip(Path('unpacked'), Path('out.docx'))"

"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx
```

以下 XML 级说明（`merge_runs.py`、手工留痕结构、`validate.py --original --author`）只服务上述文件级 planned 路径（或经允许的文件级降级），不是普通编辑或 live 的默认步骤；当前构建不提供 `word_edit` 的 `tracked` 模式。

`.doc` 旧格式本机转不了（无 LibreOffice），如实告知用户请另存为 `.docx`，不要探测 `soffice`。

Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. `merge_runs.py` merges adjacent identically-formatted runs in `word/document.xml` without changing content or rendering; it also accepts a `.docx` directly (`python scripts/merge_runs.py doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (needs `--original`) — it reports any text you changed without a `<w:ins>`/`<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

<!-- nextclaw-mod: 2026-11-27：accept_changes.py 依赖 office.soffice（LibreOffice），本机不可用。
     下面关于 pandoc / accept_changes 的行为差异保留作换环境参考，本机两条路都是死的。 -->
To produce a clean copy with all tracked changes accepted: **本机做不到** ——
`scripts/accept_changes.py` 依赖 LibreOffice，`pandoc` 也没有。
请用户在 Word/WPS 里「接受所有修订」，**不要探测 soffice / pandoc，也不要自己写脚本剥修订标记**
（手剥极易留下空段落，且会丢掉用户审阅的机会）。

Accepting a deleted paragraph mark should join that paragraph to the one below it, so a paragraph whose runs are *all* deleted vanishes. Word does this; `accept_changes.py` and `pandoc --track-changes=accept` don't always. Both fail the same way — they strip the deleted text but leave the emptied paragraph behind, which reads as a stray empty bullet when it was auto-numbered:

- `pandoc --track-changes=accept` never joins the paragraphs.
- `accept_changes.py` (LibreOffice) joins them correctly, except when the deleted paragraph is followed by an empty spacer paragraph.

An empty bullet in either view is an artifact of that view, not a defect in the document. Check paragraph deletions in the XML.

## Comments

**批注属于 planned 文件级能力（`word_edit` 不提供批注操作）；不要为普通文字/格式编辑使用本流程。** 仅当用户明确要添加批注等内置不支持的结构改动时才用。Comments require six cross-linked files. Use the helper — directory mode when you'll also be editing `document.xml` (saves an unzip/rezip cycle), `.docx`-direct mode otherwise:

```bash
# Against an already-unpacked directory (preferred when also placing markers)
python scripts/comment.py unpacked/ "Fees & expenses cap is too low"
python scripts/comment.py unpacked/ "Agreed" --parent 0

# Against a .docx directly
python scripts/comment.py contract.docx "This cap is too low" -o annotated.docx
```

The script writes `comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, the relationships, and the content-type overrides. Comment IDs are auto-assigned. It then prints the `<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` snippet to add to `word/document.xml` so the comment anchors to specific text — until you place those markers, the comment exists but is not visible.

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · ~~`pandoc`~~ · ~~LibreOffice (`soffice`)~~ · ~~`pdftoppm` (Poppler)~~

> **上游依赖表原样保留，但后三项本客户端全都没有、也装不上**（见下方「本客户端环境约束」）。
> 实际怎么走替代路径以那节为准。

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定有 `pandoc`、LibreOffice、Poppler 与一批 pip 包；本客户端都没有，且在客户机上装不上（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。下面写清哪些路是死的、改走哪条。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Word.Application` / `PowerPoint.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Word 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文档和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 文件级改文件内容（planned 或经允许的降级）用 `docx` (npm) 或 `jszip`/本技能自带脚本，不需要 Office 运行；已有 Word 文档的普通编辑用内置 `word_edit` live，也不启动 Office COM。
- 渲染预览/PDF 用 Edge headless（`msedge` 不在 PATH 里，必须给绝对路径）：`"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --print-to-pdf="out.pdf" "file:///C:/abs/page.html"`。
- 真需要 COM 时：只对你打开的那个文档调 `Document.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')` 探测，已存在实例时只操作自己的文档。
- **多子代理/多任务并发期间例外**：共享实例会被并行会话同时操作，一方崩溃殃及另一方（E2 真实事故）。并发时改用 `New-Object -ComObject` 新建私有实例，仍只 `Close()` 自己的文档、不写 `Quit()`。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 本机实测可用 / 不可用（2026-11-26）

可用（`node` 可直接 `require`）：

- **`docx`** (npm) — 建新文档。
- **`jszip`** — 文件级读写既有 `.docx` 的 `word/document.xml`（planned 文件级、经允许的降级或分析）；普通编辑首选 `word_read` → `word_edit`。

不可用，且**装不上** —— 不要浪费时间探测：

- **`pandoc`** — 没有文本/markdown 提取路径。
- **LibreOffice / `soffice`** — 没有 DOCX→PDF 转换。
- **Poppler / `pdftoppm`** — 没有 PDF→图片渲染。
- **`zip` 命令** — 上游的 `zip -XrDy` 打包步骤不可用。

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「Python 脚本全不可用（lxml/defusedxml 未装）」不成立。两份客户端 embeddable Python 均有 lxml；defusedxml 由 $SKILLS_ROOT/office-base/vendor/ 随包提供。 -->
<!-- nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根，本文里所有技能目录路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录，Windows 下已是正斜杠），不要再写成裸相对路径 `SKILLs/...`。 -->
**Python 脚本可用，但它们是文件级 planned / 经允许降级的工具，不替代已有文档的 live 首选；使用时有两条运行时注意**（2026-11-26 逐项实测）：

- `$SKILLS_ROOT/office-base/validate.py` / `content_assert.py` / `normalize_ooxml.py` **可直连**（入口已自带 sys.path 引导，两份运行时均实测 PASSED）。校验一律走 office-base，不用上游 `scripts/office/validate.py`。
- **`track_replace.py` / `comment.py` / `merge_runs.py` 现已可直连**，不需要 runpy 引导。
  <!-- nextclaw-mod: 2026-11-27：三者已内置 _bootstrap_office_base()，自己定位 office-base
       并前置其目录与 vendor/。此前 comment/merge_runs 的 `from office.helpers import ...`
       是断链（ModuleNotFoundError: No module named 'office'），整条编辑留痕链失效。 -->
  ```bash
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx --old A --new B --author 张三 --all
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/merge_runs.py" in.docx -o merged.docx
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" in.docx "批注内容" --author 张三 -o out.docx
  ```
  仍建议设 `SKILLS_ROOT`（脚本优先按它定位 office-base；未设时按相对路径回退）。
- **`accept_changes.py` 不可用**：依赖 `office.soffice`（LibreOffice），本机没有。
  要「接受全部修订」的干净版，请用户在 Word/WPS 里点「接受所有修订」，不要探测 soffice。
- 两份运行时能力不同，**且会随环境变化** —— 不要照抄任何清单。
  跑 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`，
  读 `python_modules[<解释器>][<模块>].available` 与 `recommended_python_for`。
  <!-- nextclaw-mod: 2026-12-04 原句写「用户级有 lxml/python-docx/openpyxl/pandas」，
       实测 2026-12-04 该份用户级运行时：openpyxl 与 pandas **都没有**，但有 PIL。
       这类绝对化清单必然会过期，改指 preflight。 -->

### 文件级替代路径（planned 文件级或经允许的降级）

**读文本** —— 用 `jszip` 解析 `word/document.xml`：

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('path-to-file.docx'));
  const xml = await zip.file('word/document.xml').async('string');
  console.log(xml.replace(/<[^>]+>/g, '').trim());
})();
```

**解包 / 重打包** —— 用 `jszip` 逐 entry 写出：`fs.writeFileSync(path.join(outDir, name), await entry.async('nodebuffer'))`；重打包反向合并成一个新 zip 落盘。

**编辑既有文档（仅文件级 planned 或经允许的降级）** —— 读 `word/document.xml` → 改目标结构 → 用 `jszip` 另存新文件；普通已有文档编辑首选上方 `word_read` → `word_edit` live，不解包。只改已存在的元素，绝不出现 `<0/>` 这类无命名空间裸标签。

**校验（必做，不依赖任何缺失工具）** —— 纯标准库：

```bash
python -c "import sys,zipfile,xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parse(z.open(n)) for n in z.namelist() if n.endswith('.xml')];print('OK')" output.docx
```

打印 `OK` 才说明每个 XML part 都良构。失败就是交付物不合格，改生成器重出，不得报告成品。

**转图片** —— 不要走 `soffice` + `pdftoppm`（都没有），改走 Word / WPS COM 导出 PDF 再转图，
完整步骤与安全条款见上文 [产物本体渲染门禁](#产物本体渲染门禁必做与上面的结构校验并列)。
这一步是**交付前必做**，不是可选项。

### 上游脚本的可用性说明

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「在本机跑不起来」不成立，见上文「Python 脚本可用」节。 -->
<!-- nextclaw-mod: 2026-11-27 更正：accept_changes.py 实际不可用（依赖 office.soffice）；
     comment/merge_runs 已内置 office-base 引导，不再需要 runpy。新增 track_replace.py。 -->
`scripts/track_replace.py`（新增，留痕替换）、`scripts/comment.py`、`scripts/merge_runs.py`
**本机可直连**（已内置 office-base 引导，无需 runpy）。
它们是文件级 planned 工具（或经允许的降级）；普通已有文档编辑走 `word_read` → `word_edit` live。
**`scripts/accept_changes.py` 不可用** —— 依赖 `office.soffice`（LibreOffice）。
校验走 `$SKILLS_ROOT/office-base/validate.py`（可直连，`--original` + `--author` 查留痕）。
上游 `scripts/office/validate.py` 保留但不再推荐——office-base 版已含 vendored defusedxml 与 embeddable 引导。
