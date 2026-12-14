# 输出 schema 与工具枚举（与 src/shared/office/requirements 单一事实来源对齐）

台账结构以 `src/shared/office/requirements/types.ts` 为准，版本见同目录 constants.ts 中的 REQUIREMENTS_SCHEMA_VERSION。
本文件是给模型的工具侧速查；两者冲突时以 shared 类型为准。

## requirements_start_task

```json
{ "cwd": "<会话工作目录>",
  "sources": [{ "path": "<绝对路径>", "role": "primary_requirements|addendum|template|sample|business_data|review_target|unknown" }],
  "missingAttachments": ["附件三.pdf"],
  "idempotencyKey": "<可选，同键复用任务>" }
```

返回：`task`（taskId/status/errors）、`blocks`（blockId/text/anchor/sectionPath）、`coverage`（截断/失败页/扫描件）。

## requirements_submit_requirements

每条 requirement 必填：`id, category, subject, operator, strength, origin, source{documentId, blockId, quote}`。
**不要自填** `sourceVerified / contentChecks / extractionStatus / verification`——由确定性校验计算。

**提交契约（强制）**：
- 默认 `mode="merge"`：按稳定 ID 增量 upsert，分批提交安全，空批不清空台账。
- `mode="replace"`：全量替换，必须 `confirmReplace=true` 且 `expectedVersion` 等于当前 `task.ledgerVersion`。
- 批内重复 ID、空替换和失效关系替换均不写入。使用返回的 `task.ledgerVersion` 进行下一次替换。
- 当同 ID 的修改证据不足时，增量提交保留上次有效值，将候选记入 `report.task.reviewUpdates`。检查 `needsReview`，补齐依据后重新提交该项。空批或提交无关条款不能解决待复核项。
- 编号按原文字符串提交，保留前导零和分隔符。截止时间保留原文精度，数值附带单位。表格内容引用单元格块。
- `exists` 用于以 `.exists` 结尾的存在性要求，如 `section.exists`。`value` 应填写引文中的具体对象名称。字号使用 `equals`，边距使用 `equals`、`gte` 或 `lte`。缺少对象或用 `exists` 代替量化要求时不能自动确认。
- 同一范围要求包含多项内容时，每项用独立 ID 提交 `contains`。`not_equals` 与 `equals` 比较时，同量纲数值换算后相等才冲突，编号逐字比较。

| 字段 | 合法值 |
|---|---|
| category | format / content / qualification / scoring / procedure / submission / other |
| operator | equals / not_equals / gte / lte / contains / exists / custom |
| strength | mandatory / recommended / optional / unknown |
| origin | explicit_text / template_observation / domain_default / inferred |
| value/unit | 可选；数值归一化，quote 保留原文 |
| scope | 可选，如 technical_response.body |
| parentId/relatedIds | 组合条件/跨文件关联 |

versionRelations（补遗覆盖）：`{addendumRequirementId, supersedesRequirementId, basis, evidence{documentId,blockId,quote}}`。
**依据规则（强制）**：
- evidence 应指向补遗条款所在的来源块，包含新条款原文，且能核对修改对象与范围。条款更新后如依据失效，应重新提交对应的 versionRelations，补证前不能确认覆盖。
- `userConfirmed` **不接受经由工具提交**（入口强制剥离）；**依据可定位只构成候选**：关系进入待确认队列
  （返回 `pendingConfirmations`），由用户在会话界面"补遗覆盖关系待确认"卡片上点击决定；
  确认前双方保留开放冲突，提交后应提示用户到界面确认，不得声称已覆盖；
- 仅凭 basis 文字说明不构成依据；自我覆盖、成环、不存在 ID 同样拒绝。
- 已接受的关系作为任务数据持久化，每次提交重新核验并重算派生状态（重提/替换不残留旧标记）。

返回：`report`（requirementStats/conflicts/needsReview/verificationSummary/toolLimitations）+ `rejected`（逐条失败原因）+ `pendingConfirmations`（待用户界面确认的关系）。

## 回验 subject 词汇（P2.0d：首批检查器按 subject 匹配，中文标签不匹配=uncheckable）

requirements_verify 首批检查器只认以下 subject（value 口径见括号）；其余 subject 判 uncheckable/needs_review：
- `section.exists`（value=章节标题字符串；检查产物标题含该标题）
- `body.font_size`（value=pt 数值或中文字号名如"小四"；仅直接格式事实，继承不解析→uncheckable）
- `page.margins.top|bottom|left|right`（提交数值和长度单位，统一为 mm 比较。多节或单位无法确定时为 uncheckable）
- `field.<名称>`（未建立位置映射时，全文命中仍为 uncheckable）

提交要求时**必须用上述 subject 键**（中文描述放 description/obligation，不放 subject）。
`unit` 须与引文量纲一致。原文为 2 厘米时，可以提交 2 厘米或 20 mm，数值和单位必须一起换算。

## 状态语义（审查修复轮：引文可定位 ≠ 内容已确认）
- `sourceVerified`：来源锚点+引文已核验（与内容确认分离）。
- `contentChecks`：value/unit/日期/字号等可确定项与引文的一致性（consistent/inconsistent/unverifiable）。
  数值校验含中文数字（贰万→20000）、万/亿缩放、中文字号↔pt、日期↔ISO。
  **比较方向**：引文含"不得超过/不低于"等标记时操作符必须同向（gte/lte），方向不符判 inconsistent；
  无方向标记时 gte/lte 无法确认 → unverifiable。**数值归属**：引文含多个数值时须单位上下文唯一归属，
  否则 unverifiable；数值紧邻单位与提交单位量纲不符判 inconsistent。
- extractionStatus：**confirmed 仅当 sourceVerified 且全部 contentChecks 一致**；
  语义值/无义务标记的强制性 → unverifiable → needs_review。模型填错值不会因引文存在而 confirmed。
- verification.status：not_checked / passed / failed / needs_review / uncheckable / not_applicable —— 未知不折算通过。
- `task.status` 在尚未提交要求且无缺口时为 `extracting`。有来源缺口、待复核修改或未解决问题时为 `partial`。只有全部要求已确认且无缺口时才能报告 `completed`。
- 覆盖缺口：PDF 逐页空文本（空白或扫描）进 `coverage.reviewPages` 并在报告 needsReview 逐页列出；部分扫描不判完整解析。
> 补遗安全边界：引文可定位和文本相似仅构成候选关系。MCP 当前没有可信用户确认通道；不得自动标记已覆盖，双方保留待复核。
