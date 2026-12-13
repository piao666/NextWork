# 标书领域工作流（要求提取 MVP）

适用：用户给出招标文件/补遗/响应模板，要求提取要求、做响应矩阵或合规审查。
本文件是通用流程，不含任何单次任务数据。

## 硬纪律（先读）

- **必须使用 `requirements_start_task` / `requirements_submit_requirements` / `requirements_get_report`
  工具建立结构化台账**。禁止用 exec/脚本手工解析 docx/pdf 替代台账流程，禁止只交散文总结或
  自写 markdown"台账"文件——没有 taskId 与工具返回的 report 就不算完成提取。
- 工具不可用/报错时：如实报告错误并停止，不得自行绕行为"等效手工流程"。
- **扫描件/无文本层 PDF 也必须先建台账**：`requirements_start_task` 会把扫描页登记为 coverage 缺口
  （reviewPages），在台账框架内如实报"待复核"。**禁止因工具读不出内容就放弃台账、改用 pypdf/pdfplumber/
  OCR/Swift/view_image 等 exec 手写链路读取文档**；手写链路读出的内容不计入台账，也不构成交付报告。
- 交付必须包含 taskId 与 report 的关键字段（覆盖/统计/冲突/待复核）。
- **来源格式边界**：`.doc`/`.wps`/`.rtf` 等非 docx/pdf 的老格式或不支持的载体，先用
  `requirements_start_task` 登记原始文件及读取失败，再基于报告如实说明"暂不支持该格式，请提供 .docx/.pdf"；**禁止用 textutil / libreoffice / pandoc / antiword 等工具自行
  转换后，把转换产物当作原有文件的来源提交台账**——转换会丢版面、套默认值，产物的字号、边距、
  页面尺寸均不可信。是否转换由用户决定，不由模型代劳。
- **格式核对必须走 `requirements_verify`**：字号/边距/章节/字段的核对只允许用 `requirements_verify`
  （section.exists / body.font_size / page.margins.* / field.*），**禁止 exec 手写 python 脚本解析 docx
  自行判格式**；无对应检查器的格式项如实标 uncheckable/needs_review，不得用手写脚本补一个"实测数字"
  冒充检查结果。
- **`signatures/*.json` 是生成基线，不是合规标准**：它们只约束本系统**新建**文档时的默认版式。
  核对一份用户提供的文档是否合规时，只核对要求里（或用户明说）的格式条款；**不得拿生成基线去判
  用户提供的文档"不合规"**（基线值如 12pt 小四/25.4mm 不是普遍强制规范）。

## 流程（extract → validate → merge → report）

1. **文件清单**：确认主招标文件、补遗、附件、响应模板、投标人事实材料各自路径与角色。
   显式提及但拿不到的附件 → `missingAttachments` 登记，不得认定其内容不存在。
2. **建任务**：调用 `requirements_start_task`（cwd=会话工作目录；sources 带角色）。
   返回 blocks（带锚点）与 coverage（截断/失败/扫描件缺口）。**覆盖缺口必须向用户展示**。
   同一文件已有任务时可复用 taskId 增量提交；但**旧版本台账会被强制降级**（旧 confirmed 不可信），
   见到"台账版本过旧"错误时必须重新提交要求校验，不得直接引用旧台账的确认状态。
3. **逐块提取**：按 `extraction-checklist.md` 的分类清单扫描 blocks，不要只靠关键词。
   每条要求：原文 quote 逐字引用 + documentId/blockId；一段多义务拆多条；
   数值单位归一化但保留原文；模糊/缺依据/仅视觉猜测 → 不标 confirmed。
4. **提交校验**：调用 `requirements_submit_requirements`。枚举值见 `output-schema.md`。
   默认增量合并（分批提交安全）；全量替换须 confirmReplace+expectedVersion。
   校验失败项按 rejected 原因修正后重提（重试会清除陈旧 validate 错误）。
   **confirmed 的含义是"来源已核验+可确定字段一致"**：数值/单位/日期/字号会与引文做一致性校验，
   填错值不会因引文存在而确认；语义与强制性无明确依据时留 needs_review，如实向用户展示。
   补遗引文仅作候选关联：依据可定位的关系会进入**界面待确认队列**，须提示用户在会话界面的
   确认卡片上决定（确认覆盖/保留冲突）；用户确认前不得声称已覆盖，双方保留开放冲突。
   仅凭 basis 文字说明不构成依据，关系会被拒绝、双方保留冲突。
5. **交付报告**：把 report 的覆盖、要求统计、冲突、待人工确认、验证状态逐块呈现。
   格式通过、要求覆盖、法律判断分开说；**不自动判定废标**，签章真实性/响应实质标人工复核。
   格式/字号/边距相关结论只来自 `requirements_verify` 的检查器结果；不得把 `signatures/*.json`
   的生成基线值（小四 12pt、25.4mm 等）当作"合规"判据去否定用户提供的文档。

## 纪律

- 不推断资质、税率、期限、签署权限；数据文件没有的字段保持空白（inferred 默认禁止）。
- 不修改技能脚本、不安装系统包；环境缺口上报用户。
- 单次任务的要求/评分映射/章节顺序只存任务工作区；bid.json 是只读通用基线。
- 版式要求与 bid.json 基线冲突时显式记录，招标文件明文优先（基线 margins.note 同口径）。
- **格式合规检查只核要求明文**：`signatures/*.json` 与 `domain/*/manifest.json` 里的版式值是
  **生成基线**，不是普遍强制规范；核对外来文档时禁止拿它们当"应然标准"判不合规。
> 补遗安全边界：引文可定位和文本相似仅构成候选关系。MCP 当前没有可信用户确认通道；不得自动标记已覆盖，双方保留待复核。
