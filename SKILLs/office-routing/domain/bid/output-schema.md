# 输出 schema 与工具枚举（与 src/shared/office/requirements 单一事实来源对齐）

台账结构以 `src/shared/office/requirements/types.ts` 为准（当前 schemaVersion=4）。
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
- 批内重复 ID 拒绝；每次成功提交 `ledgerVersion+1`。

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
- evidence 引文必须非空、能在来源块中检索，且**不得来自被替代要求自身的来源块**（修改依据应出自补遗/澄清文件）；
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
- `page.margins.top|bottom|left|right`（value=mm 数值；单节 sectPr，多节→uncheckable）
- `field.<名称>`（value=须在产物全文存在的字符串；仅存在性，位置校验待 P2.2）

提交要求时**必须用上述 subject 键**（中文描述放 description/obligation，不放 subject）。
unit 须与引文量纲一致（引文"毫米"则 unit 写"毫米"，写 mm 会被确定性校验退回）。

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
- task.status：completed 仅当无来源缺口且全部 confirmed；否则 partial（缺口可见）。
- 覆盖缺口：PDF 逐页空文本（空白或扫描）进 `coverage.reviewPages` 并在报告 needsReview 逐页列出；部分扫描不判完整解析。
> 补遗安全边界：引文可定位和文本相似仅构成候选关系。MCP 当前没有可信用户确认通道；不得自动标记已覆盖，双方保留待复核。
