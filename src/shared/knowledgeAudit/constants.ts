/**
 * 入云前本地知识审计 — 共享常量、类型与 IPC 通道定义。
 *
 * 此文件同时被主进程（src/main）和渲染进程（src/renderer）引用，
 * 定位类似 src/shared/tianwen/constants.ts。
 *
 * 安全边界（开发方案 §3/§4）：
 * - 检测完成并经用户选择前，不得调用天问上传接口；
 * - 检测阶段不访问天问知识检索（/knowledge-search）；
 * - 天问上传只允许由主进程 knowledgeAuditCoordinator 执行。
 */

// ---------------------------------------------------------------------------
// IPC 通道
// ---------------------------------------------------------------------------

/**
 * 本地知识审计 IPC 通道枚举。
 *
 * 渲染进程通过 window.electron.knowledgeAudit.* 调用，主进程在
 * src/main/ipcHandlers/knowledgeAudit/handlers.ts 注册对应的 ipcMain.handle。
 */
export const KnowledgeAuditIpc = {
  /** 提交单个文件进入本地审计（返回 jobId）。 */
  Submit: 'knowledgeAudit:submit',
  /** 批量提交文件进入本地审计（返回 batchId + jobIds）。 */
  SubmitBatch: 'knowledgeAudit:submitBatch',
  /** 列出审计任务（可按 batchId 过滤）。 */
  List: 'knowledgeAudit:list',
  /** 查询单个任务详情（含关系与证据）。 */
  Get: 'knowledgeAudit:get',
  /** 用户对某条关系做出确认决策。 */
  Resolve: 'knowledgeAudit:resolve',
  /** 更新批次中各文件的上传勾选状态。 */
  SelectUploads: 'knowledgeAudit:selectUploads',
  /** 上传用户选中的文件到天问（主进程放行校验后执行）。 */
  UploadSelected: 'knowledgeAudit:uploadSelected',
  /** 将检查通过且选中的文件加入本地知识库，不上传天问。 */
  AddToLocal: 'knowledgeAudit:addToLocal',
  /** 重试失败的任务。 */
  Retry: 'knowledgeAudit:retry',
  /** 取消任务或批次。 */
  Cancel: 'knowledgeAudit:cancel',
  /** 删除任务及其全部本地痕迹（本地入库列表的“删除”）。 */
  DeleteJob: 'knowledgeAudit:deleteJob',
  /** 覆盖重传：本地内容已更新、天问端是旧版的文档，重检后上传并替换天问端旧文档。 */
  ReuploadStale: 'knowledgeAudit:reuploadStale',
  /** 删除解析的本地配套：云端解析被删后清绑定，任务回可放行态，检测事实与冲突记录保留。 */
  ResetCloudBinding: 'knowledgeAudit:resetCloudBinding',
  /** 主进程 → 渲染进程的状态变更推送。 */
  Changed: 'knowledgeAudit:changed',
} as const;
export type KnowledgeAuditIpc = (typeof KnowledgeAuditIpc)[keyof typeof KnowledgeAuditIpc];

/**
 * 文档文件名归一化（NFC + 去首尾空白 + 小写）。
 * 本地文档与天问云端文档按名配对/收编的统一口径，主进程与渲染层共用。
 */
export const normalizeKnowledgeDocName = (name: string): string =>
  name.normalize('NFC').trim().toLowerCase();

// ---------------------------------------------------------------------------
// 状态机（开发方案 §12）
// ---------------------------------------------------------------------------

/**
 * 审计任务状态。
 *
 * 流转：pending → hashing → parsing → extracting → extracted →
 * comparing → awaiting_review（存在冲突/版本/不确定）→ ready_for_selection →
 * uploading → uploaded / partially_uploaded。
 *
 * 无冲突时可从 comparing 直接进入 ready_for_selection，但不能自动上传。
 * extracted 表示事实已提取、等待批次统一比较（供进度按已提取文档数推进）。
 */
export const KnowledgeAuditStatus = {
  Pending: 'pending',
  Hashing: 'hashing',
  Parsing: 'parsing',
  Extracting: 'extracting',
  Extracted: 'extracted',
  Comparing: 'comparing',
  AwaitingReview: 'awaiting_review',
  ReadyForSelection: 'ready_for_selection',
  Uploading: 'uploading',
  Uploaded: 'uploaded',
  PartiallyUploaded: 'partially_uploaded',
  Failed: 'failed',
  Cancelled: 'cancelled',
} as const;
export type KnowledgeAuditStatus = (typeof KnowledgeAuditStatus)[keyof typeof KnowledgeAuditStatus];

// ---------------------------------------------------------------------------
// 关系类型（开发方案 §10）
// ---------------------------------------------------------------------------

/**
 * 新旧知识关系（开发方案 §10.1）。
 *
 * 阻断策略：
 * - same_fact / supports / complements / related：不阻断；
 * - contradicts / supersedes / duplicate：阻断并请求确认；
 * - uncertain：缺少时间、范围或证据，置信度 >= 0.65 时阻断。
 */
export const KnowledgeRelationType = {
  /** 同一事实：主体、属性相同且归一化后取值一致（文件哈希相同时置信 1.0），不阻断。 */
  SameFact: 'same_fact',
  /** 相互佐证：方向一致、互为印证（规则裁决器不产出，保留给模型结构化裁决输出），不阻断。 */
  Supports: 'supports',
  /** 互补：主体相同属性不同，或取值不兼容但适用范围不重叠，视为不同侧面描述，不阻断。 */
  Complements: 'complements',
  /** 仅主题相关：主体不同，只在实体/关键词层面有关联，取值不可比较，不阻断。 */
  Related: 'related',
  /** 冲突：主体、属性、适用范围一致，取值不兼容或状态极性相反；需双边原文证据，缺少证据降级 uncertain → 阻断。 */
  Contradicts: 'contradicts',
  /**
   * 文档重复：不同路径下整文件内容完全相同（SHA-256 一致）。
   * 不是事实级冲突，而是文档级重复；一对文档只生成一条，阻断并请用户选择保留哪份。
   */
  Duplicate: 'duplicate',
  /** 版本演进：出现替代/修订信号或有效期不重叠，新版本取代旧版本；需双边原文证据，缺少证据降级 uncertain → 阻断。 */
  Supersedes: 'supersedes',
  /** 存疑：范围、时间或证据不足无法判定；置信度 >= 0.65 时阻断并请求确认，低于则只保留检测记录。 */
  Uncertain: 'uncertain',
} as const;
export type KnowledgeRelationType = (typeof KnowledgeRelationType)[keyof typeof KnowledgeRelationType];

/** 阻断上传、需要用户处理的关系集合。 */
export const BLOCKING_RELATION_TYPES: readonly KnowledgeRelationType[] = [
  KnowledgeRelationType.Contradicts,
  KnowledgeRelationType.Supersedes,
  KnowledgeRelationType.Duplicate,
];

/** 事实状态信号（提取器写入、裁决器消费）。 */
export const KnowledgeClaimStatusSignal = {
  /** 版本演进信号词（替代/修订/以本版本为准）。 */
  VersionSignal: 'version_signal',
} as const;
export type KnowledgeClaimStatusSignal =
  (typeof KnowledgeClaimStatusSignal)[keyof typeof KnowledgeClaimStatusSignal];

/**
 * 判断某条关系当前是否阻断上传（开发方案 §10.1/§10.5）。
 *
 * - contradicts / supersedes / duplicate：始终阻断；
 * - uncertain：置信度 >= 0.65 时阻断并请求确认，低于则只保留检测记录。
 */
export function isBlockingRelation(
  relationType: KnowledgeRelationType,
  confidence: number,
): boolean {
  if (
    relationType === KnowledgeRelationType.Contradicts
    || relationType === KnowledgeRelationType.Supersedes
    || relationType === KnowledgeRelationType.Duplicate
  ) {
    return true;
  }
  if (relationType === KnowledgeRelationType.Uncertain) {
    return confidence >= KNOWLEDGE_AUDIT_CONFIDENCE.possibleThreshold;
  }
  return false;
}

// ---------------------------------------------------------------------------
// 枚举常量
// ---------------------------------------------------------------------------

/** 候选文件来源。 */
export const KnowledgeAuditSourceType = {
  Manual: 'manual',
  AgentGenerated: 'agent_generated',
  AgentModified: 'agent_modified',
} as const;
export type KnowledgeAuditSourceType = (typeof KnowledgeAuditSourceType)[keyof typeof KnowledgeAuditSourceType];

/** 事实提取方式。 */
export const KnowledgeExtractionMode = {
  Rules: 'rules',
  Model: 'model',
  Hybrid: 'hybrid',
} as const;
export type KnowledgeExtractionMode = (typeof KnowledgeExtractionMode)[keyof typeof KnowledgeExtractionMode];

/** 事实极性（肯定/否定/未知）。 */
export const KnowledgeClaimPolarity = {
  Positive: 'positive',
  Negative: 'negative',
  Unknown: 'unknown',
} as const;
export type KnowledgeClaimPolarity = (typeof KnowledgeClaimPolarity)[keyof typeof KnowledgeClaimPolarity];

/** 证据来源位置。 */
export const KnowledgeEvidenceType = {
  Body: 'body',
  Table: 'table',
  Header: 'header',
  Footer: 'footer',
} as const;
export type KnowledgeEvidenceType = (typeof KnowledgeEvidenceType)[keyof typeof KnowledgeEvidenceType];

/** 用户对冲突关系的决策动作（开发方案 §11.2/§11.3）。 */
export const KnowledgeDecisionAction = {
  Approved: 'approved',
  SupersedesOld: 'supersedes_old',
  KeepBoth: 'keep_both',
  DifferentScope: 'different_scope',
  OverrideWarning: 'override_warning',
  Excluded: 'excluded',
} as const;
export type KnowledgeDecisionAction = (typeof KnowledgeDecisionAction)[keyof typeof KnowledgeDecisionAction];

/** 裁决器输出的推荐动作。 */
export const KnowledgeJudgeRecommendation = {
  None: 'none',
  RequestConfirmation: 'request_confirmation',
  SuggestSupersedes: 'suggest_supersedes',
} as const;
export type KnowledgeJudgeRecommendation =
  (typeof KnowledgeJudgeRecommendation)[keyof typeof KnowledgeJudgeRecommendation];

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

/** 审计任务错误码（落库 error_code，UI 按 code 展示 i18n 文案）。 */
export const KnowledgeAuditErrorCode = {
  LocalAdmissionFailed: 'local_admission_failed',
  FileMissing: 'file_missing',
  FileTooLarge: 'file_too_large',
  UnsupportedFormat: 'unsupported_format',
  ParseFailed: 'parse_failed',
  ScannedPdf: 'scanned_pdf',
  ParseTimeout: 'parse_timeout',
  HashChanged: 'hash_changed',
  ModelUnavailable: 'model_unavailable',
  ModelBadJson: 'model_bad_json',
  BatchTooLarge: 'batch_too_large',
  TianwenNotConfigured: 'tianwen_not_configured',
  TianwenUploadFailed: 'tianwen_upload_failed',
  NotReadyForUpload: 'not_ready_for_upload',
  UnresolvedConflict: 'unresolved_conflict',
  BatchNotFound: 'batch_not_found',
  JobNotFound: 'job_not_found',
  RelationNotFound: 'relation_not_found',
  InvalidDecision: 'invalid_decision',
  Internal: 'internal',
} as const;
export type KnowledgeAuditErrorCode = (typeof KnowledgeAuditErrorCode)[keyof typeof KnowledgeAuditErrorCode];

// ---------------------------------------------------------------------------
// 解析与提取参数（开发方案 §5.2/§7.4/§9.3/§10.5）
// ---------------------------------------------------------------------------

/** 临时段落窗口参数（只控制模型输入和资源占用，不是天问切片配置）。 */
export const KNOWLEDGE_AUDIT_WINDOW_LIMITS = {
  targetWindowChars: 2000,
  maxWindowChars: 3500,
  windowOverlapChars: 150,
  maxWindowsPerDocument: 80,
  maxClaimsPerDocument: 50,
} as const;

/** 解析安全限制（防压缩炸弹、超大表格与主进程阻塞）。 */
export const KNOWLEDGE_AUDIT_PARSE_LIMITS = {
  // 50 MB：天问云端默认 MAX_FILE_SIZE_MB 上限（与本地解析保持一致，避免本地通过、云端拒收）。
  maxFileBytes: 50 * 1024 * 1024,
  maxParsedCharacters: 500_000,
  maxSpreadsheetCells: 100_000,
  maxPdfPages: 300,
  maxOfficeXmlEntries: 10_000,
  maxBatchFiles: 200,
} as const;

/** 候选比较预算（超出时标记“检测范围已截断”）。 */
export const KNOWLEDGE_AUDIT_CANDIDATE_BUDGETS = {
  maxHistoryDocumentsPerNewDocument: 20,
  maxCandidateClaimsPerClaim: 10,
  maxClaimPairsPerDocumentPair: 20,
  maxJudgmentPairsPerBatch: 100,
  /** 模型结构化裁决调用上限（每批，只裁规则拿不准的候选对）。 */
  maxModelJudgmentsPerBatch: 20,
} as const;

/** 置信度策略阈值（开发方案 §10.5）。 */
export const KNOWLEDGE_AUDIT_CONFIDENCE = {
  highThreshold: 0.85,
  possibleThreshold: 0.65,
} as const;

/**
 * 审计阶段的模型调用并发上限（提取 / 裁决共用）。
 * 固定 4，与 docClassify/core/llm.ts 的 DEFAULT_CONCURRENCY 口径一致：
 * 单批次的提取与裁决各自受限并发跑，且全局执行队列一次只跑一个批次，
 * 在途模型调用数因此始终有界。
 */
export const KNOWLEDGE_AUDIT_MODEL_CONCURRENCY = 4;

/** MVP 本地可解析扩展名（小写）。 */
export const KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS = [
  'txt',
  'md',
  'markdown',
  'csv',
  'xlsx',
  'docx',
  'pdf',
  'html',
  'htm',
  'pptx',
] as const;

/** 阻断自动判定的旧版 Office 扩展名（提示转换格式）。 */
export const KNOWLEDGE_AUDIT_BLOCKED_EXTENSIONS = ['doc', 'ppt', 'xls'] as const;

/**
 * 知识审计流水线可以上传到天问云端的扩展名（小写）——「天问上传门禁」的白名单。
 *
 * 口径 = 天问前端 `DEFAULT_VALID_TYPES` ∩ 本仓库 `KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS`，
 * 即 `pdf txt md markdown docx pptx csv xlsx`。被排除的类别：
 * - `html`/`htm`：NextWork 本地解析支持（见 `KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS`），
 *   但天问不接受，上传前必须丢弃；
 * - `doc`/`ppt`/`xls`：NextWork 已阻断的旧版 Office 格式（见 `KNOWLEDGE_AUDIT_BLOCKED_EXTENSIONS`）；
 * - 天问前端允许、NextWork 本地不解析的二进制（图片/音频/CAD 等，见 `DEFAULT_VALID_TYPES`）。
 *
 * 注意：此集合**有意**不同于 `TIANWEN_AUTO_UPLOAD_EXTENSIONS`
 * （`src/shared/tianwen/constants.ts`，自动上传路径）与 `KB_UPLOAD_EXTENSIONS`
 * （`src/main/ipcHandlers/tianwen/handlers.ts`，文件选择器路径）——它们服务别的入口，
 * 不承担知识审计的上传门禁语义。
 */
export const KNOWLEDGE_AUDIT_UPLOADABLE_EXTENSIONS = [
  'pdf',
  'txt',
  'md',
  'markdown',
  'docx',
  'pptx',
  'csv',
  'xlsx',
] as const;

/** 解析器版本（缓存失效判断用）。 */
export const KNOWLEDGE_AUDIT_PARSER_VERSION = '1';

// ---------------------------------------------------------------------------
// 本地解析结果（开发方案 §7.1）
// ---------------------------------------------------------------------------

/** 文档章节（标题切分，指向 text 的字符偏移）。 */
export interface LocalDocumentSection {
  /** 章节标题；正文开头无标题段为 undefined。 */
  title?: string;
  /** 标题层级；无标题引导段为 0。 */
  level: number;
  /** 在 LocalParsedDocument.text 内的起始偏移。 */
  startOffset: number;
  /** 在 LocalParsedDocument.text 内的结束偏移（不含）。 */
  endOffset: number;
}

/** 文档表格（独立结构，作为表格证据来源）。 */
export interface LocalDocumentTable {
  /** 表格名称（如“表1 超时配置”）；缺省 undefined。 */
  name?: string;
  /** 表格所在章节标题。 */
  sectionTitle?: string;
  /** 表头单元格（可为空数组）。 */
  headers: string[];
  /** 数据行。 */
  rows: string[][];
}

/** 统一本地解析结果。 */
export interface LocalParsedDocument {
  fileId: string;
  filePath: string;
  fileName: string;
  fileHash: string;
  extension: string;
  mimeType: string;
  title?: string;
  text: string;
  sections: LocalDocumentSection[];
  tables: LocalDocumentTable[];
  pageCount?: number;
  /** 可供检测的内容覆盖率（0~1）。覆盖率过低时不得输出“无冲突”结论。 */
  parseCoverage: number;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// 摘要、事实与证据模型（开发方案 §8）
// ---------------------------------------------------------------------------

/** 文档知识实体。 */
export interface LocalKnowledgeEntity {
  name: string;
  /** 实体类型（产品/项目/系统/部门/合同等，粗分类）。 */
  type?: string;
}

/** 原文证据片段（只保存被事实引用的关键片段）。 */
export interface LocalKnowledgeEvidence {
  evidenceId: string;
  fileId: string;
  sectionTitle?: string;
  pageNumber?: number;
  paragraphIndex?: number;
  tableName?: string;
  cellRange?: string;
  startOffset?: number;
  endOffset?: number;
  text: string;
  evidenceType: KnowledgeEvidenceType;
}

/** 结构化事实。 */
export interface LocalKnowledgeClaim {
  claimId: string;
  subject: string;
  predicate: string;
  value: string | number | boolean | null;
  normalizedValue?: string | number | boolean | null;
  unit?: string;
  scope?: string[];
  effectiveFrom?: string;
  effectiveTo?: string;
  polarity: KnowledgeClaimPolarity;
  status?: string;
  evidence: LocalKnowledgeEvidence[];
  confidence: number;
}

/** 文档知识对象（摘要 + 关键词 + 实体 + 事实）。 */
export interface LocalDocumentKnowledge {
  fileId: string;
  summary: string;
  keywords: string[];
  entities: LocalKnowledgeEntity[];
  claims: LocalKnowledgeClaim[];
  extractionMode: KnowledgeExtractionMode;
  extractionConfidence: number;
  extractedAt: number;
}

// ---------------------------------------------------------------------------
// 用户决策（开发方案 §11.3）
// ---------------------------------------------------------------------------

/** 上传决策记录。 */
export interface LocalUploadDecision {
  decisionId: string;
  jobId: string;
  fileId: string;
  selected: boolean;
  action: KnowledgeDecisionAction;
  relatedFileIds: string[];
  comment?: string;
  decidedAt: number;
}

// ---------------------------------------------------------------------------
// IPC 载荷类型
// ---------------------------------------------------------------------------

/** 提交审计的入参。 */
export interface KnowledgeAuditSubmitBatchRequest {
  filePaths: string[];
  sourceType: KnowledgeAuditSourceType;
  /**
   * 用户显式要求"现在就重检这份文件"：跳过更新与判重两道静默闸，一定建检测任务。
   *
   * 用在两个入口：覆盖重传（点「解析」），以及上传门禁报 HashChanged 后前端自动
   * 重新送检。知识库不存副本后，"来源路径"就是文档身份，源内容变了再提交会被
   * 更新分支静默消化；没有这个信号，重新送检永远拿不到可放行的检测任务。
   */
  force?: boolean;
}

/** 提交审计的返回。 */
export interface KnowledgeAuditSubmitBatchResponse {
  /** Empty when every input was skipped and no batch was created. */
  batchId: string;
  jobIds: string[];
  /** Same-path sources whose content is unchanged and still present in local knowledge. */
  skippedCount?: number;
  /**
   * Submissions resolved by the document-update semantics: the file matched an
   * admitted document's source and arrived with newer content, so the library
   * copy and facts are refreshed silently instead of creating audit jobs.
   * The Tianwen cloud is never touched; overwriting waits for the user's Parse.
   */
  updatedCount?: number;
  /** Unsupported inputs ignored silently before task creation. */
  ignoredCount?: number;
  /**
   * Files above the upload size limit, ignored silently before task creation
   * (the Tianwen upload gate applies even when auto conflict check is off).
   */
  oversizedCount?: number;
}

/** Which documents to retain in a conflict; exclusion applies only to pending admission records. */
export const KnowledgeConflictKeepChoice = {
  A: 'a',
  B: 'b',
  Both: 'both',
  None: 'none',
} as const;
export type KnowledgeConflictKeepChoice = typeof KnowledgeConflictKeepChoice[keyof typeof KnowledgeConflictKeepChoice];

/** 关系决策入参（Resolve）。 */
export interface KnowledgeAuditResolveRequest {
  relationId: string;
  action: Exclude<KnowledgeDecisionAction, typeof KnowledgeDecisionAction.Approved>;
  /** Atomic keep/exclude decision; supersedes the legacy mutable upload selection. */
  choice?: KnowledgeConflictKeepChoice;
  comment?: string;
}

/** 上传集合入参（SelectUploads / UploadSelected 共用形状）。 */
export interface KnowledgeAuditUploadSelectionRequest {
  batchId: string;
  fileIds: string[];
}

/** 证据的渲染视图（截断后的展示形态）。 */
export interface KnowledgeEvidenceView {
  text: string;
  sectionTitle?: string;
  pageNumber?: number;
  tableName?: string;
  cellRange?: string;
}

/** 关系的渲染视图（冲突确认卡片数据）。 */
export interface KnowledgeRelationView {
  relationId: string;
  /** 新文档所属 jobId。 */
  jobId: string;
  /** 新文档文件名。 */
  leftFileName: string;
  /** 对侧：批次内任务 ID（本批次文档）或历史文档 ID。 */
  rightJobId?: string;
  /** 对侧文档文件名（历史文档时与 rightJobId 无关）。 */
  rightFileName: string;
  /** 对侧是否为本地历史缓存文档。 */
  rightIsHistory: boolean;
  relationType: KnowledgeRelationType;
  confidence: number;
  subject: string;
  predicate: string;
  leftValue?: string;
  rightValue?: string;
  scopeOverlap?: boolean;
  timeOverlap?: 'yes' | 'no' | 'uncertain';
  reason?: string;
  recommendation: KnowledgeJudgeRecommendation;
  leftEvidence: KnowledgeEvidenceView[];
  rightEvidence: KnowledgeEvidenceView[];
  /** 用户是否已处理。 */
  resolved: boolean;
  resolvedAction?: KnowledgeDecisionAction;
  /** Present when the relation was resolved through the atomic keep/exclude flow. */
  keepChoice?: KnowledgeConflictKeepChoice;
}

/** The conflict inbox excludes checked files already admitted to the local directory. */
export function isKnowledgeAuditInboxJob(
  job: Pick<KnowledgeAuditJobView, 'status' | 'uploaded' | 'localDocumentId' | 'errorCode'>,
): boolean {
  return !job.uploaded
    && job.status !== KnowledgeAuditStatus.Cancelled
    && job.errorCode !== KnowledgeAuditErrorCode.UnsupportedFormat
    && !job.localDocumentId;
}

/** 审计任务的列表项。 */
export interface KnowledgeAuditJobView {
  /** Stable link to the admitted local copy, independent of file renaming. */
  localDocumentId?: string;
  jobId: string;
  batchId: string;
  fileName: string;
  sourceType: KnowledgeAuditSourceType;
  status: KnowledgeAuditStatus;
  parseCoverage?: number;
  /** 是否存在未处理的阻断关系。 */
  hasUnresolvedBlocking: boolean;
  selected: boolean;
  uploaded: boolean;
  tianwenDocumentId?: string;
  /**
   * 天问端内容已落后于本地：库内副本内容更新过、但云端还是上传时的旧版本。
   * 覆盖重传（ReuploadStale）以该标记为入口，上传即删除云端旧文档。
   */
  stale?: boolean;
  /**
   * 不同步状态下事实行结转的云端旧文档句柄（含外部途径上传后收编的绑定）。
   * 供文档列表把本地文档与它对应的云端旧行配对成一条；与 stale 同现。
   */
  staleTianwenDocumentId?: string;
  /** 检测范围因预算或覆盖率被截断，结果可能不完整（开发方案 §9.3）。 */
  detectionTruncated?: boolean;
  errorCode?: string;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

/** 任务详情（Get 返回）。 */
export interface KnowledgeAuditJobDetail extends KnowledgeAuditJobView {
  relations: KnowledgeRelationView[];
}

/** 上传结果条目。 */
export interface KnowledgeUploadResultItem {
  fileId: string;
  ok: boolean;
  /** 上传成功时的天问 documentId。 */
  documentId?: string;
  /** 天判定为重复文件时视为成功复用。 */
  reused?: boolean;
  /** 本地入库尊重用户删除而正常跳过；ok 为 true，但不计为成功添加。 */
  skipped?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

/** UploadSelected 返回。 */
export interface KnowledgeUploadBatchResult {
  batchId: string;
  results: KnowledgeUploadResultItem[];
}

/** 覆盖重传每条文档的终态。 */
export const KnowledgeStaleReuploadState = {
  /** 已上传新内容并替换了天问端旧文档。 */
  Uploaded: 'uploaded',
  /** 重检发现待处理冲突，已留在冲突检查里，处理后再点一次即可。 */
  NeedsReview: 'needs_review',
  /** 配置、文件或网络原因失败。 */
  Failed: 'failed',
} as const;
export type KnowledgeStaleReuploadState = (typeof KnowledgeStaleReuploadState)[keyof typeof KnowledgeStaleReuploadState];

/** 覆盖重传单条结果。 */
export interface KnowledgeStaleReuploadResultItem {
  filePath: string;
  state: KnowledgeStaleReuploadState;
  ok: boolean;
  message?: string;
}

/** 覆盖重传（ReuploadStale）返回。 */
export interface KnowledgeStaleReuploadResponse {
  results: KnowledgeStaleReuploadResultItem[];
}

/** 删除解析后的绑定重置（ResetCloudBinding）请求：tianwenDocumentId 是刚删掉的云端文档 id。 */
export interface KnowledgeResetCloudBindingRequest {
  tianwenDocumentId: string;
}

/** 绑定重置返回：受影响的任务 id（含与该云文档绑定的同内容兄弟记录）。 */
export interface KnowledgeResetCloudBindingResponse {
  affectedJobs: string[];
}

/** 主进程 → 渲染进程变更推送载荷。 */
export interface KnowledgeAuditChangedEvent {
  jobId?: string;
  batchId?: string;
  status?: KnowledgeAuditStatus;
}

/** IPC 调用的统一错误返回形状（与 tianwen handlers 的失败形态对齐）。 */
export interface KnowledgeAuditError {
  code: KnowledgeAuditErrorCode;
  message: string;
}
