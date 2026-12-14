// 2026-11-04：shared/activity 的类型 import 已随签到 / StartupCredit 活动体系整体删除
//（activity 命名空间从 preload 摘除）。
import type { OpenClawSessionPatch } from '../../common/openclawSession';
import type { DistillationApi, InitialProfile } from '../../shared/agentDistillation/contracts';
import type { AppUpdateActiveWorkloads, AppUpdateCheckResult, AppUpdateRuntimeState } from '../../shared/appUpdate/constants';
import type { MarkdownFileBridge } from '../../shared/artifactPreview/markdownEditing';
import type {
  AsrTranscribeAudioRequest,
  AsrTranscribeAudioResult,
  VolcAsrCancelRequest,
  VolcAsrErrorEvent,
  VolcAsrFinishRequest,
  VolcAsrRealtimeFinishResult,
  VolcAsrRealtimeStartResult,
  VolcAsrSendAudioRequest,
  VolcAsrTextEvent,
} from '../../shared/asr/constants';
import type {
  AuthLifecycleEvent,
  AuthLoginResult,
  AuthLogoutOptions,
  AuthRefreshOutcome,
  AuthSessionChangedEvent,
  AuthSessionStatus,
} from '../../shared/auth/constants';
import type { BrandMigrationBridge } from '../../shared/branding/migration';
import type {
  BrowserCredentialAvailabilityResponse,
  BrowserCredentialDeleteRequest,
  BrowserCredentialListResponse,
  BrowserCredentialMutationResponse,
  BrowserCredentialSaveRequest,
} from '../../shared/browserCredentials/constants';
import type {
  AgentBrowserCredentialSavePromptRequest,
  AgentBrowserHostMenuRequest,
  AgentBrowserHostMenuResponse,
  AgentBrowserHostNavigateRequest,
  AgentBrowserHostPageRequest,
  AgentBrowserHostRequest,
  AgentBrowserHostResponse,
  AgentBrowserHostSetViewRequest,
  AgentBrowserHostStateEvent,
  AgentBrowserHostZoomRequest,
  BrowserDiagnosticResult,
  BrowserRuntimeProfile,
} from '../../shared/browserWebAccess/constants';
import type {
  ForceExitDialogEvent,
  KickOfflineEvent,
} from '../../shared/commandDispatcher/constants';
import type {
  BrowserAnnotationRect,
  BrowserAnnotationScreenshotRef,
  CoworkBrowserAnnotationMessageBatch,
} from '../../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortRequest,
  CoworkBtwAbortResponse,
  CoworkBtwEntry,
  CoworkBtwSubmitRequest,
  CoworkBtwSubmitResponse,
} from '../../shared/cowork/btw';
import type {
  CoworkActivityEvent,
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkSessionsChangedPayload,
} from '../../shared/cowork/constants';
import type {
  DataMigrationBackupResult,
  DataMigrationLastRestoreResponse,
  DataMigrationRestoreScheduleResult,
} from '../../shared/dataMigration/constants';
import type { DingtalkDiagnosticsResult } from '../../shared/diagnostics/constants';
import type {
  DocClassifyResult,
  LocalKbAddResult,
  LocalKbModelConfigStatus,
  LocalKbState,
} from '../../shared/docClassify/constants';
import type { EnterpriseQuotaRequestType } from '../../shared/enterpriseAccount/constants';
import type {
  EnterpriseAccountContextResult,
  EnterpriseAccountIdentitiesResult,
  EnterpriseQuotaRequestResult,
} from '../../shared/enterpriseAccount/types';
import type {
  HtmlShareAccessMode,
  // HtmlShareAnalyticsInput, // 数据分析暂未开放（后端无此功能），已注释 2026-09-02
  // HtmlShareAnalyticsResult,
  HtmlShareConfigurableStatus,
  HtmlShareDisabledSource,
  HtmlShareFailureDetails,
  HtmlShareFailureKind,
  HtmlSharePermanentDeleteResult,
  HtmlShareSourceType,
  HtmlShareStatus,
} from '../../shared/htmlShare/constants';
import type { ImageEditingBridge } from '../../shared/imageEditing/types';
import type {
  InstalledKitRecord,
  KitReference,
  KitSkillMetadata,
  ResolvedKitCapabilities,
} from '../../shared/kit/constants';
import type {
  KnowledgeAuditChangedEvent,
  KnowledgeAuditJobDetail,
  KnowledgeAuditJobView,
  KnowledgeAuditResolveRequest,
  KnowledgeAuditSubmitBatchRequest,
  KnowledgeAuditSubmitBatchResponse,
  KnowledgeStaleReuploadResponse,
  KnowledgeUploadBatchResult,
} from '../../shared/knowledgeAudit/constants';
import type {
  LibraryAddLocalFilesData,
  LibraryArtifactCandidate,
  LibraryBackfillState,
  LibraryChangedPayload,
  LibraryCloudListData,
  LibraryCloudListOptions,
  LibraryFavoriteInput,
  LibraryGetLocalItemsData,
  LibraryGetLocalItemsInput,
  LibraryGetSessionArtifactFilesData,
  LibraryIndexStatus,
  LibraryLocalDetailData,
  LibraryLocalListData,
  LibraryLocalListOptions,
  LibraryLocalTaskGroupsData,
  LibraryLocalTaskGroupsOptions,
  LibraryLocalTaskItemsData,
  LibraryLocalTaskItemsOptions,
  LibraryRecordCandidatesData,
  LibraryResult,
} from '../../shared/library/types';
import type {
  ListLocalWebServicesOptions,
  LocalWebService,
} from '../../shared/localWebServices/constants';
import type { OfficeBridges } from '../../shared/office/editors';
import type {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase as SharedOpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
} from '../../shared/openclawEngine/constants';
import type {
  PublishingQuota,
  PublishingQuotaErrorData,
  PublishingSubscriptionRecoveryMode,
  PublishingTrialPolicy,
} from '../../shared/publishing/constants';
import type {
  ShareDeploymentAnalyzeProjectInput,
  ShareDeploymentCreateNodeInput,
  ShareDeploymentDetectCandidatesInput,
  ShareDeploymentDetectCandidatesResult,
  ShareDeploymentDownloadPersistenceInput,
  ShareDeploymentDownloadPersistenceResult,
  ShareDeploymentGetByLocalServiceInput,
  ShareDeploymentPersistenceInfoResult,
  ShareDeploymentProjectAnalysis,
  ShareDeploymentResult,
  ShareDeploymentSelectPersistencePathInput,
  ShareDeploymentSelectPersistencePathResult,
} from '../../shared/shareDeployment/constants';
import type { ShellOpenFailureReason } from '../../shared/shell/constants';
import type {
  SiteAnalytics,
  SiteAnalyticsOptions,
  SiteDeploymentQuota,
  SiteDeploymentQuotaOptions,
  SiteDetail,
  SiteListData,
  SiteListOptions,
  SiteQuotaReservation,
  SiteQuotaReservationInput,
  SiteResult,
  SiteUpdateAccessModeInput,
  SiteUpdateAccessStatusInput,
  SiteUpdateTitleInput,
} from '../../shared/site/constants';
import type {
  SkillHistoryScanFinishedPayload,
  SkillHistoryScanResult,
  SkillProposalApplyResult,
  SkillProposalEvaluateResult,
  SkillProposalInspectResult,
  SkillProposalListResult,
  SkillProposalMergeMarketResult,
  SkillProposalRecord,
  SkillProposalRequestRevisionResult,
  SkillProposalRollbackResult,
  SkillWorkshopIpcResponse,
  SkillWorkshopSettings,
} from '../../shared/skills/workshop';
import type {
  SkinApplyResponse,
  SkinBindThemeResponse,
  SkinDeactivateResponse,
  SkinDeleteResponse,
  SkinGetActiveResponse,
  SkinListResponse,
} from '../../shared/skin/types';
import type { CoworkTempDirPreview } from './cowork';
interface ApiResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: any;
  error?: string;
}

interface ApiStreamResponse {
  ok: boolean;
  status: number;
  statusText: string;
  error?: string;
}

interface ShellActionResponse {
  success: boolean;
  error?: string;
  reason?: ShellOpenFailureReason;
}

interface EmployeeProtocolOpenRequest {
  employeeId: number;
  employeeName: string;
}

// Cowork types for IPC
interface CoworkSession {
  id: string;
  title: string;
  claudeSessionId: string | null;
  scheduledTaskId: string | null;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  activeSkillIds: string[];
  agentId: string;
  messages: CoworkMessage[];
  messagesOffset: number;
  totalMessages: number;
  parentSessionId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: 'none' | 'conversation' | 'worktree';
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface CoworkMessage {
  id: string;
  type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
  content: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

interface CoworkSessionSummary {
  id: string;
  title: string;
  scheduledTaskId: string | null;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  pinOrder?: number | null;
  agentId?: string;
  parentSessionId?: string | null;
  forkedAt?: number | null;
  forkMode?: 'none' | 'conversation' | 'worktree';
  createdAt: number;
  updatedAt: number;
}

type CoworkSessionStatus = 'idle' | 'running' | 'completed' | 'error';

interface CoworkContextUsage {
  sessionId: string;
  sessionKey?: string;
  usedTokens?: number;
  contextTokens?: number;
  percent?: number;
  compactionCount?: number;
  status: 'unknown' | 'normal' | 'warning' | 'danger' | 'compacting';
  latestCompactionCheckpointId?: string;
  latestCompactionReason?: string;
  latestCompactionCreatedAt?: number;
  model?: string;
  updatedAt: number;
}

interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  agentEngine: 'openclaw';
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: 'strict' | 'standard' | 'relaxed';
  memoryUserMemoriesMaxItems: number;
  skipMissedJobs: boolean;
  openClawHeartbeatEnabled: boolean;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingLocalModelPath: string;
  embeddingVectorWeight: number;
  embeddingRemoteBaseUrl: string;
  embeddingRemoteApiKey: string;
  openClawSessionPolicy: OpenClawSessionPolicyConfig;
}

type CoworkConfigUpdate = Partial<
  Pick<
    CoworkConfig,
    | 'workingDirectory'
    | 'executionMode'
    | 'agentEngine'
    | 'memoryEnabled'
    | 'memoryImplicitUpdateEnabled'
    | 'memoryLlmJudgeEnabled'
    | 'memoryGuardLevel'
    | 'memoryUserMemoriesMaxItems'
    | 'skipMissedJobs'
    | 'openClawHeartbeatEnabled'
    | 'embeddingEnabled'
    | 'embeddingProvider'
    | 'embeddingModel'
    | 'embeddingLocalModelPath'
    | 'embeddingVectorWeight'
    | 'embeddingRemoteBaseUrl'
    | 'embeddingRemoteApiKey'
  >
>;

interface CoworkTempStorageUsageResult {
  success: boolean;
  dirs?: CoworkTempDirPreview[];
  bytes?: number;
  files?: number;
  cleanableBytes?: number;
  cleanableFiles?: number;
  truncated?: boolean;
  error?: string;
}

interface CoworkTempStorageCleanResult {
  success: boolean;
  sweptDirs?: number;
  deletedFiles?: number;
  freedBytes?: number;
  skippedEntries?: number;
  truncated?: boolean;
  error?: string;
}

interface CoworkUserMemoryEntry {
  revision?: string;
  entryRef?: number;
  duplicate?: boolean;
  id: string;
  text: string;
  section?: string;
}

interface CoworkMemoryStats {
  total: number;
}

interface CoworkPermissionRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
}

interface CoworkApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: 'anthropic' | 'openai';
}

type OpenClawEnginePhase = SharedOpenClawEnginePhase;

interface OpenClawEngineStatus {
  phase: OpenClawEnginePhase;
  version: string | null;
  progressPercent?: number;
  message?: string;
  errorCode?: OpenClawEngineErrorCode;
  gatewayPort?: number | null;
  gatewayHttpUrl?: string | null;
  canRetry: boolean;
}

interface OpenClawGatewayRepairResult {
  success: boolean;
  status?: OpenClawEngineStatus;
  originalPath?: string;
  backupPath?: string;
  error?: string;
  errorCode?: OpenClawGatewayRepairErrorCode;
  recoverable?: boolean;
}

interface OpenClawSessionPolicyConfig {
  keepAlive: '1d' | '7d' | '30d' | '365d';
}

interface WindowState {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
}

interface Skill {
  id: string;
  skillKey: string;
  name: string;
  description: string;
  enabled: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  updatedAt: number;
  prompt: string;
  skillPath: string;
}

type EmailConnectivityCheckCode = 'imap_connection' | 'smtp_connection';
type EmailConnectivityCheckLevel = 'pass' | 'fail';
type EmailConnectivityVerdict = 'pass' | 'fail';

interface EmailConnectivityCheck {
  code: EmailConnectivityCheckCode;
  level: EmailConnectivityCheckLevel;
  message: string;
  durationMs: number;
}

interface EmailConnectivityTestResult {
  testedAt: number;
  verdict: EmailConnectivityVerdict;
  checks: EmailConnectivityCheck[];
}

interface EmailSkillAccountConfig {
  id: string;
  name: string;
  enabled: boolean;
  provider?: string;
  email: string;
  password?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  imapRejectUnauthorized?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpRejectUnauthorized?: boolean;
  smtpFrom?: string;
  mailbox?: string;
  requireSendConfirmation?: boolean;
}

interface EmailSkillAccountsConfig {
  version: 1;
  defaultAccountId: string;
  accounts: EmailSkillAccountConfig[];
}

type CoworkPermissionResult =
  | {
      behavior: 'allow';
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: Record<string, unknown>[];
      toolUseID?: string;
    }
  | {
      behavior: 'deny';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

export interface McpDingtalkDwsInfo {
  /** dws 是否可用（已装好或已在 PATH 上） */
  present: boolean;
  /** 本次是否新安装 */
  installed: boolean;
  /** 连接流程内是否完成了 dws 认证（B 轨辅助能力可用） */
  authenticated?: boolean;
  /** 本次是否真的走了 dws 授权流程（false = 因 A 轨已连上主动跳过，非失败） */
  performed?: boolean;
  message: string;
}

interface McpServerConfigIPC {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  isBuiltIn: boolean;
  githubUrl?: string;
  registryId?: string;
  launchResolution?: {
    serverId: string;
    resolverKind: 'npx' | 'uvx' | 'python' | 'raw';
    sourceFingerprint: string;
    status: 'pending' | 'installing' | 'ready' | 'failed' | 'unsupported';
    packageName?: string;
    requestedVersion?: string;
    resolvedVersion?: string;
    installDir?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    error?: string;
    installedAt?: number;
    resolvedAt?: number;
    lastProbeAt?: number;
    lastProbeStatus?: string;
    updatedAt: number;
  };
  createdAt: number;
  updatedAt: number;
}

interface McpMarketplaceServer {
  id: string;
  name: string;
  description_zh: string;
  description_en: string;
  category: string;
  transportType: 'stdio' | 'sse' | 'http';
  command: string;
  defaultArgs: string[];
  requiredEnvKeys?: string[];
  optionalEnvKeys?: string[];
}

interface McpMarketplaceCategory {
  id: string;
  name_zh: string;
  name_en: string;
}

interface McpMarketplaceData {
  categories: McpMarketplaceCategory[];
  servers: McpMarketplaceServer[];
}

import type { AgentLegacyIdentityCleanupResult } from '@shared/agent';
import type { Platform } from '@shared/platform';

import type { CoworkGoal } from '../../shared/cowork/goal';
import type { IMPairingListResult } from '../../shared/im/pairing';
import type { Agent, PresetAgent } from './agent';

// 2026-11-04：积分重置活动（CreditsResetCampaignStatusData / FreeCreditsRewardData /
// CampaignPresentationData / CreditsFinalRewardClaimData / CreditsResetEntitlementData）、
// ProfileSummaryData 与 CreditItem 已随 GetProfileSummary IPC 删除——后端无对应路由，
// 积分明细数据源不存在。
interface HtmlShareResult {
  success: boolean;
  shareId?: string;
  url?: string;
  accessMode?: HtmlShareAccessMode;
  shareCode?: string;
  shareCodeUnavailable?: boolean;
  status?: HtmlShareStatus;
  moderationStatus?: string;
  updatedAt?: string;
  contentUpdatedAt?: string;
  accessExpiresAt?: string | null;
  subscriptionRecoveryMode?: PublishingSubscriptionRecoveryMode;
  disabledAt?: string | null;
  disabledReason?: string | null;
  disabledSource?: HtmlShareDisabledSource | null;
  restoredByUpdate?: boolean;
  error?: string;
  code?: number;
  failureKind?: HtmlShareFailureKind;
  details?: HtmlShareFailureDetails;
  quota?: PublishingQuotaErrorData;
  warnings?: string[];
}

interface IElectronAPI {
  platform: string;
  arch: string;
  /** 主进程解析好的 APP_PROFILE（dev | dev-prod | test | prod）；未注入时为空串。 */
  appProfile: string;
  store: {
    get: (key: string) => Promise<any>;
    set: (key: string, value: any) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
  skills: {
    list: () => Promise<{ success: boolean; skills?: Skill[]; availableCount?: number; error?: string }>;
    setEnabled: (options: {
      id: string;
      enabled: boolean;
    }) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    download: (
      source: string,
      marketplaceId?: string,
      marketMeta?: { encrypted?: boolean; keyId?: string; installDir?: string },
    ) => Promise<{
      success: boolean;
      skills?: Skill[];
      error?: string;
      auditReport?: any;
      pendingInstallId?: string;
    }>;
    upgrade: (
      skillId: string,
      downloadUrl: string,
      marketplaceId?: string,
    ) => Promise<{
      success: boolean;
      skills?: Skill[];
      error?: string;
      auditReport?: any;
      pendingInstallId?: string;
    }>;
    confirmInstall: (
      pendingId: string,
      action: string,
    ) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    /** 11-12 §4.5:重置技能解密密钥(锁定态入口;锁定态技能重装自愈)。 */
    resetEncryptedKey: () => Promise<{
      success: boolean;
      rematerialized?: string[];
      locked?: string[];
      error?: string;
    }>;
    getRoot: () => Promise<{ success: boolean; path?: string; error?: string }>;
    getBundledSource: (skillId: string) => Promise<{ success: boolean; path?: string; error?: string }>;
    autoRoutingPrompt: () => Promise<{ success: boolean; prompt?: string | null; error?: string }>;
    getConfig: (
      skillId: string,
    ) => Promise<{ success: boolean; config?: Record<string, string>; error?: string }>;
    setConfig: (
      skillId: string,
      config: Record<string, string>,
    ) => Promise<{ success: boolean; error?: string }>;
    getEmailAccountsConfig: (
      skillId: string,
    ) => Promise<{ success: boolean; config?: EmailSkillAccountsConfig; error?: string }>;
    setEmailAccountsConfig: (
      skillId: string,
      config: EmailSkillAccountsConfig,
    ) => Promise<{ success: boolean; error?: string }>;
    testEmailAccountConnectivity: (
      skillId: string,
      account: EmailSkillAccountConfig,
    ) => Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }>;
    testEmailConnectivity: (
      skillId: string,
      config: Record<string, string>,
    ) => Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }>;
    fetchMarketplace: () => Promise<{ success: boolean; data?: string; error?: string }>;
    fetchCustomMarketplace: () => Promise<{ success: boolean; data?: any; error?: string }>;
    refreshPluginSkillIds: () => Promise<{ success: boolean; pluginSkillIds?: string[]; error?: string }>;
    onChanged: (callback: () => void) => () => void;
  };
  /** 技能自进化（进化工坊），全部转发引擎 skills.proposals.* */
  skillWorkshop: {
    list: (options?: { agentId?: string }) => Promise<SkillWorkshopIpcResponse<SkillProposalListResult>>;
    inspect: (options: {
      agentId?: string;
      proposalId: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalInspectResult>>;
    apply: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalApplyResult>>;
    reject: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash: string;
      reason?: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalRecord>>;
    rollback: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalRollbackResult>>;
    mergeMarket: (options: {
      agentId?: string;
      skillKey: string;
      marketContent: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalMergeMarketResult>>;
    evaluate: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash?: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalEvaluateResult>>;
    requestRevision: (options: {
      agentId?: string;
      coworkSessionId: string;
      proposalId: string;
      expectedRevisionHash: string;
      instructions: string;
      idempotencyKey: string;
    }) => Promise<SkillWorkshopIpcResponse<SkillProposalRequestRevisionResult>>;
    historyStatus: (options?: { agentId?: string }) => Promise<SkillWorkshopIpcResponse<SkillHistoryScanResult>>;
    historyScan: (options?: {
      agentId?: string;
      direction?: 'older' | 'newer';
    }) => Promise<SkillWorkshopIpcResponse<SkillHistoryScanResult>>;
    /**
     * 引擎 cron 自动扫描完成事件（主→渲染推送）。见 preload 的 onHistoryScanFinished。
     * 【2026-12-04】载荷带本次扫描的增量；空转（三个数都是 0）时不必刷新。
     */
    onHistoryScanFinished: (callback: (data: SkillHistoryScanFinishedPayload) => void) => () => void;
    getSettings: () => Promise<SkillWorkshopIpcResponse<SkillWorkshopSettings>>;
    setSettings: (
      patch: Partial<SkillWorkshopSettings>,
    ) => Promise<SkillWorkshopIpcResponse<SkillWorkshopSettings>>;
  };
  mcp: {
    list: () => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    create: (
      data: any,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    update: (
      id: string,
      data: any,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    delete: (
      id: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    deleteByRegistryId: (
      registryId: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    setEnabled: (options: {
      id: string;
      enabled: boolean;
    }) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    setEnabledByRegistryId: (options: {
      registryId: string;
      enabled: boolean;
    }) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    retryLaunchResolution: (
      id: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    fetchMarketplace: () => Promise<{
      success: boolean;
      data?: McpMarketplaceData;
      error?: string;
    }>;
    connectQichacha: () => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    installDingtalk: () => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    connectDingtalk: () => Promise<{ success: boolean; cancelled?: boolean; servers?: McpServerConfigIPC[]; error?: string; patGranted?: boolean; dws?: McpDingtalkDwsInfo }>;
    connectDingtalkCli: () => Promise<{
      success: boolean;
      authenticated?: boolean;
      code?: 'no_dws' | 'timeout' | 'error';
      message?: string;
    }>;
    dingtalkAuthStatus: () => Promise<{
      success: boolean;
      authenticated: boolean;
      /** 服务端探活结论：connected=令牌链有效 / revoked=被服务端撤销 /
       *  unknown=网络抖动（保守视为已连接） / none=本地无 token。 */
      serverProbe?: 'connected' | 'revoked' | 'unknown' | 'none';
      /** 服务端撤销已被确认并在本轮清理了本地 token（卡片应翻回「连接」）。 */
      revoked?: boolean;
      dwsAuthenticated?: boolean;
      /** 账号信息来源：app=应用内扫码，cli=本机 dws CLI，none=都没有。仅供诊断，
       *  不参与卡片状态判定（卡片只认 A 轨应用内扫码）。 */
      source?: 'app' | 'cli' | 'none';
      corpId?: string;
      corpName?: string;
      userId?: string;
      userName?: string;
      expiresAt?: string;
      refreshExpiresAt?: string;
      source?: 'app' | 'cli' | 'none';
      expired?: boolean;
      /** 引擎侧是否真的注入了 dingtalk-mcp-gateway。false = 引擎里没有钉钉工具
       *  （tool_search 搜不到 dingtalk_*），卡片一律按未连接处理——本地凭证有效
       *  只说明扫过码，不说明引擎拿到了工具。undefined = 本进程还没同步过（未知，
       *  按可用处理）。 */
      engineInjected?: boolean;
      /** 未注入的原因：no-local-token=没扫码/refresh 过期 / no-callback-url=桥服务
       *  未就绪 / resolve-failed=服务器描述解析失败（MCP SDK 缺失）/ injected=已注入。 */
      engineInjectReason?: 'injected' | 'no-callback-url' | 'no-local-token' | 'resolve-failed';
      error?: string;
    }>;
    dingtalkDiagnostics: () => Promise<DingtalkDiagnosticsResult>;
    resetDingtalkAuth: () => Promise<{
      success: boolean;
      /** 校验回读：A 轨（应用内扫码令牌）清理后是否仍认证 */
      aTrackAuthenticated?: boolean;
      /** 校验回读：B 轨（dws CLI）清理后是否仍认证 */
      dwsAuthenticated?: boolean;
      /** B 轨清理明细：dws auth logout 是否成功、是否清掉旧版 .data 令牌 */
      dws?: { loggedOut: boolean; removedLegacyToken: boolean; message: string };
      error?: string;
    }>;
    onChanged: (callback: () => void) => () => void;
  };
  // 本地知识库文档分类
  docClassify: {
    getState: () => Promise<DocClassifyResult<LocalKbState>>;
    getModelConfigStatus: () => Promise<DocClassifyResult<LocalKbModelConfigStatus>>;
    addFiles: () => Promise<DocClassifyResult<LocalKbAddResult>>;
    organize: () => Promise<DocClassifyResult>;
    organizeAll: () => Promise<DocClassifyResult>;
    undoOrganize: () => Promise<DocClassifyResult>;
    placePending: () => Promise<DocClassifyResult>;
    moveDocument: (docId: string, eventId: string | null, newEventName?: string) => Promise<DocClassifyResult>;
    removeDocument: (docId: string) => Promise<DocClassifyResult>;
    openDocument: (docId: string) => Promise<DocClassifyResult>;
    revealDocument: (docId: string) => Promise<DocClassifyResult>;
    renameEvent: (eventId: string, name: string) => Promise<DocClassifyResult>;
    renameCategory: (categoryId: string, name: string) => Promise<DocClassifyResult>;
    cancelJob: () => Promise<DocClassifyResult>;
    onChanged: (callback: (state: LocalKbState) => void) => () => void;
  };
  // 天问知识库
  tianwen: {
    getConfig: () => Promise<any>;
    connect: (baseUrl?: string) => Promise<{
      config: any;
      createdUser: boolean;
      createdTenant: boolean;
    }>;
    configure: (config: any) => Promise<{ success: boolean }>;
    completeBinding: (config: any) => Promise<any>;
    clearConfig: () => Promise<{ success: boolean }>;
    checkAuthConfig: (baseUrl?: string) => Promise<{ privateDeploy: boolean }>;
    sendSmsCode: (phone: string) => Promise<{ success: boolean; message: string }>;
    phoneLogin: (phone: string, code: string) => Promise<any>;
    phoneLoginConfirm: (preLoginToken: string, deptId: number, phone: string) => Promise<any>;
    getTenants: (jwt: string) => Promise<any[]>;
    switchTenant: (jwt: string, tenantId: number | string) => Promise<{ jwt: string; refreshToken: string }>;
    resetApiKey: (jwt: string, tenantId: string | number) => Promise<string>;
    getBindStatus: () => Promise<{
      configured: boolean;
      hasKbId: boolean;
      privateDeploy: boolean;
      tenantName?: string;
      boundAt?: string;
    }>;
    listKnowledgeBases: () => Promise<{ id: string; name: string; type?: string }[]>;
    createKnowledgeBase: (name: string) => Promise<{ id: string; name: string }>;
    // uploadFile 已移除：天问上传改由 knowledgeAudit.uploadSelected 统一接管
    // （入云前本地审计，开发方案 §16.1）。
    selectKbUploadFiles: () => Promise<string[]>;
    selectKbUploadFolder: () => Promise<string[]>;
    search: (request: { query: string; top_k?: number }) => Promise<any>;
    buildDocumentLink: (documentId: string) => Promise<string>;
    // —— 知识库浏览（能力四）——
    getKbDetail: (kbId: string) => Promise<{
      id: string;
      name: string;
      description?: string;
      indexing_strategy?: { wiki_enabled?: boolean };
      document_count?: number;
    } | null>;
    listKbDocuments: (request: {
      knowledgeBaseId: string;
      page?: number;
      pageSize?: number;
      keyword?: string;
      fileType?: string;
      parseStatus?: string;
      source?: string;
      tagId?: string;
      startDate?: string;
      endDate?: string;
    }) => Promise<{
      success: boolean;
      message?: string;
      data?: Array<{
        id: string;
        title: string;
        description?: string;
        type?: string;
        file_name?: string;
        file_type?: string;
        file_size?: number;
        parse_status?: string;
        summary_status?: string;
        channel?: string;
        tag_id?: string;
        error_message?: string;
        created_at?: string;
        updated_at?: string;
      }>;
      total?: number;
      page?: number;
      page_size?: number;
    }>;
    getKbDocument: (documentId: string) => Promise<any>;
    listKbDocumentChunks: (
      documentId: string,
      page?: number,
      pageSize?: number,
    ) => Promise<{
      success: boolean;
      message?: string;
      data?: Array<{
        id: string;
        content: string;
        chunk_index?: number;
        start_at?: number;
        end_at?: number;
        metadata?: Record<string, unknown>;
        created_at?: string;
      }>;
      total?: number;
      page?: number;
      page_size?: number;
    }>;
    listKbTags: (kbId: string) => Promise<Array<{ id: string; name: string; description?: string }>>;
    downloadKbDocument: (documentId: string, fileName?: string) => Promise<{
      success: boolean;
      message?: string;
      filePath?: string;
    }>;
    previewKbDocument: (documentId: string) => Promise<{
      success: boolean;
      message?: string;
      fileName?: string;
      mimeType?: string;
      text?: string;
      filePath?: string;
    }>;
    deleteKbDocument: (documentId: string) => Promise<{
      success: boolean;
      message?: string;
    }>;
    getKbWikiIndex: (kbId: string, options?: { types?: string[]; limit?: number; cursor?: string }) => Promise<any>;
    listKbWikiPages: (request: {
      knowledgeBaseId: string;
      pageType?: string;
      page?: number;
      pageSize?: number;
      query?: string;
    }) => Promise<any>;
    getKbWikiPage: (kbId: string, slug: string) => Promise<any>;
    searchKbWiki: (kbId: string, query: string) => Promise<any[]>;
    getKbWikiStats: (kbId: string) => Promise<any>;
    getKbWikiLog: (request: { knowledgeBaseId: string; cursor?: string; limit?: number }) => Promise<any>;
    getKbWikiGraph: (request: {
      knowledgeBaseId: string;
      mode?: 'overview' | 'ego';
      center?: string;
      depth?: number;
      limit?: number;
    }) => Promise<{
      nodes: Array<{ slug: string; title: string; page_type?: string; link_count?: number }>;
      edges: Array<{ source: string; target: string }>;
      meta?: { mode?: string; total?: number; returned?: number; truncated?: boolean; center?: string };
    }>;
  };
  knowledgeAudit: {
    submit: (filePath: string) => Promise<KnowledgeAuditSubmitBatchResponse>;
    submitBatch: (request: KnowledgeAuditSubmitBatchRequest) => Promise<KnowledgeAuditSubmitBatchResponse>;
    list: (filter: { batchId?: string }) => Promise<KnowledgeAuditJobView[]>;
    get: (jobId: string) => Promise<KnowledgeAuditJobDetail | null>;
    resolve: (request: KnowledgeAuditResolveRequest) => Promise<{ success: boolean; message?: string }>;
    selectUploads: (request: { batchId: string; selections: Array<{ jobId: string; selected: boolean }> }) => Promise<{ success: boolean }>;
    uploadSelected: (request: { batchId: string; fileIds: string[] }) => Promise<KnowledgeUploadBatchResult>;
    reuploadStale: (request: { filePaths: string[] }) => Promise<KnowledgeStaleReuploadResponse>;
    resetCloudBinding: (request: { tianwenDocumentId: string }) => Promise<{ affectedJobs: string[] }>;
    addToLocal: (request: { batchId: string; fileIds: string[] }) => Promise<KnowledgeUploadBatchResult>;
    retry: (jobId: string) => Promise<{ success: boolean; message?: string }>;
    cancel: (jobId: string) => Promise<{ success: boolean; message?: string }>;
    deleteJob: (jobId: string) => Promise<{ success: boolean }>;
    onChanged: (callback: (payload: KnowledgeAuditChangedEvent) => void) => () => void;
  };
  kits: {
    fetchStore: () => Promise<{ success: boolean; data?: string; error?: string }>;
    install: (params: {
      kitId: string;
      bundleUrl: string;
      version: string;
      skillListIds: string[];
      skillList?: KitSkillMetadata[];
      mcpServers?: unknown[] | null;
      connectors?: unknown[] | null;
    }) => Promise<{ success: boolean; skillIds?: string[]; error?: string }>;
    uninstall: (kitId: string) => Promise<{ success: boolean; error?: string }>;
    listInstalled: () => Promise<{
      success: boolean;
      installed?: Record<string, InstalledKitRecord>;
      error?: string;
    }>;
  };
  skin: {
    getActive: () => Promise<SkinGetActiveResponse>;
    list: () => Promise<SkinListResponse>;
    apply: (skinId: string, boundThemeId?: string) => Promise<SkinApplyResponse>;
    bindTheme: (skinId: string, themeId: string) => Promise<SkinBindThemeResponse>;
    deactivate: () => Promise<SkinDeactivateResponse>;
    delete: (skinId: string) => Promise<SkinDeleteResponse>;
    onChanged: (callback: () => void) => () => void;
  };
  agents: {
    distillation: DistillationApi;
    list: () => Promise<Agent[]>;
    get: (id: string) => Promise<Agent | null>;
    create: (request: {
      id?: string;
      name: string;
      initialRole?: string;
      initialProfile?: InitialProfile;
      imBindings?: string[];
      description?: string;
      usageExample?: string;
      systemPrompt?: string;
      identity?: string;
      model?: string;
      workingDirectory?: string;
      icon?: string;
      skillIds?: string[];
      subagentAllowAgentIds?: string[];
      source?: string;
      presetId?: string;
      dialogMainTitle?: string;
      dialogSubTitle?: string;
      quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
      marketUpdateTime?: string;
      marketContentUpdateTime?: string;
    }) => Promise<Agent>;
    update: (
      id: string,
      updates: {
        name?: string;
        description?: string;
        usageExample?: string;
        systemPrompt?: string;
        identity?: string;
        model?: string;
        workingDirectory?: string;
        icon?: string;
        skillIds?: string[];
        subagentAllowAgentIds?: string[];
        enabled?: boolean;
        pinned?: boolean;
        dialogMainTitle?: string;
        dialogSubTitle?: string;
        quickCommands?: Array<{ title: string; prompt: string; isDefault?: boolean }>;
        marketUpdateTime?: string;
        marketContentUpdateTime?: string;
        sortOrder?: number | null;
      },
    ) => Promise<Agent>;
    reorder: (agentIds: string[]) => Promise<Agent[] | null>;
    cleanupLegacyIdentityBlock: (id: string) => Promise<AgentLegacyIdentityCleanupResult>;
    delete: (id: string) => Promise<boolean>;
    markAsUsed: (id: string) => Promise<boolean>;
    markReadAtEntry: (id: string, entry: 'sidebar' | 'agentsView') => Promise<boolean>;
    presets: () => Promise<PresetAgent[]>;
    presetTemplates: () => Promise<PresetAgent[]>;
    addPreset: (presetId: string) => Promise<Agent>;
  };
  api: {
    fetch: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      noAuth?: boolean;
      timeoutMs?: number;
    }) => Promise<ApiResponse>;
    stream: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      requestId: string;
    }) => Promise<ApiStreamResponse>;
    cancelStream: (requestId: string) => Promise<boolean>;
    onStreamData: (requestId: string, callback: (chunk: string) => void) => () => void;
    onStreamDone: (requestId: string, callback: () => void) => () => void;
    onStreamError: (requestId: string, callback: (error: string) => void) => () => void;
    onStreamAbort: (requestId: string, callback: () => void) => () => void;
  };
  getApiConfig: () => Promise<CoworkApiConfig | null>;
  checkApiConfig: (options?: {
    probeModel?: boolean;
  }) => Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string }>;
  saveApiConfig: (config: CoworkApiConfig) => Promise<{ success: boolean; error?: string }>;
  generateSessionTitle: (userInput: string | null) => Promise<string>;
  getRecentCwds: (limit?: number) => Promise<string[]>;
  dsh: {
    getState: () => Promise<{
      phase: string;
      port: number | null;
      version: string | null;
      errorCode: string | null;
      sessionStoreShared?: boolean;
      install?: { stage: string; receivedBytes: number; totalBytes: number } | null;
      /** True when the pinned dsh runtime is already present on disk. */
      runtimeInstalled: boolean;
    }>;
    getConfig: () => Promise<{ enabled: boolean }>;
    setEnabled: (enabled: boolean) => Promise<{ enabled: boolean }>;
    openWorkbench: () => Promise<{ url: string }>;
    /** 在系统默认浏览器中打开 harness 网页（引擎未运行会先启动）。 */
    openExternal: () => Promise<{ url: string }>;
    stop: () => Promise<{ phase: string; port: number | null; version: string | null; errorCode: string | null }>;
  };
  openclaw: {
    engine: {
      getStatus: () => Promise<{ success: boolean; status?: OpenClawEngineStatus; error?: string }>;
      install: () => Promise<{ success: boolean; status?: OpenClawEngineStatus; error?: string }>;
      retryInstall: () => Promise<{
        success: boolean;
        status?: OpenClawEngineStatus;
        error?: string;
      }>;
      restartGateway: () => Promise<{
        success: boolean;
        status?: OpenClawEngineStatus;
        error?: string;
      }>;
      repairGatewayState: () => Promise<OpenClawGatewayRepairResult>;
      onProgress: (callback: (status: OpenClawEngineStatus) => void) => () => void;
    };
    sessionPolicy: {
      get: () => Promise<{
        success: boolean;
        config?: OpenClawSessionPolicyConfig;
        error?: string;
      }>;
      set: (
        config: OpenClawSessionPolicyConfig,
      ) => Promise<{ success: boolean; config?: OpenClawSessionPolicyConfig; error?: string }>;
    };
    session: {
      patch: (options: {
        sessionId: string;
        patch: OpenClawSessionPatch;
      }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    };
    browser: {
      getStatus: (options?: { profile?: BrowserRuntimeProfile }) => Promise<{ success: boolean; status?: Record<string, unknown>; error?: string }>;
      listProfiles: () => Promise<{ success: boolean; profiles?: unknown[]; error?: string }>;
      test: (options?: { profile?: BrowserRuntimeProfile }) => Promise<BrowserDiagnosticResult>;
      resetProfile: (options?: { profile?: BrowserRuntimeProfile }) => Promise<{ success: boolean; result?: Record<string, unknown>; error?: string }>;
      getHostState: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      setHostView: (request: AgentBrowserHostSetViewRequest) => Promise<AgentBrowserHostResponse>;
      navigateHost: (request: AgentBrowserHostNavigateRequest) => Promise<AgentBrowserHostResponse>;
      goBackHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      goForwardHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      reloadHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      stopHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      createHostPage: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      selectHostPage: (request: AgentBrowserHostPageRequest) => Promise<AgentBrowserHostResponse>;
      closeHostPage: (request: AgentBrowserHostPageRequest) => Promise<AgentBrowserHostResponse>;
      showHostMenu: (request: AgentBrowserHostMenuRequest) => Promise<AgentBrowserHostMenuResponse>;
      captureHostScreenshot: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      setHostZoom: (request: AgentBrowserHostZoomRequest) => Promise<AgentBrowserHostResponse>;
      clearHostCookies: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      clearHostCache: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      dismissCredentialLoginStatus: (
        request?: AgentBrowserHostRequest,
      ) => Promise<AgentBrowserHostResponse>;
      resolveCredentialSavePrompt: (
        request: AgentBrowserCredentialSavePromptRequest,
      ) => Promise<AgentBrowserHostResponse>;
      onHostState: (callback: (event: AgentBrowserHostStateEvent) => void) => () => void;
      credentials: {
        getAvailability: () => Promise<BrowserCredentialAvailabilityResponse>;
        list: () => Promise<BrowserCredentialListResponse>;
        save: (request: BrowserCredentialSaveRequest) => Promise<BrowserCredentialMutationResponse>;
        delete: (request: BrowserCredentialDeleteRequest) => Promise<BrowserCredentialMutationResponse>;
      };
    };
    dataMigration: {
      backup: () => Promise<DataMigrationBackupResult>;
      restore: () => Promise<DataMigrationRestoreScheduleResult>;
      getLastRestoreResult: () => Promise<DataMigrationLastRestoreResponse>;
    };
  };
  ipcRenderer: {
    send: (channel: string, ...args: any[]) => void;
    on: (channel: string, func: (...args: any[]) => void) => () => void;
  };
  employeeProtocol: {
    getPendingOpen: () => Promise<EmployeeProtocolOpenRequest | null>;
    onOpen: (callback: (request: EmployeeProtocolOpenRequest) => void) => () => void;
  };
  window: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    setTrafficLightVisibility: (visible: boolean) => void;
    showSystemMenu: (position: { x: number; y: number }) => void;
    onStateChanged: (callback: (state: WindowState) => void) => () => void;
  };
  cowork: {
    startSession: (options: {
      prompt: string;
      cwd?: string;
      systemPrompt?: string;
      title?: string;
      activeSkillIds?: string[];
      skillPlacements?: import('../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
      runtimeSkillIds?: string[];
      allowAutomaticSkillRouting?: boolean;
      kitIds?: string[];
      kitReferences?: KitReference[];
      resolvedKitCapabilities?: ResolvedKitCapabilities;
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      agentId?: string;
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string };
      mediaReferences?: Array<{ token: string; mediaType: string; index: number; fileId: string; fileName: string; mimeType: string; localPath?: string; remoteUrl?: string; dataUrl?: string; role?: string }>;
      /** 见 CoworkStartOptions.manualModelSelection：手选模式下主进程不做 auto failover / 档位路由换模型。 */
      manualModelSelection?: boolean;
    }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    continueSession: (options: {
      sessionId: string;
      prompt: string;
      systemPrompt?: string;
      activeSkillIds?: string[];
      skillPlacements?: import('../../shared/cowork/skillPlacement').CoworkSkillPlacement[];
      runtimeSkillIds?: string[];
      allowAutomaticSkillRouting?: boolean;
      kitIds?: string[];
      kitReferences?: KitReference[];
      resolvedKitCapabilities?: ResolvedKitCapabilities;
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string };
      mediaReferences?: Array<{ token: string; mediaType: string; index: number; fileId: string; fileName: string; mimeType: string; localPath?: string; remoteUrl?: string; dataUrl?: string; role?: string }>;
      /** 见 CoworkContinueOptions.manualModelSelection：手选模式下主进程不做 auto failover / 档位路由换模型。 */
      manualModelSelection?: boolean;
    }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    submitBtw: (options: CoworkBtwSubmitRequest) => Promise<CoworkBtwSubmitResponse>;
    abortBtw: (options: CoworkBtwAbortRequest) => Promise<CoworkBtwAbortResponse>;
    submitSteer: (options: { sessionId: string; text: string; clientSteerId: string }) => Promise<{
      success: boolean;
      status: 'pending' | 'accepted' | 'rejected';
      clientSteerId: string;
      error?: string;
      reason?:
        | 'no_active_turn'
        | 'not_streaming'
        | 'context_maintenance'
        | 'runtime_unsupported'
        | 'runtime_rejected'
        | 'empty_input'
        | 'unknown';
    }>;
    runGoalCommand: (options: { sessionId: string; command: string }) => Promise<{
      success: boolean;
      goal?: CoworkGoal | null;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    stopSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
    deleteSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
    deleteSessions: (sessionIds: string[]) => Promise<{ success: boolean; error?: string }>;
    setSessionPinned: (options: {
      sessionId: string;
      pinned: boolean;
    }) => Promise<{ success: boolean; pinOrder?: number | null; error?: string }>;
    renameSession: (options: {
      sessionId: string;
      title: string;
    }) => Promise<{ success: boolean; error?: string }>;
    updateSessionCwd: (options: {
      sessionId: string;
      cwd: string;
    }) => Promise<{ success: boolean; error?: string }>;
    /** 会话工作目录只读校验：exists=false 时 renderer 弹恢复弹窗（选新目录/落默认目录）。 */
    verifyWorkingDirectory: (
      sessionId: string,
    ) => Promise<{
      success: boolean;
      exists?: boolean;
      cwd?: string;
      defaultDirectory?: string;
      error?: string;
    }>;
    /** 主 agent 新建对话将用的默认工作目录（上次工作目录；它被删了则是默认 project 目录）。 */
    resolveNewSessionWorkingDirectory: () => Promise<{
      success: boolean;
      workingDirectory?: string;
      defaultProjectDirectory?: string;
      /** 上次工作目录已不存在，本次落到了默认 project 目录。 */
      fellBackToDefaultProject?: boolean;
      error?: string;
    }>;
    forkSession: (options: {
      sessionId: string;
      forkedFromMessageId?: string | null;
      title?: string;
    }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    getSession: (
      sessionId: string,
    ) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    markSessionViewed: (
      sessionId: string,
    ) => Promise<{ success: boolean; error?: string }>;
    setActiveSession: (
      sessionId: string | null,
    ) => Promise<{ success: boolean; error?: string }>;
    seedNewUserWelcomeTask: (options: { title: string; content: string }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      created?: boolean;
      error?: string;
    }>;
    remoteManaged: (
      sessionId: string,
    ) => Promise<{ success: boolean; remoteManaged: boolean; error?: string }>;
    listSessions: (options?: { limit?: number; offset?: number; agentId?: string; searchQuery?: string; includeSubagentChildren?: boolean }) => Promise<{
      success: boolean;
      sessions?: CoworkSessionSummary[];
      hasMore?: boolean;
      error?: string;
    }>;
    getContextUsage: (
      sessionId: string,
    ) => Promise<{
      success: boolean;
      usage?: CoworkContextUsage | null;
      source?: CoworkContextUsageSource;
      reason?: CoworkContextUsageFailureReason;
      error?: string;
    }>;
    compactContext: (
      sessionId: string,
    ) => Promise<{
      success: boolean;
      compacted?: boolean;
      reason?: string;
      usage?: CoworkContextUsage | null;
      error?: string;
    }>;
    getSessionMessages: (options: {
      sessionId: string;
      limit?: number;
      offset?: number;
    }) => Promise<{
      success: boolean;
      messages?: CoworkMessage[];
      offset?: number;
      total?: number;
      error?: string;
    }>;
    exportResultImage: (options: {
      rect: { x: number; y: number; width: number; height: number };
      defaultFileName?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    /**
     * 直连会话落库（引擎启动窗口期）。只建会话行，不触发引擎 —— 让这段对话
     * 立刻出现在左侧列表里，而不是等 promote 之后才可见。
     */
    createDirectSession: (options: {
      prompt: string;
      cwd?: string;
      systemPrompt?: string;
      title?: string;
      agentId?: string;
      modelOverride?: string;
      /** 带显式 title 的非对话用途（进化工坊修订会话）允许空 prompt，见主进程同名注释 */
      allowEmptyPrompt?: boolean;
    }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    /** 把直连轮的助手回复写进已落库的会话。 */
    appendDirectReply: (options: {
      sessionId: string;
      content: string;
      error?: string;
    }) => Promise<{ ok: boolean }>;
    /**
     * 首次直连总开关（引擎启动窗口期的模型直连）。
     * 0915 领导评审后默认关闭：首次加载改走与新建对话相同的排队等待，
     * 任务程度判定交给引擎侧的意图分类器。对照实验时设 COWORK_DIRECT_TIER1=1 重启。
     */
    directTier1Enabled: boolean;
    captureImageChunk: (options: {
      rect: { x: number; y: number; width: number; height: number };
    }) => Promise<{
      success: boolean;
      width?: number;
      height?: number;
      pngBase64?: string;
      error?: string;
    }>;
    saveResultImage: (options: {
      pngBase64: string;
      defaultFileName?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    exportSessionText: (options: {
      content: string;
      defaultFileName?: string;
      fileExtension?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    cancelMediaTask: (taskId: string) => Promise<{ success: boolean; message?: string }>;
    getSubTaskHistory: (options: {
      parentSessionId: string;
      agentId: string;
      sessionKey?: string;
    }) => Promise<{
      success: boolean;
      messages?: Array<{
        id: string;
        type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
        content: string;
        timestamp: number;
        metadata?: {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          toolResult?: string;
          toolUseId?: string | null;
          isError?: boolean;
          [key: string]: unknown;
        };
      }>;
      error?: string;
    }>;
    listSubagentSessions: (parentSessionId: string) => Promise<{
      success: boolean;
      runs?: Array<{
        id: string;
        agentId: string | null;
        task: string | null;
        label: string | null;
        sessionKey: string | null;
        childCoworkSessionId?: string | null;
        status: 'running' | 'done' | 'error';
        createdAt: number;
        endedAt: number | null;
      }>;
      error?: string;
    }>;
    listSubagentSessionsByAgent: (options: {
      agentId: string;
      limit?: number;
      offset?: number;
    }) => Promise<{
      success: boolean;
      runs?: Array<{
        id: string;
        agentId: string | null;
        task: string | null;
        label: string | null;
        sessionKey: string | null;
        childCoworkSessionId?: string | null;
        parentSessionId: string;
        parentAgentId?: string | null;
        parentTitle?: string | null;
        parentUpdatedAt?: number | null;
        status: 'running' | 'done' | 'error';
        createdAt: number;
        endedAt: number | null;
      }>;
      hasMore?: boolean;
      error?: string;
    }>;
    listRunningSubagentParentSessionIds: () => Promise<{
      success: boolean;
      parentSessionIds?: string[];
      error?: string;
    }>;
    deleteSubagentSession: (options: {
      parentSessionId: string;
      runId: string;
    }) => Promise<{ success: boolean; deleted?: boolean; error?: string }>;
    archiveWorkspaceArtifact: (options: { sessionId: string; sourcePath: string }) => Promise<{
      success: boolean;
      path?: string;
      copied?: boolean;
      error?: string;
    }>;
    respondToPermission: (options: {
      requestId: string;
      result: CoworkPermissionResult;
    }) => Promise<{ success: boolean; error?: string }>;
    getConfig: () => Promise<{ success: boolean; config?: CoworkConfig; error?: string }>;
    setConfig: (config: CoworkConfigUpdate) => Promise<{ success: boolean; error?: string }>;
    getTempStorageUsage: () => Promise<CoworkTempStorageUsageResult>;
    cleanTempStorage: (options?: { cwds?: string[] }) => Promise<CoworkTempStorageCleanResult>;
    notifyOpenSessionFromNotificationReady: () => Promise<{ success: boolean; error?: string }>;
    onOpenSessionFromNotification: (
      callback: (data: { sessionId: string }) => void,
    ) => () => void;
    direct: {
      start: (options: {
        sessionId: string;
        prompt: string;
        systemPrompt?: string;
        modelOverride?: string;
        agentId?: string;
        historyUserMessages?: string[];
        conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
        /** 手选模型模式：直连侧也要跳过档位分类，不许偷偷升档。 */
        manualModelSelection?: boolean;
      }) => Promise<{
        ok: boolean;
        error?: string;
        sessionId?: string;
        classification?: { category: string; complexity: string } | null;
        clarifyReply?: string;
        engineHandoff?: boolean;
        handoffPrompt?: string;
      }>;
      stop: (options: { sessionId: string; handoff?: boolean }) => Promise<{ ok: boolean }>;
      status: () => Promise<{ status: {
        state: string;
        sessionId: string | null;
        enginePhase: string;
        hasStreamedChunk: boolean;
        error?: string;
      } }>;
      onStreamChunk: (callback: (data: {
        sessionId: string;
        delta: string;
        reasoning?: string;
        done?: boolean;
        error?: string;
      }) => void) => () => void;
      onStreamState: (callback: (data: {
        sessionId: string;
        state: string;
        handoff?: boolean;
      }) => void) => () => void;
      onHandoffReady: (callback: (data: {
        sessionId: string;
        phase: string;
      }) => void) => () => void;
    };
    listMemoryEntries: (input: {
      query?: string;
      limit?: number;
      offset?: number;
    }) => Promise<{ success: boolean; entries?: CoworkUserMemoryEntry[]; code?: string; error?: string }>;
    createMemoryEntry: (input: {
      text: string;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; code?: string; error?: string }>;
    updateMemoryEntry: (input: {
      revision?: string;
      entryRef?: number;
      id: string;
      text: string;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; code?: string; error?: string }>;
    deleteMemoryEntry: (input: { id: string; revision?: string; entryRef?: number }) => Promise<{ success: boolean; code?: string; error?: string }>;
    getMemoryStats: () => Promise<{ success: boolean; stats?: CoworkMemoryStats; code?: string; error?: string }>;
    readMemoryFileRaw: () => Promise<{ success: boolean; content?: string; revision?: string; code?: string; error?: string }>;
    writeMemoryFileRaw: (input: {
      revision: string;
      content: string;
    }) => Promise<{ success: boolean; code?: string; error?: string }>;
    readBootstrapFile: (
      filename: string,
      options?: { agentId?: string },
    ) => Promise<{ success: boolean; content: string; error?: string }>;
    writeBootstrapFile: (
      filename: string,
      content: string,
      options?: { agentId?: string },
    ) => Promise<{ success: boolean; error?: string }>;
    onStreamActivity: (callback: (data: CoworkActivityEvent) => void) => () => void;
    onStreamMessage: (
      callback: (data: { sessionId: string; message: CoworkMessage; beforeMessageId?: string }) => void,
    ) => () => void;
    fetchCanvasDocumentHtml: (
      url: string,
    ) => Promise<{ success: boolean; html?: string; error?: string }>;
    hostCanvasDocument?: (
      html: string,
    ) => Promise<{ success: boolean; sessionId?: string; url?: string; error?: string }>;
    releaseCanvasDocument?: (sessionId: string) => Promise<{ success: boolean }>;
    onStreamMessageUpdate: (
      callback: (data: {
        sessionId: string;
        messageId: string;
        content: string;
        metadata?: Record<string, unknown>;
      }) => void,
    ) => () => void;
    onMediaStatusPollUpdate?: (
      callback: (data: { sessionId: string; toolCallId: string; details: Record<string, unknown> }) => void,
    ) => () => void;
    onStreamSessionStatus: (
      callback: (data: { sessionId: string; status: CoworkSessionStatus; inputLocked?: boolean }) => void,
    ) => () => void;
    onStreamContextUsage?: (
      callback: (data: { sessionId: string; usage: CoworkContextUsage }) => void,
    ) => () => void;
    onStreamGoal?: (
      callback: (data: { sessionId: string; goal: CoworkGoal | null }) => void,
    ) => () => void;
    onStreamBtwResult?: (
      callback: (data: { sessionId: string; result: CoworkBtwEntry }) => void,
    ) => () => void;
    onStreamContextMaintenance?: (
      callback: (data: { sessionId: string; active: boolean }) => void,
    ) => () => void;
    onStreamPermission: (
      callback: (data: { sessionId: string; request: CoworkPermissionRequest }) => void,
    ) => () => void;
    onStreamPermissionDismiss: (callback: (data: { requestId: string }) => void) => () => void;
    onStreamComplete: (
      callback: (data: { sessionId: string; claudeSessionId: string | null }) => void,
    ) => () => void;
    /**
     * `persisted`：这条错已经由主进程落库、并随 stream:message 推过来了，
     * renderer 只收尾、不再补一条（同一次失败在对话里只能有一条报错）。
     */
    onStreamError: (
      callback: (data: { sessionId: string; error: string; persisted?: boolean }) => void,
    ) => () => void;
    onSessionsChanged: (
      callback: (data?: CoworkSessionsChangedPayload) => void,
    ) => () => void;
    onSessionModelOverrideChanged?: (
      callback: (data: { sessionId: string; modelOverride: string }) => void,
    ) => () => void;
    runGoalCommand?: (options: {
      sessionId: string;
      command: string;
    }) => Promise<{
      success: boolean;
      goal?: CoworkGoal | null;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    exportSessionDiagnostics?: (options: {
      sessionId: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    getSessionMessageRailIndex?: (sessionId: string) => Promise<{
      success: boolean;
      items?: import('../../shared/cowork/rail').CoworkMessageRailIndexItem[];
      error?: string;
    }>;
  };
  dialog: {
    selectDirectory: () => Promise<{ success: boolean; path: string | null }>;
    selectFile: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; path: string | null }>;
    selectFiles: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; paths: string[] }>;
    getPathForFile?: (file: File) => string;
    saveInlineFile: (options: {
      dataBase64: string;
      fileName?: string;
      mimeType?: string;
      cwd?: string;
    }) => Promise<{ success: boolean; path: string | null; error?: string }>;
    readFileAsDataUrl: (
      filePath: string,
    ) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
    getPathForFile?: (file: File) => string;
    statFile: (
      filePath: string,
    ) => Promise<{ success: boolean; isFile?: boolean; isDirectory?: boolean; size?: number; mtimeMs?: number; error?: string }>;
    readTextFile: (
      filePath: string,
    ) => Promise<{
      success: boolean;
      content?: string;
      size?: number;
      readBytes?: number;
      truncated?: boolean;
      error?: string;
    }>;
    /** 文本产物预览专用：整文件 utf8 读回（上限 64MB），不经过 data URL 解码。
     *  可选 —— 旧版主进程没有这个通道时调用方回退到 readFileAsDataUrl。 */
    readTextFileFull?: (
      filePath: string,
    ) => Promise<{
      success: boolean;
      content?: string;
      size?: number;
      readBytes?: number;
      truncated?: boolean;
      error?: string;
    }>;
    generateThumbnail: (
      request: import('../../shared/library/thumbnail').LibraryThumbnailGenerateRequest,
    ) => Promise<import('../../shared/library/thumbnail').LibraryThumbnailGenerateResponse>;
    cancelThumbnail: (
      requestId: string,
    ) => Promise<{ success: boolean; canceled: boolean }>;
    saveFileCopy: (
      filePath: string,
    ) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    showMessageBox: (options: {
      message: string;
      type?: 'none' | 'info' | 'error' | 'question' | 'warning';
      title?: string;
    }) => Promise<{ response: number }>;
  };
  shell: {
    openPath: (filePath: string) => Promise<ShellActionResponse>;
    showItemInFolder: (filePath: string) => Promise<ShellActionResponse>;
    openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
    openHtmlInBrowser: (htmlContent: string) => Promise<{ success: boolean; error?: string }>;
    getBrowserApps: (options?: {
      projectDirectory?: string;
    }) => Promise<{
      success: boolean;
      apps: Array<{ name: string; path: string; isDefault: boolean; icon?: string }>;
      error?: string;
    }>;
    getAppsForFile: (
      filePath: string,
    ) => Promise<{
      success: boolean;
      apps: Array<{ name: string; path: string; isDefault: boolean; icon?: string }>;
      error?: string;
    }>;
    openUrlWithApp: (
      url: string,
      appPath: string,
    ) => Promise<ShellActionResponse>;
    openPathWithApp: (
      filePath: string,
      appPath: string,
    ) => Promise<ShellActionResponse>;
  };
  clipboard: {
    writeText: (text: string) => Promise<{ success: boolean; error?: string }>;
    writeImageFromFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    writeImageFromDataUrl: (dataUrl: string) => Promise<{ success: boolean; error?: string }>;
  };
  htmlShare: {
    createFromHtmlFile: (options: {
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    updateFromHtmlFile: (options: {
      shareId: string;
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      currentStatus?: HtmlShareStatus;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    getByHtmlFile: (options: {
      filePath: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    createFromArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
      fileName?: string;
      filePath?: string;
      content?: string;
      remoteUrl?: string;
    }) => Promise<HtmlShareResult>;
    updateFromArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      shareId: string;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
      fileName?: string;
      filePath?: string;
      content?: string;
      remoteUrl?: string;
      currentStatus?: HtmlShareStatus;
    }) => Promise<HtmlShareResult>;
    getByArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      sessionId?: string;
      artifactId?: string;
      filePath?: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    createFromGeneratedVideo: (options: {
      taskId: string;
      outputIndex: number;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    getGeneratedVideoSource: (options: {
      taskId: string;
      outputIndex: number;
    }) => Promise<{
      success: boolean;
      share?: HtmlShareResult | null;
      state?: string;
      assetStatus?: string;
      retryAfterMs?: number;
      failureReason?: string;
      error?: string;
      code?: number;
    }>;
    resolveLegacyGeneratedVideoSource: (options: {
      resultUrl: string;
    }) => Promise<{
      success: boolean;
      taskId?: string;
      outputIndex?: number;
      error?: string;
      code?: number;
    }>;
    getBySource: (options: {
      sourceType: HtmlShareSourceType;
      clientSourceKey: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    updateStatus: (options: {
      shareId: string;
      status: HtmlShareConfigurableStatus;
    }) => Promise<HtmlShareResult>;
    updateAccessMode: (options: {
      shareId: string;
      accessMode: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    disable: (shareId: string) => Promise<HtmlShareResult>;
    deletePermanently: (shareId: string) => Promise<HtmlSharePermanentDeleteResult>;
    get: (shareId: string) => Promise<{ success: boolean; share?: unknown; error?: string }>;
    getQuota: () => Promise<{
      success: boolean;
      data?: PublishingQuota;
      error?: string;
      code?: number;
    }>;
    getTrialPolicy: () => Promise<{
      success: boolean;
      data?: PublishingTrialPolicy;
      error?: string;
      code?: number;
    }>;
    // getAnalytics: (options: HtmlShareAnalyticsInput) => Promise<HtmlShareAnalyticsResult>; // 数据分析暂未开放 2026-09-02
  };
  shareDeployment: {
    detectProjectCandidates: (
      options: ShareDeploymentDetectCandidatesInput,
    ) => Promise<ShareDeploymentDetectCandidatesResult>;
    analyzeProjectDirectory: (
      options: ShareDeploymentAnalyzeProjectInput,
    ) => Promise<ShareDeploymentProjectAnalysis>;
    selectPersistencePath: (
      options: ShareDeploymentSelectPersistencePathInput,
    ) => Promise<ShareDeploymentSelectPersistencePathResult>;
    createNodeDeployment: (
      options: ShareDeploymentCreateNodeInput,
    ) => Promise<ShareDeploymentResult>;
    get: (deploymentId: string) => Promise<ShareDeploymentResult>;
    getByLocalService: (options: ShareDeploymentGetByLocalServiceInput) => Promise<ShareDeploymentResult>;
    getPersistence: (deploymentId: string) => Promise<ShareDeploymentPersistenceInfoResult>;
    downloadPersistenceArchive: (
      options: ShareDeploymentDownloadPersistenceInput,
    ) => Promise<ShareDeploymentDownloadPersistenceResult>;
  };
  sites: {
    list: (options?: SiteListOptions) => Promise<SiteResult<SiteListData>>;
    get: (shareId: string) => Promise<SiteResult<SiteDetail>>;
    updateTitle: (input: SiteUpdateTitleInput) => Promise<SiteResult<SiteDetail>>;
    updateAccessMode: (input: SiteUpdateAccessModeInput) => Promise<SiteResult<SiteDetail>>;
    updateAccessStatus: (input: SiteUpdateAccessStatusInput) => Promise<SiteResult<SiteDetail>>;
    delete: (shareId: string) => Promise<SiteResult<null>>;
    getAnalytics: (
      shareId: string,
      options?: SiteAnalyticsOptions,
    ) => Promise<SiteResult<SiteAnalytics>>;
    getDeploymentQuota: (
      options?: SiteDeploymentQuotaOptions,
    ) => Promise<SiteResult<SiteDeploymentQuota>>;
    createQuotaReservation: (
      input: SiteQuotaReservationInput,
    ) => Promise<SiteResult<SiteQuotaReservation>>;
    releaseQuotaReservation: (reservationId: string) => Promise<SiteResult<null>>;
  };
  library: {
    listLocal: (
      options?: LibraryLocalListOptions,
    ) => Promise<LibraryResult<LibraryLocalListData>>;
    listLocalTaskGroups: (
      options?: LibraryLocalTaskGroupsOptions,
    ) => Promise<LibraryResult<LibraryLocalTaskGroupsData>>;
    listLocalTaskItems: (
      options: LibraryLocalTaskItemsOptions,
    ) => Promise<LibraryResult<LibraryLocalTaskItemsData>>;
    listCloud: (
      options?: LibraryCloudListOptions,
    ) => Promise<LibraryResult<LibraryCloudListData>>;
    getLocalItems: (
      input: LibraryGetLocalItemsInput,
    ) => Promise<LibraryResult<LibraryGetLocalItemsData>>;
    getLocalDetail: (itemId: string) => Promise<LibraryResult<LibraryLocalDetailData>>;
    getSessionArtifactFiles: (
      sessionId: string,
    ) => Promise<LibraryResult<LibraryGetSessionArtifactFilesData>>;
    recordCandidates: (
      candidates: LibraryArtifactCandidate[],
    ) => Promise<LibraryResult<LibraryRecordCandidatesData>>;
    addLocalFiles: (
      filePaths: string[],
    ) => Promise<LibraryResult<LibraryAddLocalFilesData>>;
    syncWorkspaceFiles: () => Promise<LibraryResult<undefined>>;
    setFavorite: (
      input: LibraryFavoriteInput,
    ) => Promise<LibraryResult<{ favorite: boolean }>>;
    openLocal: (itemId: string) => Promise<LibraryResult<null>>;
    revealLocal: (itemId: string) => Promise<LibraryResult<null>>;
    repairIndex: () => Promise<LibraryResult<LibraryIndexStatus>>;
    getIndexStatus: () => Promise<LibraryResult<LibraryIndexStatus>>;
    getBackfillState: () => Promise<LibraryResult<LibraryBackfillState>>;
    setBackfillState: (
      state: LibraryBackfillState,
    ) => Promise<LibraryResult<LibraryBackfillState>>;
    onChanged: (callback: (payload: LibraryChangedPayload) => void) => () => void;
  };
  asr: {
    transcribeAudio: (options: AsrTranscribeAudioRequest) => Promise<AsrTranscribeAudioResult>;
    /** 火山 one-shot 兜底转写（免费）：TranscribeAudio 报错时代替之。 */
    volcOneShotTranscribe: (options: AsrTranscribeAudioRequest) => Promise<AsrTranscribeAudioResult>;
    volcRealtime: {
      start: () => Promise<VolcAsrRealtimeStartResult>;
      sendAudio: (options: VolcAsrSendAudioRequest) => Promise<void>;
      finish: (options: VolcAsrFinishRequest) => Promise<VolcAsrRealtimeFinishResult>;
      cancel: (options: VolcAsrCancelRequest) => Promise<void>;
      onText: (callback: (data: VolcAsrTextEvent) => void) => () => void;
      onError: (callback: (data: VolcAsrErrorEvent) => void) => () => void;
    };
  };
  officeRequirements: {
    listPendingConfirmations: (cwd: string) => Promise<import('../../../shared/office/requirements/types').PendingRelationConfirmation[]>;
    resolveConfirmation: (request: {
      cwd: string;
      taskId: string;
      relationKey: string;
      decision: import('../../../shared/office/requirements/constants').ConfirmationDecision;
      candidateRevision?: number;
      fingerprint?: string;
    }) => Promise<{
      decision: import('../../../shared/office/requirements/constants').ConfirmationDecision;
      relationKey: string;
      report: import('../../../shared/office/requirements/types').RequirementsTaskReport | null;
      idempotent?: boolean;
    }>;
  };
  artifact: {
    office: OfficeBridges;
    markdown: MarkdownFileBridge;
    imageEditing: ImageEditingBridge;
    watchFile: (filePath: string) => Promise<void>;
    unwatchFile: (filePath: string) => Promise<void>;
    onFileChanged: (callback: (data: { filePath: string }) => void) => () => void;
    createPreviewSession: (
      filePath: string,
    ) => Promise<{ success: boolean; sessionId?: string; url?: string; error?: string; reason?: 'file-not-found' }>;
    createOfficePreviewSession: (
      filePath: string,
    ) => Promise<{ success: boolean; sessionId?: string; url?: string; error?: string; reason?: 'file-not-found' }>;
    destroyPreviewSession: (sessionId: string) => Promise<{ success: boolean }>;
    clearBrowserCookies: () => Promise<{ success: boolean; error?: string }>;
    clearBrowserCache: () => Promise<{ success: boolean; error?: string }>;
    saveBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      imageDataUrl: string;
      viewportWidth: number;
      viewportHeight: number;
      targetRect?: BrowserAnnotationRect;
      markerViewportPoint?: { x: number; y: number };
      compact?: boolean;
    }) => Promise<{ success: boolean; asset?: BrowserAnnotationScreenshotRef; error?: string }>;
    readBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      assetId: string;
    }) => Promise<{ success: boolean; dataUrl?: string; byteSize?: number; error?: string }>;
    deleteBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      assetId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    deleteBrowserAnnotationBatchAssets: (input: {
      draftKey: string;
      batchId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    listLocalWebServices: (options?: ListLocalWebServicesOptions) => Promise<LocalWebService[]>;
  };
  autoLaunch: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{
      success: boolean;
      enabled?: boolean;
      error?: string;
      errorCode?: string;
    }>;
  };
  preventSleep: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; enabled?: boolean; error?: string }>;
  };
  appInfo: {
    getVersion: () => Promise<string>;
    getSystemLocale: () => Promise<string>;
    /** 程序安装目录(工作目录护栏用)。 */
    getInstallDirectory: () => Promise<string>;
    getKeyfromAttribution: () => Promise<{ firstKeyfrom: string; latestKeyfrom: string }>;
    relaunch: () => Promise<void>;
    openSystemNotificationSettings: () => Promise<{ success: boolean; error?: string }>;
  };
  appUpdate: {
    getState: () => Promise<AppUpdateRuntimeState>;
    checkNow: (options?: {
      manual?: boolean;
      userId?: string | null;
    }) => Promise<AppUpdateCheckResult>;
    retryDownload: () => Promise<{ success: boolean; state: AppUpdateRuntimeState }>;
    installReady: () => Promise<{ success: boolean; state: AppUpdateRuntimeState; error?: string }>;
    getCompletedUpdate: () => Promise<{ version: string | null }>;
    getActiveWorkloads: () => Promise<AppUpdateActiveWorkloads>;
    onStateChanged: (callback: (data: AppUpdateRuntimeState) => void) => () => void;
  };
  readDocument: (documentName: string) => Promise<{ success: boolean; content?: string; error?: string }>;
  shareDeployment: {
    detectProjectCandidates: (
      input: import('../../shared/shareDeployment/constants').ShareDeploymentDetectCandidatesInput,
    ) => Promise<import('../../shared/shareDeployment/constants').ShareDeploymentDetectCandidatesResult>;
    analyzeProjectDirectory: (
      input: import('../../shared/shareDeployment/constants').ShareDeploymentAnalyzeProjectInput,
    ) => Promise<import('../../shared/shareDeployment/constants').ShareDeploymentProjectAnalysis>;
    createNodeDeployment: (
      input: import('../../shared/shareDeployment/constants').ShareDeploymentCreateNodeInput,
    ) => Promise<import('../../shared/shareDeployment/constants').ShareDeploymentResult>;
    get: (deploymentId: string) => Promise<import('../../shared/shareDeployment/constants').ShareDeploymentResult>;
    getByLocalService: (
      input: import('../../shared/shareDeployment/constants').ShareDeploymentGetByLocalServiceInput,
    ) => Promise<import('../../shared/shareDeployment/constants').ShareDeploymentResult>;
  };
  log: {
    getPath: () => Promise<string>;
    openFolder: () => Promise<void>;
    exportZip: () => Promise<{
      success: boolean;
      canceled?: boolean;
      path?: string;
      missingEntries?: string[];
      error?: string;
    }>;
    fromRenderer: (level: string, tag: string, message: string) => void;
  };
  plugins: {
    list: () => Promise<{
      success: boolean;
      plugins?: Array<{
        pluginId: string;
        version?: string;
        description?: string;
        source: 'npm' | 'clawhub' | 'git' | 'local' | 'bundled' | 'openclaw';
        enabled: boolean;
        canUninstall: boolean;
        hasConfig: boolean;
      }>;
      error?: string;
    }>;
    install: (params: {
      source: 'npm' | 'clawhub' | 'git' | 'local';
      spec: string;
      registry?: string;
      version?: string;
    }) => Promise<{ ok: boolean; pluginId?: string; version?: string; error?: string }>;
    uninstall: (pluginId: string) => Promise<{ ok: boolean; error?: string }>;
    setEnabled: (pluginId: string, enabled: boolean) => Promise<{ ok: boolean; error?: string }>;
    getConfigSchema: (pluginId: string) => Promise<{
      success: boolean;
      schema?: {
        configSchema: Record<string, unknown>;
        uiHints: Record<
          string,
          {
            label?: string;
            help?: string;
            sensitive?: boolean;
            advanced?: boolean;
            placeholder?: string;
            order?: number;
          }
        >;
      } | null;
      config?: Record<string, unknown> | null;
      error?: string;
    }>;
    saveConfig: (
      pluginId: string,
      config: Record<string, unknown>,
    ) => Promise<{ ok: boolean; error?: string }>;
    batchSave: (changes: {
      toggles?: Array<{ pluginId: string; enabled: boolean }>;
      configs?: Array<{ pluginId: string; config: Record<string, unknown> }>;
    }) => Promise<{ ok: boolean; error?: string }>;
    detect: () => Promise<{ plugins: string[]; error?: string }>;
    sync: () => Promise<{ synced: string[]; error?: string }>;
    checkUpdates: (pluginIds?: string[]) => Promise<{
      success: boolean;
      updates?: Array<{
        pluginId: string;
        currentVersion: string | null;
        latestVersion: string | null;
        hasUpdate: boolean;
        error?: string;
      }>;
      error?: string;
    }>;
    update: (pluginId: string) => Promise<{ ok: boolean; version?: string; error?: string }>;
    onInstallLog: (callback: (line: string) => void) => () => void;
  };
  im: {
    getConfig: () => Promise<{ success: boolean; config?: IMGatewayConfig; error?: string }>;
    setConfig: (
      config: Partial<IMGatewayConfig>,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    syncConfig: () => Promise<{ success: boolean; skipped?: boolean; error?: string }>;
    startGateway: (platform: Platform) => Promise<{ success: boolean; error?: string }>;
    stopGateway: (platform: Platform) => Promise<{ success: boolean; error?: string }>;
    testGateway: (
      platform: Platform,
      configOverride?: Partial<IMGatewayConfig>,
    ) => Promise<{ success: boolean; result?: IMConnectivityTestResult; error?: string }>;
    getStatus: () => Promise<{ success: boolean; status?: IMGatewayStatus; error?: string }>;
    getLocalIp: () => Promise<string>;
    getOpenClawConfigSchema: () => Promise<{
      success: boolean;
      result?: {
        schema: Record<string, unknown>;
        uiHints: Record<string, Record<string, unknown>>;
      };
      error?: string;
    }>;
    weixinQrLoginStart: () => Promise<{
      success: boolean;
      qrDataUrl?: string;
      message: string;
      sessionKey?: string;
    }>;
    weixinQrLoginWait: (sessionKey?: string) => Promise<{
      success: boolean;
      connected: boolean;
      message: string;
      accountId?: string;
      alreadyConnected?: boolean;
    }>;

    // POPO QR login
    popoQrLoginStart: () => Promise<{
      success: boolean;
      qrUrl?: string;
      taskToken?: string;
      timeoutMs?: number;
      message?: string;
    }>;
    popoQrLoginPoll: (taskToken: string) => Promise<{
      success: boolean;
      appKey?: string;
      appSecret?: string;
      aesKey?: string;
      message: string;
    }>;

    // POPO Multi-Instance
    addPopoInstance: (
      name: string,
    ) => Promise<{
      success: boolean;
      instance?: import('./im').PopoInstanceConfig;
      error?: string;
    }>;
    deletePopoInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setPopoInstanceConfig: (
      instanceId: string,
      config: Record<string, unknown>,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;

    listPairingRequests: (platform: string, accountId?: string) => Promise<IMPairingListResult>;
    approvePairingCode: (
      platform: string,
      code: string,
      accountId?: string,
    ) => Promise<{ success: boolean; error?: string }>;
    rejectPairingRequest: (
      platform: string,
      code: string,
      accountId?: string,
    ) => Promise<{ success: boolean; error?: string }>;
    nimQrLoginStart: () => Promise<{
      uuid: string;
      qrValue: string;
      expiresIn: number;
      pollInterval: number;
      credentialKind: 'split';
      rawData: Record<string, unknown> | null;
    }>;
    nimQrLoginPoll: (uuid: string) => Promise<{
      status: 'pending' | 'success' | 'failed';
      credentials?: {
        appKey: string;
        account: string;
        token: string;
      };
      errorCode?: string;
      error?: string;
    }>;
    addNimInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: NimInstanceConfig; error?: string }>;
    deleteNimInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setNimInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addQQInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: QQInstanceConfig; error?: string }>;
    deleteQQInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setQQInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addFeishuInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: FeishuInstanceConfig; error?: string }>;
    deleteFeishuInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setFeishuInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addDingTalkInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: DingTalkInstanceConfig; error?: string }>;
    deleteDingTalkInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setDingTalkInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addEmailInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: EmailInstanceConfig; error?: string }>;
    deleteEmailInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setEmailInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addWecomInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: WecomInstanceConfig; error?: string }>;
    deleteWecomInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setWecomInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addTelegramInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: TelegramInstanceConfig; error?: string }>;
    deleteTelegramInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setTelegramInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addDiscordInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: DiscordInstanceConfig; error?: string }>;
    deleteDiscordInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setDiscordInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    onStatusChange: (callback: (status: IMGatewayStatus) => void) => () => void;
    onMessageReceived: (callback: (message: IMMessage) => void) => () => void;
  };
  scheduledTasks: {
    list: () => Promise<{
      success: boolean;
      ready?: boolean;
      tasks?: import('../../scheduledTask/types').ScheduledTask[];
      error?: string;
    }>;
    get: (id: string) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    create: (input: import('../../scheduledTask/types').ScheduledTaskInput) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    update: (
      id: string,
      input: Partial<import('../../scheduledTask/types').ScheduledTaskInput>,
    ) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    toggle: (
      id: string,
      enabled: boolean,
    ) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      warning?: string;
      error?: string;
    }>;
    runManually: (id: string) => Promise<{
      success: boolean;
      error?: string;
      /** 任务模型不可用被 main 侧兜底换掉时，换成的模型 ref；没换为 null。 */
      switchedTo?: string | null;
      /**
       * [2026-11-19 产品第 3 条] 同一任务在飞轮未结束时，这次执行排队等它
       * 结束（引擎不再拒绝）；true = 已受理排队，渲染层显示排队提示。
       */
      queuedBehindActiveRun?: boolean;
    }>;
    stop: (id: string) => Promise<{ success: boolean; error?: string }>;
    listRuns: (
      taskId: string,
      limit?: number,
      offset?: number,
      filter?: import('../../scheduledTask/types').RunFilter,
    ) => Promise<{
      success: boolean;
      ready?: boolean;
      runs?: import('../../scheduledTask/types').ScheduledTaskRun[];
      error?: string;
    }>;
    countRuns: (taskId: string) => Promise<{ success: boolean; count?: number; error?: string }>;
    listAllRuns: (
      limit?: number,
      offset?: number,
      filter?: import('../../scheduledTask/types').RunFilter,
    ) => Promise<{
      success: boolean;
      ready?: boolean;
      runs?: import('../../scheduledTask/types').ScheduledTaskRunWithName[];
      error?: string;
    }>;
    resolveSession: (
      input: string | { sessionId?: string | null; sessionKey?: string | null },
    ) => Promise<{
      success: boolean;
      session?: import('./cowork').CoworkSession | null;
      error?: string;
    }>;
    listChannels: () => Promise<{
      success: boolean;
      channels?: import('../../scheduledTask/types').ScheduledTaskChannelOption[];
      error?: string;
    }>;
    listChannelConversations?: (
      channel: string,
      accountId?: string,
      filterAccountId?: string,
    ) => Promise<{
      success: boolean;
      conversations?: import('../../scheduledTask/types').ScheduledTaskConversationOption[];
      error?: string;
    }>;
    onStatusUpdate: (
      callback: (data: import('../../scheduledTask/types').ScheduledTaskStatusEvent) => void,
    ) => () => void;
    onRunUpdate: (
      callback: (data: import('../../scheduledTask/types').ScheduledTaskRunEvent) => void,
    ) => () => void;
    onRefresh: (callback: () => void) => () => void;
  };
  permissions: {
    checkCalendar: () => Promise<{
      success: boolean;
      status?: string;
      error?: string;
      autoRequested?: boolean;
    }>;
    requestCalendar: () => Promise<{
      success: boolean;
      granted?: boolean;
      status?: string;
      error?: string;
    }>;
  };
  auth: {
    login: (loginUrl?: string) => Promise<AuthLoginResult>;
    exchange: (
      code: string,
    ) => Promise<{ success: boolean; user?: any; quota?: any; error?: string }>;
    getUser: () => Promise<{
      success: boolean;
      status?: AuthSessionStatus;
      hasCredentials?: boolean;
      cachedUser?: any;
      user?: any;
      quota?: any;
    }>;
    getQuota: () => Promise<{ success: boolean; quota?: any }>;
    logout: (options?: AuthLogoutOptions) => Promise<{ success: boolean }>;
    refreshToken: () => Promise<{
      success: boolean;
      accessToken?: string;
      outcome?: AuthRefreshOutcome;
    }>;
    getAccessToken: () => Promise<string | null>;
    getModels: (options?: { force?: boolean }) => Promise<{
      success: boolean;
      error?: string;
      // stale=true：主进程抓取失败，回的是上次成功缓存的清单。
      stale?: boolean;
      models?: Array<{
        modelId: string;
        modelName: string;
        provider: string;
        apiFormat: string;
        runtimeProfile?: import('../../shared/providers/modelRuntimeProfiles').ModelRuntimeProfile;
        supportsImage?: boolean;
        supportsVideo?: boolean;
        supportsThinking?: boolean;
        supportsToolCalling?: boolean;
        agenticReady?: boolean;
        maxTokens?: number;
        explicitContextCache?: boolean;
        contextWindow?: number;
        costMultiplier?: number;
        description?: string;
        moreModel?: boolean;
        accessible?: boolean;
        restrictionHint?: string;
        isDefaultText?: number;
        isDefaultImage?: number;
        modelType?: number;
        hideInUI?: boolean;
        iconUrl?: string;
        iconUrlDark?: string;
        group?: string;
        priceIndex?: number;
        sortOrder?: number;
        tags?: string[];
        // 模型评分（2026-11-09 后端新增，9 字段）：1 个综合分 + 8 个维度分。
        // 字段 → 意图路由维度的映射见主进程 intentModelRouting.ts 的
        // SERVER_SCORE_DIMENSION_KEYS。null = 未评测（映射层归一成 undefined）。
        score?: number;
        scoreAg?: number;
        scoreCo?: number;
        scoreRe?: number;
        scoreMm?: number;
        scoreKn?: number;
        scoreMl?: number;
        scoreIf?: number;
        scoreMa?: number;
      }>;
    }>;
    getPricingCatalog: () => Promise<{
      success: boolean;
      textModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        description?: string;
        supportsImage?: boolean;
        supportsThinking?: boolean;
        contextWindow?: number | null;
        costMultiplier?: number;
        moreModel?: boolean;
        iconUrl?: string;
        iconUrlDark?: string;
      }>;
      imageModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        mediaType?: string;
        description?: string;
        capabilities?: string | null;
        billingUnit?: string;
        unitLabel?: string;
        unitCredits?: number;
        unitPriceYuan?: number;
        pricingDescription?: string | null;
      }>;
      videoModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        mediaType?: string;
        description?: string;
        capabilities?: string | null;
        billingUnit?: string;
        unitLabel?: string;
        unitCredits?: number;
        unitPriceYuan?: number;
        pricingDescription?: string | null;
      }>;
      error?: string;
    }>;
    getPendingCallback: () => Promise<string | null>;
    onCallback: (callback: (data: { code: string }) => void) => () => void;
    onQuotaChanged: (callback: () => void) => () => void;
    onSessionChanged: (callback: (event: AuthSessionChangedEvent) => void) => () => void;
    onLifecycleEvent: (callback: (event: AuthLifecycleEvent) => void) => () => void;
  };
  commandDispatcher: {
    handleCommand: (payload: unknown) => Promise<{
      status: string;
      exitCode?: number;
      costMs?: number;
    }>;
    confirmForceExit: (commandId: string) => Promise<{ success: boolean }>;
    onForceExitDialog: (callback: (event: ForceExitDialogEvent) => void) => () => void;
    onKickOffline: (callback: (event: KickOfflineEvent) => void) => () => void;
  };
  media: {
    getModels: (type: 'image' | 'video') => Promise<{ success: boolean; models?: Array<{ modelId: string; displayName: string; provider: string; mediaType: string; generationTimeout: number; pricing: Record<string, unknown> }>; error?: string }>;
    getTaskStatus: (taskId: number, type: 'image' | 'video') => Promise<{ success: boolean; task?: Record<string, unknown>; error?: string }>;
  };
  enterprise: {
    getConfig: () => Promise<{
      ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
      disableUpdate?: boolean;
      version: string;
      name: string;
    } | null>;
  };
  enterpriseAccount: {
    getContext: () => Promise<EnterpriseAccountContextResult>;
    getIdentities: () => Promise<EnterpriseAccountIdentitiesResult>;
    requestQuotaIncrease: (
      enterpriseId: number,
      requestType: EnterpriseQuotaRequestType,
    ) => Promise<EnterpriseQuotaRequestResult>;
    onContextInvalidated: (callback: () => void) => () => void;
  };
  networkStatus: {
    send: (status: 'online' | 'offline') => void;
  };
  auth: {
    login: (loginUrl?: string) => Promise<AuthLoginResult>;
    exchange: (code: string) => Promise<{
      success: boolean;
      user?: import('../store/slices/authSlice').UserProfile;
      quota?: {
        planName: string;
        subscriptionStatus: string;
        creditsLimit: number;
        creditsUsed: number;
        creditsRemaining: number;
      };
      error?: string;
    }>;
    getUser: () => Promise<{
      success: boolean;
      status?: AuthSessionStatus;
      hasCredentials?: boolean;
      cachedUser?: import('../store/slices/authSlice').UserProfile | null;
      user?: import('../store/slices/authSlice').UserProfile;
      quota?: {
        planName: string;
        subscriptionStatus: string;
        creditsLimit: number;
        creditsUsed: number;
        creditsRemaining: number;
      };
    }>;
    getQuota: () => Promise<{
      success: boolean;
      quota?: {
        planName: string;
        subscriptionStatus: string;
        creditsLimit: number;
        creditsUsed: number;
        creditsRemaining: number;
      };
    }>;
    logout: (options?: AuthLogoutOptions) => Promise<{ success: boolean }>;
    refreshToken: () => Promise<{
      success: boolean;
      accessToken?: string;
      outcome?: AuthRefreshOutcome;
    }>;
    getAccessToken: () => Promise<string | null>;
    getPendingCallback: () => Promise<string | null>;
    onCallback: (callback: (data: { code: string }) => void) => () => void;
    onQuotaChanged: (callback: () => void) => () => void;
    onSessionChanged: (callback: (event: AuthSessionChangedEvent) => void) => () => void;
    onLifecycleEvent: (callback: (event: AuthLifecycleEvent) => void) => () => void;
  };
  qwen: Record<string, never>;
  feishu: {
    install: {
      qrcode: (isLark: boolean) => Promise<{
        url: string;
        deviceCode: string;
        interval: number;
        expireIn: number;
      }>;
      poll: (deviceCode: string) => Promise<{
        done: boolean;
        appId?: string;
        appSecret?: string;
        domain?: string;
        error?: string;
      }>;
      verify: (
        appId: string,
        appSecret: string,
      ) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };
  };
  dingtalk: {
    install: {
      qrcode: () => Promise<{
        url: string;
        deviceCode: string;
        interval: number;
        expireIn: number;
      }>;
      poll: (deviceCode: string) => Promise<{
        done: boolean;
        clientId?: string;
        clientSecret?: string;
        error?: string;
      }>;
      verify: (
        clientId: string,
        clientSecret: string,
      ) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };
  };
  githubCopilot: {
    requestDeviceCode: () => Promise<{
      userCode: string;
      verificationUri: string;
      deviceCode: string;
      interval: number;
      expiresIn: number;
    }>;
    pollForToken: (
      deviceCode: string,
      interval: number,
      expiresIn: number,
    ) => Promise<{
      success: boolean;
      token?: string;
      githubUser?: string;
      baseUrl?: string;
      error?: string;
    }>;
    cancelPolling: () => Promise<void>;
    signOut: () => Promise<void>;
    refreshToken: () => Promise<{
      success: boolean;
      token?: string;
      baseUrl?: string;
      error?: string;
    }>;
    onTokenUpdated: (callback: (data: { token: string; baseUrl: string }) => void) => () => void;
  };
  openaiCodexOAuth: {
    start: () => Promise<
      | { success: true; email: string | null; accountId: string | null; expiresAt: number }
      | { success: false; error: string }
    >;
    cancel: () => Promise<void>;
    logout: () => Promise<void>;
    status: () => Promise<
      | { loggedIn: true; email: string | null; accountId: string | null; expiresAt: number }
      | { loggedIn: false }
    >;
  };
  xaiOAuth: {
    start: () => Promise<
      | { success: true; email: string | null; flow: 'browser' | 'device-code' }
      | { success: false; error: string }
    >;
    cancel: () => Promise<void>;
    logout: () => Promise<void>;
    status: () => Promise<{
      loggedIn: boolean;
      email?: string;
      displayName?: string;
      expiresAt?: number;
    }>;
    onDeviceCode: (
      callback: (info: {
        userCode: string;
        verificationUri: string;
        verificationUriComplete?: string;
        expiresInMs: number;
      }) => void,
    ) => () => void;
  };
}

// IM Gateway types
interface EmailInstanceConfig {
  instanceId: string;
  instanceName: string;
  enabled: boolean;
  transport: 'imap' | 'ws';
  email: string;
  password?: string;
  apiKey?: string;
  agentId: string;
  imapHost?: string;
  imapPort?: number;
  smtpHost?: string;
  smtpPort?: number;
  allowFrom?: string[];
  replyMode?: 'immediate' | 'accumulated' | 'complete';
  replyTo?: 'sender' | 'all';
  a2aEnabled?: boolean;
  a2aAgentDomains?: string[];
  a2aMaxPingPongTurns?: number;
}

interface EmailMultiInstanceConfig {
  instances: EmailInstanceConfig[];
}

interface EmailInstanceStatus {
  instanceId: string;
  instanceName: string;
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  email: string | null;
  transport: 'imap' | 'ws' | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface EmailMultiInstanceStatus {
  instances: EmailInstanceStatus[];
}

interface IMGatewayConfig {
  dingtalk: DingTalkMultiInstanceConfig;
  feishu: FeishuMultiInstanceConfig;
  telegram: TelegramMultiInstanceConfig;
  qq: QQMultiInstanceConfig;
  discord: DiscordMultiInstanceConfig;
  nim: NimMultiInstanceConfig;
  'netease-bee': NeteaseBeeChanConfig;
  wecom: WecomMultiInstanceConfig;
  popo: PopoMultiInstanceConfig;
  weixin: WeixinOpenClawConfig;
  email: EmailMultiInstanceConfig;
  settings: IMSettings;
}

interface DingTalkOpenClawConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist';
  sessionTimeout: number;
  separateSessionByConversation: boolean;
  groupSessionScope: 'group' | 'group_sender';
  sharedMemoryAcrossConversations: boolean;
  gatewayBaseUrl: string;
  debug: boolean;
}

interface DingTalkInstanceConfig extends DingTalkOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface DingTalkInstanceStatus extends DingTalkGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface DingTalkMultiInstanceConfig {
  instances: DingTalkInstanceConfig[];
}

interface DingTalkMultiInstanceStatus {
  instances: DingTalkInstanceStatus[];
}

interface FeishuOpenClawGroupConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface FeishuOpenClawFooterConfig {
  status?: boolean;
  elapsed?: boolean;
}

interface FeishuOpenClawBlockStreamingCoalesceConfig {
  minChars?: number;
  maxChars?: number;
  idleMs?: number;
}

interface FeishuOpenClawConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  domain: 'feishu' | 'lark' | string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  groups: Record<string, FeishuOpenClawGroupConfig>;
  historyLimit: number;
  streaming: boolean;
  replyMode: 'auto' | 'static' | 'streaming';
  blockStreaming: boolean;
  footer: FeishuOpenClawFooterConfig;
  blockStreamingCoalesce?: FeishuOpenClawBlockStreamingCoalesceConfig;
  mediaMaxMb: number;
  debug: boolean;
}

interface FeishuInstanceConfig extends FeishuOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface FeishuInstanceStatus extends FeishuGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface FeishuMultiInstanceConfig {
  instances: FeishuInstanceConfig[];
}

interface FeishuMultiInstanceStatus {
  instances: FeishuInstanceStatus[];
}

interface TelegramOpenClawGroupConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface TelegramOpenClawConfig {
  enabled: boolean;
  botToken: string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  groups: Record<string, TelegramOpenClawGroupConfig>;
  historyLimit: number;
  replyToMode: 'off' | 'first' | 'all';
  linkPreview: boolean;
  streaming: 'off' | 'partial' | 'block' | 'progress';
  mediaMaxMb: number;
  proxy: string;
  webhookUrl: string;
  webhookSecret: string;
  debug: boolean;
}

interface TelegramInstanceConfig extends TelegramOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface TelegramInstanceStatus extends TelegramGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface TelegramMultiInstanceConfig {
  instances: TelegramInstanceConfig[];
}

interface TelegramMultiInstanceStatus {
  instances: TelegramInstanceStatus[];
}

interface DiscordOpenClawGuildConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface DiscordOpenClawConfig {
  enabled: boolean;
  botToken: string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  guilds: Record<string, DiscordOpenClawGuildConfig>;
  historyLimit: number;
  streaming: 'off' | 'partial' | 'block' | 'progress';
  mediaMaxMb: number;
  proxy: string;
  debug: boolean;
}

interface NimP2pConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimTeamConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimQChatConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimAdvancedConfig {
  mediaMaxMb?: number;
  textChunkLimit?: number;
  debug?: boolean;
  legacyLogin?: boolean;
  weblbsUrl?: string;
  link_web?: string;
  nos_uploader?: string;
  nos_downloader_v2?: string;
  nosSsl?: boolean;
  nos_accelerate?: string;
  nos_accelerate_host?: string;
}

interface NimOpenClawConfig {
  enabled: boolean;
  nimToken?: string;
  appKey: string;
  account: string;
  token: string;
  antispamEnabled?: boolean;
  p2p?: NimP2pConfig;
  team?: NimTeamConfig;
  qchat?: NimQChatConfig;
  advanced?: NimAdvancedConfig;
}

interface NimInstanceConfig extends NimOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface NimMultiInstanceConfig {
  instances: NimInstanceConfig[];
}

interface NeteaseBeeChanConfig {
  enabled: boolean;
  clientId: string;
  secret: string;
  debug?: boolean;
}

interface QQConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  historyLimit: number;
  markdownSupport: boolean;
  imageServerBaseUrl: string;
  debug: boolean;
}

interface QQInstanceConfig extends QQConfig {
  instanceId: string;
  instanceName: string;
}

interface QQMultiInstanceConfig {
  instances: QQInstanceConfig[];
}

interface QQInstanceStatus extends QQGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface QQMultiInstanceStatus {
  instances: QQInstanceStatus[];
}

interface WecomConfig {
  enabled: boolean;
  botId: string;
  secret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  sendThinkingMessage: boolean;
  debug: boolean;
}

interface WecomInstanceConfig extends WecomConfig {
  instanceId: string;
  instanceName: string;
}

interface WecomMultiInstanceConfig {
  instances: WecomInstanceConfig[];
}

interface WecomInstanceStatus extends WecomGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface WecomMultiInstanceStatus {
  instances: WecomInstanceStatus[];
}

interface PopoOpenClawConfig {
  enabled: boolean;
  connectionMode: 'websocket' | 'webhook';
  appKey: string;
  appSecret: string;
  token: string;
  aesKey: string;
  webhookBaseUrl: string;
  webhookPath: string;
  webhookPort: number;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  textChunkLimit: number;
  richTextChunkLimit: number;
  debug: boolean;
}

interface PopoInstanceConfig extends PopoOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface PopoInstanceStatus extends PopoGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface PopoMultiInstanceConfig {
  instances: PopoInstanceConfig[];
}

interface PopoMultiInstanceStatus {
  instances: PopoInstanceStatus[];
}

interface WeixinOpenClawConfig {
  enabled: boolean;
  accountId: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  debug: boolean;
}

interface IMSettings {
  systemPrompt?: string;
  skillsEnabled: boolean;
}

interface IMGatewayStatus {
  dingtalk: DingTalkMultiInstanceStatus;
  feishu: FeishuMultiInstanceStatus;
  qq: QQMultiInstanceStatus;
  telegram: TelegramMultiInstanceStatus;
  discord: DiscordMultiInstanceStatus;
  nim: NimMultiInstanceStatus;
  'netease-bee': NeteaseBeeChanGatewayStatus;
  wecom: WecomMultiInstanceStatus;
  popo: PopoMultiInstanceStatus;
  weixin: WeixinGatewayStatus;
  email: EmailMultiInstanceStatus;
}

interface NimInstanceStatus extends NimGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface NimMultiInstanceStatus {
  instances: NimInstanceStatus[];
}

type IMConnectivityVerdict = 'pass' | 'warn' | 'fail';

type IMConnectivityCheckLevel = 'pass' | 'info' | 'warn' | 'fail';

type IMConnectivityCheckCode =
  | 'missing_credentials'
  | 'auth_check'
  | 'gateway_running'
  | 'inbound_activity'
  | 'outbound_activity'
  | 'platform_last_error'
  | 'feishu_group_requires_mention'
  | 'feishu_event_subscription_required'
  | 'discord_group_requires_mention'
  | 'telegram_privacy_mode_hint'
  | 'dingtalk_bot_membership_hint'
  | 'nim_p2p_only_hint'
  | 'qq_guild_mention_hint';

interface IMConnectivityCheck {
  code: IMConnectivityCheckCode;
  level: IMConnectivityCheckLevel;
  message: string;
  suggestion?: string;
}

interface IMConnectivityTestResult {
  platform: Platform;
  testedAt: number;
  verdict: IMConnectivityVerdict;
  checks: IMConnectivityCheck[];
}

interface DingTalkGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface FeishuGatewayStatus {
  connected: boolean;
  startedAt: string | null;
  botOpenId: string | null;
  error: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface TelegramGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botUsername: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface DiscordGatewayStatus {
  connected: boolean;
  starting: boolean;
  startedAt: number | null;
  lastError: string | null;
  botUsername: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface DiscordInstanceConfig extends DiscordOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface DiscordInstanceStatus extends DiscordGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface DiscordMultiInstanceConfig {
  instances: DiscordInstanceConfig[];
}

interface DiscordMultiInstanceStatus {
  instances: DiscordInstanceStatus[];
}

interface NimGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botAccount: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface NeteaseBeeChanGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botAccount: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface QQGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface WecomGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botId: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface PopoGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface WeixinGatewayStatus {
  connected: boolean;
  accountId: string | null;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface IMMessage {
  platform: Platform;
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName?: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
}

declare global {
  interface Window {
    electron: IElectronAPI;
    konikoniMigration: BrandMigrationBridge;
  }
}

export {};
