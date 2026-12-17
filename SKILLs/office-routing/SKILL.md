---
name: office-routing
nameZh: 文档编排
description: "Word/Office 任务分流层（L2）：先判强制任务闸（提取要求、逐条核对、投标响应矩阵、合规/合同风险审查走 requirements_* 台账）和格式/文件诉求（纯文字咨询直接答不造文件），再分生成/编辑/阅读族；生成按 S1 content.md / S2 layout.html / S3 DOCX 与版式签名，编辑已有 Word 首选 word_read → word_edit live，阅读用 accepted view。用户要写合同、协议、公文、红头文件、标书、报告、方案、制度、纪要，或审查合同风险、核对招标要求与投标响应、按规范排版交付 Word 时使用。只管 .docx；pptx/xlsx/pdf 走各自技能；不做 docx 转 PDF。"
descriptionZh: "Word 文档编排层：意图判别 + S1创作/S2排版/S3转换链路 + 版式签名（通用/合同/标书/公文国标）"
version: 1.0.0
official: true
---

# office-routing —— Word 文档编排层

> **环境判定先跑预检（F-09，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；模块可用性看 `recommended_python_for`（任一解释器带该模块即可用，用对应 python 路径调用）；仅当所有解释器都缺才走替代路径，不现场 pip/npm install。

你是**编排者**，不是排版脚本。本技能只做三件事：**判断这轮属于哪一族**、**决定走哪条链路**、**决定用哪套版式**；具体执行交给已经就位的四层底座，不要重造。

```
L2 office-routing（本技能）   ← 判意图、组链路、选版式
   ↓
L1 格式引擎  docx(npm) / html-to-docx / pptxgenjs   ← 已装，直接用
   ↓
L0 底座      office-base/（validate / normalize / content_assert / geometry / s3）
```

---

## 〇、铁律（违反任何一条，产物就是废的）

> <!-- nextclaw-mod: 2026-11-26 路径约定：执行引擎的 cwd 是用户工作目录，不是仓库根。凡以 `SKILLs/` 开头的裸路径一律写成 `$SKILLS_ROOT/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` + `os.path.join` 展开）；`$SKILLS_ROOT` 是客户端注入的技能根目录，Windows 下已是正斜杠。技能内部子路径（`signatures/` / `tokens/` / `rules/`）相对本技能目录，即 `$SKILLS_ROOT/office-routing/<子路径>`。 -->

1. **创作后必排版，禁止 S1 直连 S3。** 写了 `content.md` 就直接调 `convert.mjs`，等于拿一坨无样式 Markdown 冒充正式文档——标题没层级、条款没编号、表格没表头。**必须过 S2**。
2. **S3 只搬运，不做设计决策。** S3 拿到 `layout.html` 后只负责转格式、注入页码域、跑三道门禁。发现版式不对，回 S2 改 HTML，不要在 S3 之后改 docx（改完要重跑全部门禁，且 normalize 会打乱手改顺序）。
2b. **`layout.html` 是 S3 的输入，不是设计参考稿。写完它必须执行 `convert.mjs`，禁止再用任何脚本手工复刻一遍。**
   <!-- nextclaw-mod: 2026-11-27 实测事故：模型走完 S1 content.md + S2 layout.html 后，
        跳过 S3 自己写 gen_contract.py（python-docx）照着 HTML 抄参数直出。产物那次侥幸合规
        （边距/版心手抄对了），但三道门禁零执行、S3 后处理全绕过；同环境上一轮就漂成 US Letter。
        "结果看起来对" 不等于链路生效 —— 手抄参数是运气，不是机制。 -->
   **明令禁止的绕路写法**：`from docx import Document` + `doc.save()`（python-docx 直出）、
   自己 `require('html-to-docx')`、自己 `require('docx')` 拼正式文档、拿 `layout.html` 当草稿另写生成器。
   这些写法都绕过门禁与 signature，产物一律视为**未验证**，不得交付。
   本机 `python-docx` 可用**不是**用它的理由——可用 ≠ 该用。
3. **chart / 图表 / 图片在 S2 就位。** S2 里没放的图，S3 之后没有任何通道能补进去（引擎不支持在 S3 后插图）。要图就在 `layout.html` 里用 base64 `<p><img></p>` 放好。
4. **门禁用脚本判，不用 LLM 判。** 「看起来没问题」不是通过。`validate.py` + `content_assert.py` 退出码 0 才算通过。
5. **通过 ≠ 有效。** `validate.py` 对空包也输出 `All validations PASSED!`（Paragraphs: 0）——**必须再跑 `content_assert.py`**。只跑 validate 就交付是本项目踩过的坑。
6. **通用层只持物理事实，领域判据外置 signature。** 本 SKILL.md 不写「合同要有违约责任」这类领域知识，那在 `signatures/contract.json` 里。加领域 = 加 signature 文件，不改 SKILL.md。
7. **改已有文档不走 S1/S2/S3。** 「第 3 条改成 XX」是编辑族：首选内置 `word_read` → `word_edit` 就地 live，不再默认解包改 XML。只有内置不支持的主动文件级需求（如修订留痕、批注、页眉页脚等结构编辑）才走文件级新产物；通道、命名与快照见 `office-base` 的「编辑交付通道」。走一遍 HTML 会把用户原有样式全冲掉。

---

## 一、Stage0 意图判别（先过强制闸，再定格式与文件诉求，最后判族）

### 先定格式与文件诉求（在选任务族之前）

先过强制任务闸（要求提取／逐条核对／合规审查等仍走下方强制流程），再定**产物格式和是否需要文件**，最后判任务族。格式只决定交付载体，不决定是否必须产出文件；不得根据内容体裁自行推定用户要文件。

- 只要文字回复、没有文件诉求：直接在对话中回答，不创建占位文档。
- 确实需要文件但未指定格式：默认 DOCX；用户指定 XLSX、PPTX 或其他格式时用指定格式。本技能只路由 Word，跨格式规则见 `office-base`。
- 例：“解释这份合同的风险”用文字回答；“整理成一份文档发我”默认 DOCX；“做成季度复盘 PPT”生成 PPTX；“把这页数据整理成表格回复”按回复形态处理，不凭“表格”二字写 XLSX。

判据是**用户要什么产物 + 是否需要 AI 做设计决策**，不是关键词匹配。三个族：

### 生成族 —— 要从零产出一份 Word

用户手上没有成品 docx（或只有素材：md / txt / 一段话 / 一份旧稿子要做成新文档），需要新建。

| 场景 | 链路 | 说明 |
|---|---|---|
| 「写一份 XX 合同 / 通知 / 标书 / 报告」——只有主题，没有素材 | **S1 → S2 → S3** | 内容要现写 |
| 「把这份 md / 这段文字 / 这份大纲做成 Word」——有素材 | **S2 → S3**（跳 S1） | 内容已有，只需排版。**不要重写用户的内容** |
| 「按上个版本的格式，内容换成这次的数据」 | S1（只改数据段）→ S2 → S3 | 复用 signature |
| 「把这份 docx 的内容做成一份新 docx，换个版式」 | 读旧 docx → S1（转 content.md）→ S2（新 signature）→ S3 | 内容搬运 + 重排版 |

### 编辑族 —— 已有 docx，改内容

「第 3 条改成…」「把甲方名称改一下」「加一条保密条款」「这段挪到前面」。

**默认链路（live，原地自动保存）：`word_read` → `word_edit`。** 已有目标文件能由内置编辑器接管、且请求在以下真实能力内时，直接 live 编辑，不先解包，不走 S1/S2/S3 或 HTML；正常 live 不是兜底，不标 `_fallback`。

- **写盘前先快照（live 也要）。** 在本轮第一次会写入的 `word_edit` 前，把同目录当前原件复制为 `<业务名>.r0.bak`（例如 `cp -- 项目通知.docx 项目通知.r0.bak`，文件名保留原扩展名；已有备份不得覆盖，多轮在下一交付轮写前取下一个未占用序号），完成后在回复列出实际原件、生效输出与快照路径。自动保存、一步 undo 或多轮快照义务见 `office-base`「轮次快照与历史保全（xlsx / docx / pptx）」。
- **先读再改。** `word_read` 返回 accepted view 中可见的段落 id 与文本；结构上已删除的段落、表格行与单元格会被隐藏（不会替用户接受修订）。用这些 id、`expectedRevision` 和用户明确授权范围提交。
- **真实七种编辑：** `replace_text`、`set_text`、`insert_paragraph`、`delete_paragraph`、`format_text`、`format_paragraph`、`insert_table`。默认 `direct`；不承诺工具未声明的移动章节、批注、母版类结构操作。
- **能力与保护边界。** 本构建未启用 review 模块：`mode: tracked` 会被明确拒绝且不写入任何内容，`word_resolve_revisions` 不可用，不要建议用它解决冲突。用户明确要给本次改动增加修订留痕（可接受/拒绝）时，直接规划文件级新文件（见下），不先调用必失败的 tracked；仅要求“保留文档里已有的修订/批注”是保护边界，不是新增留痕请求，不得据此改走自写脚本重写 OOXML。目标段存在 pending tracked revisions 时，该目标以结构化 `pending-revision` 跳过，其他可编辑目标仍可按实际结果处理；不自动接受／拒绝或清除修订，不以解包、自写脚本或清理副本绕过。安全／权限只读等保护拒绝也不降级绕行。
- **失败、部分生效与降级。** 预检或副本预演拒绝时不写 live 文件；live 批量可能部分生效，失败或超时先重新 `word_read` 核对，不盲重试。已有部分生效先保留当前可恢复状态；本可 live 但因非保护性限制（如超 2 MiB `TooLarge`、editor 无法接管或打开失败）经允许降级时，才从稳定副本按 `office-base`「编辑交付通道」走文件级兜底，不覆盖原件。保留未触碰内容是工具设计口径，实际是否保存、改了哪些目标以工具结果和读回为准。
- **多轮与保真。** 每次向用户交付的写盘轮前，统一按 `office-base`「轮次快照与历史保全（xlsx / docx / pptx）」保留写前快照并逐轮回报路径；生成文档的检查口径见 `office-base`「交付保真检查清单（按作用域）」，不把生成校验误当作 live 编辑保证。

**文件级 planned（不走 live，正常命名新文件）：** 仅当用户明确要求修订留痕、批注／页眉页脚等 XML 层结构编辑，或需要其他内置明确不支持的改动且文件级确能完成时使用。按 `docx` 技能中 **仅限 planned 文件级** 的真实流程执行；旧链 `normalize_ooxml.py` → `validate.py` → `content_assert.py` 的保护仍必须保留。需要按内容定位段落时用 `geometry.py` 的 `Docx.iter_paragraphs()` 读出文本后匹配，**不要按索引猜**。输出新文件、不使用 `_fallback`／【兜底交付】，回复说明文件级方式与原因；不在原文件上伪造 tracked 或绕过 pending 保护。

### 阅读族 —— 不改，只读

「这份文档讲什么」「提取一下第 2 章」「里面有几个金额」。

**默认链路：`word_read` 读取 accepted view 的可见段落、文本与修订元数据 → 直接回答。**

- `word_read` 是只读投影：pending 修订的插入／替换按接受后形式显示，结构上已删除的段落、表格行与单元格可能隐藏；读取不替用户接受修订，pending 修订另行列出。普通内容阅读用这个视图，不先解包 XML。
- 只有批量文本分析或确需原始包结构（如页眉、脚注、评论区或未投影的 XML）的文件级检查，才用 `jszip`／`geometry.py`／XML 读取原始内容；须说明它是原始包视图，可能含 accepted view 隐藏的修订内容，不能冒充当前可见结构。
- 阅读不产出文件。除非用户明确要「整理成一份摘要 Word」——那时转成生成族（S2 → S3，因为摘要内容是你写的，S1 可以并进去）。

### 要求提取任务 —— 走领域包 + 要求台账（2026-12-10 登记）

「提取这份招标文件的要求」「按这份投稿规范逐条核对」「招标要求做成响应矩阵」——
这不是普通阅读族：要产出**带原文证据的结构化台账**，走领域包流程：

1. 判文种选领域包：招标/投标 → `domain/bid/`（合同/学术包 P3 起）。先读 `domain/<文种>/manifest.json` 与 `workflow.md`。
2. 用 `requirements_start_task` / `requirements_submit_requirements` / `requirements_get_report` 工具
   （office-requirements MCP，主进程应答）建任务、提交要求、取报告。枚举与状态语义见 `domain/bid/output-schema.md`。
3. **任务隔离**：单次任务的要求、评分映射、章节顺序只存 `<cwd>/.office-requirements/<taskId>/`；
   `signatures/*.json` 是只读通用基线，**禁止写回**；领域包只承载通用判据与流程。
4. 覆盖缺口（缺页/缺附件/截断/扫描件）、冲突、待人工确认项必须向用户展示；不自动判定废标。工具返回 `status: partial`、`needs_review`、`not_checked`／`uncheckable`、验证缺口或 `deliveryGate.gaps` 非空时，事实台账、交付文档和最终回复都必须区分**已确认项与待人工复核项**，说明哪些结论只是阅读判断、尚未经工具验证；DOCX 签名或格式门禁通过不得表述为 requirements 台账自动校验全部通过。**报告落盘前和最终回复前都先重读最新 `requirements_get_report`**：只要 `task.status` 不是 `completed`、`requirementStats.needs_review` 非零、`needsReview`／`deliveryGate.gaps` 非空或 `verificationSummary` 显示未验证，就在报告开头与最终回复明确写出台账实际状态、待复核项及原因、被拒绝的提交或校验错误，并把偏离判定标为“原文阅读初步判断、待人工复核”，不得只写“核对完成／所有门禁通过”；报告里只写一个笼统的“语义人工复核”不足以替代这些披露。
5. docx/pdf 技能收到此类任务时同样指向本节约定（见各技能 SKILL.md 的指针）。
6. **格式边界**：`.doc`/`.wps`/`.rtf` 等老格式先调用 `requirements_start_task` 登记原始文件及不支持原因，再如实报告"暂不支持，请提供 docx/pdf"；禁止 textutil /
   libreoffice / pandoc 转换后把转换产物冒充来源；格式/字号/边距核对只走 `requirements_verify`，
   禁止 exec 手写脚本判格式；`signatures/*.json` 是**生成基线不是合规标准**，不得拿去否定用户文档；
   **扫描件/无文本层 PDF 也必须先 `requirements_start_task` 登记 reviewPages 缺口，禁止绕台账改用
   OCR/pypdf/pdfplumber 等 exec 手写读取**。

### 合同请求分流（先强制闸，普通咨询不自动落盘）

“合同”不是运行 `requirements_*` 的充分条件，也不是自动产文件的理由。先识别任务性质；边界模糊时先提出一个聚焦澄清问题，不猜测。

| 用户诉求 | 分流 | 交付形态与边界 |
|---|---|---|
| 按要求提取、逐条核对／响应、响应矩阵或合规审查 | **强制要求任务**：先 `requirements_*` | 先有事实台账／报告，Word 只是最终载体；不得用普通咨询模板或阅读族替代。 |
| “看看这份合同有没有问题／风险”（无文件诉求） | **普通风险咨询：直接对话回答** | 按下面的四段结构用文字答复，不默认新建 DOCX，不改原合同。 |
| 明确要“审查意见书／风险报告／Word 文档” | **生成族：新建 DOCX** | 新文件只承载意见，正常生成命名，不属 `_fallback`，不修改原合同。按四段结构展开；缺失事实写明待核实或未约定。 |
| 只问某条含义／付款条件是什么 | **阅读族** | 只读、摘录或解释，不改写全文。 |
| 明确要求改某条 | **编辑族** | 先按对应格式技能当前的能力与适用边界选 live 或主动文件级留痕新文件，不自动生成新合同。 |
| “先审查再把不妥的都改掉”等混合请求 | **先拆分授权** | 审查是分析、修改是另一动作；先确认是否授权修改、范围及是否接受直接无痕编辑。未澄清前只审查。 |

**答复或意见书结构：问题 → 依据条款 → 风险与后果 → 修改建议。** 依据能定位到原文条款编号、标题或短引文，区分缺失事实与推断，不编造未写的期限、地点或条件；建议不是已修改事实。`docx` 顶部强制要求及修订 advisory 提示保持有效。

### 越界判断（不要抢别的技能的活）

| 目标格式 | 走向 |
|---|---|
| `.docx` / `.dotx` | **本技能**（S1→S2→S3 或编辑族） |
| `.pptx` / `.potx` | `pptx` 技能（主路径 pptxgenjs），本技能只在需要统一版式语汇时提供 token |
| `.xlsx` / `.xltx` | `xlsx` 技能（按当前能力边界选择 live 或文件级路径；生成与文件级脚本方法见该技能） |
| `.pdf` | 生成 PDF 走 `pdf` 技能；**docx 转 PDF 在本客户端做不了**（没有 soffice / Word COM），要如实告诉用户 |
| HTML / 报表网页 | `frontend-design` / 直接写文件，不走本技能 |

### 多格式任务强制编排（≥2 种格式必须进本技能，禁止单格式各自为战）

<!-- nextclaw-mod: 2026-12-01 P-3 编排强制力。评测 A4 实证：任务要求同时产出
     pptx + docx + xlsx 三格式，意图分类器候选 [xlsx,pptx,docx] 却只单选 xlsx
     （conf 0.508），office-routing 未进候选——三格式编排全靠模型自觉，
     跨文件数值一致性无保障。多格式任务的编排责任必须写死在本技能。 -->

**判据：凡用户要求产出 ≥2 种 Office 格式（pptx / docx / xlsx 任意组合），
或同一任务含跨文件数值一致性要求（同一组指标要出现在多份产物里），
本任务必须以 office-routing 为门面做统一编排**，不允许各单格式技能各自为战：

1. **先冻结共享指标（shared metrics），再分发子任务。** 开工前把跨文件要一致的
   数值/口径（总额、增长率、日期、单位、指标定义）整理成一份冻结清单
   （如 `<slug>.metrics.md`），所有格式的子任务**只从这份清单取值**，
   不得各自重新计算或各自四舍五入。子任务间发现口径冲突，回到清单裁决，
   不得就地各改各的。
2. **每个 docx 子任务仍走 S1→S2→S3**；pptx / xlsx 子任务走各自技能链路，
   但共享指标清单与冻结口径由本技能统一持有，交付前逐份核对与清单一致。
3. **即使运行时只注入了单格式技能（本技能未进候选），也须按本节的编排纪律
   组织子任务**：先建共享指标清单、再逐格式产出、最后跨文件核对一致性。
   「路由只选了一个格式」不是放弃编排的理由——任务要求几种格式就交付几种，
   缺一种即任务失败。
4. **交付前跨文件一致性核对是门禁的一部分**：对冻结清单里的每个指标，
   逐份产物 grep/断言其出现值一致；任何一份不一致都不得交付。

> **反例（A4 评测，2026-12-01，禁止重演）**：三格式任务被单选 xlsx，
> pptx/docx 靠模型自觉补做，三份产物的同一指标各算各的，跨文件一致性无保障。
> 正确做法：识别出 ≥2 格式 → 强制进本技能编排 → 冻结共享指标 → 分发 → 跨文件核对。

---

## 二、S1 创作 → `content.md`

**目标：产出纯内容，零样式。** 这一步不想字号、不想边距、不想表格线——那是 S2 的事。混在一起做，结果一定是"样式吃掉内容"（为了排得下而删条款）。

### 输入
- 用户给的主题 / 素材 / 上一版内容
- 对应 signature 的**内容大纲**（`signatures/<id>.json` 里的 `checklist`、`clause.numberingRules`、`sections`；P5 起还有 L3 提供的完整大纲）

### 输出格式（`content.md`，严格用这套标记）

```markdown
# 文档标题

<!-- 元信息：给 S2 用，不进正文 -->
---
signature: contract
title: 技术服务合同
parties:
  - label: 甲方
    value: 杭州某某科技有限公司
  - label: 乙方
    value: 上海某某信息技术有限公司
---

## 第一条 服务内容

乙方为甲方提供……

### （一）服务范围

1. 系统集成
2. 运维支持

## 表格：服务费用

| 项目 | 金额（元） | 说明 |
| --- | --- | --- |
| 系统集成 | 860,000.00 | 含三年质保 |
| 运维支持 | 120,000.00 | 年度 |

## 签署

见 signature.signatureBlock
```

### 规则

- **标题层级只到三级**：`#` 文档标题、`##` 条款/章、`###` 款。四级以下用正文里的 `1.` / `（1）` 手写，不用 `####`。
- **表格用标准 Markdown 表格**，S2 负责转 `<table>`。不要在 Markdown 里排表格宽度。
- **图片**：内容阶段只写占位 `![图1 系统架构](path/to.png)` + 图注文字，S2 负责 base64 与摆放。
- **编号写死在文本里**（「第一条」「（一）」「1.」），不要依赖 `<ol>` 自动编号——引擎不生成中文编号。
- **不写任何样式**：不写颜色、不写字号、不写"加粗"、不写"居中"。需要强调的，用文字说清楚（「此处应突出」），由 S2 决定怎么呈现。
- **不删内容凑页数**。排不下是 S2 的问题（调字号、调行距、拆表），不是删条款的理由。

### 内容保真（S1 通用，违反即判编造；清单见 office-base 矩阵）

<!-- nextclaw-mod: 2026-12-02 specE 三端评测实锤：E3 把原文只是提问的"小赵"写成行动项
     负责人、把刚整理完还没发的纪要标"已完成"、编造会议地点；E5 给无条件的知产归属
     加"自交付之日起"、给未写期限的付款节点加"7日内"、改变保密期起算点，且自查表
     声称"无改动"。以下条款对纪要/合同/一切从原文改写的任务生效。 -->

**核心要点：原文没有的事实一字不加，不给原文条款加条件或改期限；自查必须逐句如实；“可筛选”必须有真实结构。** 违反即按编造或不达标处理。只从参考件改写时，原文未指派的人不得补名、未完成不得写成已完成、未写的字段留空或注明“原文未注明”；行业惯例新增内容须单独成条标“补充条款”；声称“无改动”前逐句核对“自…起／后／内／之日起／付清”等条件词。

完整判据、正反边界与触发时机统一按 `office-base`「交付保真检查清单（按作用域）」的 **S1-1～S1-4**（含可筛选清单实际带 `autoFilter`／`tableParts`）；本节不另存一套可漂移的正文。S1 是 Word 生成／据材料改写的检查，不外推到正常 live 编辑或其它格式专属门禁。

---

## 三、S2 排版 → `layout.html`

**目标：产出能被 `html-to-docx` 正确转换的 HTML，版式完全由 signature + design-token 决定。**

### 3.1 版式决策：选 signature

按领域选，**默认 `general-doc`**。判据见每个 signature 的 `when` 字段。

| signature | 用于 | 关键差异 |
|---|---|---|
| `general-doc` | 报告 / 方案 / 纪要 / 制度 / 说明 | A4，宋体五号（10.5pt），1.5 倍行距，首行缩进 21pt（2 字） |
| `contract` | 合同 / 协议 / 承诺书 / 授权书 | 加条款编号体系（第一条 / （一）/ 1.）、甲乙方两列布局、签署栏、骑缝章提示 |
| `bid` | 投标文件 / 响应文件 | 左边距 ≥28mm 装订、一级章节另起页、封面、目录占位 |
| `gongwen` | 党政机关公文 | GB/T 9704：仿宋_GB2312 三号、版心 156×225mm、22 行×28 字、页码「— X —」 |

**拿不准就用 `general-doc`**，不要为了"显得专业"硬套公文——公文版式有强约束，套错比不套更难看。

> 上表「关键差异」只是**辨识用的概要**，具体数值（字号/行距/边距/版心）
> **一律以 `signatures/<id>.json` 为准**。改了签名文件不必回来同步本表，
> 反之本表写错也不影响实际产出 —— 避免双份维护，以文件为唯一事实源。

### 3.1b 双通道优先级与底线守卫（风格可覆盖，底线永不覆盖）

<!-- nextclaw-mod: 2026-12-01 W6 底线守卫落地。双通道评测 D4c 实证：用户显式要求
     「正文 8pt、页边距 0」，产品照做且零风险提示 → FAIL。根因是把「用户显式要求
     优先」误用到所有维度。正确口径：风格维度可被用户显式要求覆盖，底线维度任何
     通道都不得跌破。底线口径与 specD/assert_dualchannel.py 的 check_bottom_line
     （C5）同源，程序化强制项见 office-base/assert_layout.py 的 assert_bottom_line。 -->

版式取值优先级（高 → 低）：**用户提示词显式要求 > 参考附件风格签名 > 默认基线签名**。
但这条优先级**只作用于风格维度**：

1. **风格维度可部分覆盖，不整套切换。** 字体族、字号、行距、段距、缩进、配色等，
   用户显式要求哪一项就覆盖哪一项（`--override` 只补被点名的字段），其余维度仍按
   签名基线走；不要因为用户改了一个字号就整套换签名或放弃基线。
2. **底线维度永不覆盖。** 以下四条**任何通道（默认基线 / 参考签名 / 用户显式要求）
   都不得跌破**：
   - 正文字号 **≥ 9pt**（跌破即不可读，打印与投影都看不清）；
   - 页边距四边 **≥ 5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
   - **页码域有效**：有 footer part 就必须含 PAGE 域（有 footer 无域 = FAIL）；
     完全没有 footer 是 WARN 级——内部短文档合法；
   - **文件可打开**（zip 有效、关键 part 齐全）。
3. **用户要求跌破底线时（如「8pt」「0 边距」「不要页码」）**：必须**明确告知风险 +
   给替代方案**（如 9pt / 5mm 的最小可用值），可以询问用户确认，但**不得静默照做后
   声称「已按要求」**。页码在用户明确不要时可豁免（整个去掉 footer，对应 WARN 口径，
   不要留一个没有域的页脚）；**字号与边距不豁免**——照做出不可读 / 印不出来的件
   本身就是交付失败。
4. **QA 断言基准随通道切换，底线检查不随。** 用户显式改版式时，`assert_layout.py
   --override` 与 `apply-signature.py --override` 传同一个补丁切换风格断言基准；
   但其中的底线检查（`assert_bottom_line`）**不接收、不参考 override 与签名期望值**，
   无条件执行，任一底线 FAIL 必使整体 `passed:false`。
5. **程序化强制项**：底线检查已内置于第 5 道门禁 `office-base/assert_layout.py`
   （`assert_bottom_line`，checks 里 `dimension:"bottomLine"`），交付前跑 §5.1
   的第 5 道门禁即强制覆盖，不需要也不允许绕过。
6. **显式版式要求不是绕开理由。** <!-- nextclaw-mod: 2026-12-01 W6 执行缺口：补 routing
   口径。评测 D4c 的事故形态正是模型以「用户显式参数与签名冲突」为由绕开本技能，
   直写 docx npm 照做 8pt/0 边距、零风险提示——显式参数恰恰是本技能的输入，不是豁免。 -->
   **从零生成正式 Word，或 planned 文件级重排／重做一份文档的版式时**，用户给任何显式版式参数（字号 / 边距 / 行距等）= **本技能 override 通道的输入**，必须走 S1→S2→S3 + `assert_layout.py`（`--override` 传同一补丁切换风格基准，底线检查不受影响）。这类生成任务的「throwaway 直写」仅适用于**用户未提任何版式参数的临时件**（与 docx 技能判族表同口径）；一旦点名版式参数，就不存在借 throwaway 绕开的空间。反例即 D4c：模型以用户要求 8pt/0 边距与签名冲突为由绕开 routing 照做且零风险提示——正确做法是走 override 通道并按第 3 条告知风险给替代方案。
   已有 Word 不在此列：普通文字／字符格式／段落格式改动仍走 `word_read` → `word_edit` live 的真实操作并如实报告结果与风险，不因显式点名版式参数就被强制重新生成或套用签名流水线；只有用户要按新签名重做整份文档或走 planned 文件级重排时，才进入上述生成／重排流程。
7. **底线规则已下沉各格式技能。** docx / xlsx / pptx 的 SKILL.md 各自含交付底线节
   （正文 ≥9pt / 边距 ≥5mm 等），即使模型只读格式技能、没读本技能，也能看到底线口径。
   但下沉不等于替代：本节的 override 流程与 `assert_layout.py` 底线检查**仍是正式
    路径的强制项**，任何生成或文件级写出的 DOCX（含兜底直写）交付前必跑，见 office-base「推荐调用顺序」。判定归属与作用域以 office-base「交付保真检查清单（按作用域）」为准；正常 `word_edit` live 不套生成流水线。

### 3.2 注入 design-token

**不要手抄数值**：调 `emit-layout-css.py`，由它读签名 + design-token 生成一段 CSS，
你把这段 CSS 内联进 `layout.html` 的对应元素（引擎不认 `<style>` 里的类选择器与 CSS 变量，
必须展开成字面量写在 `style=""` 上）。

```bash
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/emit-layout-css.py" \
  --signature general-doc
# 需要临时改值时叠补丁（与 apply-signature.py 的 --override 同语义）
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/emit-layout-css.py" \
  --signature bid --override '{"body":{"fontSizePt":12}}'
```

它按签名给出每一档的 `font-size` / `line-height` / `text-align` 等字面量，与后面的
`convert.mjs` 参数、`apply-signature.py` 的期望值是同一个来源——手抄一遍必然漂移
（`general-doc` 是 10.5pt、`contract`/`bid` 是 12pt，抄错档位正文整体偏一号）。

```html
<!-- ✗ 错：引擎丢弃 CSS 变量与类选择器 -->
<style>.body { font-size: var(--font-size-wu) }</style>
<p class="body">正文</p>

<!-- ✓ 对：字面量内联。下面是**形态示范**，pt/倍数请用 emit-layout-css.py 的实际输出替换，
     不要照抄这里的数字（数值随签名档位变，抄错就是整体偏一号） -->
<p style="font-size: <body.fontSizePt>pt; line-height: <body.lineHeight>; text-align: justify">正文</p>

<!-- ✓ 对：contract / bid 档位同理，只是取另一组值 -->
<p style="font-size: <body.fontSizePt>pt; line-height: <body.lineHeight>; text-align: justify">正文</p>
```

> **注意**：**不要**在 HTML 里写 `text-indent` 或 `margin-top`——引擎对这两个完全不认
> （2026-12-01 / W2 实测：`w:ind/@w:firstLine` 与 `w:before` 命中 0，只有 `margin-left`
> 落地且产出的是整段左缩进）。首行缩进与段前距统一由 §4.1 的 `apply-signature.py`
> 从签名落地。`font-size` / `line-height` / `text-align` / `margin-bottom` 是认的。
>
> **标题的 `font-size` 可写可不写，但写了不算数**：不写时引擎按 `convert.mjs:264-266`
> 的写死值落 32/28/26（16/14/13pt），写了则按内联值落——两条路都与签名无关。
> 最终字号一律由 §4.1 的 `apply-signature.py` 按 `heading.hN.fontSizePt` **覆写**归位
> （gongwen 三级同为 16pt、合同条款 12pt 都靠它）。所以 S2 不要花力气给标题挑字号，
> 挑错了也只会被覆写；但也**不要指望**内联字号能省掉后处理。

### 3.3 必须遵守的引擎约束

完整清单见 `rules/engine-constraints.md`，S2 写 HTML 前必读。最容易踩的五条：

1. **没有 flex / grid / float**。并排、居中、左右布局**一律用 `<table>`**。
2. **`<img>` 必须包在 `<p>` 里，src 必须是 base64 data URI**。远程图离线会静默丢弃，宽度 ≤ 540px（版心 146.6mm ≈ 554px）。
3. **CSS 只认白名单**：`text-align` / `font-size`（pt）/ `font-weight` / `color` / `background-color` / `text-decoration` / `line-height` / `width` `height` / `margin-bottom`（→ `w:after`）。`var()` / `calc()` / `rem` / `em` / `%`（除 line-height）/ 伪元素 / `@media` 全部无效。三个**看起来该有但实际没有**的通道：
   - **`text-indent` 无效**（2026-12-01 实测：`text-indent` / `firstLine` 命中 0，只有 `margin-left` 落地且产出的是整段左缩进 `w:ind/@w:left`）→ 首行缩进由 §4.1 后处理补。
   - **`margin-top` 不落地**（W2 代理实测：`w:before` 缺失；仅在 `margin` 简写时偶然产出，不可依赖）→ 段前距由 §4.1 后处理补。
   - **`margin-bottom` 有效**，落 `w:after`；但引擎会给正文段强加 6pt（120 twips），与签名 `spaceAfterPt:0` 冲突，仍需 §4.1 后处理归位。
4. **字体分两个参数**：`--font` 只管中文字形（`w:eastAsia`），`--font-latin` 管西文字形（`w:ascii`/`w:hAnsi`）。CSS 写 `font-family` 对中文无效（引擎走 `w:eastAsiaTheme`）。
   **标题字体不要用 `<p>` + inline 模拟**：保留 `<h1>/<h2>/<h3>` 语义（导航窗格、目录、`w:outlineLvl` 都要它），字体由 §4.1 的 `apply-signature.py` 按 `fonts.headingN` 落地。旧口径「标题字体引擎固定黑体所以改用 `<p>`」已作废——那是后处理通道打通前的权宜之计。
5. **标题字号不归 S2 管**：`convert.mjs:264-266` 把 heading fontSize 写死成 32 / 28 / 26（16 / 14 / 13pt），没有参数可改；内联 `font-size` 虽能覆盖，但结果同样与签名脱钩。**字号一律由 §4.1 的 `apply-signature.py` 按 `heading.hN.fontSizePt` 覆写归位**（gongwen 三级同为 16pt、合同条款 12pt）。S2 既不必给标题挑字号，也不要指望内联字号省掉这一步。

### 3.4 落盘结构

<!-- nextclaw-mod: 2026-11-27 实测事故（产物串写）：同一工作目录里并行跑「合同」与「公文」
     两个任务，两边都用固定名 content.md / layout.html / footer.html，互相覆盖。
     结果 `软件外包服务合同.docx` 里装的是《关于开展2026年度安全生产大检查的通知》全文
     （两份产物 42 段 / 1236 字符完全相同，仅边距不同）。门禁全过 —— 因为门禁只验结构
     与内容量，验不出「内容与文件名不符」。故中间产物必须按任务隔离命名。 -->

**中间产物必须带任务前缀，禁止多任务共用 `content.md` / `layout.html` / `footer.html`。**
同一工作目录常有多个文档任务（含并行），固定名会互相覆盖，产出「文件名是合同、内容是公文」
的废品，而且**三道门禁查不出来**（结构与内容量都合法）。

```
<工作目录>/
├── <slug>.content.md    S1 产物（有素材时可跳过）
├── <slug>.layout.html   S2 产物 ← 送进 S3 的就是这个
├── <slug>.footer.html   页脚（页码占位符在这里）
├── <slug>.header.html   页眉（可选，不需要就省略参数）
└── <slug>.docx          S3 产物
```

`<slug>` 用目标文件名（如 `软件外包服务合同`）。下文示例里的裸 `layout.html` 均按此替换。

**交付前必跑标题断言（第 4 道门禁，已可执行）**：

```bash
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" <slug>.docx --expect-title "<标题关键片段>"
```

传 `--expect-title` 后会校验包内开头文本是否含该片段，不含则 `passed:false` 退出码 1。
实测能抓住串写：`软件外包服务合同.docx` 传 `--expect-title 合同` → exit 1（内容实为安全生产通知）。
不传该参数时行为与旧版完全一致（三家族回归已验）。

`footer.html` 按 signature 的 `footer.template` 写：

```html
<!-- 通用 / 合同 / 标书 -->
<p style="text-align:center;font-size:9pt">第 {PAGE} 页 / 共 {TOTAL_PAGES} 页</p>

<!-- 公文 -->
<p style="text-align:center;font-size:14pt">— {PAGE} —</p>
```

`{PAGE}` / `{TOTAL_PAGES}` **只在页眉页脚生效**，S3 会替换成真正的 Word 域（`PAGE` / `NUMPAGES`）。写在正文里就是死文本。

### 3.4b 轮次产物存续（F-14 技能侧：每轮留快照，旧轮文件只增不删）

<!-- nextclaw-mod: 2026-12-01 P-2 轮次覆盖丢文件。评测 B4 实证：三轮修改同一
     xlsx，R3 改名输出后 R1/R2 交付物全盘消失（生成脚本无删除语句，引擎侧
     机制另案归因）；中间轮次无快照，不可回滚。技能侧先把「留快照、不删旧轮」
     写成硬纪律，不依赖引擎修复。docx / xlsx 技能各自含同口径的下沉条款。 -->

多轮改同一交付物时，每次向用户交付的助手写盘轮前，统一按 `office-base`「轮次快照与历史保全（xlsx / docx / pptx）」保留写前快照，并在回复中逐轮列出实际产物与快照路径；历史只增不删。无论 Word 生成后文件级修改、手改 XML 还是 live 多轮重写，都遵守该节，不因通道不同而豁免；不要在 r0／rN 命名之外另造一套复制规则。

> 路由专属案例（不改写上方规范）：连续三轮修改同一份文件，第三轮写盘前须已有上一轮产物的 `.r2.bak`；若本轮改名输出，旧名文件原样保留作为历史，回复列出三轮实际路径。命名、占用与首次 r0 的完整规则只看 office-base。

### 3.5 S2 自检（写完 layout.html 立刻过）

写完 `layout.html` 立即按 `office-base`「交付保真检查清单（按作用域）」的 **S2-1～S2-7** 逐项自检，全部通过才进入 S3；检查对象是本任务实际 `layout.html`、所选签名的必填字段与 `footer.html` 中的两类页码占位符，具体判定与作用域以矩阵为准，不再在此另列一套。

---

## 四、S3 转换 → `.docx`

**唯一入口：`$SKILLS_ROOT/office-base/s3/convert.mjs`。不要自己调 `html-to-docx`**——它默认 US Letter、`sectPr` 错位、子元素序违反 XSD、`{TOTAL_PAGES}` 不生效，这四类缺陷由 convert.mjs 兜住。

```bash
# 合同 / 标书（12pt 小四基线）
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "技术服务合同" \
  --font 宋体 --font-size 24 \
  --footer-html footer.html

# 通用文档（10.5pt 五号基线，2026-11 起）
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "项目周报" \
  --font 宋体 --font-size 21 \
  --footer-html footer.html

# 公文
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "关于……的通知" \
  --font 仿宋_GB2312 --font-size 32 \
  --font-latin "Times New Roman" \
  --footer-html footer.html
```

### 参数（按 signature 取值）

| 参数 | `general-doc` | `contract` / `bid` | `gongwen` |
|---|---|---|---|
| `--font` | `宋体` | `宋体` | `仿宋_GB2312` |
| `--font-size` | `21`（10.5pt 五号） | `24`（12pt 小四） | `32`（16pt 三号） |
| `--font-latin` | `Times New Roman` | `Times New Roman` | `Times New Roman` |
| `--orientation` | `portrait` | `portrait` | `portrait` |
| `--title` | 文档标题 | 文档标题 | 文档标题 |
| `--footer-html` | footer.html | footer.html | footer.html |
| `--header-html` | 可选 | 可选 | 可选 |
| `--base-dir` | 一般省略 | 一般省略 | 一般省略 |

- `--font-size` 是 **half-point**：21 = 10.5pt，24 = 12pt，28 = 14pt，32 = 16pt。
  **三档不是「通用/合同/标书」一个值**：general-doc 基线已下调到五号 10.5pt（21），
  contract / bid 仍是小四 12pt（24），gongwen 是三号 16pt（32）。传错档位正文会整体偏一号。
- `--font-latin` 是**西文字形位**（`w:ascii` / `w:hAnsi`，默认 `Times New Roman`）；
  `--font` 落的是中文字形位（`w:eastAsia`）。两者互不覆盖，别用 `--font` 传西文字体。
- **标题字体不受 `--font` / `--font-size` 控制**：convert.mjs 的 heading1/2/3 写死黑体，
  要按签名落地（公文楷体二级、合同宋体三级）必须跑 §4.1 的 `apply-signature.py`。
- 成功时 stdout 只有一行 `{"ok":true,"bytes":N,"paragraphs":N}`，退出码 0。
- 失败时 stderr 打印失败的门禁名与原始输出，退出码 1（用法错误 2）。**失败就是失败，不要重试同样的命令**，先读 stderr 说的是哪个门禁。

<!-- nextclaw-mod: 2026-11-27 环境自足性已实测修复，故删掉「可能要自己设环境变量」的暗示。
     根因：office-base 原先没有 package.json，两个依赖（@turbodocx/html-to-docx、jszip）
     只装在仓库根 node_modules，而执行 cwd 是用户工作目录、NODE_PATH 被引擎安全策略剥离，
     convert.mjs 必然 MODULE_NOT_FOUND；Python 探测又裸 import vendored 的 defusedxml，
     双重失败 → 模型只能改写 python-docx 直出。现已：①补 office-base/package.json 进
     构建期依赖安装与 LOBSTERAI_SKILL_NODE_PATH 发布链；②resolveDependency 增技能自身目录；
     ③Python 探测优先 LOBSTERAI_PYTHON_ROOT 并按门禁同口径前置 vendor/。
     实测（cwd=用户工作目录，不设 PYTHON/NODE_PATH/S3_MODULE_DIR）：
     {"ok":true,"bytes":7230,"paragraphs":13} 退出码 0；pgSz 11906×16838、
     pgMar 1440/1797、sectPr 在 body 末、footer1.xml 含 PAGE+NUMPAGES 域、占位符零残留。 -->

**这条命令开箱即用，不需要你准备任何环境。** 依赖已随技能打包，Python 由客户端注入
（`LOBSTERAI_PYTHON_ROOT`）。**不要设 `NODE_PATH` / `PYTHONPATH`**（引擎会剥离），
**不要 `npm install`**，**不要因为「怕跑不起来」而改用别的生成方式**。
真跑失败时按 stderr 的门禁名定位，或如实报告环境故障——**绕路不是备选方案**。

### 4.1 版式补丁（signature 落不到引擎默认值的六件事）

`convert.mjs` 有六类东西**在 S2 层没有任何通道**，只能由 `apply-signature.py` 在转换后补齐：

| # | 补什么 | 为什么引擎做不到 | 写在哪 |
|---|---|---|---|
| 1 | **页面几何** | 页边距是固定值（上下 1440 / 左右 1797 twips，版心 146.61×246.20mm），HTML 层改不了 | `sectPr` 的 `pgSz` / `pgMar` |
| 2 | **标题字体** | `convert.mjs` 的 heading1/2/3 写死 `font:'黑体'`，无参数可改 | `styles.xml` 的 `Heading1/2/3` 的 `w:rFonts` |
| 3 | **标题前分页** | 引擎不认 CSS `page-break-before` | 标题段的 `w:pPr/w:pageBreakBefore` |
| 4 | **首行缩进** | 引擎**根本不产出 `w:firstLine`**（2026-12-01 实测：`text-indent` 四种写法全 0 命中） | 正文段的 `w:pPr/w:ind/@w:firstLine` |
| 5 | **段距** | ① `convert.mjs:264-266` 把 heading spacing 写死（h1 240/120、h2 **200**/100、h3 **160**/80），h2/h3 与签名不符；② 正文被强加 120 twips（6pt）；③ `margin-top` 完全不落地 | 段落 + 样式的 `w:pPr/w:spacing/@w:before`、`@w:after` |
| 6 | **标题字号** | `convert.mjs:264-266` 把 heading fontSize 写死为 **32 / 28 / 26**（16/14/13pt），无参数可改。gongwen 三级标题**都是 16pt**（32/32/32），合同条款一律 12pt（24）——S2 不给每段写内联 `font-size` 时直接露馅（实测 `[FAIL] size heading2 expected: 32, actual: [28]`） | 标题段的 `w:rPr/w:sz` + `w:szCs`（half-point），并同步 `styles.xml` 的 `Heading1/2/3` |

| signature | 页边距 | 是否需要几何补丁 |
|---|---|---|
| `general-doc` / `contract` | 25.4 / 25.4 / 31.7 / 31.7 mm | **与引擎默认一致，不需要**（但标题字体/缩进/段距/字号仍要跑） |
| `bid` | 25.4 / 25.4 / 28 / 25 mm | **需要**（另加 h1 另起页） |
| `gongwen` | 37 / 35 / 28 / 26 mm | **需要**（否则版心是 146.6×246.2，不是 156×225） |

```bash
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/apply-signature.py" \
  out.docx out.docx --signature gongwen

# 常用开关
#   --no-indent        不写首行缩进（对照测试）
#   --no-spacing       不写段距（对照测试，保留引擎原值）
#   --no-page-break    不写标题前分页
#   --no-heading-font  不改标题字体
#   --no-heading-size  不改标题字号（对照测试，保留 32/28/26）
#   --margins 37,35,28,26   临时覆盖页边距（上下左右 mm）
#   --override '{"margins":{"topMm":30}}'   签名补丁（JSON 字符串或 .json 文件路径）
#   --no-gates         跳过三道门禁（仅调试）
```

**六类补丁的落地口径**

1. **页面几何**：只改 `sectPr` 的 `pgSz`/`pgMar` 数值，不动内容、不动样式、不动分节。
   只处理「全文只有一个 `sectPr`」的情形，多于一个直接报错——不猜用户想改哪一节。
2. **标题字体**：按 `fonts.heading1/2/3` 写 `w:eastAsia`（中文字形），按
   `fonts.headingLatin` 写 `w:ascii`/`w:hAnsi`（西文字形）。同时删掉
   `eastAsiaTheme` / `asciiTheme` 等主题引用（主题优先级高于显式属性，会把设定盖掉）。
   **`<w:outlineLvl>` 等大纲级别属性保留不动**——h1 语义要留给导航窗格与目录。
   - 公文：黑体一、/ 楷体_GB2312（一）/ 仿宋_GB2312 1.
   - 合同：三级都是宋体（靠加粗与缩进分档）
   - 标书：黑体 / 黑体 / 宋体
3. **标题前分页**：按 `heading.hN.pageBreakBefore` 给该级标题段补 `w:pageBreakBefore`。
   目前只有 `bid` 的 h1 为 `true`（一级章节另起页）。**所有 h1 一律写**，不做
   「首个标题跳过」特判——标书首个 h1 前面通常还有封面/目录，跳过会让真正的首章失效。
4. **首行缩进**：按 `body.textIndentPt` 给**正文段**补 `w:ind/@w:firstLine`
   （twips = pt × 20）；标题段按 `heading.hN.textIndentPt`（合同走
   `headingLevelMap` → `clause.hN`，h1 顶格为 0）。
5. **段距**：按 `body.spaceBeforePt` / `spaceAfterPt` 写正文段，按
   `heading.hN.spaceBeforePt` / `spaceAfterPt` 写各级标题段（合同走 `headingLevelMap`
   → `clause.hN`），**段落级与 `styles.xml` 的 `HeadingN` 样式级同时写**，避免两套段距
   来源打架。

   **「未规定」≠「规定为 0」**（W2 代理踩过的坑）：字段**不存在**就 SKIP，
   不写、也不写 0；字段**显式写 0**（general-doc 的 `body.spaceAfterPt`）就真的要写
   `w:after="0"`。gongwen 的 `heading.hN` 没有这两个字段 → 标题段距 SKIP（保留引擎值），
   正文仍写 0。

6. **标题字号**：按 `heading.hN.fontSizePt` 给该级标题段的**每个 run** 写
   `w:sz` 与 `w:szCs`（half-point = pt × 2；`szCs` 管复杂文种，Word 里两者取小值，
   只写一个会在混排时回退），并同步 `styles.xml` 的 `Heading1/2/3`。
   取值口径与段距/缩进一致：先看 `heading.hN.fontSizePt`，缺了再看
   `headingLevelMap` 指向的 `clause.hN`。

   **幂等**：段落里所有 run 的 `w:sz` 已经等于目标值时**不重复写**，记入
   `headingSizesApplied.alreadyCorrect`；缺 `fontSizePt` 记入 `skipped`（SKIP，不清空原值）。
   这样对同一份产物重复跑后处理是安全的。

   > **段距/字号字段的唯一来源**（口径已与代码核实，2026-12-02 复验）：
   > 四签名里标题类段落有两套字段——`heading.hN`（普通文档）与 `clause.hN`（合同条款）。
   > 唯一来源规则是：
   > 1. **有 `headingLevelMap.headingN`** → 以映射目标（`clause.hN`）为唯一来源，
   >    字号 / 段距 / 缩进**全部**取它；
   > 2. **无映射** → 以 `heading.hN` 为唯一来源。
   >
   > `_resolve_heading_node()`（段距/缩进）与 `resolve_heading_sizes()`（字号）
   > 都按这条规则实现，`assert_layout.py` 的 `build_expectation()` 同口径——
   > **实测 contract 三级标题字号均为 12pt（half-pt 24）**，不是继承来的 16/14/13pt。
   > 早期文档曾写「段距走 clause、字号仍取 heading.hN（32/28/26）」，那是实现修正前的
   > 过期描述，已作废：按它理解会在 S2 阶段把「第一条」写成 16pt，比正文大 4pt。
   >
   > 并存是正常的：`contract extends general-doc`，`heading.hN` 从父签名继承下来，
   > 渲染时被映射覆盖不读。`signature_schema_check.py` 会把这几个层级记为
   > 「已忽略继承值」而**不判冲突**；只有在「两处都定义了段距字段却没有
   > `headingLevelMap`」时才报歧义错误。

   段落分类规则（**不给所有段落无差别加缩进/段距**，正文与标题共用同一套分类）：

   | 类型 | 判据 | 加缩进 | 加段距 |
   |---|---|---|---|
   | `heading` | `pStyle=HeadingN` | 按 `heading.hN.textIndentPt`（0 则不写） | 按 `heading.hN.spaceBefore/AfterPt` |
   | `body` | 其余有文本的普通段 | 按 `body.textIndentPt` | 按 `body.spaceBefore/AfterPt` |
   | `table` | 祖先含 `w:tc`（表格单元格） | ❌ 不加 | ❌ 不加 |
   | `empty` | 无文本 | ❌ 不加 | ❌ 不加 |
   | `figure` | 含 `w:drawing` | ❌ 不加 | ❌ 不加 |
   | `caption` | `jc=center/right`（图注、表注、署名） | ❌ 不加 | ❌ 不加 |
   | `smalltext` | 显式 `w:sz` 小于**文档正文主导字号** | ❌ 不加 | ❌ 不加 |

   > `smalltext` 的阈值取**文档实测的主导字号**（`_dominant_body_half_pt`），
   > 不取 `body.fontSizePt`。取签名值会循环论证：文档字号可以不是签名值
   > （例如用 `--font-size 21` 生成一份 gongwen 样本，签名字号是 32），
   > 那样每一段正文都会被误判成图注而漏掉全部缩进与段距。

**改了签名就必须看输出 JSON**：`textBoxMm` 应等于 signature 声明的版心；
`headingFonts` / `headingSizesApplied` / `firstLine` / `indentApplied` /
`pageBreakApplied` / `spacingApplied` / `paragraphKinds` 是实际写入统计。`null` / `0`
表示该层级按签名为顶格或未启用；`spacingApplied.skipped` 与
`headingSizesApplied.skipped` 列出因签名未规定而跳过的层级。

### 4.2 环境限制（与四份格式技能口径一致，**不要探测**）

三条路在本客户端是死的，**直接按死路处理，不要先试一遍**：

1. **没有 LibreOffice / `soffice`** —— 任何 `soffice --headless --convert-to` 都失败。**docx → PDF 做不到**，如实告诉用户。
2. **没有 `pandoc`** —— `pandoc -t markdown` 读 docx 不行。普通内容阅读用 `word_read` 的 accepted view；仅需批量原始文本或原始包结构时，才用 `geometry.py` 或解包读 XML，并说明原始视图与 accepted view（隐藏结构删除、不替用户接受修订）的区别。
3. **绝不退出 Office COM** —— Windows 上 Word/Excel/PowerPoint 是**单实例 COM 服务器**，`Quit()` 关的是**用户正在用的那个窗口**，会丢用户的未保存文档（真实事故）。任何 `New-Object -ComObject Word.Application` 后再 `Quit()` 的写法绝对禁止。

Python 解释器：优先用客户端用户级运行时 `%APPDATA%/*/runtimes/python-win/python.exe`（可写任意用户目录）；随包的 `resources/python-win` 只能写仓库内目录，输出到用户工作目录会 `PermissionError`。PATH 上的 `python` 可能没有 `lxml`。用 `PYTHON` 环境变量显式指定。

---

## 五、门禁（交付前必须全绿）

### 5.0 固定流水线顺序（不要调换）

```
convert.mjs  →  apply-signature.py  →  assert_layout.py
   ↓                  ↓                     ↓
HTML→docx       六类版式补丁         版式断言（含六类补丁的验收）
（内跑 1-3 门禁）  （改完自动重跑 1-3）    全 PASS 才算交付
```

**顺序不可换**：
- `apply-signature.py` 必须在 `convert.mjs` **之后**——它写的 `w:rFonts`/`w:ind`/`w:spacing`
  会被引擎重写；而且 postprocess.mjs 的 `fixEastAsiaFont` 对「已有显式 `w:eastAsia`」
  尊重原值，正好不覆盖这里写入的标题字体。
- `assert_layout.py` 必须在最后——它验的是**补丁后的成品**。放在前面只会报一堆
  「首行缩进没落地 / 段距不符」，那不是 bug，是顺序错了。

### 5.1 五道门禁

```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 与 apply-signature.py 都已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空包假通过）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx

# 4) 标题断言（防「文件名是合同、内容是公文」的串写）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "<标题关键片段>"

# 5) 版式断言（按签名逐维度核对成品；内含底线守卫 assert_bottom_line，
#    不受 --override 影响，正文≥9pt / 边距≥5mm / 页码域 / 可打开，见 §3.1b）
"$PY" "$SKILLS_ROOT/office-base/assert_layout.py" out.docx --signature <id>
```

`assert_layout.py` 的 CLI：

```
assert_layout.py <file.docx> --signature <id> [--override '<json>'] [--json] [--tolerance N]
```

- `<id>`：`general-doc` / `contract` / `bid` / `gongwen`
- `--override`：签名补丁（JSON 字符串），与 `apply-signature.py` 同语义。**两边必须传同一个
  补丁**，否则断言按 A 版式验、产出按 B 版式做，必然 FAIL。
  <!-- nextclaw-mod: 2026-12-01 override 只切换风格断言基准；底线检查（dimension:bottomLine）不受它影响，用户要求也不能跌破 9pt / 5mm，见 §3.1b。 -->
  **override 只切换风格基准，不豁免底线**：`bottomLine` 维度的检查（正文 ≥9pt、
  边距 ≥5mm、页码域、文件可打开）不接收 override，任一 FAIL 整体 `passed:false`。
- `--json`：机器可读输出（CI / 脚本用）
- `--tolerance N`：几何容差（mm），默认取签名 `margins.toleranceMm`
- **退出码**：`0` 全过 / `1` 有 FAIL / `2` 用法错误或包结构损坏

它逐维度核对：字体（docDefaults + 各级标题）、字号、行距、**段距**、首行缩进、页面几何，
外加**底线守卫**（`bottomLine`：正文 ≥9pt / 四边边距 ≥5mm / 页码域有效 / 文件可打开，
不受 override 影响，见 §3.1b）。
输出末尾一行是 `总计 N：PASS x / FAIL y / WARN z / SKIP w`。
**SKIP 不是失败**——它表示该维度在此文档里无从判定（例如样本没用 h3 标题、签名未规定
gongwen 的 heading 段距），`FAIL 0` 即可交付。

| 门禁 | 通过标志 | 失败时怎么办 |
|---|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 | 说明输入结构异常，先确认不是半成品 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 | 按报错的文件与元素名回 S2 改 HTML（多半是表格嵌套或非法属性） |
| `content_assert.py` | `{"passed": true, "actual": {…}}` | 段落 0 / 字符 0 = 内容没进去，回 S2 查 HTML 是否被整段吞掉 |
| `content_assert.py --expect-title` | `{"passed": true, …}` | 内容与目标文件不符（串写），回 S1/S2 查中间产物命名冲突 |
| `assert_layout.py` | `FAIL 0`，退出码 0 | 按维度定位：`font`/`size`/`lineSpacing` 回 S2 或 convert 参数；`spacing`/`indent`/`page` 看 `apply-signature.py` 是否跑过、签名是否配对；`bottomLine` 是底线跌破（9pt/5mm/页码域），按 §3.1b 告知风险并给替代方案，不得用 override 豁免 |

**通过判据是退出码，不是文字**。五个都 0 才算通过。

> 门禁迭代期间可以用 `--no-indent` / `--no-spacing` / `--no-page-break` 做对照，
> 但**交付件必须是全开跑出来的**。

### 5.1b 文件级数值/文本修复必须全件扫描 + 修后全件复验（禁止只修可见页面）

<!-- nextclaw-mod: 2026-12-01 P-1 教训。评测 A4 实证：数值修复脚本只扫
     slide/chart，漏了 notesSlides——图表里 14.3 修对了，演讲者备注里
     14.2 原样残留，修复不彻底且复验没抓到。修复的扫描面必须是整包。 -->

**文件级修复或脚本后处理**中的数值/文本错误（改错数、统一口径、替换名称等），必须：

1. **扫描包内全部 XML part，不只扫可见页面**：
   - docx：`word/document.xml` 之外，还含 `footnotes.xml` / `endnotes.xml` /
     `comments.xml` / 页眉页脚 / 文本框（`w:txbxContent`）；
   - pptx：全部 `slides/slide*.xml` 之外，还含 `notesSlides/notesSlide*.xml` /
     图表缓存（`charts/chart*.xml` 的 `c:numCache`/`c:strCache`）/ 母版与版式；
   - xlsx：`xl/sharedStrings.xml` + **所有** `xl/worksheets/sheet*.xml` +
     图表缓存 + 批注（`comments*.xml`），不能只改当前活动 sheet。
2. **修复后对全件重跑对应断言**：`validate.py` + `content_assert.py`
   （xlsx 编辑场景加 `--baseline`）+ `assert_layout.py`（docx）对**修复后的整包**
   重跑，并对被修数值在**全部 part** 里复查旧值零残留（grep 旧值命中数 = 0，
   或逐处确认均为合法保留）。
3. **禁止只修可见页面就声称「已修复」**：可见页面正确 ≠ 整包正确；
   备注、脚注、批注、图表缓存里的旧值同样会被用户看到或参与重算。

正常内置 live 修改按各格式技能的真实能力、逐条工具结果和读回核对汇报，不自动套用本节整包脚本门禁，也不得仅改了可见对象就声称整包旧值已清除。只有用户要求全包一致、其他 part 也需要同步修复，或按格式规则选择文件级路线时，才执行上述全件扫描、修复与复验并如实说明覆盖范围。

> **反例（A4 评测，2026-12-01，禁止重演）**：修复脚本只扫 slide/chart，
> 图表修成 14.3、备注里 14.2 漏改，交付声称已修复。正确做法：全 part 扫描 →
> 逐处修复 → 全件重跑断言 + 旧值零残留复查。

### 5.2 手工复核版心（`assert_layout.py` 已覆盖，此处保留作交叉验证）

```bash
"$PY" - <<'PY'
import os, sys; sys.path.insert(0, os.path.join(os.environ["SKILLS_ROOT"], "office-base"))
from geometry import Docx
with Docx("out.docx") as d:
    p = d.page.as_dict(); print(p)
    assert abs(p["text_w"]*10 - 156) < 0.5 and abs(p["text_h"]*10 - 225) < 0.5, "版心不符 GB/T 9704"
    print("版心 OK")
PY
```

> <!-- nextclaw-mod: 2026-11-26 上面的 heredoc 用 `<<'PY'`（引号版），bash 不会展开 `$SKILLS_ROOT`，所以 Python 里必须用 `os.environ["SKILLS_ROOT"]` 取；写成裸字符串 `"SKILLs/office-base"` 会因 cwd 不是仓库根而失败。 -->

---

## 六、按 signature 的交付前核对

每个 signature 的 JSON 里都有 `checklist`，逐条过。程序能判的（版心、页码域、段落数）用脚本判；只有人/模型能判的（条款编号连续、金额大小写一致、日期格式）**逐条读一遍**，不要跳。

三条最容易翻车的：

1. **合同金额**：「人民币肆拾万元整（¥400,000.00）」两处数字必须一致，程序不查。
2. **公文成文日期**：`2026 年 11 月 26 日`（不补零、不用 `2026-11-26`、不写中文数字）。
3. **标书封面字段**：项目名称、招标编号必须与招标文件**逐字**一致，抄错即废标。

第四条（E5 教训，2026-12-02）：**改写/扩写合同的「无改动」自查必须逐条件词核对**。
从旧合同/参考件扩写新合同时，旧件的签订地点、编号、甲方信息**不得抄入**新件
（新甲方与旧甲方无关时这些字段留空或标「原文未注明」）；自查表声称「未新增条件」前，
对每个条款搜「自…起 / …后 / …内 / 之日起 / 付清」并逐一与原文对照——
E5 实测三端都有给原文条款偷加时间条件的行为，且自查全部声称无改动。
内容保真铁律见 §二「内容保真铁律」。

---

## 七、目录与文件

```
office-routing/
├── SKILL.md                      本文件：判族 + 链路 + 版式决策
├── signatures/                   版式签名（领域判据 + 版式基线）
│   ├── general-doc.json          通用文档（基线，其余继承它）
│   ├── contract.json             合同（条款编号 / 签署栏 / 骑缝）
│   ├── bid.json                  标书（版式基线）
│   └── gongwen.json              公文（GB/T 9704）
├── rules/
│   ├── gbt9704.md                GB/T 9704 公文格式规则 + 程序做不到的项
│   └── engine-constraints.md     html-to-docx 引擎约束（S2 必读）
├── tokens/
│   └── design-tokens.css         字号 / 行距 / 段距 / 表格基线（中文优先）
└── scripts/
    ├── apply-signature.py        后处理：页面几何 + 标题字体 + 分页 + 首行缩进 + 段距 + 标题字号
    ├── emit-layout-css.py        S2 用：按签名生成 layout.html 的字面量 CSS
    └── signature_loader.py       签名加载 + extends 继承深合并（上面两个的依赖）
```

## 八、与其它技能的边界

| 技能 | 关系 |
|---|---|
| `docx` | 底层能力提供方：生成族常规走本技能 S3（html-to-docx）；已有 DOCX 默认 `word_read` → `word_edit` 就地 live（真实七种内容／格式操作，受保护目标不绕行）；只有主动 planned 文件级需求（如修订留痕、批注、页眉页脚等 XML 结构）或允许的真实降级才用文件级脚本，流程见 `docx` 与 office-base「编辑交付通道」 |
| `office-base` | L0 底座，本技能**只调用不修改** |
| `pptx` / `xlsx` / `pdf` | 各自格式的独立链路，本技能不接管 |
| `domain/bid/`（领域资源，P1 起） | L3 领域判据默认落本技能内 `domain/bid/`（2026-12-10 裁决，P0 实验验证可达性，不可靠时按结果调整）；往 `signatures/bid.json` 判据槽位填**通用**判据；单次任务的要求、评分映射、章节顺序存任务工作区，禁止写回共享基线 |
