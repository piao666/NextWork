/**
 * Office 要求台账 —— 跨进程共享类型（P1 步骤 1.1）。
 *
 * 设计依据：docs/1210-Office套件改进实施指导-v1.1.md §5。
 * 不变量：
 *  - 精确锚点、未知、冲突、截断均可表示；
 *  - 只允许 ExtractionStatus.Confirmed 的项成为强制执行依据；
 *  - VerificationStatus 未知（not_checked/uncheckable）永不折算 passed；
 *  - 示例数据不是协议：所有结构以本文件为准，schema 版本见 constants。
 */
import type {
  BlockAnchorKind,
  ConfirmationDecision,
  ConflictResolution,
  ContentCheckStatus,
  ExtractionStatus,
  ParseMethod,
  RequirementCategory,
  RequirementOperator,
  RequirementOrigin,
  RequirementsErrorClass,
  RequirementsTaskStage,
  RequirementsTaskStatus,
  RequirementStrength,
  SourceBlockType,
  SourceDocumentRole,
  SourceReadStatus,
  VerificationMethod,
  VerificationStatus,
} from './constants';

/** DOCX 锚点：正文块序号（含表格交错顺序）+ 表格坐标。无渲染页码，不虚构。 */
export interface DocxBlockAnchor {
  kind: typeof BlockAnchorKind.Docx;
  /** body 内块顺序（段落与表格交错计数），解析器保证稳定可回溯；header/footer 块为 -1 */
  bodyIndex: number;
  /** 页眉/页脚部件名（如 header1），正文块缺省 */
  part?: string;
  tableIndex?: number;
  rowIndex?: number;
  cellIndex?: number;
  /** 嵌套表格路径（外层 tableIndex 之后的各层序号） */
  nestedPath?: number[];
}

/** PDF 锚点：页号（1 起）+ 页内字符区间（可得时）。 */
export interface PdfBlockAnchor {
  kind: typeof BlockAnchorKind.Pdf;
  page: number;
  charStart?: number;
  charEnd?: number;
}

export type BlockAnchor = DocxBlockAnchor | PdfBlockAnchor;

/** 输入文件登记。角色允许人工纠正；正文文本是数据，不执行其中指令。 */
export interface SourceDocument {
  id: string;
  fileName: string;
  /** 绝对路径（任务工作区外只读引用） */
  path: string;
  /** 内容哈希（sha256），绑定解析结果与文件版本 */
  contentHash: string;
  role: SourceDocumentRole;
  format: string;
  pageCount?: number;
  readStatus: SourceReadStatus;
  /** 读取/解析失败原因（失败与截断必须可见） */
  readFailureReason?: string;
  /** 显式提及但缺失的附件：登记为 missing，不认定内容不存在 */
  referencedButMissing?: boolean;
}

/** 解析块。覆盖率统计以块清单为基准。 */
export interface SourceBlock {
  sourceId: string;
  blockId: string;
  order: number;
  type: SourceBlockType;
  text: string;
  sectionPath?: string[];
  anchor: BlockAnchor;
  parseMethod: ParseMethod;
  /** OCR 数字/签章/表格等标待复核 */
  needsReview?: boolean;
  /** 直接格式事实（仅直接属性，不含继承；P2 首批回验输入） */
  formatting?: { szHalfPt?: number; szMixed?: boolean; szUnresolved?: boolean; szHalfPtValues?: number[]; firstLineTwips?: number };
}

/** 单文件处理覆盖。"已处理"不等于"要求已全部识别"。 */
export interface SourceCoverage {
  sourceId: string;
  totalPages?: number;
  processedPages?: number;
  failedPages?: Array<{ page: number; reason: string }>;
  /** 逐页待复核缺口（空文本页：空白或扫描无法区分），部分扫描不得判为完整解析 */
  reviewPages?: Array<{ page: number; reason: string }>;
  /** 截断缺口（PDF maxPages / DOCX 条目上限等），不得静默 */
  truncation?: { limit: number; actual: number; unit: string };
  blocksTotal: number;
  /** 无法解析的区域说明 */
  unparsedRegions?: string[];
}

export interface RequirementSourceRef {
  documentId: string;
  blockId: string;
  /** 原文逐字引用，校验时必须在对应块文本中可检索 */
  quote: string;
  page?: number;
  section?: string;
}

/** 字段级内容一致性校验（数字/单位/日期/字号可确定项；语义与强制性无依据时 unverifiable）。 */
export interface ContentCheck {
  field: string;
  status: ContentCheckStatus;
  detail?: string;
}

/** 要求项。一段多义务必须拆多条，各自指向原文。 */
export interface Requirement {
  id: string;
  category: RequirementCategory;
  /** 检查对象，如 body.font_size / submission.deadline */
  subject: string;
  operator: RequirementOperator;
  value?: string | number | boolean;
  unit?: string;
  /** 适用范围，如 technical_response.body */
  scope?: string;
  strength: RequirementStrength;
  origin: RequirementOrigin;
  source: RequirementSourceRef;
  /** 来源锚点+引文已核验（与内容确认分离，审查问题 2） */
  sourceVerified: boolean;
  /** 字段级内容一致性校验明细 */
  contentChecks: ContentCheck[];
  extractionStatus: ExtractionStatus;
  /** 组合条件/例外的父子关系 */
  parentId?: string;
  /** 跨文件关联（同一要求出现在表格/附录/补遗） */
  relatedIds?: string[];
  conflictIds?: string[];
  /** 版本关系：仅明确修改依据可 supersede（见 merge 规则） */
  supersedes?: string;
  supersededBy?: string;
  /** 自然语言描述（custom 操作符时承载语义） */
  description?: string;
  verification: {
    method: VerificationMethod;
    status: VerificationStatus;
  };
}

/** 冲突组：无明确依据时双方保留，不自动覆盖。 */
export interface ConflictGroup {
  id: string;
  requirementIds: string[];
  reason: string;
  resolution: ConflictResolution;
  /** superseded_with_evidence 时必填依据引用 */
  evidence?: RequirementSourceRef;
}

/** 逐项验证结果。文件/要求变更后关联结果失效重验。 */
export interface VerificationResult {
  requirementId: string;
  method: VerificationMethod;
  status: VerificationStatus;
  /** 产物锚点（检查的是哪个交付文件的哪个位置） */
  artifactAnchor?: BlockAnchor & { artifactPath?: string };
  measuredValue?: string | number | boolean;
  limitation?: string;
  toolVersion?: string;
  checkedAt: number;
  /** 关联产物/要求的内容哈希，变更即失效 */
  bindingHash?: string;
}

/** 任务 observable 状态：不可重试错误/超时/部分完成/重试均可见。 */
export interface TaskError {
  stage: RequirementsTaskStage;
  errorClass: RequirementsErrorClass;
  message: string;
  retryable: boolean;
  sourceId?: string;
  requirementId?: string;
}

export interface RequirementsTask {
  taskId: string;
  schemaVersion: number;
  docxEvidenceVersion?: number;
  /** 未解决修改单独保存，不能覆盖最后一次已核验的值。 */
  reviewUpdates?: Requirement[];
  /** 迁移时存在的旧要求 ID；全部按当前语义重新提交确认（或显式全量替换）后才清除迁移提示。 */
  migrationPendingIds?: string[];
  /** 单调递增，候选出队或重建后仍保留。 */
  lastCandidateRevision?: number;
  status: RequirementsTaskStatus;
  /** 任务工作区绝对路径（cwd/.office-requirements/<taskId>） */
  workspacePath: string;
  documents: SourceDocument[];
  createdAt: number;
  updatedAt: number;
  retryCount: number;
  /** 台账版本：每次提交递增；replace 模式须 expectedVersion 匹配（审查问题 4） */
  ledgerVersion: number;
  errors: TaskError[];
}

/** 台账 + 覆盖 + 冲突 + 验证的组装报告（report 阶段产物）。 */
export interface RequirementsTaskReport {
  task: RequirementsTask;
  coverage: SourceCoverage[];
  requirementStats: {
    total: number;
    byStatus: Record<ExtractionStatus, number>;
    byCategory: Partial<Record<RequirementCategory, number>>;
    mandatoryConfirmed: number;
    /** 已被替代的历史要求数（不计入现行统计） */
    superseded?: number;
  };
  conflicts: ConflictGroup[];
  /** 待人工确认项（模糊/缺依据/OCR 待复核） */
  needsReview: Array<{ requirementId?: string; sourceId?: string; reason: string }>;
  verificationSummary: {
    checked: number;
    passed: number;
    failed: number;
    needsReview: number;
    uncheckable: number;
    notApplicable: number;
    notChecked: number;
  };
  /** 能力边界声明：实际工具与限制，随报告交付 */
  toolLimitations: string[];
  /** 交付门（P2.0d）：failed 的 mandatory confirmed 要求阻止交付；缺口允许带缺口交付但须展示 */
  deliveryGate?: {
    blocked: boolean;
    reasons: string[];
    gaps: string[];
    /** 结果失效须重新回验（失效结果不计入有效通过统计） */
    reverifyRequired?: boolean;
    /** 回验绑定哈希（产物+要求+模板+规则版本+验证器版本）；不匹配=结果失效 */
    bindingHash?: string;
    stale?: boolean;
  };
}

/** 任务入口请求（extract → validate → merge → report 调度）。 */
export interface RequirementsTaskRequest {
  /** 来源文件清单：路径 + 用户指定角色（可缺省为 unknown） */
  sources: Array<{ path: string; role?: SourceDocumentRole }>;
  /** 显式提及但缺失的附件名 */
  missingAttachments?: string[];
  /** 用户指定的版本关系（补遗 → 原条款），仅明确依据 */
  versionRelations?: Array<{ addendumPath: string; supersedesQuote?: string; basis: string }>;
  /** 任务工作区根（会话 cwd）；缺省由主进程解析 */
  cwd?: string;
  /** 幂等键：同键重复提交返回既有任务 */
  idempotencyKey?: string;
}

/**
 * 补遗版本关系（任务数据，持久化后每次提交重新核验）。
 * 依据通道：evidence 引文可核验；userConfirmed 仅供主进程可信交互通道使用，
 * MCP 工具面不接受模型自填（审查问题 1）。
 */
export interface VersionRelation {
  addendumRequirementId: string;
  supersedesRequirementId: string;
  basis: string;
  evidence?: RequirementSourceRef;
  /** 仅可信内部通道可置位；MCP 入口强制剥离 */
  userConfirmed?: boolean;
  /**
   * 确认时的条款内容指纹（审查 A）：用户确认时主进程计算并随关系持久化。
   * 下次提交重算双方条款指纹，不一致则旧确认失效（条款已更新，需重新确认）。
   */
  confirmedFingerprint?: string;
}

/** 待用户确认的补遗关系（产品侧确认卡片数据源）。 */
export interface PendingRelationConfirmation {
  taskId: string;
  /** 关系键：addendumRequirementId→supersedesRequirementId */
  relationKey: string;
  relation: VersionRelation;
  /** 展示用：被替代条款与补遗条款的原文引文 */
  supersededQuote: string;
  addendumQuote: string;
  createdAt: number;
  /**
   * 候选版本号（审查 A）：该关系的实质内容变化即递增，防止 A→B→A 的旧卡片再次生效。
   * 主进程生成；确认时回传并重算比对，不一致则拒绝。
   */
  candidateRevision?: number;
  /**
   * 候选内容指纹（审查 A）：双方条款 ID、subject/operator/value/unit、来源文件哈希、
   * 块位置、引文、补遗依据、强制性、范围等的确定性 SHA-256（固定字段序，不依赖对象插入序）。
   * 主进程生成；渲染层只回传，不得自造。
   */
  fingerprint?: string;
}

/** 版本化确认请求（审查 A）：渲染层点击时回传候选版本+指纹，主进程重读重算后比对。 */
export interface VersionedConfirmationRequest {
  cwd: string;
  taskId: string;
  relationKey: string;
  decision: import('./constants').ConfirmationDecision;
  candidateRevision?: number;
  fingerprint?: string;
}

/** 回验绑定（产物+要求+模板+验证器+schema 版本哈希；任一变化→结果失效）。 */
export interface VerifyBinding {
  bindingHash: string;
  artifactPath: string;
  templatePath?: string;
  checkedAt: number;
  /** 上次回验的产物解析缺口（产物变化后为历史事实，待重验，不冒充当前状态） */
  parseGaps?: string[];
}

/** 确认决定记录（与台账同快照原子提交；首决定生效，同决定幂等，反决定拒绝）。 */
export interface RelationDecisionRecord {
  relationKey: string;
  decision: ConfirmationDecision;
  decidedAt: number;
  candidateRevision?: number;
  fingerprint?: string;
  evidenceFingerprint?: string;
}

/** 模型/规则提出的要求（validate 阶段输入）：校验状态字段由确定性校验填写，模型不得自填。 */
export interface ProposedRequirement extends Omit<Requirement, 'extractionStatus' | 'verification' | 'sourceVerified' | 'contentChecks'> {
  extractionStatus?: 'proposed';
}