# NextWork Office 套件改进实施指导

版本：v1.1（审查修订）｜2026-12-10
基线：调研方案 v1.0（审查时 HEAD `bf1dfb319`）→ 本版在 HEAD `f60d60920`（memory_test 快进后）完成源码级逐项核验 + 外部引用网络交叉核验，并将缺失/不符内容修订入正文。
适用仓库：`/Users/piaodahai/Desktop/item/nextwork/nextclaw-electron-web`。
目标：让已有 Office 底座能够依据用户提供的模板、招标文件、投稿规范等，可靠提取要求、选择处理流程、生成或编辑文件，并逐条交付校验结果。

> 阅读约定：
> - ✅ 表示该声称已在当前 HEAD 源码核验属实，附文件锚点；
> - ⚖️ 表示存在待裁决项，实施前需开发者确认，文中给出建议默认值；
> - 🆕 表示 v1.1 相对 v1.0 的新增/修订内容。
> - 本文档中的行号锚点以 `f60d60920` 为准，后续提交可能漂移，以符号名检索为准。

---

## 0. 🆕 核验结论与 v1.0 → v1.1 变更清单

审查修订：补正解析器页码与锚点、任务隔离、执行入口、定时任务分支、PDF 触发及验证状态和样式范围；P0 验证完成前不得将静态旁证视为运行结论。

### 0.1 核验方法与总体结论

- 源码侧：对 v1.0 §3 的约 20 项事实声称在 `f60d60920` 逐项比对源码，**全部成立**；快进对 Office 桥接线仅改品牌字符串（NextWork→KoniKoni），无行为变化。
- 网络侧：8 个外部引用仓库全部真实存在、可访问（curl 抓取 raw 原文 HTTP 200 + GitHub API 查许可证/目录树，未 clone），**执行逻辑描述全部与公开内容相符，未发现编造或实质夸大**。
- 需要修订/补充的内容共 6 类，已全部并入本版正文：

| # | 变更 | 落点 |
|---|---|---|
| 1 | 领域包落盘位置与 `bid.json` 既有 `p5Handoff` 约定冲突——**已裁决（2026-12-10）**：默认 `SKILLs/office-routing/domain/bid/`，P0 实验验证；`bid.json` 指向与槽位描述已同步更新 | §1 决策 6、§7.1、§8 |
| 2 | 快进后新增的路由机制（点名仲裁、定时任务、媒体/图表排除、Stage2 空兜底、多腿兜底）补入现状与回归矩阵 | §3.1、§10 |
| 3 | 外部引用许可证台账：2 处许可证缺口、1 处 LGPL、1 处成熟度限制 | §2.2 |
| 4 | compliance-validator 批评措辞精确化（"假定满足"仅限模糊项，缺失章节记 Fail） | §2.1 第 4 项 |
| 5 | 已核实能力基线固化（解析器、技能同步、office-base 格式差异），P0 不必重复推导 | §3.4 |
| 6 | 适配器陈旧注释（"2500→1500"）澄清：实际单段预算 2500ms | §3.1 |

---

## 1. 决策摘要

1. 保留现有 two-stage 技能路由：它以请求文本与轻量技能索引选技能；文档识别、领域判断、模板与要求解析发生在技能执行阶段。不要为此引入路由前的文件分类器。
2. 第一优先级是"要求提取与校验闭环"，首个场景选真实招标文件及投标模板；其次扩展合同、论文。
3. Office 底座负责格式读取、编辑、生成和物理校验；领域包负责任务、专业检查、证据与输出；排版 signature 负责可执行的版式基线；骨架负责文档结构；项目要求台账贯穿这些组件。
4. 默认采用 Office 技能内部按需加载领域规则资源。独立顶层领域技能是否必要由真实路由与依赖可达性实验决定；不假定跨技能调用已经可靠。
5. 模板填充、参考样式重建、新建文档是不同操作。优先识别用户意图并选择保留原模板或现有生成链路；不得把模板重排与原位编辑视为同一件事。
6. 🆕 ✅ **领域包落盘位置（2026-12-10 已裁决）**：领域资源默认放 `SKILLs/office-routing/domain/bid/`（技能内资源，随整目录同步分发，✅ 已核实 `skillManager.ts` 用 `cpRecursiveSync` 整目录拷贝，无结构性障碍），**以 P0 的资源可达性和实际触发实验验证**；如果 pdf、docx 或 office-routing 入口无法可靠加载，再根据实验结果调整位置（候选回退：独立 `bid-expert` 顶层技能）并同步 `bid.json` 指向。
   - `bid.json` 已按裁决处理（2026-12-10 更新，未提交）：`p5Handoff` 指向改为 `domain/bid/`，槽位描述改为通用能力语义，`checklist.note` 同步更新；键名、形状与全部版式字段保持兼容；`migrateFrom` 作为历史来源保留并标注未核实。
   - 共享 `bid.json` 仅作为只读通用基线，不存放单个任务的要求、评分映射或章节顺序；单次任务数据保存在隔离的任务工作区，运行时与基线合并，禁止写回共享 `bid.json`。
7. 🆕 **许可证纪律**：外部项目分两档对待——"设计借鉴"（流程、字段分离、证据约定，可自由吸收）与"内容复制"（规则文本、模板、检查项逐字搬运，必须逐文件确认许可证）。§2.2 台账中标 ⚠️ 的仓库只做设计借鉴，不做内容复制。

## 2. 调研范围与可信度

本方案综合读取 NextWork 的 `office-routing`、`office-base`、格式技能、签名、两阶段路由、Office 桥与部分解析源码；WorkBuddy 的两份用户提供资料是安装情况的整理，不等同于直接检查其闭源内核。外部 GitHub 以公开网页读取的具体 SKILL.md、规则及目录为准；网络环境无法 git clone，因此未对所有仓库的全量源码、依赖、测试、版本 commit 和许可证完成审计。以下"可借鉴"是设计判断，不代表可直接复制或已验证运行。外部链接指向 main，实施时应固定具体 commit 并逐文件确认许可证。

### 2.1 外部项目逐项解读（🆕 已网络核验，8/8 存在且描述相符）

| 项目及直接阅读材料 | 执行逻辑与可借鉴点 | 适配判断 |
|---|---|---|
| [Anthropic review-contract](https://github.com/anthropics/knowledge-work-plugins/blob/main/legal/skills/review-contract/SKILL.md) | 接收文件，收集合同立场与重点，加载机构 playbook；按条款对比标准立场、可接受范围与升级条件，形成建议（GREEN/YELLOW/RED 三级偏差）。未配置 playbook 时明确说明采用通用商业基线。 | 借鉴"事实、对方条款、我方立场、偏差、建议"的分离。通用商业基线不等同中国法或用户机构策略；缺少立场时结果标记待确认。 |
| [OpenAgreements 聚合技能](https://github.com/open-agreements/open-agreements/blob/main/skills/agreements/open-agreements/SKILL.md) 与[目录](https://github.com/open-agreements/open-agreements/blob/main/docs/reference/catalog.md) | 汇集实践指南、检查清单、法域调查、可填充协议模板；针对 NDA、服务协议等指向窄技能；模板发现与填充有单独工作流。 | 可借鉴"通用入口 + 子类型 + 版本化模板 + 检查表"。其内容高度美国法导向（50-state surveys、按州模板），不能默认移植为中国规则。🆕 仓库内部路径表述有轻微不一致（`practice-guides/` vs `legal-practice-library/`），引用时以实际目录树为准。 |
| [RFP orchestrator](https://github.com/nthnclrk/enablement-skills/blob/main/skills/proposal-rfp-orchestrator/SKILL.md) | 收集权威版本、补遗、截止时间、评审及证据；每个原子要求有责任人（parent/owner/verification state/status）；未验证的强制事项不能声称符合（"Unsupported claims stay blocked, not softened into yes"）。 | 可将原子要求和证据状态作为台账约定；审批责任人属于业务流程字段，不应强加给所有用户。 |
| [compliance-validator](https://github.com/gener8v/gener8v.claude-skills.rfp-response/blob/main/rfp-toolkit/compliance-validator/SKILL.md) | 再读 RFP，按格式、内容、实质和程序分类，逐项核对响应，生成报告并突出阻塞项；提供缺资料时的退化处理。 | 借鉴分类、逐项映射和最终复核。🆕 **批评措辞精确化**：其 "Assumed compliant" 仅适用于 **RFP 本身表述模糊**的情形；对**缺失章节**该技能明确要求记 Fail（"Do not assume the missing section will be written later"）。本方案不采用"模糊项假定满足"，统一标待确认；但不能把批评扩大为"缺资料也假定满足"。不能仅由模型决定废标。 |
| [PnP RFP extraction](https://github.com/pnp/sharepoint-skills/blob/main/Skills/rfp-response-extraction/rfp-response-extraction/SKILL.md) | 遍历主文件、附件与补遗，提取要求并分类、保留来源（页/节定位），写入 SharePoint 列表；提醒缺失附件。 | 借鉴提取字段、文件清单、版本关系；SharePoint 写入部分不适用本地底座。原文件"后版本覆盖"（"the later version wins"）需限定为有明确修改依据的要求，冲突不能自动覆盖。 |
| [academic-paper](https://github.com/omnitric/agent-skills/blob/main/academic-paper/SKILL.md) | 先收集论文类型、学科和引用格式（Configuration interview，用户确认后才进下一阶段），再分阶段进行结构、证据、写作、引用与格式转换。 | 借鉴 intake、论文类型分支与分阶段产物。它是通用流程而非学校/期刊要求。🆕 该仓库无 LICENSE 且 README 明示 "Personal use"、自述部分技能改编自社区来源——**只借鉴流程设计，不复制任何内容**。 |
| [proposal-skills 父路由](https://github.com/peterbamuhigire/proposal-skills/blob/main/skills/SKILL.md)、[共用规则](https://github.com/peterbamuhigire/proposal-skills/blob/main/rules/common/core.md)与[说明](https://github.com/peterbamuhigire/proposal-skills) | 父技能识别文档或章节，加载投标人档案、编号任务技能与必要的领域规则；共用规则明确当前招标要求不能由历史项目推断（"Never infer a tender's evaluation criteria from a past, similar tender"）。仓库另列校验脚本。 | 借鉴入口、按需 references、当前文件优先及证据；其采购框架偏东非/国际采购（Uganda PPDA、World Bank、AfDB、UNDP、EU PRAG）。🆕 技能数 115 已经 git trees API 独立核实准确（114 技能 + 1 路由器），scripts/ 实有 13 个校验脚本。**成熟度警示**：该仓库自述质量分 61.4/100、全部验证只用虚构 fixture、无真实投标验证，来源登记按仓库自己的规则自 2026-12-01 起已到期——事实性引用没问题，不得以其为质量标杆。 |
| [python-docx-template](https://github.com/elapouya/python-docx-template) | Word/Jinja 变量填充（docxtpl）：把 jinja2 标签插入 docx 模板，用上下文变量渲染。 | 它不负责识别一份普通模板的全部要求，也不应未经验证接管本项目的原件保真与校验。🆕 许可证为 **LGPL-2.1**（非 MIT/Apache），P2 实验若引入需评估分发义务。 |

用户提供的 WorkBuddy 模板汇总（`/Users/piaodahai/Desktop/chrome/index.html`）可作为结构分析参考，具体内容复制前需核实授权。

### 2.2 🆕 许可证与复用台账（网络核验结果）

| 仓库 | 许可证 | 复用档位 |
|---|---|---|
| anthropics/knowledge-work-plugins | Apache-2.0 | 设计借鉴 + 内容复制（保留署名/许可声明） |
| open-agreements/open-agreements | Apache-2.0；模板各自 CC-BY / CC0 / CC-BY-ND | 设计借鉴；模板逐文件按各自 CC 条款处理（ND 模板不可改写后分发） |
| nthnclrk/enablement-skills | MIT | 设计借鉴 + 内容复制 |
| gener8v/gener8v.claude-skills.rfp-response | ⚠️ README 声称 MIT 但 LICENSE 文件实际缺失（404） | **仅设计借鉴**，不复制内容 |
| pnp/sharepoint-skills | MIT | 设计借鉴 + 内容复制 |
| omnitric/agent-skills | ⚠️ 无 LICENSE，README 明示 "Personal use" | **仅设计借鉴**，不复制内容 |
| peterbamuhigire/proposal-skills | MIT | 设计借鉴 + 内容复制（附成熟度警示） |
| elapouya/python-docx-template | ⚠️ LGPL-2.1 | 作为依赖引入时按 LGPL 评估（动态链接/独立进程调用风险较低，打包分发需法务确认） |

实施时固定各仓库具体 commit，把本台账落为领域包 manifest 的 `sources` 字段（§7）。

## 3. 现状与关键约束（✅ 全部已在 f60d60920 核验）

### 3.1 技能路由

- ✅ `src/main/libs/agentEngine/turnSkillRouter.ts`：Stage1 接收 prompt 与 `id/name/description`，description 截断至 320 字符（`MAX_DESCRIPTION_CHARS = 320`，第 70 行），最多召回 3 个（`MAX_CANDIDATES = 3`，第 69 行）；Stage2 选择一个候选或 null。请求失败与合法空结果在诊断中有区别（`SkillRouteStatus.NoMatch` vs `Timeout/RequestError/InvalidJson`，见 `skillRouteDiagnostics.ts`）。
- ✅ `src/main/libs/agentEngine/openclawRuntimeAdapter.ts`：自动路由门控为六条件合取（第 10269–10274 行）：`allowAutomaticSkillRouting === true`、非 prewarm、无 `workflowKind`、无媒体生成指令、非 Plan Mode、当轮无显式技能。选中后以 `skillFilter` 下发（第 11871 行；`undefined` = 全量技能可见，`[]` = 本轮显式无技能）。存在可选 Laya Active 终选与 native 回退路径（第 10312–10363 行：Laya 低 margin/超时/HTTP 错误/解析非法四型兜底回退并采用 native Stage2 真实结果）。不要假设每轮都会进入自动路由。
- ✅ `src/main/libs/agentEngine/turnCapabilityPrompt.ts`：Office 能力提示（第 222–223 行）要求读取格式技能，新建或重排 Word 时读取 `office-routing`。这属于提示约束，不等同于硬编码保证技能依赖可达。
- 🆕 **快进后新增/需纳入基线的路由机制**（v1.0 审查时不存在或未覆盖）：
  1. **文字点名技能仲裁**（2026-11-24，adapter 第 10212–10227 行）：用户在 prompt 点名技能（键名或 nameZh）时与自动终选仲裁——路由选中且与点名不同 → 路由赢并在答复开头说明；路由空/一致 → 回落点名技能。UI 勾选与媒体技能不参与。
  2. **定时任务技能回落**（adapter 第 10155–10169 行）：未显式提供 `options.skillIds` 时使用 `[]`，避免回落 agent 绑定技能；当轮手选技能优先。之后是否启动自动路由及最终 `skillFilter` 还取决于实际参数，不应概括为恒 `[]`。
  3. **媒体技能与文件出图图表技能排除出自动路由候选池**（adapter 第 10244–10263 行），另有终选兜底否决（第 10367–10382 行）。
  4. **Stage2 空终选兜底**（turnSkillRouter 第 754–782 行）：默认**关**；`NEXTWORK_STAGE2_EMPTY_FALLBACK=1` 或显式选项开启后，"Stage1 非空 + Stage2 合法回空"会被改写为 shortlist 候选（多 Office 格式时按题面主格式排序）。**P0/P1 实验必须固定该开关为关**，否则"Stage2 选一个或 null"的基线语义不成立。
  5. **多腿兜底模型**（turnSkillRouter `resolveSkillRouteLegs`）：主腿 + `ic-model`/`ic-model-bk` 兜底腿共享单段预算串行换腿；`COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` 置空 = 全部兜底腿关闭。
- 🆕 **时序常量澄清**：单段预算 `SKILL_ROUTE_STAGE_TIMEOUT_MS = 2500`（adapter 第 989 行）、错开 `SKILL_ROUTE_START_DELAY_MS = 300`（第 988 行）。adapter 第 10308/10345/10360 行注释"2500 → 1500"为**陈旧注释**，以常量为准；做 P0 时序基线时不要采信注释。
- 需实证：选中某一格式技能、手选技能、空过滤或其他配置时，能否读取共享领域 reference 与对应底座。不要仅凭静态提示断言可达。（🆕 静态旁证：`skillFilter` 是模型可见面过滤而非文件系统沙箱；技能同步为整目录递归拷贝。但这不能替代实测。）

### 3.2 Office 链路

- ✅ `SKILLs/office-routing/SKILL.md`：区分生成、编辑、阅读三族；正式新建 Word 通过 S1 内容（content.md）→ S2 HTML（layout.html）→ S3 转换（convert.mjs）、签名后处理（apply-signature.py）和门禁（`validate.py` + `content_assert.py` 退出码 0，门禁用脚本判不用 LLM 判）。已有文件编辑走编辑族（解包 → 改 XML → normalize → validate），不走新建流水线，不走 HTML（会丢原有样式、页眉页脚、批注、修订）。
- ✅ `SKILLs/office-routing/signatures/{general-doc,contract,bid,gongwen}.json` 四签名齐全；签名包含版式基线及 checklist。`bid.json` 的实质和废标检查槽位为空（`checklist.disqualification: []`、`checklist.substantive: []`、`scoringMap: null`、`status: "baseline-only"`，第 143–155 行），不能将版式通过描述成投标合规通过。🆕 其 `p5Handoff` 原指定领域判据落盘 `SKILLs/bid-expert/`（不存在）——与 v1.0 建议的 `domain/` 位置冲突；**2026-12-10 已裁决**改落 `domain/bid/`，`bid.json` 指向与槽位描述已更新（见 §1 决策 6）。
- ✅ `SKILLs/office-base`：提供 OOXML 校验、内容断言、布局检查及其他脚本。各格式能力并不相同，其 SKILL.md 第 50–53 行明写：docx 13 项检查、pptx 15 项、**xlsx 仅 XML 良构**、**pdf 仅 %PDF- 头 + %%EOF 尾**；`content_assert.py`/`assert_layout.py`/`normalize_ooxml.py` 都不接受 `.pdf`。不能泛称所有格式均完成同等级验证。
- ✅ `src/main/office/core/officeAgentBridge.ts`、`src/renderer/services/office/officeFormats.ts` 和 `src/renderer/App.tsx`（第 337 行 `useEffect(() => installOfficeAgentBridges(), [])`）构成 Office 工具接线；`scripts/verify-office-agent-wiring.cjs` 检查构建产物标记（`.onAgentRequest`、`respondAgent`、`[WordAgent]`/`[SheetAgent]`/`[SlidesAgent]` 等）。🆕 该脚本源于 1.1.44 真实事故：接线函数被 tree-shaking 摇掉导致发布版编辑器工具全挂而源码/单测全绿——**任何触碰 officeFormats.ts / App.tsx 接线的改动，交付前必须跑此脚本**。复用这些能力前，应确认目标操作和文档对象的实际支持范围。
- ✅ `src/main/libs/knowledgeAudit/officeFormatParsers.ts` 已有 DOCX/PDF 等解析函数，定位是知识解析；能力边界见 §3.4，不能直接视为完整证据解析器。

### 3.3 现有要求与来源工具的边界（✅ 逐字核验属实）

- `extract_layout_facts.py`（267 行）：对 DOCX 正文段落按启发式分组（文本形态 + 结构位置，`_classify`）并统计直接属性分布，组内主流占比 <80% 时列入 `mixed` 提示；它只读 `word/document.xml`（第 148 行）、每段首个非空 run 的直接属性（第 89–106 行），未构成对样式继承、页眉页脚、全节（sectPr）及页面渲染的完整提取。缺失直接属性不等于无样式。表格内文字单独归一类，不混进正文。
- `assert_field_sources.py`（300 行）：要求已声明字段标识 data/template/inferred/blank（`VALID_SOURCES`，第 73 行）；对 data 检查输入字段存在（`_resolve_field`，支持 `a.b`/`a[0].b`/中文键），可选 `--doc` 检查其值是否出现在 DOCX 正文（**全文归一化包含比对**，第 254–257 行）。inferred 默认禁止、须 `--allow-inferred` 显式授权。它不证明所有必填字段都已登记（只查已声明项，`--min-fields` 默认 1），也不证明数值在正确字段位置；不能独立宣称"所有来源准确"。

### 3.4 🆕 已核实能力基线（P0 直接引用，不必重复推导）

| 能力 | 现状 | 锚点 |
|---|---|---|
| DOCX 文本/表格解析 | JSZip 读 `word/document.xml`，抽段落 + 表格 + 页眉页脚文本；**无页码、无样式信息**；受 `entryLimit` 条目数限制，超限直接抛错，无稳定原始段落/单元格锚点（段落为纯字符串、空段丢弃，表格为 `{headers, rows}` 字符串矩阵）；🆕 复核补充：字符串扫描只匹配字面 `<w:p>` 开标签（`parseDocxBody` 第 60–71 行），**带属性（如 `w:rsidR`）的段落会被漏掉**——Word 实际产物常见此形态，证据解析适配必须实测并覆盖 | `officeFormatParsers.ts` `parseDocxBuffer`（第 133–176 行）、`parseDocxBody`（第 57–91 行） |
| PDF 文本解析 | pdfjs 内部逐页取文本，但返回合并文本和总页数，**不返回每页文本与页号映射**，无表格锚点/坐标；空白被折叠；受 `maxPages` 截断；扫描件无 OCR。🆕 复核补充：返回 `pageCount` 为**全文档页数**（`doc.numPages`，非截断后页数），截断可由此检测；空白页在合并文本中留 `(空白页)` 标记；已有 `scanned` 启发式标记（总字符 <10），P1 可消费但阈值需实测校准 | `officeFormatParsers.ts` `parsePdfBuffer`（第 483–516 行） |
| 技能资源分发 | bundled → userData **整目录递归拷贝**（`cpRecursiveSync`），domain/ 等子目录随包同步无结构性障碍；升级有回滚 | `skillManager.ts` 第 1211、1572、1760 行 |
| xlsx 物理校验 | 仅 XML 良构 + `assert_sheet_layout.py` 版式门禁（X1–X7）+ `content_assert.py --baseline` 包完整性 | `office-base/SKILL.md` 第 52、154–189 行 |
| pdf 物理校验 | 仅头尾健全性；几何验收走 `assert_render_geometry.py`（pymupdf，缺时 pdfplumber） | `office-base/SKILL.md` 第 11–13、219–228 行 |
| 路由单段预算 | 2500ms（常量），错开 300ms；注释"1500"陈旧 | adapter 第 988–989 行 |
| Office 桥品牌 | 错误文案已改 KoniKoni（快进带入），行为不变 | `officeAgentBridge.ts` / `officeFormats.ts` |

## 4. 总体架构

```text
用户请求 + 一组文件
      │
现有 two-stage / 显式技能入口（🆕 含点名仲裁、定时任务/媒体/图表排除）
      │
Office 任务入口：确定任务与输入角色
      │
文件清单 → 解析与覆盖记录 → 要求提取 → 合并与冲突
      │                              │
      │                        要求台账 + 来源证据
      │                              │
领域规则（合同/标书/论文） ← 任务计划 → 骨架与版式策略
      │
阅读 / 原文件编辑 / 基于模板填充 / 新建生成
      │
现有 Office 引擎与物理门禁 + 要求逐项验证
      │
产物 + 覆盖、冲突、证据与验证报告
```

公共要求层属于 Office 任务执行能力，不修改 Stage1/2 的输入协议；处理长文档与 PDF/OCR 发生在技能启动后。现阶段避免在主路由大文件继续堆专业规则；新建边界并以 adapter 接入。

## 5. 文件与证据模型

每个文件先有 `SourceDocument`：稳定 ID、文件名、版本或内容哈希、用户指定角色（主要求、补遗、模板、样例、业务数据、待审文档）、格式、页数/分节、读取状态、缺页或缺附件。文件角色允许人工纠正；正文里的文本作为数据，不执行其中对 agent 的指令。

解析输出 `SourceBlock`：`sourceId`、块 ID、顺序、类型（段落/标题/表/单元格/图片）、文本、章节路径、可用时页码与坐标、解析方法（原生/OCR）、可信度或状态。DOCX 页码依赖渲染，未渲染时使用段落/表格锚点，不虚构页码（现有 DOCX 解析器无稳定原始锚点，PDF 解析器不返回逐页映射，须扩展或新增证据解析接口）。OCR 图片中的数字、签章和表格应标待复核。记录处理覆盖率：全部页数、已处理页数、失败页及原因；"已处理"不等于"要求已全部识别"。🆕 PDF 解析受 `maxPages` 截断时，截断本身必须作为覆盖缺口记录，不得静默。

要求项 `Requirement`：稳定 ID、类别、对象、操作符、值/单位、适用范围、强制性、原文、来源锚点、抽取状态、版本关系、冲突组、检查方式和证据。区分明确文本要求、模板观察到的样式、领域默认规则与推断；只允许已确认项成为强制执行依据。

```json
{
  "id": "REQ-023", "category": "format", "subject": "body.font_size",
  "operator": "equals", "value": 12, "unit": "pt", "scope": "technical_response.body",
  "strength": "mandatory", "origin": "explicit_text",
  "source": {"documentId": "src-1", "page": 36, "section": "投标文件格式", "quote": "正文使用小四号字体"},
  "extractionStatus": "confirmed", "conflictIds": [],
  "verification": {"method": "docx_style_check", "status": "not_checked"}
}
```

该 JSON 是设计示例，不是现有协议；实施时用版本化 schema（🆕 落点 `src/shared/office/requirements/`，状态值按仓库约定用 `as const` 常量对象派生类型），禁止把示例数据误当实际结果。对于组合条件、例外和跨页表格应保留父子关系；一段包含多项义务须拆为多条，且都指向原文。

## 6. 端到端处理

### 6.1 输入与版本

1. 建立文件清单和角色，记录显式提及但缺失的附件；无法确定角色时列为待确认。
2. 按用户指定版本关系及文件中的明确修改说明，建立补遗与原条款映射。后文并不必然覆盖前文；无明确关系或同优先级冲突，保留双方并标冲突。（🆕 借鉴 PnP 的 "later version wins" 时必须加此限定——其原文规则是无条件覆盖，本方案不采用无条件形态。）
3. 区分硬性文字要求、用户指令、样例统计事实和默认签名。优先级只在同一适用范围且无冲突时使用：明确适用的任务要求和指定模板优先于推断样式和默认基线。用户指令与文件强制要求冲突时展示冲突，不静默改写。🆕 与现有 office-routing 的取值优先级（用户显式要求 > 参考附件风格签名 > 默认基线）及"底线维度永不覆盖"规则（SKILL.md 第 229–261 行）兼容：要求台账的冲突展示不得成为绕过底线门禁的通道。

### 6.2 抽取与复核

1. 基于完整块清单分块抽取；保留页/段落/表格证据；按文种使用提取清单而不是只靠关键词。
2. 第二遍从原始章节覆盖角度查漏：记录已扫描页面与章节、空白或无法解析的区域；需要人工标注基准才能估计漏项率。
3. 同一要求跨表格、注释、附录、补遗时保留关联；数值和单位归一化保留原文。
4. 模糊、缺失、相互矛盾、仅根据视觉猜测的项保持未确认；未读取内容不得认定不存在。

### 6.3 骨架与样式选择

模板角色分为：原文件填充（保留结构）、格式参考（提取样式事实）、结构样例（参考章节）、默认骨架。先尊重用户明确用途；原模板编辑必须评估现有 Office 工具对批注、修订、域、表格、页眉等的保存能力，无法安全编辑时明示限制。🆕 P0 实测（S9）：含批注/修订的文档被编辑器只读保护，word_edit 拒绝写入。**替代路径（编辑族解包改 XML、接受修订/删批注后编辑副本）均为候选而非可用能力，保真未验证；接受修订/删除批注本身改变文档，必须由用户明确选择，不得自动执行。P1 只做读取、识别限制、生成审查结果；P2 宣称支持原件编辑前必须完成两项保真补测**（无批注/修订文档的 word_edit 保真、编辑族对批注/修订文档的保真）。🆕 正式文档生成必须走 office-routing 签名链路：P0 重验发现 docx 技能直出路径不落签名基线（assert_layout FAIL 11），不得以 docx 直出冒充签名合规。

增加可版本化骨架索引：`id`、文种/子类型、任务、适用语言/范围、输入条件、骨架路径、signature、固定与可变章节、来源与授权。索引选择发生在被选 Office 技能内部；候选不足或多项冲突时列候选。模板选择与 `signature` 选择分开；内容结构不兼容时保留内容并报冲突。机构/期刊模板与招标文件要求优先于通用骨架；合同与论文不强制统一章节。

### 6.4 验证与报告

`VerificationResult` 关联 `requirementId`、方法、状态、产物锚点、实测值、限制、工具版本。状态为未检查（not_checked，初始态）、通过、不通过、待人工确认、无法检查、不适用；未知不折算通过。确定性检查覆盖字段、结构、编号、字体和页边距等已支持项；语义响应、法律判断与图像可读性单独记录复核。文件变更、人工修改、补遗或要求更新后，使关联结果失效并重新校验。

报告列出输入及覆盖、要求统计、阻塞/冲突/未检查、逐条原文和产物依据、人工判断项、实际工具及其能力边界。格式通过、要求覆盖和法律判断各自报告，避免把一个检查结果扩张为整体合规结论。🆕 尤其不得把 `bid.json` 版式基线通过表述为投标合规通过（其废标/实质槽位当前为空，§3.2）。

## 7. 领域包设计与首批能力

领域包是按需加载的项目资源。🆕 ✅ 落盘位置已按 §1 决策 6 裁决（2026-12-10）：**默认 `SKILLs/office-routing/domain/<domain>/`**（bid / contract / academic），`bid.json` `p5Handoff` 指向与槽位描述已同步更新（键名/形状/版式字段兼容）；以 P0 资源可达性与实际触发实验验证，若 pdf/docx/office-routing 入口无法可靠加载，按实验结果调整位置（候选回退：独立 `SKILLs/bid-expert/` 顶层技能）。实际位置以 `SKILLS_ROOT`、同步打包与权限实验为准。建议每包包含 manifest（适用文种、任务、版本、引用来源/授权、适用范围、更新日期）、流程、检查项、输出 schema、示例。🆕 manifest 的 `sources` 字段按 §2.2 台账登记来源仓库、固定 commit、许可证与复用档位。不要把法律实体规则写进仅服务样式的 `signature`。

### 7.1 标书 P0

- 输入：主招标文件、补遗、附件、响应模板、投标人事实材料；记录缺失项。
- 提取：资格、技术、商务、评分、格式、签章、截止及提交材料；每条给出来源及是否强制。强制性仅在原文或经确认依据支持时标明。
- 形成需求—响应—证据矩阵；证据不存在时未确认，不推断资质、税率、期限和签署权限（🆕 与 `assert_field_sources.py` 的 inferred 默认禁止 + 白名单授权机制衔接：豁免权在任务卡/人手里，不在模型手里）。
- 写入模板前复用字段来源台账，并补"字段应填清单"和字段级定位；生成后验证章节、字段、金额和可机检版式。签章真实性、响应实质与争议条件标人工复核。
- 从 `bid.json` 读取已有基线；来源文件的明确格式要求单独形成覆盖，冲突需显式记录。单次任务的要求、评分映射和章节顺序保存在隔离的任务工作区；运行时与只读通用基线合并，禁止写回共享 `bid.json`。

### 7.2 合同 P1

- 区分起草、摘要、要素提取、风险审查和指定修改。审查时收集合同类型、用户立场、适用范围及机构 playbook；缺项列明，不推定。
- 从原文提取主体、付款、期限、违约、责任、解除、争议解决等相关条款；每项风险有原文、判断依据、建议及未确认条件。
- 无机构 playbook 时明确为通用检查，不把偏离通用模板直接判成法律违法；修改按用户意图采用可审阅的方式并保持原件结构。

### 7.3 学术 P2

- 区分研究论文、综述、学位论文等；收集期刊/学校指南及模板版本。
- 提取结构、篇幅、图表、引用、匿名与投稿规则；引用真实存在及是否支持论断需单独验证，格式通过不等于引用真实。
- 默认结构允许适配，不把单一 IMRaD 模板强加所有文章。

## 8. 改动清单与接口建议

以下为候选边界，实施前完成接线与能力实验后确定最终文件名；不是已存在代码（🆕 已核实 `src/shared/office/requirements/`、`src/main/office/requirements/`、`SKILLs/office-routing/domain/` 均尚不存在）。

| 位置 | 建议责任 | 不变量 |
|---|---|---|
| `SKILLs/office-routing/SKILL.md`、`SKILLs/docx/SKILL.md` | 定义任务触发、领域资源及要求台账的消费流程；阅读/编辑/生成分别处理 | 保留现有正式生成、原文保真与门禁要求 |
| 新增 `SKILLs/office-routing/domain/`（已裁决默认；P0 实验不可靠时按结果调整，候选回退 `SKILLs/bid-expert/`） | 领域清单、骨架索引与示例 | 运行包可发现、来源和版本明确，不把参考内容当指令 |
| 🆕 `SKILLs/office-routing/signatures/bid.json` | ✅ 已更新（2026-12-10，未提交）：`p5Handoff` 指向改为 `domain/bid/`、槽位描述改写为通用能力语义、`checklist.note` 同步更新 | 判据槽位键名/形状与全部版式字段未动；`migrateFrom` 保留为历史来源并标注未核实 |
| 新增 `src/shared/office/requirements/` | 版本化 TypeScript 类型和状态常量（`as const` 对象 + 派生类型） | 精确锚点、未知和冲突均可表示；跨进程契约一致 |
| 新增 `src/main/office/requirements/` | 文件清单、解析适配、合并、确定性校验与报告组装 | 不直接复用不满足定位要求的知识解析结果；保留失败和覆盖 |
| `SKILLs/office-base/extract_layout_facts.py` 及新适配器 | 扩充或封装样式事实提取，补继承和结构覆盖 | 保留原统计数据及兼容接口，不能将未解析当默认值 |
| `assert_field_sources.py` 及领域检查器 | 保留原检查，增加需求与字段级映射 | 不把全文包含等同于字段位置正确 |
| `officeAgentBridge`/现有编辑器 | 依据能力矩阵读取与编辑；必要时扩展接口 | 保留保存冲突、恢复、原文件保真与现有 IPC 边界；🆕 触碰渲染接线必跑 `verify-office-agent-wiring.cjs` |

原模板填充是否能使用 `docxtpl` 属于后续实验，不直接改变现有 S3 或绕过校验（🆕 引入前按 LGPL-2.1 评估，§2.2）。若现有工具无法安全保留目标结构，先交付能力缺口与替代路径，再决策执行器。

## 9. 分阶段实施与验收

### P0：接线与基线

- 审核 skill 同步、打包、索引、`SKILLS_ROOT`、读文件权限、`skillFilter`；在自动终选 docx、office-routing、手选 docx、手选其他技能、none 和关闭自动路由等实际场景检查资源可达性。🆕 补充场景：文字点名技能仲裁轮、定时任务会话轮、`NEXTWORK_STAGE2_EMPTY_FALLBACK` 开/关对照。
- 确认 docx/pdf 文本、表格、页码、样式、OCR、编辑保真以及渲染能力；建立可复现能力矩阵（🆕 以 §3.4 已核实基线为起点，只补实验未知项）。
- 冻结 baseline：现有路由结果、正式文档生成链及门禁。对外承诺以实际包和平台能力为准。🆕 时序基线以常量 2500ms/300ms 为准，不采信陈旧注释。
- 🆕 §1 决策 6 裁决已完成（2026-12-10：默认 `domain/bid/`，`bid.json` 指向与槽位描述已更新）；P0 剩余工作为实验验证可达性与实际触发，不可靠时按结果调整。
- 退出条件：明确调用入口、不可达场景与修复方案；未验证时不声称已打通。

### P1：招标文件要求提取 MVP

- 实现文件清单、块定位、台账 schema、冲突及覆盖报告；优先支持文本型 PDF 和 DOCX，扫描件按已支持 OCR 能力标注。
- 接入一个标书领域规则包与导出需求矩阵，输出证据原文和定位；先不自动判定最终废标。
- 通过人工标注的真实或脱敏样例衡量逐项召回、来源准确率和分类准确率；记录样本数量及文档覆盖，目标阈值先由基线评估确定，不能预设虚假的准确率。
- 退出条件：缺页、缺附件、冲突和无法解析都可见；不存在"未知自动通过"。

### P2：模板与要求执行、回验

- DOCX 模板角色识别、保留结构编辑能力检查、版式事实与明确约束合并；将要求映射到已有签名、骨架和编辑路径。
- 接入逐项验证：标题/章节、精确字段、可检查的样式与来源；核验失败保留证据，无法检查显式展示。
- 使用含复杂表格、样式继承、页眉页脚、修订、模板既有问题的样例；对照生成前后差异，避免把模板原有缺陷归因于本次操作。
- 退出条件：完整产生"要求 → 产物 → 结果"链；变更后校验状态失效；现有格式门禁仍执行。🆕 宣称支持原件编辑前，必须先完成两项保真补测（无批注/修订文档的 word_edit 保真、编辑族对批注/修订文档的保真）；未验证前替代路径只能以"候选 + 限制明示"交付（§6.3）。

### P3：合同与论文扩展

- 同一台账支持合同 playbook、论文投稿指南；新增任务清单、领域数据、样例与来源范围。
- 以合同立场缺失、论文模板与结构冲突、引用无法核验为反例验收；避免输出超出证据的结论。
- 评估是否需要独立顶层领域技能：以真实任务路由召回和依赖可达性数据决定，而非按规则包数量决定。

## 10. 验证矩阵和回归

- 路由：显式技能、自动路由、空结果、超时、手选、Plan Mode、workflow、Laya 与 native 受配置影响的路径；确认现有行为不被新层改写。🆕 必测新增项：文字点名仲裁（路由赢/回落两分支）、定时任务无手选 / 手选及自动路由允许 / 禁止的组合，分别记录最终 `skillFilter`、媒体/图表技能排除与终选否决、Stage2 空兜底开关固定为关、多腿兜底（`COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` 置空对照）。
- 提取：原生 PDF、扫描 PDF、DOCX 表格、跨页段落、混合文种、长文件、缺失附件与编码问题；分别记录解析覆盖和要求召回。🆕 长文件必测 PDF `maxPages` 截断的覆盖缺口展示，DOCX `entryLimit` 超限的解析失败及原因展示。
- 版本：补遗仅修改部分条款、同级冲突、未说明优先级、重复文件和附件缺失；无证据不得自动覆盖。
- 模板：显式模板填充、格式参考、无模板默认骨架；样式继承、多节、复杂表格、修订、目录和页眉；核对保真限制。
- 输出：逐项证据定位、原文数值与单位、未验证项、更新后失效、字段未登记、错误字段位置及缺少渲染器。
- 安全与边界：附件作为不可信内容；处理权限遵循既有工作目录及文件访问控制；不上载外部服务除非产品已授权，日志不输出文档全文。
- 🆕 接线回归：触碰 `officeFormats.ts`/`App.tsx` 接线后跑 `node scripts/verify-office-agent-wiring.cjs`（先 `npm run build`）。
- 运行项目已有针对性测试、类型检查、打包接线检查与相应人工验证；端到端测试应使用人工标注的固定样本。具体命令遵循仓库 `AGENTS.md` 与变更范围。

## 11. 实施前确认问题（🆕 状态更新）

| # | 问题 | 状态 |
|---|---|---|
| 1 | 现有技能 filter 是否限制选中技能对共享 reference、其他格式技能、脚本的访问？ | **已答（P0 实测，2026-12-10）**：不限制。七种入口形态（自动 docx/office-routing、手选 docx/pdf、关自动路由、点名仲裁、定时任务）探针 7/7 阳性，跨技能读取 domain 资源可达；skillFilter 是可见面过滤非 FS 沙箱。见 `docs/1210-P0基线与可达性实验报告.md` §2。Windows 打包形态待对应平台复测。 |
| 2 | PDF 提取能否提供页码与表格锚点，扫描件在哪些平台能 OCR？失败页如何展示？ | **部分已答**：pdfjs 内部逐页读取，但返回值无逐页文本与页号映射、表格锚点或坐标，无 OCR，受 maxPages 截断（§3.4）。OCR 平台能力与失败页展示仍需实验。 |
| 3 | 文档编辑器对复杂模板、修订、批注、域和签章的保真能力边界是什么？ | **部分已答（P0 S9 实测）**：含批注/修订的文档被编辑器**只读保护**，word_edit 拒绝写入（原件零改动，officeAgentRunner.ts:101-102）；word_read 正常（段落 id/样式/revision）。无批注/修订文档的编辑保真与编辑族保真仍待 P2 前置补测。 |
| 4 | 是否存在用户可指定机构模板的产品入口与持久化位置？版本与数据保存周期如何管理？ | 仍需产品确认。 |
| 5 | 外部规则和模板的每个文件许可证、依赖、法域与更新责任是什么？ | **仓库级已答**（§2.2 台账）；逐文件许可证与固定 commit 在领域包 manifest 登记时完成。 |
| 6 | 样本集、标注者、质量阈值、专家审阅与冲突确认流程由谁维护？ | 仍需产品/团队确认，P1 启动前必须落定。 |
| 7 | 🆕 领域包落盘 `domain/` vs `bid-expert/`（§1 决策 6） | **已裁决（2026-12-10）**：默认 `domain/bid/`，`bid.json` 指向与槽位描述已更新；P0 验证可达性与实际触发，不可靠时按实验结果调整。 |

这些问题应由 P0 实验和产品约束回答，不应先通过修改 two-stage 假定解决。

---

## 12. 🆕 具体实施步骤（可直接执行的任务分解）

> 纪律（每步通用）：
> - 分支 `feat/office-requirements-*` / `fix/...`；**用户测试确认前不提交**；
> - 新增/修改 TS 文件必须过 `npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 <files>`；
> - 判别式/状态/IPC 通道一律 `src/shared/*/constants.ts` 风格 `as const` 常量；
> - 用户可见字符串走 `t()`（renderer `services/i18n.ts` / main `i18n.ts`，zh+en 双语）；
> - 测试为 Vitest `.test.ts`  colocated，不直接 import electron-log 等 Electron-only API；
> - 主进程/IPC/preload 改动跑 `npm run compile:electron`；渲染接线改动跑 `npm run build` + `node scripts/verify-office-agent-wiring.cjs`；
> - 超大文件（adapter 27k 行等）只做 scoped 接入，结构性拆分先提方案经确认。

### 阶段 P0：接线与基线（先决条件，产出实验报告 + 裁决）

**步骤 0.1 冻结基线**
- 记录 HEAD；跑 `npm test`、`npm run compile:electron`、`npm run build` + `node scripts/verify-office-agent-wiring.cjs`，存档结果作为回归对照。
- 固定实验环境开关：`NEXTWORK_STAGE2_EMPTY_FALLBACK` 不设（关）；记录 `COWORK_DIRECT_CLASSIFY_FALLBACK_MODEL` 当前值。
- 产出：`docs/` 基线记录（路由日志样本 + 门禁结果）。

**步骤 0.2 资源可达性实验（回答 §11 问题 1）**
- 场景矩阵（每场景跑真实 `npm run electron:dev:openclaw` 会话，观察 gateway 日志与技能读文件行为）：
  1. 自动路由终选 `docx`；2. 自动终选 `office-routing`；3. 手选 `docx`；4. 手选其他技能（如 `pdf`）；5. 路由空结果（`skillFilter: []`）；6. 关闭自动路由；7. 🆕 prompt 点名技能仲裁轮；8. 🆕 定时任务会话轮。
- 每场景分别验证资源是否可读取、真实任务是否触发读取；覆盖自动终选及手选 pdf、docx、office-routing，使用真实 PDF 招标提取请求。验证 `office-base/*.py`、signatures 和 domain 探针资源；记录最终 skillFilter、调用与降级（实验后删除探针）。
- 产出：可达性矩阵 + 不可达场景修复方案（候选：技能内引用路径约定 / 共享目录 / 独立顶层技能）。

**步骤 0.3 能力矩阵（回答 §11 问题 2/3，以 §3.4 为起点）**
- 用固定样例（文本 PDF、扫描 PDF、含复杂表格/修订/页眉页脚的 DOCX）实测：编辑器读取/编辑保真（批注、修订、域、签章）、渲染能力、OCR 平台可用性。
- 产出：可复现能力矩阵文档（平台 × 操作 × 支持/限制/失败形态）。

**步骤 0.4 领域包落盘验证（已裁决，§1 决策 6）**
- 裁决（2026-12-10）：默认 `SKILLs/office-routing/domain/bid/`；`bid.json` `p5Handoff` 指向与槽位描述已更新为通用能力语义（键名/形状/版式字段兼容，`migrateFrom` 标注历史来源）。
- 剩余工作：依据 0.2 的可达性与实际触发结果，验证 pdf/docx/office-routing 入口能可靠加载 domain 资源；无法可靠加载时按实验结果调整位置并同步 `bid.json` 指向；在 office-routing SKILL.md 登记领域资源约定与任务隔离规则（单次任务的要求、评分映射、章节顺序存任务工作区，禁止写回共享基线）。
- 退出条件：0.1–0.5 产出齐备，不可达场景有修复方案或明确降级路径；**未验证不声称打通**。

**步骤 0.5 确定端到端调用与存储契约** —— ✅ 入口盘点完成（P0 报告 §5），契约仍为草案
- 已盘点：会话 IPC、Office MCP stdio→渲染桥、SKILLS_ROOT 注入、sqlite 只读结果通道。**入口存在 ≠ extract→validate→merge→report 调用链已打通**。
- 🆕 **"Agent 实际调用任务入口并取得结构化结果"列为 P1 首个接线验收**（步骤 1.1b/1.2）；任务工作区位置、恢复/重试/幂等语义在接线实验中实测确定，通过前不得声称调用链已验证。
- 确定抽取由模型与确定性规则如何分工、结构化结果的 schema 和原文锚点校验；P1 动工前完成实际接线实验。

### 阶段 P1：招标文件要求提取 MVP

> 🆕 执行状态（2026-12-10）：1.1 / 1.1b / 1.2 / 1.3 **完成**（首个接线验收与自然触发验收 4/4 通过，证据与缺陷修复记录见 `docs/1210-P1进展报告.md`）；1.4 方法演示完成，正式样本集/标注维护人/阈值评估仍待办。验收抓到并修复两个真实缺陷：陈旧 validate 错误污染重试状态、证据 PDF 解析缺 CMaps 误判扫描件。

**步骤 1.1 共享契约**
- 新增 `src/shared/office/requirements/constants.ts`：`SourceDocumentRole`、`RequirementCategory`、`RequirementStrength`、`ExtractionStatus`、`VerificationStatus`（not_checked/passed/failed/needs_review/uncheckable/not_applicable）、`SourceBlockType` 等 `as const` 对象 + 派生类型；schema 版本号常量。
- 新增 `src/shared/office/requirements/types.ts`：`SourceDocument`/`SourceBlock`/`Requirement`/`VerificationResult`/覆盖与冲突报告类型（§5 模型，含父子关系、冲突组、版本关系字段）。
- 验收：类型可表达"未知/冲突/截断"，colocated 类型级测试；eslint 0 警告。

**步骤 1.1b 执行接口补充（任务入口契约）**

- 任务入口按 `extract → validate → merge → report` 调度，接受来源文件及任务上下文，产出任务 ID、台账/矩阵文件、覆盖与失败报告；结果按任务隔离保存。对不可重试错误、超时、部分完成和重试给出可观察状态。模型输出必须通过 schema、来源存在性和锚点校验；未通过的项不得标为确认。
- 🆕 **P1 首个接线验收**：Agent 实际调用该任务入口并取得结构化结果（最小闭环实测，非静态盘点）；未通过不得进入后续步骤声称链路可用。
- 🆕 实验任务卡纪律（P0 事件教训）：显式禁止修改技能脚本、禁止向系统环境安装包；环境缺口上报，不得自行绕过。

**步骤 1.2 主进程要求层**
- 新增 `src/main/office/requirements/`：
  - `manifest.ts`：文件清单、角色、内容哈希、缺失附件登记；
  - `parseAdapter.ts`：扩展或新增证据解析接口，PDF 保留逐页文本与页号映射，DOCX 保留可回溯的原始段落/表格/单元格锚点，并绑定文件版本；现有返回值不足时不得推造定位。PDF `maxPages` 记录截断覆盖缺口，DOCX `entryLimit` 超限记录解析失败及原因；其他定位不足处显式标 uncheckable；
  - `merge.ts`：补遗映射（仅明确修改依据）、同级冲突保留双方；
  - `report.ts`：覆盖率 + 冲突 + 未确认项组装。
- IPC 通道若新增，通道名进 shared constants；preload 走 contextBridge。
- 验收：`npm test -- requirements` 定向测试 + `npm run compile:electron`；缺页/缺附件/冲突/截断全部可见。

**步骤 1.3 标书领域包**
- 新增 `SKILLs/office-routing/domain/bid/`（已裁决默认；P0 实验否决时按结果调整）：`manifest.json`（文种/任务/版本/sources 按 §2.2 台账登记 commit 与许可证/更新日期）、提取清单（资格/技术/商务/评分/格式/签章/截止/提交材料）、流程说明、输出 schema、脱敏示例。
- 根据 P0 触发实验结果更新 `office-routing/SKILL.md`、`docx/SKILL.md` 和必要的 `pdf/SKILL.md`：定义"收到招标文件类输入 → 建清单 → 读领域包 → 产台账"的消费流程；阅读/编辑/生成分族不变。
- 验收：真实/脱敏招标样例走通"清单 → 块 → 台账 → 需求矩阵导出"，每条要求带原文 quote + 锚点。

**步骤 1.4 质量基线**
- 人工标注固定样本集（§11 问题 6 先落定维护人）；测逐项召回、来源准确率、分类准确率；记录样本数与文档覆盖；阈值由基线评估确定。
- 🆕 **自然触发验收**（P0 审查意见 2）：任务提示**不含技能名、资源路径、"读取探针"类指令**（如"提取这份招标 PDF 的要求"），分别覆盖 PDF/DOCX × 自动路由/手选入口；记录实际读取的规则文件、最终 skillFilter 与输出。P0 的 7/7 只证明指定路径可读，自然触发以本验收为准。
- 🆕 基线对比口径（审查意见 4）：与 P0 基线按**测试名称 + 失败原因逐项比较**，不得只比失败总数；不稳定/环境依赖测试单独标注。
- 退出条件：不存在"未知自动通过"；不自动判定最终废标。

### 阶段 P2：模板与要求执行、回验

**步骤 2.1 样式事实扩充**
- 为 `extract_layout_facts.py` 写适配器（新文件，不改原脚本接口）：覆盖或明确标记不支持：docDefaults、basedOn、段落/字符样式、直接格式、表格样式、页眉页脚及 sectPr 多节；保留原分组统计输出兼容，不将部分解析宣称为完整有效样式。
- 验收：样式继承样例上"缺失直接属性"不再被当无样式；原脚本回归不变。

**步骤 2.2 字段级映射**
- 扩展 `assert_field_sources.py` 的消费侧（领域检查器）：补"字段应填清单"（必填完整性）与字段级定位（值在正确位置，而非全文包含）；原四类来源闸口不动。
- 验收：错误字段位置、漏登记必填字段两类反例被拦截。

**步骤 2.3 逐项验证与失效**
- `src/main/office/requirements/verify.ts`：Requirement → 检查方法（docx_style_check / 章节结构 / 字段 / 编号 / 页边距等已支持项）→ VerificationResult（产物锚点 + 实测值 + 工具版本 + 限制）；文件/要求变更后关联结果失效重验。
- 模板角色识别（原文件填充/格式参考/结构样例/默认骨架）接入任务计划；要求映射到签名、骨架与编辑路径；与 `bid.json` 基线合并时冲突显式记录。
- 验收：复杂样例（跨页表格、样式继承、修订、模板既有缺陷）上完整产生"要求 → 产物 → 结果"链；前后差异归因正确；现有格式门禁（validate/content_assert/assert_layout）仍全部执行。

**步骤 2.4（可选实验）docxtpl 模板填充**
- 独立目录实验，不接 S3、不绕门禁；先过 LGPL-2.1 分发评估；对比现有编辑族保真能力后决策是否引入。
- 验收：实验报告（保真差异 + 许可证结论 + 引入/不引入建议）。

### 阶段 P3：合同与论文扩展

**步骤 3.1** 新增 `domain/contract/`、`domain/academic/` 包（manifest + 任务清单 + 检查项 + 示例）；合同 intake 收集类型/立场/playbook（缺项列明不推定）；论文 intake 收集类型/学科/引用格式/指南版本。
**步骤 3.2** 反例验收：合同立场缺失 → 标待确认不推定；论文模板与结构冲突 → 保留内容报冲突；引用无法核验 → 格式通过≠引用真实。
**步骤 3.3** 依据 P0–P2 积累的路由召回与可达性数据，裁决是否需要独立顶层领域技能（不按规则包数量决定）。

### 交付与回归（每阶段收尾）

1. `npm test`（全量）+ 定向过滤（`npm test -- requirements` / `cowork`）；
2. 触碰文件 eslint 0 警告；`npm run compile:electron`（主进程改动）；
3. `npm run build` + `node scripts/verify-office-agent-wiring.cjs`（渲染接线改动）；
4. `npm run electron:dev` 人工验证 UI/行为（测试覆盖不到的部分）；
5. diff 自查：无无关 churn、无生成文件误提交、i18n zh/en 齐全；
6. 用户测试确认后才提交（Conventional Commits，英文）。

---

## 附录 A：🆕 核验证据锚点速查（HEAD f60d60920）

| 声称 | 锚点 |
|---|---|
| 320 字符截断 / 最多 3 候选 | `turnSkillRouter.ts` `MAX_DESCRIPTION_CHARS`/`MAX_CANDIDATES`（69–70 行） |
| 自动路由六条件门控 | `openclawRuntimeAdapter.ts` 10269–10274 行 |
| skillFilter 三态与下发 | 同上 10160–10161、11871 行 |
| Laya Active + native 回退 | 同上 10312–10363 行 |
| 点名仲裁 / 定时任务 / 媒体图表排除 | 同上 10212–10227 / 10155–10169 / 10244–10263 行 |
| Stage2 空兜底（默认关） | `turnSkillRouter.ts` 754–782 行，env `NEXTWORK_STAGE2_EMPTY_FALLBACK` |
| 单段预算 2500ms / 错开 300ms | `openclawRuntimeAdapter.ts` 988–989 行（10308 等行注释陈旧） |
| Office 能力提示 | `turnCapabilityPrompt.ts` 222–223 行 |
| bid 判据槽位为空 + p5Handoff | `signatures/bid.json` 11–21、143–155 行 |
| xlsx 仅良构 / pdf 仅头尾 | `office-base/SKILL.md` 50–53 行 |
| 渲染接线调用点 / bundle 标记检查 | `App.tsx` 337 行 / `scripts/verify-office-agent-wiring.cjs` |
| DOCX/PDF 解析能力边界 | `officeFormatParsers.ts` `parseDocxBuffer`/`parsePdfBuffer` |
| 技能整目录同步 | `skillManager.ts` `cpRecursiveSync`（1211 行等） |
| 两脚本边界 | `extract_layout_facts.py` 89–106、148 行；`assert_field_sources.py` 73、254–257 行 |