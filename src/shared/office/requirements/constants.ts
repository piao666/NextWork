/**
 * Office 要求台账 —— 跨进程共享常量（P1 步骤 1.1）。
 *
 * 仓库约定：判别式/状态一律 `as const` 对象 + 派生类型，单一事实来源。
 * 设计依据：docs/1210-Office套件改进实施指导-v1.1.md §5（文件与证据模型）。
 * 纪律：未知/冲突/截断必须可表示；"未知"永不折算为"通过"。
 */

/** 台账 schema 版本。结构或校验语义变更必须递增，消费端按版本兼容。
 * v7：存在性要求须有明确对象，重算包含项与排除项冲突。
 * v6：文档现行视图重建、三态更新、决定绑定证据版本。
 * v5（批次 A 复核整改）：义务极性/字号完整词/编号逐字/时间精度/来源权威(unknown 不确认)/
 *   拒绝项隔离/完成态/候选指纹/修订视图——旧 v4 的 confirmed 与确认决定需重验。
 * v4：confirmations 候选指纹引入前的最后一次；
 * v3（审查修复轮二）：关系持久化重算、方向/归属校验、可信确认通道；
 * v2：sourceVerified/contentChecks 拆分、提交契约、依据核验；
 * v1 旧台账的 confirmed 不可信，加载时强制降级重验。 */
export const REQUIREMENTS_SCHEMA_VERSION = 7;
export const DOCX_EVIDENCE_VERSION = 2;

/** 任务工作区目录名（位于会话 cwd 下，按任务隔离；禁止写回共享签名基线）。 */
export const REQUIREMENTS_WORKSPACE_DIR = '.office-requirements';

/** 证据解析支持的格式（taskEntry 按扩展名分发时比较）。 */
export const EvidenceFormat = {
  Docx: 'docx',
  Pdf: 'pdf',
} as const;
export type EvidenceFormat = typeof EvidenceFormat[keyof typeof EvidenceFormat];

export const SourceDocumentRole = {
  /** 主要求文件（招标文件/投稿规范/合同相对方文本等） */
  PrimaryRequirements: 'primary_requirements',
  /** 补遗/修改说明 */
  Addendum: 'addendum',
  /** 响应/填充模板 */
  Template: 'template',
  /** 结构或样式样例 */
  Sample: 'sample',
  /** 投标人事实材料等业务数据 */
  BusinessData: 'business_data',
  /** 待审查文档 */
  ReviewTarget: 'review_target',
  /** 角色无法确定，待人工确认 */
  Unknown: 'unknown',
} as const;
export type SourceDocumentRole = typeof SourceDocumentRole[keyof typeof SourceDocumentRole];

export const SourceReadStatus = {
  Pending: 'pending',
  Parsed: 'parsed',
  /** 部分解析（截断/失败页），覆盖率报告必须记录缺口 */
  Partial: 'partial',
  Failed: 'failed',
} as const;
export type SourceReadStatus = typeof SourceReadStatus[keyof typeof SourceReadStatus];

export const SourceBlockType = {
  Paragraph: 'paragraph',
  Heading: 'heading',
  Table: 'table',
  Cell: 'cell',
  Image: 'image',
} as const;
export type SourceBlockType = typeof SourceBlockType[keyof typeof SourceBlockType];

export const ParseMethod = {
  Native: 'native',
  Ocr: 'ocr',
} as const;
export type ParseMethod = typeof ParseMethod[keyof typeof ParseMethod];

/** 锚点判别式：DOCX 用正文序号/表格坐标（无渲染页码，不虚构）；PDF 用页号。 */
export const BlockAnchorKind = {
  Docx: 'docx',
  Pdf: 'pdf',
} as const;
export type BlockAnchorKind = typeof BlockAnchorKind[keyof typeof BlockAnchorKind];

export const RequirementCategory = {
  Format: 'format',
  Content: 'content',
  Qualification: 'qualification',
  Scoring: 'scoring',
  Procedure: 'procedure',
  Submission: 'submission',
  Other: 'other',
} as const;
export type RequirementCategory = typeof RequirementCategory[keyof typeof RequirementCategory];

export const RequirementOperator = {
  Equals: 'equals',
  NotEquals: 'not_equals',
  GreaterOrEqual: 'gte',
  LessOrEqual: 'lte',
  Contains: 'contains',
  Exists: 'exists',
  /** 组合/例外等无法用单一操作符表达时，语义写在 description，检查方式标人工 */
  Custom: 'custom',
} as const;
export type RequirementOperator = typeof RequirementOperator[keyof typeof RequirementOperator];

/** 强制性仅在原文或经确认依据支持时标 mandatory；其余不得推定。 */
export const RequirementStrength = {
  Mandatory: 'mandatory',
  Recommended: 'recommended',
  Optional: 'optional',
  Unknown: 'unknown',
} as const;
export type RequirementStrength = typeof RequirementStrength[keyof typeof RequirementStrength];

export const RequirementOrigin = {
  /** 来源文件明确文本 */
  ExplicitText: 'explicit_text',
  /** 模板观察到的样式事实（统计分布，非强制） */
  TemplateObservation: 'template_observation',
  /** 领域包默认规则 */
  DomainDefault: 'domain_default',
  /** 推断（默认禁止作为强制执行依据） */
  Inferred: 'inferred',
} as const;
export type RequirementOrigin = typeof RequirementOrigin[keyof typeof RequirementOrigin];

export const ExtractionStatus = {
  /** 模型/规则提出，尚未过 schema+来源+锚点校验 */
  Proposed: 'proposed',
  /** 来源锚点已核验 **且** 可确定字段一致性校验全部通过 */
  Confirmed: 'confirmed',
  /** 模糊/缺依据/仅视觉猜测/字段无法确定性核验，待人工确认 */
  NeedsReview: 'needs_review',
  /** 与其他要求冲突，双方保留 */
  Conflicted: 'conflicted',
} as const;
export type ExtractionStatus = typeof ExtractionStatus[keyof typeof ExtractionStatus];

/** 字段级内容一致性校验状态（审查问题 2：引文可定位 ≠ 内容已确认）。 */
export const ContentCheckStatus = {
  Consistent: 'consistent',
  Inconsistent: 'inconsistent',
  Unverifiable: 'unverifiable',
} as const;
export type ContentCheckStatus = typeof ContentCheckStatus[keyof typeof ContentCheckStatus];

/** 台账提交模式（审查问题 4：契约必须显式）。 */
export const SubmitMode = {
  /** 默认：按稳定 ID 增量合并（upsert），分批提交安全 */
  Merge: 'merge',
  /** 全量替换：须 expectedVersion 匹配 + confirmReplace，防误清空 */
  Replace: 'replace',
} as const;
export type SubmitMode = typeof SubmitMode[keyof typeof SubmitMode];

/**
 * 补遗关系确认状态（§12.3 可信用户确认入口）。
 * 依据可定位只构成候选；覆盖必须经产品侧用户确认（渲染层 IPC，模型不可伪造）。
 */
export const RelationConfirmationStatus = {
  Pending: 'pending_confirmation',
  Confirmed: 'confirmed',
  Rejected: 'rejected',
} as const;
export type RelationConfirmationStatus = typeof RelationConfirmationStatus[keyof typeof RelationConfirmationStatus];

/** 要求台账确认交互 IPC 通道（主进程 ↔ 渲染层，用户驱动）。 */
export const RequirementsIpc = {
  ListPendingConfirmations: 'office:requirements:list-pending-confirmations',
  ResolveConfirmation: 'office:requirements:resolve-confirmation',
} as const;
export type RequirementsIpc = typeof RequirementsIpc[keyof typeof RequirementsIpc];

/** 确认决定（仅渲染层用户点击可发起）。 */
export const ConfirmationDecision = {
  Confirm: 'confirm',
  Reject: 'reject',
} as const;
export type ConfirmationDecision = typeof ConfirmationDecision[keyof typeof ConfirmationDecision];

export const VerificationStatus = {
  NotChecked: 'not_checked',
  Passed: 'passed',
  Failed: 'failed',
  NeedsReview: 'needs_review',
  Uncheckable: 'uncheckable',
  NotApplicable: 'not_applicable',
} as const;
export type VerificationStatus = typeof VerificationStatus[keyof typeof VerificationStatus];

export const VerificationMethod = {
  DocxStyleCheck: 'docx_style_check',
  SectionStructure: 'section_structure',
  FieldValue: 'field_value',
  Numbering: 'numbering',
  PageMargins: 'page_margins',
  /** 语义响应/法律判断/图像可读性等，只能人工复核 */
  ManualReview: 'manual_review',
} as const;
export type VerificationMethod = typeof VerificationMethod[keyof typeof VerificationMethod];

export const ConflictResolution = {
  /** 未解决：双方保留，展示冲突 */
  Open: 'open',
  /** 有明确修改依据（用户指定版本关系/文件明确修改说明） */
  SupersededWithEvidence: 'superseded_with_evidence',
  /** 人工裁决 */
  ManuallyResolved: 'manually_resolved',
} as const;
export type ConflictResolution = typeof ConflictResolution[keyof typeof ConflictResolution];

export const RequirementsTaskStatus = {
  Created: 'created',
  Extracting: 'extracting',
  Validating: 'validating',
  Merging: 'merging',
  Reporting: 'reporting',
  Completed: 'completed',
  /** 部分完成：缺口可见，不折算成功 */
  Partial: 'partial',
  Failed: 'failed',
  Timeout: 'timeout',
} as const;
export type RequirementsTaskStatus = typeof RequirementsTaskStatus[keyof typeof RequirementsTaskStatus];

/** 任务入口调度阶段（extract → validate → merge → report）。 */
export const RequirementsTaskStage = {
  Extract: 'extract',
  Validate: 'validate',
  Merge: 'merge',
  Report: 'report',
} as const;
export type RequirementsTaskStage = typeof RequirementsTaskStage[keyof typeof RequirementsTaskStage];

/** 不可重试错误类别：重试无意义，直接 observable 状态上报。 */
export const RequirementsErrorClass = {
  SourceMissing: 'source_missing',
  SourceUnreadable: 'source_unreadable',
  SchemaInvalid: 'schema_invalid',
  AnchorInvalid: 'anchor_invalid',
  QuoteNotFound: 'quote_not_found',
  WorkspaceIo: 'workspace_io',
  /** 旧台账迁移影响（降级/关系作废），须单独保存，不能靠无关提交清除。 */
  Migration: 'migration',
  Timeout: 'timeout',
  Internal: 'internal',
} as const;
export type RequirementsErrorClass = typeof RequirementsErrorClass[keyof typeof RequirementsErrorClass];