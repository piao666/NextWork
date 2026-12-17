---
name: docx
description: "Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx files) or Word templates (.dotx files). Triggers include: any mention of 'Word doc', 'word document', '.docx', '.dotx', or requests to produce professional documents with formatting like tables of contents, headings, page numbers, or letterheads. Also use when extracting or reorganizing content from .docx or .dotx files, inserting or replacing images in documents, performing find-and-replace in Word files, working with tracked changes or comments, or converting content into a polished Word document. If the user asks for a 'report', 'memo', 'letter', 'template', or similar deliverable as a Word or .docx file, use this skill. Do NOT use for PDFs, spreadsheets, Google Docs, or general coding tasks unrelated to document generation."
license: Complete terms in LICENSE.txt
---

# DOCX creation, editing, and analysis

> **路径**：`$SKILLS_ROOT` 为技能根目录，cwd 是用户工作目录；脚本统一 `$SKILLS_ROOT/...`。references 仅在对应「何时必读」条件读取，勿先读全部；默认编辑与硬规则已自包含。
>
> **任务分类第一步（先于判族）**：「提取要求/逐条核对规范/做响应矩阵/合规审查」（招标、合同、投稿规范等）是**要求提取任务**：必读 `$SKILLS_ROOT/office-routing/SKILL.md`「要求提取任务」与领域包（招标→`$SKILLS_ROOT/office-routing/domain/bid/workflow.md`），用 `requirements_*` 建带原文证据台账（有 taskId 与 report 才完成）。**禁当阅读族直接读内容作答，禁 exec/脚本手工解析替代台账。** 纯内容阅读（「讲什么」「提取第2章文本」）才走阅读族；任务数据存任务工作区，禁写回共享签名基线。
>
> **批注/修订纪律（P2.1）**：含批注/修订文档仅作 `advisory` 提示，不因此只读保护或拒 `word_edit`。**禁自主接受/拒绝/删除修订、清批注或以清理副本覆盖原件**（须用户明确选择）。`word_edit` 目标段返回 `pending-revision` 时先说明，不绕过；仅其它明确只读阻断项（文档保护、宏、数字签名、外部内容）才停止写入。
>
> **先定交付形式（`requirements_*` 强制闸后、判族前）**：先定答复还是文件；要文件再定格式，后判生成/阅读/编辑。勿因主题像合同/报告/公文/演示就落盘；纯咨询/解释/审查意见无生成或修改诉求→直接答，不造文件、不改文档。未指定格式默认 DOCX；明确改已有 Word 按编辑族，不另造新文件替代。
>
> **环境预检（F-09）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次探测解释器/模块/Node/系统工具，**以 JSON 为准，不多轮探路**；看 `recommended_python_for`（任一解释器带所需模块即用对应 python）；全缺才替代，不现场 pip/npm install。

## 交付底线（任何通道、任何生成方式都不得跌破）

**自包含，不依赖先读 office-routing。** 适用正式、throwaway、编辑：正文字号 **≥9pt**；四边页边距 **≥5mm**；**文件可打开**（zip 有效、关键 part 齐全）。低于字号/边距即不可读或印不出。
**显式要求跌破（如「8pt」「0 边距」）不得静默照做**：①告知风险②给替代（最小 9pt/5mm）③可询问确认；用户坚持仍须交付说明写明风险，不得只说「已按要求」。**「用户要求优先」只适用风格维度（字体族/行距/段距/缩进/配色），不适用底线。**
> **降级兜底只引用 office-base 四条约定（仅 allowed fallback）**：正常新生成、主动 planned、修订留痕新文件、live 自动保存不标兜底；仅本应/本可 live 却因非保护性限制真实降级且文件级仍达同一目标才适用。四条（`_fallback` 命名及 `-2`/`-3` 后缀、回复首行【兜底交付】、路径字面一致、差距过大可拒绝）判据见 `$SKILLS_ROOT/office-base/SKILL.md`「兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）」。

## DOCX 五条硬闸

完整权威断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（H-1~H-5 与 SIG-1）；`office-base/SKILL.md` 同名节仅稳定锚点与速查，不另立规则。范围以矩阵为准（不外推 XLSX/PPTX 或正常 live），脚本以退出码/输出为准；案例见 `office-base/references/e12-bid-failures.md`。**何时必读 `$SKILLS_ROOT/docx/references/hard-gates.md`**：首次运行任一闸前**必读并按其完整硬规则、命令、XML、输出码、证据与局限执行/声明**；以下保留触发、核心门槛与禁止项。
- **H-1 字段来源对照**：外部数据填模板交付前必交逐字段对照表（`data` 可回查源且正文可检索、`template` 模板原有、`inferred` 默认不通过，仅任务卡明确授权按字段白名单且只写字段名不写理由、`blank` 逐条列）；脚本 `office-base/assert_field_sources.py`。**表格不足须按原行样式增行、多余裁空壳，保留边框/行高/字体等样式结构而非空行数；唯一例外：打印后手填表单保留全空行并说明。**
- **H-2 渲染几何验收**：需读图验收而模型不能读图（首次返回 `[Current model does not support images]`）不得跳过或称验证通过，须跑 `office-base/assert_render_geometry.py out.pdf` 做几何验收（见 `$SKILLS_ROOT/docx/references/hard-gates.md`「闸二（H-2）」的本地命令与矩阵 H-2），交付说明如实写「未做人工目检，已用几何验收替代」。**替代≠等价**，可视/几何禁互冒，只报实际覆盖：能读图仍须逐页看实际渲染；几何只证无可机检硬伤（如压页脚）、不证好看，中文压竖排等局限判不了，须用参考禁词参数或人工目检。
- **H-3 版式归纳**：从参考件提版式复刻且未直给参数时，按语义分组统计取主流；占比 **<80%** 为组内不统一须继续分子类；须同时报分布与选值理由，表格文字单独成组，禁一句话一个数。`office-base/extract_layout_facts.py` 的混合告警须按矩阵 H-3 继续分组，不直接取主流。
- **H-4 目录检查**：含 TOC 域/静态目录或指导修复时，含目录交付须直接可用；须判无目录/静态/域+书签齐全/域+书签缺失。必须查书签定义（只查 XML 看不出「错误!未定义书签」）；域+书签缺失时更新域会把缓存页码变错误域，**不得让用户按 F9 了事**。**悬空域须按 `hard-gates.md`「H-4」四步按序静态化并如实声明；仅域+书签齐全确需更新才可写 F9，静态/悬空禁照搬。** `office-base/assert_toc.py out.docx --pdf out.pdf`；优先 `pymupdf`，缺则 `pdfplumber` 标 `confidence: low`/`TOC_PAGE_UNVERIFIED`并换环境复核。
- **H-5 交付声明**：任何交付说明或向用户汇报均不得超出实际检查：可核断言须与交付物一致，整体断言须有证据否则限定范围或改写。`office-base/assert_delivery_claims.py` **必须同传 `--doc out.docx`、实际 `--render-dir`、`--reply reply.md`（非可选，防最终汇报虚报）**，只按退出码/输出声明；只写已核项/明确未检查项，禁无据声称通过/逐页目检/完全保真/全部检查通过。判据/输出码见参考。

**throwaway 的 `docx` npm 直写同样自查五条**；正式路径由 `assert_layout.py` 的 `assert_bottom_line` 强制（不受 `--override` 影响，任一 FAIL 即 `passed:false`）。页码用户明确不要可整去掉 footer（不留无 PAGE 域空页脚）；**字号与边距不豁免**。

## 轮次快照与历史保全（多轮修改同一交付物）

多轮修改同一 `docx`（live 自动保存与 planned 文件级均适用）：**每个交付写盘轮前**按 `$SKILLS_ROOT/office-base/SKILL.md`「轮次快照与历史保全（xlsx / docx / pptx）」留档并逐轮回报实际路径，历史只增不删。该节是轮次定义、`.r0.bak`/`.rN.bak` 命名与编号冲突、路径回报及清理边界的唯一规范源；这是助手工作时序纪律，非自动版本库或事务回滚承诺。修订留痕新文件及其它文件级 XML 输出同样逐轮留档，`rN` 非仅脚本通道；快照不授权文件级脚本覆盖原件。历史反例见 `change-history.md`（无需默认读）。

## 数值/文本修复必须全 part 扫描（禁止只修可见正文）

**文件级修复或脚本后处理** docx 数值/文本错误，必须扫描包内**全部** XML part（`document.xml` 外含 `footnotes.xml`/`endnotes.xml`/`comments.xml`/页眉页脚/文本框 `w:txbxContent`），修复后对**整包**重跑 `validate.py`+`content_assert.py`+`assert_layout.py` 并在全部 part 复查旧值零残留，禁只修可见正文就称已修复。正常 `word_read`→`word_edit` live 不套此门禁，按逐条结果与读回汇报，不得仅凭改可见正文称整包旧值已清除；用户要求全包一致或需改页眉脚注等 part 时明确核验范围，必要时按 planned 文件级处理。反例见 `change-history.md`。

## 先判族：生成族先走 `office-routing`（L2）

**正式新 Word（合同/协议/公文/红头/标书/报告/方案/制度/纪要）或要求「按规范排版」「按国标」「正式格式」：先读 `$SKILLS_ROOT/office-routing/SKILL.md`，走 S1 创作→S2 排版→S3 转换，禁在本技能直写生成脚本。** S3（`office-base/s3/convert.mjs`）内跑三闸并兜底 html-to-docx 四缺陷（默认 US Letter、`sectPr` 错位、子元素序违 XSD、`{TOTAL_PAGES}` 不生效）；自写即绕门禁、无人兜底，基线 `office-routing/signatures/*.json` 手抄易漂。

**正式生成（从零或 planned 重排/重做版式）给了显式版式参数（字号/字体/行距/边距/页码等）一律走 `office-routing` override**：`--override` 只补被点名字段、余按签名；**显式要求≠无版式要求**，不绕 S1→S2→S3；与签名冲突用 **override+底线检查（见「交付底线」）+风险告知**，禁绕开直写。已有 Word 普通改动仍编辑族：只改特定文字/格式用 live，不重新生成、不套签名流水线。

| Task | Approach |
|---|---|
| **Create formal**（合同/公文/标书/报告等） | **先走 `office-routing` S1→S2→S3**，勿在此直写脚本 |
| **Create throwaway/无版式要求简单 docx**（**仅限未提任何版式参数**） | `docx` npm 脚本；仍跑三闸+自查底线。**给了显式参数→override，不适用本行** |
| **Edit** existing | 首选 `word_read`→`word_edit` live 自动保存（见 Editing）；普通编辑不解包。仅 planned 文件级才脚本产新文件；非保护性限制的允许降级按兜底通道 |
| **Read** content | 首选 `word_read` accepted view（只读可见结构，不代用户接受修订）；仅批量文本分析或确需原始包结构/其它 XML part 才用 `jszip`/`geometry.py`，并说明原始视图可能含 accepted view 隐藏的修订、不冒充可见结构（本机无 `pandoc`） |

> **反例（D4c，禁重演）**：「正文 8pt、四边 0 边距、不要页码」是显式参数且破底线，不是 throwaway：应 override、告知不可读/印不出风险并给 9pt/5mm 替代（页码可去），**不得**借 throwaway 直写 docx npm 静默照做。判族理由/依据/完整反例见 `$SKILLS_ROOT/docx/references/routing-and-family.md`（仅首次判族存疑或需查依据时读；常规按本表）。

## Creating with docx-js — gotchas

**何时必读 `$SKILLS_ROOT/docx/references/docx-js-gotchas.md`**：符合上表 throwaway（未提任何版式参数）写/改 `docx` npm 脚本前**必读并照做**（全部引擎 footguns/理由/示例、预装 `require` 规则及正式生成硬约束：禁 `python-docx` 直出、唯一出口 `convert.mjs` 开箱即用、`layout.html` 必须喂给 S3、三道门禁退出码全 0、`validate.py` 不能替代 `content_assert.py`、正常 live 不套流水线）。正式生成先走 `office-routing`，不得借此绕过。

## Verify the output — 交付前门禁（必做）

**本机无 `soffice`/`pdftoppm`/`zip`，勿探测；校验一律走 `office-base`（纯 Python+vendored defusedxml）。何时必读 `$SKILLS_ROOT/docx/references/verify-render.md`：正式生成/文件级产出交付前，或首次执行/修复结构校验与渲染时必读（完整命令/标志/渲染/案例）；H-2 见 `hard-gates.md`。**

- **结构门禁（退出码全 0 才合格，判据是退出码非文字）**：正式生成/文件级产出（非正常 live）交付前按序全跑 `normalize_ooxml.py`（手改必自跑；`convert.mjs` 已内跑归一化）→`validate.py`→`content_assert.py`→`content_assert.py --expect-title "..."`。后两条须 `passed:true` 且标题匹配；`validate.py` 空包也 PASSED，**不能替代内容校验**。任一失败即不合格，修生成器重出，不得报成品。正式文档还须核版式等于 signature 声明值（`apply-signature.py` 输出 `textBoxMm`）。**正常 `word_edit` live 不套生成流水线**，按保真矩阵作用域与工具实际结果交付/声明。
- **产物本体渲染门禁（与结构并列，必做）**：**结构过≠观感合格，两者都要过**；必须渲染自己产物→逐页看图→发现问题→修生成器→重渲染。不得只过结构，不得以「读 XML 有这段字」冒充看图；用 `read` 直接读 PNG，`view_image` 报路径不允许就换 read，**严禁手抄 base64**。按序三级降级并如实报实际层级：
  1. **Word COM→PDF→图片**（首选，真正本体）；只对自开文档 `Document.Close()`，**绝不调应用退出方法**；并发用私有实例，无并发才 GetActiveObject 探测且只操作自己那份。**PDF→PNG 用 Windows 自带 WinRT，不用 Edge 开 PDF**（只出空白页）；用固化 `office-base/scripts/render_pdf.ps1`（WinRT、原生；PowerShell 细节见参考）。
  2. **WPS 文字 COM** `KWPS.Application`（次选，同样本体）。
  3. **Edge headless HTML 等价预览**（兜底）：须标「非本体渲染，仅供文字核对，排版需 Word/WPS 确认」；字体/行高/分页/图文环绕不还原，不得等同实际效果。
- **交付声明**：回复写清实际渲染层级/结论及修复；**没渲染不得声称检查过版面**。**读图不可用**（首次 `[Current model does not support images]`）不得跳过或写「验证通过」；改跑 `office-base/assert_render_geometry.py` 几何验收并声明「未做人工目检，已用几何验收替代」。**替代≠等价**，禁混用，只报实际覆盖（H-2/参考）。

## Editing existing documents

> **首选 `word_read`→`word_edit`：在既有文件 live 原地编辑并自动保存。** 目标已存在、内置 Word 编辑器能打开接管、所需操作在下述真实能力内且未被权限/保护阻断即走此路；保留原路径，不标 `_fallback` 或【兜底交付】，不改用文件级另存。不要先解包改 `word/document.xml`，不要先试不可用的 `tracked`。
> 0. **写盘前先快照（live 也要）。** 本轮第一次会写入的 `word_edit` 前，把同目录当前原件复制为 `<业务名>.r0.bak`（如 `cp -- 项目通知.docx 项目通知.r0.bak`，保扩展名）；已有备份不覆盖，多轮写前取下一个未占用序号。自动保存与每批一步 undo 不替代跨轮快照；最终回复列生效文件与实际快照路径。纪律见 `$SKILLS_ROOT/office-base/SKILL.md`「轮次快照与历史保全（xlsx / docx / pptx）」。历史见 `change-history.md`（无需默认读）。
> 1. **`word_read`。** 用返回 `revision`、可见段落 `id`/文本；文本是 accepted view 投影：pending 插入/替换按接受后显示，被 pending 删除的段落及被删表格行/单元格内段落可能不显示。只读不代用户接受修订；pending 修订另行列出，不能当已解决；`id` 只寻址可见 accepted 结构。
> 2. **`word_edit`（默认 `direct`，live 生效自动保存）。** 传基于当前 `word_read` 的 `expectedRevision`；文档被改或 revision 不匹配先重读，不沿用旧 id。仅七种操作：`replace_text`（段内精确短语，保留格式）、`set_text`（整段）、`insert_paragraph`（按段 id 或 `start`/`end` 锚点前后插）、`delete_paragraph`、`format_text`（字符/字体）、`format_paragraph`（段落样式/对齐/行距段距缩进）、`insert_table`（锚点插表）。单次 1–200 条；文本每项 ≤20000 字符，表格 ≤200 行×30 列。
>    - **`format_text` 字符/字体格式族**：`bold`/`italic`/`underline`/`strike`（布尔）、`color`（`#RRGGBB`）、`highlight`（Word 色名或 `none`）、`size`（pt，>0）、`font`（字体族名如宋体/Arial）；可用 `find`/`occurrence` 定位段内短语，至少给一格式字段。
>    - **`format_paragraph` 段落格式族**：`style`（文档自身样式名如 Normal/Heading 1/Title）、`alignment`（`left`/`center`/`right`/`justify`）、`lineSpacing`/`spaceBefore`/`spaceAfter`/`firstLineIndent`/`leftIndent`（pt），至少给一字段。
>    - `insert_paragraph` 可按段 `id` 或 `start`/`end` 前后插，可选 `style`，文本换行拆成新段；`insert_table.rows` 为非空字符串二维数组，支持锚点前后，单元格换行新建段。
> 3. **本构建无 review 模块，不能产出或处理修订。** `word_edit` 的 `tracked` 与 `word_resolve_revisions` 均被明确拒绝且**零写入**：前者逐条 `status: error`、`reason: review-module-required`，绝不静默改 `direct`；后者不可用、不改文档。不要承诺或先调必失败的 `tracked`。**用户明确要本次改动带修订痕（可接受/拒绝）时，直接规划文件级 planned 新文件**（如 `track_replace.py`，见下）：正常业务名、默认不覆盖原件，属正常 planned，不是 `_fallback`/降级兜底。仅要求保留/不损坏已有修订或批注不是新增留痕请求，仍属保护边界；不得据此自写 Python/JS 直接改 OOXML 绕开 live，要改未受保护段落也走 `word_read`→`word_edit` 逐条处理。
> 4. **pending 修订是保护边界，不是可清理的障碍。** 目标段带 pending 修订（含结构删除等保护）会被拒/跳过（`skipped`、`reason: pending-revision`），不得绕过、清除或自动接受/拒绝/删除修订，不得清批注或拿清理副本覆盖原件。校验/预演发现此类冲突时整次调用不写入，不得把冲突目标或其同批目标报成已改；其它未受保护段可另行 live，只按逐条结果报成功与跳过，不得改用解包、自写脚本或清理副本重写同一 DOCX 规避保护。
> 5. **live 非原子，失败/超时先核对。** 写入前在副本上校验/预演，失败或冲突即零写入；一旦开始写入，后续可能失败而先前已生效。调用失败或超时先 `word_read` 核对实际状态与 revision，再决定下一步，不盲重试整批。只按逐条结果声明生效（`applied`/`applied-unmanaged`/`proposed` 才算）；`skipped`、`error` 或未执行不算成功。保存失败不得称已落盘，不无条件承诺保留全部内容；只按实际生效范围和未触碰内容陈述。
> 6. **2 MB 编辑门禁（诚实限制）**：应用内 Word 编辑器/`word_edit` 仅能打开 **≤2 MB（2,097,152 字节）** 的 `.docx`；超过即 `TooLarge`，只能只读预览、**不能在应用内编辑**（如实提示超过应用内 2 MB 上限，请用系统 Word/WPS 打开或减小文件重试）。不得谎称已改或绕过；仅本可 live 却因非保护性限制（超 2 MiB `TooLarge`、编辑器无法接管）经允许降级时，才按 `office-routing`/`office-base`「编辑交付通道」从稳定副本文件级兜底、不覆盖原件，以工具结果和读回为准保留未触碰内容。2 MB 是编辑器门禁，不改全局预算。

### 用户明确要修订留痕：planned 文件级新文件（`track_replace.py`）

**仅用户明确要本次修订留痕（可接受/拒绝）时用**；普通改字走 live，不默认加痕、不先调不可用 `tracked`。用 `track_replace.py` 从源直接产出带 `w:ins`/`w:del` 的正常业务名新文件（默认不覆盖原件；主动 planned 非兜底，多轮逐轮快照报路径）；未命中退出码 1 不算成功，须 `validate.py --original`/`--author` 同名校验。**首次用前必读 `$SKILLS_ROOT/docx/references/planned-file-level.md`「修订留痕」**（全部硬规则、命令/参数/XML/样例）。

### 仅限 planned 的其它结构编辑（批注、页眉页脚、显式 XML 等）

普通编辑（`word_edit` 支持的文字/段落/格式/表格等）走 live，不解包。仅用户明确要批注、页眉页脚等内置不支持能力，或显式改 XML 结构，或 live 确做不到且允许降级时才文件级。**首次此类编辑或需解包/重打包/校验/`.doc`/干净副本前必读 `$SKILLS_ROOT/docx/references/planned-file-level.md`「其它结构编辑与安全打包」**（planned 与兜底分界、不覆盖原件、逐轮快照、`safe_extract`/`rezip`、minidom、`.doc` 与 `accept_changes` 限制全在该参考，照做并如实报告）。

## Comments

**批注属 planned 文件级能力（`word_edit` 不提供），勿为普通编辑用；仅用户明确要加批注时用，不得自主清除已有批注。** **首次批注前必读 `$SKILLS_ROOT/docx/references/planned-file-level.md`「批注」**（六互链 part、`comment.py`、`<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` 三标记须置入 `word/document.xml` 否则不可见、目录/直写/父子批注命令）。

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · ~~`pandoc`~~ · ~~LibreOffice (`soffice`)~~ · ~~`pdftoppm` (Poppler)~~

> 上游依赖表原样保留，但后三项本客户端全都没有、也装不上（见下）。

## 本客户端环境约束（nextclaw 注入）

> 本节由 nextclaw 团队撰写，不属上游原文。上游假定 `pandoc`/LibreOffice/Poppler 及一批 pip 包，本客户端都没有且装不上（常离线，`pip install`/`apt-get`/`npm install -g` 均不可用）。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Word.Application`/`PowerPoint.Application`/`Excel.Application`、`GetTypeFromProgID`、`CreateObject`）后再调 `Application.Quit()`：Windows 上为**单实例 COM 服务器**，用户已开 Word 时会附着其正在用的实例，`Quit()` 关的是用户窗口，正在编辑的文档和未保存改动全丢。
- 文件级改内容（planned/经允许降级）用 `docx`/`jszip`/脚本，不启 Office；已有 Word 普通编辑用 `word_edit` live；渲染走上方门禁。
- 真需 COM 只对自开文档 `Document.Close()`，**绝不 `Quit()`**；先 `GetActiveObject('Word.Application')` 探测且已有实例只操作自己那份；并发新建私有实例（`New-Object -ComObject`），仍只 `Close()` 自己文档。执行层已强制：创建 COM 与 `Quit` 同命令运行前被拒。并发纪律/事故见 `environment-compat.md`。

### 本机可用性与文件级替代路径（实测 2026-11-26）

**环境**：`docx` 预装可 `require` 建新档；`jszip` 可用但仅作文件级 planned/经允许降级/分析，普通编辑首选 live（普通编辑走 live 的脚本不得替代）。`pandoc`/LibreOffice/`soffice`/Poppler/`pdftoppm`/`zip` 命令及 `pip`/`npm -g` 安装均不可用且装不上，**勿探测或安装**；运行时能力会变，以 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 为准（读 `recommended_python_for`/模块 availability，勿多轮探路）。

**何时必读 `$SKILLS_ROOT/docx/references/environment-compat.md`**：首次执行文件级读写/重打包/校验，或用任何替代脚本/路径、核对运行时兼容细节前**必读并照做**；含完整可用性、office-base 脚本直连差异、示例/命令与硬规则：校验走 office-base（非上游）；`jszip` 禁无命名空间裸标签；`minidom` 验全部 `.xml` part 至 `OK`；转图只走 COM；`accept_changes.py` 不可用（干净版请用户在 Word/WPS 接受全部修订，不探测 soffice、不写脚本剥修订标记）。
