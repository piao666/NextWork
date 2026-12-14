import crypto from 'crypto';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  safeStorage,
  session,
  shell,
  type WebContents,
} from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

import { classifyErrorKey, CoworkErrorI18nKey } from '../common/coworkErrorClassify';
import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { buildGoalSettingMessageMetadata } from '../common/goalCommandDisplay';
import type { OpenClawSessionPatch } from '../common/openclawSession';
import { buildSessionTitleFromInput } from '../common/sessionTitle';
import { recordExpectedInterruption } from '../scheduledTask/expectedInterruptionLedger';
import {
  migrateScheduledTaskRunsToOpenclaw,
  migrateScheduledTasksToOpenclaw,
} from '../scheduledTask/migrate';
import type { ScheduledTask } from '../scheduledTask/types';
import {
  AgentId,
} from '../shared/agent/constants';
import { ApiIpcChannel } from '../shared/api/constants';
import { AppIpcChannel } from '../shared/app/constants';
import { AppSettingsAutoLaunchErrorCode, AppSettingsIpc } from '../shared/appSettings/constants';
import { type AppUpdateActiveWorkloads, AppUpdateIpc } from '../shared/appUpdate/constants';
import { ArtifactBrowserPartition, ArtifactPreviewIpc, ArtifactPreviewProtocol } from '../shared/artifactPreview/constants';
import {
  AuthIpcChannel,
  type AuthLifecycleEvent,
  AuthLifecycleEventType,
  type AuthLogoutOptions,
  AuthRefreshOutcome,
  AuthRefreshReason,
  type AuthSessionChangedEvent,
  AuthSessionChangeReason,
  AuthSessionStatus,
} from '../shared/auth/constants';
import { BrandMigrationPhase } from '../shared/branding/migration';
import {
  type AgentBrowserCredentialSavePromptRequest,
  AgentBrowserHostMenuAction,
  type AgentBrowserHostMenuRequest,
  type AgentBrowserHostMenuResponse,
  type AgentBrowserHostNavigateRequest,
  type AgentBrowserHostPageRequest,
  type AgentBrowserHostRequest,
  type AgentBrowserHostResponse,
  type AgentBrowserHostSetViewRequest,
  type AgentBrowserHostZoomRequest,
  AgentBrowserZoom,
  type BrowserControlGatewayRequest,
  BrowserControlRequestMethod,
  type BrowserDiagnosticResultStep,
  BrowserDiagnosticStatus,
  BrowserDiagnosticStep,
  BrowserDisplayMode,
  BrowserIpc,
  BrowserNetworkMode,
  BrowserRuntimeProfile,
  type BrowserWebAccessConfig,
  normalizeBrowserWebAccessConfig,
} from '../shared/browserWebAccess/constants';
import { CanvasIpc } from '../shared/canvas/constants';
import { ClipboardIpc } from '../shared/clipboard/constants';
import { CommandPlatform } from '../shared/commandDispatcher/constants';
import {
  type CoworkBrowserAnnotationMessageBatch,
  normalizeBrowserAnnotationBatches,
} from '../shared/cowork/browserAnnotations';
import {
  COWORK_BTW_EVENT_QUESTION_MAX_CHARS,
  COWORK_BTW_IDENTIFIER_MAX_CHARS,
  COWORK_BTW_RESULT_MAX_CHARS,
  type CoworkBtwAbortRequest,
  type CoworkBtwAbortResponse,
  type CoworkBtwEntry,
  type CoworkBtwSubmitRequest,
  type CoworkBtwSubmitResponse,
  normalizeCoworkBtwQuestion,
} from '../shared/cowork/btw';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  COWORK_TEMP_ATTACHMENTS_DIR_NAME,
  COWORK_TEMP_DIR_NAME,
  type CoworkActivityEvent,
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkForkMode,
  CoworkIpcChannel,
  CoworkOnboardingMessageKind,
  DIRECT_REPLAY_PROMPT_MARKER,
} from '../shared/cowork/constants';
import {
  buildCoworkImageAttachmentPreviews,
  buildCoworkLocalMediaAttachments,
  type CoworkImageAttachmentPreview,
  formatCoworkImageAttachmentLimit,
  validateCoworkImageAttachmentSize,
} from '../shared/cowork/imageAttachments';
import {
  getScheduledTaskDisplayTitle,
  hasLegacyScheduledTaskTitle,
} from '../shared/cowork/scheduledTaskSessionTitle';
import {
  type CoworkSelectedTextSnippet,
  normalizeCoworkSelectedTextSnippets,
} from '../shared/cowork/selectedText';
import {
  CoworkSteerRejectReason,
  CoworkSteerStatus,
} from '../shared/cowork/steer';
import { stripNullChars } from '../shared/cowork/text';
import {
  DataMigrationIpc,
  type DataMigrationLastRestoreResult,
  DataMigrationRestoreStatus,
} from '../shared/dataMigration/constants';
import { DialogIpc } from '../shared/dialog/constants';
import {
  HtmlShareAccessMode,
  type HtmlShareAccessMode as HtmlShareAccessModeValue,
  // type HtmlShareAnalyticsInput, // 数据分析暂未开放（后端无此功能），相关代码已注释 2026-09-02
  type HtmlShareConfigurableStatus,
  HtmlShareIpc,
  HtmlShareSourceType,
  type HtmlShareSourceType as HtmlShareSourceTypeValue,
  HtmlShareStatus,
  type HtmlShareStatus as HtmlShareStatusValue,
} from '../shared/htmlShare/constants';
import { IMPairingIpc } from '../shared/im/pairing';
import { imageEditMessageMetadata } from '../shared/imageEditing/messageSnapshot';
import { ImageEditingIpc, type ImageEditRequest } from '../shared/imageEditing/types';
import type {
  InstalledKitRecord,
  KitReference,
  ResolvedKitCapabilities,
} from '../shared/kit/constants';
import { KitStoreKey } from '../shared/kit/constants';
import { KnowledgeAuditChangedEvent, KnowledgeAuditIpc } from '../shared/knowledgeAudit/constants';
import { LibraryIpc } from '../shared/library/constants';
import {
  getLibraryThumbnailFailureDetails,
  isLibraryThumbnailFailureRetryable,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  type LibraryThumbnailGenerateRequest,
  type LibraryThumbnailGenerateResponse,
} from '../shared/library/thumbnail';
import type { LibraryChangedPayload } from '../shared/library/types';
import {
  type ListLocalWebServicesOptions,
  type LocalWebService,
  LocalWebServicesIpc,
} from '../shared/localWebServices/constants';
import { canonicalizeMediaModelId, HAPPYHORSE_1_1_MODEL_ID, mediaModelDisplayName } from '../shared/mediaModelAliases';
import {
  normalizeNotificationSettings,
  type NotificationSettings,
  TaskCompletionNotificationMode,
  WaitingNotificationKind,
} from '../shared/notifications/constants';
import { ConfirmationDecision, RequirementsIpc } from '../shared/office/requirements/constants';
import {
  OpenClawEngineIpc,
  OpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
} from '../shared/openclawEngine/constants';
import {
  ModelRuntimeProfile,
  OpenClawProviderId,
  ProviderConfig,
  ProviderName,
  resolveServerModelSupportsImage,
} from '../shared/providers';
import {
  ShareDeploymentCandidateSource,
  type ShareDeploymentCreateNodeInput,
  type ShareDeploymentDetectCandidatesInput,
  type ShareDeploymentDownloadPersistenceInput,
  type ShareDeploymentGetByLocalServiceInput,
  ShareDeploymentIpc,
  ShareDeploymentKind,
  ShareDeploymentPackageManager,
  type ShareDeploymentPersistence,
  ShareDeploymentPersistenceBindingKind,
  ShareDeploymentPersistenceProvider,
  ShareDeploymentPersistenceUpdateMode,
  type ShareDeploymentProjectCandidate,
  type ShareDeploymentSelectPersistencePathInput,
} from '../shared/shareDeployment/constants';
import type { ShellOpenFailureReason as ShellOpenFailureReasonType } from '../shared/shell/constants';
import { type ShellGetBrowserAppsInput, ShellIpc, ShellOpenFailureReason } from '../shared/shell/constants';
import { buildAccountOwnerKey, LOCAL_ACCOUNT_OWNER_KEY } from './accountOwner';
import { registerDistillationHandlers } from './agentDistillation/integration';
import { AgentManager } from './agentManager';
import { ALL_APP_NAMES, APP_NAME, APP_PROFILE, APP_USER_MODEL_ID, DB_FILENAME, DEEP_LINK_PROTOCOLS, PRODUCT_NAME } from './appConstants';
import { applyMacAppMenu } from './appMenu';
import { configureAppStorage, getAppStoragePaths } from './appStorage';
import { createLocalFileProtocolResponse } from './artifactLocalFileProtocol';
import { authQuotaGateStateFromQuota, AuthSubscriptionStatus, createDefaultAuthQuotaGateState, normalizeAuthQuota } from './authQuota';
import { type AutoLaunchStatus, getAutoLaunchStatus, isAutoLaunched, migrateAutoLaunchBranding, setAutoLaunchEnabled } from './autoLaunchManager';
import { BrowserCredentialApprovalService } from './browserCredentials/browserCredentialApprovalService';
import { BrowserCredentialService } from './browserCredentials/browserCredentialService';
import { getComputerUseLogDir, getRecentComputerUseLogEntries } from './computerUse/computerUseLogs';
import { type CoworkForkContextMessage, type CoworkMessage, type CoworkMessageMetadata, type CoworkSession, CoworkStore } from './coworkStore';
import { setLanguage, t } from './i18n';
import { IMGatewayConfig, IMGatewayManager } from './im';
import { bindCreatedAgent } from './im/agentCreationBindings';
import {
  approvePairingCode,
  IMPairingError,
  listPairingRequests,
  rejectPairingRequest,
} from './im/imPairingStore';
import { pollNimQrLogin, startNimQrLogin } from './im/nimQrLoginService';
import type {
  DingTalkInstanceConfig,
  DiscordInstanceConfig,
  EmailMultiInstanceConfig,
  FeishuInstanceConfig,
  NimInstanceConfig,
  Platform,
  QQInstanceConfig,
  TelegramInstanceConfig,
  WecomInstanceConfig,
} from './im/types';
import { registerAgentHandlers } from './ipcHandlers/agents';
import { registerAsrIpcHandlers, registerVolcAsrIpcHandlers, registerVolcOneShotAsrIpcHandler } from './ipcHandlers/asr';
import { registerBrowserCredentialHandlers } from './ipcHandlers/browserCredentials/handlers';
import { registerCommandDispatcherIpcHandlers } from './ipcHandlers/commandDispatcher';
import { registerCoworkSubagentHandlers } from './ipcHandlers/coworkSubagent';
import { registerDocClassifyHandlers } from './ipcHandlers/docClassify';
import { ensureDshEngineReady, registerDshHandlers } from './ipcHandlers/dsh/handlers';
import { registerImageEditingHandlers } from './ipcHandlers/imageEditing';
import { registerKitHandlers } from './ipcHandlers/kits';
import { registerKnowledgeAuditHandlers } from './ipcHandlers/knowledgeAudit';
import { registerMarkdownEditingHandlers } from './ipcHandlers/markdownEditing';
import { registerMcpHandlers } from './ipcHandlers/mcp';
import { registerNimQrLoginHandlers } from './ipcHandlers/nimQrLogin';
import { registerPermissionIpcHandlers } from './ipcHandlers/permissions/handlers';
import { registerPluginHandlers } from './ipcHandlers/plugins';
import {
  downgradeJobsWithMissingDeliveryChannels,
  getCronJobService,
  initCronJobServiceManager,
  initScheduledTaskHelpers,
  migrateScheduledTaskAnnounceJobs,
  migrateScheduledTaskSessionTargets,
  registerScheduledTaskHandlers,
} from './ipcHandlers/scheduledTask';
import { registerSessionDiagnosticsHandlers } from './ipcHandlers/sessionDiagnostics';
import { registerSiteIpcHandlers } from './ipcHandlers/site';
import { registerSkillHandlers, registerSkillWorkshopHandlers } from './ipcHandlers/skills';
import { registerTianwenHandlers } from './ipcHandlers/tianwen';
import { LibraryIndexService } from './library/libraryIndexService';
import { registerLibraryIpcHandlers } from './library/libraryIpc';
import { LibraryLocalStore } from './library/libraryLocalStore';
import { AgentBrowserHost } from './libs/agentBrowserHost';
import { showAgentBrowserHostMenu } from './libs/agentBrowserHostMenu';
import {
  type CoworkAgentEngine,
  CoworkEngineRouter,
  coworkTrace,
  OpenClawRuntimeAdapter,
  type PermissionResult,
} from './libs/agentEngine';
import {
  buildCityFollowUpPrompt,
  buildCityResolvedPrompt,
  CITY_CLARIFY_REPLY,
  CITY_MEMORY_SCAN_LIMIT,
  cityTokenFromShortWeatherPrompt,
  findCityToken,
  isCityClarificationAnswer,
  isCityClarifyGateEnabled,
  isWeatherQueryWithoutCity,
  lastResolvedCityBySession,
  pendingCityClarifications,
  resolveCityFromHistory,
  resolveOpenClarificationOriginalAsk,
} from './libs/agentEngine/clarifyGate';
import {
  isAutoFailoverEnabled,
  isAutoFailoverManualOnlyModel,
  isMediumPoolGroup,
  isMediumRouteAllowed,
  isMediumRouteEnabled,
  isRetiredServerModelRef,
  isSimpleRouteEnabled,
  isStrongTierUpgradeAllowed,
  normalizeModelIdForFailover,
  resolveMediumTierModel,
  resolveNextAutoFailoverModel,
  resolveSimpleBaselineModel,
  resolveStrongTierModel,
  resolveTierForModel,
} from './libs/agentEngine/coworkAutoFailover';
import type { DirectChannelStatus } from './libs/agentEngine/directCoworkChannel';
import { DirectCoworkChannel } from './libs/agentEngine/directCoworkChannel';
import {
  classifyDirectComplexityRace,
  type ClassifyDirectRaceResult,
  DEFAULT_CLASSIFY_TIMEOUT_MS,
  type DirectClassification,
  isEngineRouteTierEnabled,
  resolveClassifyExtraBody,
  resolveClassifyModel,
} from './libs/agentEngine/directCoworkClassify';
import type { L2FailureReason, ValidComplexity } from './libs/agentEngine/directCoworkClassifyContract';
import {
  type ClassificationRuleHit,
  isLongTaskShaped,
  isShortAnaphoraShaped,
  matchClassificationRules,
} from './libs/agentEngine/directCoworkClassifyRules';
import { decideL3, L3_POLICY_VERSION } from './libs/agentEngine/directCoworkL3Rules';
import {
  decideLegacyTurnTier,
  LEGACY_COMPUTE_MODES,
  LEGACY_LIVE_MODES,
  type LegacyTierDecision,
  legacyViaForChannel,
  resolveRoutingChainMode,
} from './libs/agentEngine/directCoworkLegacyTier';
import {
  runDirectTurn,
  setDirectChunkBroadcast,
} from './libs/agentEngine/directCoworkStream';
import {
  buildTierLedgerFields,
  decideTurnTier,
  demoteSingleFactComplexity,
  SINGLE_FACT_DEMOTE_RULE_ID,
  tierSourceToLedgerVia,
} from './libs/agentEngine/directCoworkTierDecision';
import { recordGatewayConnectionEvent } from './libs/agentEngine/gatewayConnectionDiagnostics';
import {
  describeModelDimensionScore,
  DIMENSION_LABEL,
  type IntentDimension,
  resolveDimensionForClassification,
  setModelRoutingCatalogProvider,
} from './libs/agentEngine/intentModelRouting';
import { reconcileInterruptedStreamingMessages } from './libs/agentEngine/interruptedStreamReconcile';
import {
  classifyDirectByLayaChain,
  isL2ShadowRaceEnabled,
  readL2LayaTimeoutMs,
  resolveL2ChainMode,
  runL2FallbackChain,
  settleShadowRaceTrace,
} from './libs/agentEngine/layaTierChain';
import { readInterruptedCronJobsFromEngineState } from './libs/agentEngine/openclawInterruptedCronPreload';
import {
  appendRoutingLedgerEntry,
  classifyNullReason,
  initRoutingLedger,
  readLastRoutingVerdictBySession,
  resolveTierEffective,
  type RoutingLedgerEntry,
  type RoutingLedgerUpgrade,
} from './libs/agentEngine/routingLedger';
import {
  appQuitConfirmationGate,
  AppQuitRequestVerdict,
  quitAppWithoutConfirmation,
  showAppQuitConfirmation,
} from './libs/appQuitConfirmation';
import { hideAppWindowsForQuit } from './libs/appQuitWindows';
import { AppUpdateCoordinator, INSTALLATION_UUID_KEY } from './libs/appUpdateCoordinator';
import { AuthCallbackRouter } from './libs/authCallbackRouter';
import {
  appendCallbackReturnTo,
  appendLoginParams,
  startAuthLocalCallback,
} from './libs/authLocalCallbackServer';
import {
  AuthSessionManager,
  resolveAuthSessionStatusFromError,
} from './libs/authSessionManager';
import { resolveMigratedBrandPath } from './libs/brandDataMigration';
import { setBrandMigrationState, takeBrandMigrationWindow } from './libs/brandMigrationWindow';
import type { BrowserAnnotationAssetIdentity, SaveBrowserAnnotationAssetInput } from './libs/browserAnnotationAssetStore';
import { BrowserAnnotationAssetStore } from './libs/browserAnnotationAssetStore';
import {
  isBusinessApiOnCooldown,
  noteBusinessApiMeltdown,
} from './libs/businessApiMeltdown';
import { fetchCanvasDocumentHtml, readCanvasDocumentHtmlFromDisk } from './libs/canvasDocumentFetcher';
import {
  clearServerModelMetadata,
  evaluateServerModelRunGate,
  getAllServerModelMetadata,
  getCurrentApiConfig,
  getServerModelMetadata,
  isKnownPackageKimiK3ModelId,
  resolveAllEnabledProviderConfigs,
  resolveCurrentApiConfig,
  resolveEmbeddingModelIdFromCatalog,
  resolveKnowledgeAuditModelId,
  resolveRawApiConfig,
  type ServerModelMetadata,
  type ServerModelMetadataInput,
  ServerModelRunGateReason,
  setAuthTokensGetter,
  setServerBaseUrlGetter,
  setStoreGetter,
  updateServerModelMetadata,
} from './libs/claudeSettings';
import { trackConfigSync } from './libs/configSyncGate';
import { isMainApplicationDocument } from './libs/contentSecurityPolicy';
import {
  clearCopilotTokenState,
  initCopilotTokenManager,
  refreshCopilotTokenNow,
  setCopilotTokenState,
} from './libs/copilotTokenManager';
import { saveCoworkApiConfig } from './libs/coworkConfigStore';
import { coworkLog, getCoworkLogPath } from './libs/coworkLogger';
import {
  registerProxyTokenRefresher,
  startCoworkOpenAICompatProxy,
  stopCoworkOpenAICompatProxy,
} from './libs/coworkOpenAICompatProxy';
import {
  type CoworkTempJanitor,
  createCoworkTempJanitor,
  ensureCoworkTempGitignore,
  findCoworkTempRoot,
} from './libs/coworkTempJanitor';
import {
  generateSessionTitle,
  getElectronNodeRuntimePath,
  probeCoworkModelReadiness,
} from './libs/coworkUtil';
import {
  assertDataMigrationSqliteSnapshotMatchesLiveSync,
  buildDataMigrationBackupFileName,
  consumeLastRestoreResultSync,
  createMigrationArchive,
  ensureTarGzFileName,
  inspectMigrationArchive,
  performDataMigrationRestoreSync,
  performPendingDataMigrationRestoreSync,
} from './libs/dataMigration/dataMigrationService';
import { DesktopNotificationManager } from './libs/desktopNotificationManager';
import { resetDingtalkDwsAuth } from './libs/dingtalkDwsInstall';
import { getDshEngineManager } from './libs/dshEngineManager';
import {
  getAppBackendBaseUrl,
  getEnterpriseRefreshTokenUrl,
  getHtmlSharePublicBaseUrl,
  getKitStoreUrl,
  getModelChannelsUrl,
  getNextclawAdminBaseUrl,
  getServerApiBaseUrl,
  getShareApiBaseUrl,
  getSkillStoreUrl,
  refreshEndpointsTestMode,
} from './libs/endpoints';
import {
  mergeEnterpriseOpenclawConfig,
  resolveEnterpriseConfigPath,
  syncEnterpriseConfig,
} from './libs/enterpriseConfigSync';
import {
  createInlineHtmlPreviewSession,
  createOfficePreviewSession,
  createPreviewSession,
  destroyPreviewSession,
  isPreviewServerUrl,
  stopHtmlPreviewServer,
} from './libs/htmlPreviewServer';
import {
  type ArtifactFileShareSourceType,
  packageArtifactFile,
} from './libs/htmlShare/artifactFileSharePackager';
import {
  getArtifactFileLookupSourceTypes,
  getArtifactFilePublicationSourceType,
} from './libs/htmlShare/artifactFileSharePublication';
import {
  createGeneratedVideoShare,
  deleteHtmlSharePermanently,
  getGeneratedVideoShareSource,
  // getHtmlShareAnalytics, // 数据分析暂未开放（后端无此功能），已注释 2026-09-02
  getHtmlShareBySource,
  getHtmlShareQuota,
  getPublishingTrialPolicy,
  resolveLegacyGeneratedVideoSource,
  updateHtmlShare,
  updateHtmlShareAccessMode,
  updateHtmlShareStatus,
  uploadHtmlShare,
} from './libs/htmlShare/htmlShareClient';
import {
  sanitizeOptionalHtmlShareContent,
  serializeHtmlShareFailure,
} from './libs/htmlShare/htmlShareError';
import { packageHtmlFile } from './libs/htmlShare/htmlSharePackager';
import {
  buildArtifactFileClientSourceKey,
  buildArtifactIdentityClientSourceKey,
  buildHtmlShareClientSourceKey,
} from './libs/htmlShare/htmlShareSourceKey';
import { composesImageEditLocally, ImageEditingService, ImageEditResultError } from './libs/imageEditing';
import { getKeyfromAttribution, initializeKeyfromAttribution } from './libs/keyfromAttribution';
import { KnowledgeAuditCoordinator } from './libs/knowledgeAudit/knowledgeAuditCoordinator';
import { KnowledgeAuditModelClient } from './libs/knowledgeAudit/knowledgeAuditModelClient';
import { KnowledgeExtractionModelClient } from './libs/knowledgeAudit/knowledgeExtractionModelClient';
import { KnowledgeAuditStore } from './libs/knowledgeAudit/localKnowledgeStore';
import { migrateLegacyWorkingDirectories } from './libs/legacyWorkingDirectoriesMigration';
import { LibraryThumbnailRenderer } from './libs/libraryThumbnailRenderer';
import { LibraryThumbnailService } from './libs/libraryThumbnailService';
import { isLikelyBlankThumbnailBitmap } from './libs/libraryThumbnailValidation';
import {
  resolveLobsterBrowserMcpCommand,
  resolveLobsterBrowserMcpStdioLaunch,
} from './libs/lobsterBrowserMcpServer';
import { exportLogsZip } from './libs/logExport';
import {
  planMacIconCacheReset,
  scheduleMacIconCacheReset,
} from './libs/macIconCacheReset';
import { createMacLegacyRetirementStartupGate } from './libs/macLegacyAppRetirement';
import { clearMainAgentWorkingDirectory } from './libs/mainAgentWorkingDirectoryMigration';
import { buildMainWindowContentSecurityPolicy } from './libs/mainWindowContentSecurityPolicy';
import {
  createDevelopmentMainWindowLoadRecovery,
  type DevelopmentMainWindowLoadRecovery,
  MainWindowLoadErrorCode,
} from './libs/mainWindowLoadRecovery';
import {
  markMcpUpgradeResetComplete,
  planMcpUpgradeReset,
  resetMcpRuntimeFiles,
  resetMcpRuntimeStores,
  scheduleDingtalkDwsLogout,
} from './libs/mcpUpgradeReset';
import { inferImageMimeTypeFromDataUrl, type PersistedGeneratedImageAsset, persistGeneratedImageAssets, type PersistGeneratedImageAssetsResult, persistGeneratedVideoAssets, type RemoteGeneratedMediaAsset } from './libs/mediaAssetPersistence';
import { clearMediaTaskDurationsForSession as clearMediaTaskDurationsForSessionIn, clearMediaTaskFileNamesForSession as clearMediaTaskFileNamesForSessionIn, readMediaTaskRequestedDurationSeconds as readMediaTaskRequestedDurationSecondsIn, rememberMediaTaskFileName as rememberMediaTaskFileNameIn, rememberMediaTaskRequestedDurationSeconds as rememberMediaTaskRequestedDurationSecondsIn, withMediaTaskRequestedFileName as withMediaTaskRequestedFileNameFrom } from './libs/mediaTaskFileNames';
import { buildVideoDurationReportLines, readMp4DurationSeconds, readRequestedVideoDurationSeconds } from './libs/mediaVideoDuration';
import { authorizeDesktopMemoryWrite } from './libs/memoryAuthorization';
import { createMemoryService, registerMemoryIpcHandlers } from './libs/memoryService';
import resolveNewSessionWorkingDirectory from './libs/newSessionWorkingDirectory';
import { createNextWorkWebSearchHandler } from './libs/nextWorkWebSearch';
import {
  migrateAgentModelRefs,
  parsePrimaryModelRef,
  resolveQualifiedAgentModelRef,
  resolveServerModelRefForRun,
  ServerModelRefResolutionStatus,
  shouldSyncServerModelConfig,
  syncServerModelConfigIfNeeded,
} from './libs/openclawAgentModels';
import {
  OpenClawChannelSessionSync,
  resolveEngineSessionKey,
} from './libs/openclawChannelSessionSync';
import { CONFIG_DELIVERY_FALLBACK_REASON_PREFIX, deliverOpenClawConfigToGateway, flushPendingOpenClawConfigDelivery, OpenClawConfigDeliveryMode, OpenClawConfigRpcClient } from './libs/openclawConfigDelivery';
import {
  classifyAppConfigChange,
  classifyCoworkConfigChange,
  classifyImOpenClawConfigChange,
  createImConfigFingerprintSnapshot,
  type ImConfigFingerprintSnapshot,
  OpenClawConfigImpact,
  OpenClawConfigImpactReason,
  removeImpactDecisionReasons,
} from './libs/openclawConfigImpact';
import {
  ConfigWorkloadState,
  shouldDeferHardCapForHealthyTurns,
} from './libs/openclawConfigObservation';
import { buildProviderSelection, OpenClawConfigSync } from './libs/openclawConfigSync';
import {
  OpenClawConfigSyncDeferral,
  shouldDeferConfigSyncForGatewayStartup,
} from './libs/openclawConfigSyncDeferral';
import {
  isHardRestartInFlight,
  onHardRestartSettled,
  withHardRestartGate,
} from './libs/openclawConfigSyncGate';
import { OpenClawEngineManager, type OpenClawEngineStatus } from './libs/openclawEngineManager';
import {
  backupOpenClawConfig,
  getOpenClawGatewayRepairBusyError,
} from './libs/openclawGatewayRepair';
import { hasBundledOpenClawExtension } from './libs/openclawLocalExtensions';
import {
  getCoworkParentSessionId,
  resolveCoworkSessionIdByOpenClawSessionKey,
} from './libs/openclawLocalSessionResolver';
import {
  ensureDefaultIdentity,
  getMainAgentWorkspacePath,
  migrateSqliteToMemoryMd,
  readBootstrapFile,
  resolveMemoryFilePath,
  writeBootstrapFile,
} from './libs/openclawMemoryFile';
import {
  collectReferencedEnvVarNames,
  expandReferencedSecretEnvVarNames,
  pickReferencedSecretEnvVars,
} from './libs/openclawSecretEnv';
import {
  getOpenClawTokenProxyPort,
  isOpenClawTokenProxyRunning,
  restartOpenClawTokenProxy,
  startOpenClawTokenProxy,
  stopOpenClawTokenProxy,
} from './libs/openclawTokenProxy';
import { migrateMainAgentWorkspace } from './libs/openclawWorkspaceMigration';
import { resolveLegacyOpenClawWorkspacePath } from './libs/openclawWorkspacePathMigration';
import { ensurePythonRuntimeReady } from './libs/pythonRuntime';
import { sanitizeUrlForLog, serializeApiPayloadForLog, serializeForLog } from './libs/sanitizeForLog';
import { hasCompleteServerModelDefaults, ServerModelSyncRecovery } from './libs/serverModelSyncRecovery';
import { packageNodeServiceDeployment } from './libs/shareDeployment/nodeServiceDeploymentPackager';
import {
  analyzeNodeServiceProjectDirectory,
  detectNodeServiceProjectCandidates,
} from './libs/shareDeployment/nodeServiceProjectAnalyzer';
import {
  buildNodeDeploymentClientSourceKey,
  buildStaticDeploymentClientSourceKey,
  downloadDeploymentPersistenceArchive,
  getDeploymentPersistence,
  getNodeDeployment,
  getNodeDeploymentByLocalService,
  uploadNodeDeployment,
  uploadStaticDeployment,
} from './libs/shareDeployment/shareDeploymentClient';
import {
  reconcileShareDeploymentAccess,
  type ShareDeploymentAccessSyncFailure,
  ShareDeploymentAccessSyncOperation,
  ShareDeploymentOperationCoordinator,
} from './libs/shareDeployment/shareDeploymentOperationCoordinator';
import {
  createChangeThrottledLogger,
  describeUserSkillDirectory,
  readManagedSkillLimitsFromConfig,
  SKILL_LOAD_DIAG_TAG,
} from './libs/skillLoadDiagnostics';
import { SqliteBackupTrigger } from './libs/sqliteBackup/constants';
import { SqliteBackupManager } from './libs/sqliteBackup/sqliteBackupManager';
import { getOrCreateStableLoopbackSecret } from './libs/stableLoopbackSecret';
import { runStartupCacheWarmup } from './libs/startupCacheWarmup';
import { reapStrayInstallDirectoryProcesses } from './libs/strayProcessReaper';
import {
  applySystemProxyEnv,
  resolveSystemProxyUrlForTargets,
  restoreOriginalProxyEnv,
  setSystemProxyEnabled,
} from './libs/systemProxy';
import { isBlankPngBuffer } from './libs/thumbnailBlankDetect';
import { createTianwenAutoConnector } from './libs/tianwen/tianwenAutoConnect';
import { deleteKbDocument, downloadKbDocument, listKbDocuments, uploadFileToKb } from './libs/tianwen/tianwenClient';
import { getTianwenConfig } from './libs/tianwen/tianwenConfigStore';
import { applyUpdateProfilePrefCarryover } from './libs/updateProfilePrefCarryover';
import {
  getInstallDirectory,
  isInsideInstallDirectory,
  WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE,
} from './libs/workingDirectoryGuard';
import { getLogFilePath, getRecentMainLogEntries, initLogger } from './logger';
import { clearDingtalkToken } from './mcp/dingtalkTokenStore';
import { type AskUserResponse, McpRuntime } from './mcp/mcpRuntime';
import {
  createAccountScopedFetch,
  isMediaAccountScopeSnapshotCurrent,
  type MediaAccountScope,
} from './mediaAccountIsolation';
import {
  buildMediaGenerationRequestHeaders,
  getMediaGenerationToolKind,
  isImageMediaGenerationTool,
  isVideoMediaGenerationTool,
  MediaGenerationGateReason,
  MediaGenerationTool,
  MediaSelectionMode,
  type MediaSelectionState,
  resolveEffectiveMediaModel,
  resolveMediaGenerationGate,
} from './mediaGenerationPolicy';
import {
  applyMediaReferencesToGenerationParams,
  type MediaAttachmentRefMain,
  MediaGenerationRequestType,
  summarizeMediaGenerationParamsForLog,
} from './mediaGenerationReferences';
import { isMediaGenerationTurn } from './mediaTurnModelRouting';
import { MAIN_OFFICE_FORMATS } from './office/formats';
import { OfficeEditing } from './office/officeEditing';
import { listPendingConfirmations, resolveConfirmation } from './office/requirements/confirmations';
import {
  handleRequirementsToolRequest,
  REQUIREMENTS_MCP_ROUTE,
  REQUIREMENTS_MCP_SERVER_NAME,
  resolveRequirementsMcpLaunch,
} from './office/requirements/requirementsMcp';
import { assertCwdAllowed,configureRequirementsBoundary } from './office/requirements/taskEntry';
import { configureVerifyContext } from './office/requirements/verify';
import { OpenClawSessionIpc } from './openclawSession/constants';
import { OpenClawSessionPolicyIpc } from './openclawSessionPolicy/constants';
import {
  loadOpenClawSessionPolicyConfig,
  saveOpenClawSessionPolicyConfig,
} from './openclawSessionPolicy/store';
import { registerVoiceInputPermissionHandler } from './permissions/voiceInputPermission';
import { isHiddenUserPluginId, PluginManager } from './plugins/pluginManager';
import { collectAppEvidence } from './sessionDiagnostics/appEvidence';
import { collectEngineEvidence } from './sessionDiagnostics/engineEvidence';
import { collectEnvironmentEvidence } from './sessionDiagnostics/environment';
import { collectMachineLogEntries, type LogSourceSpec } from './sessionDiagnostics/logManifest';
import { setDistributionKeysAuthProvider } from './skills/skillDistributionKeys';
import { type OpenClawSkillStatusEntry, SkillManager } from './skills/skillManager';
import { getSkillServiceManager } from './skills/skillServices';
import {
  notifySkinChanged,
  registerSkinElectronIntegration,
  SkinRuntimeController,
} from './skins';
import { SqliteStore } from './sqliteStore';
import { StartupProfiler } from './startupProfiler';
import { SubagentMessageStore } from './subagentMessageStore';
import { SubagentRunStore } from './subagentRunStore';
import { createTray, destroyTray, updateTrayMenu, updateTrayReminder } from './trayManager';
import { createWidgetRenderRuntime } from './widgetRenderRuntime';
import {
  AppWindowStoreKey,
  MIN_APP_WINDOW_HEIGHT,
  MIN_APP_WINDOW_WIDTH,
  resolveInitialAppWindowState,
} from './windowState';
import { createWindowStatePersistManager } from './windowStatePersist';

const gwDiagTs = (): string => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const tz = d.getTimezoneOffset();
  const sign = tz <= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  return `[GW-RESTART-DIAG] ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
};

// Configure userData before the display name touches Electron's default path.
configureUserDataPath();

// Configure the app identity before any OS-level surfaces are created.
app.name = PRODUCT_NAME;
app.setName(PRODUCT_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}
cleanupStaleDisplayNameUserDataPath();

const INVALID_FILE_NAME_PATTERN = /[<>:"/\\|?*\u0000-\u001F]/g;
const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;
const IPC_MESSAGE_CONTENT_MAX_CHARS = 120_000;
const IPC_UPDATE_CONTENT_MAX_CHARS = 120_000;
const IPC_STRING_MAX_CHARS = 4_000;
const IPC_MAX_DEPTH = 5;
const IPC_MAX_KEYS = 80;
const IPC_MAX_ITEMS = 40;
const MAX_INLINE_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_SHARE_CONTENT_CHARS = 30 * 1024 * 1024;
const SHARE_DEPLOYMENT_PROJECT_CANDIDATE_MAX_ITEMS = 24;
const SHARE_DEPLOYMENT_CANDIDATE_SOURCES = new Set<string>(
  Object.values(ShareDeploymentCandidateSource),
);
const shareDeploymentOperationCoordinator = new ShareDeploymentOperationCoordinator();
const ENGINE_NOT_READY_CODE = 'ENGINE_NOT_READY';
const LOCAL_WEB_SERVICE_PROBE_TIMEOUT_MS = 700;
const LOCAL_WEB_SERVICE_TITLE_MAX_LENGTH = 80;
const LOCAL_WEB_SERVICE_PORTS = Array.from(
  new Set([
    3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010, 3333, 4000, 4173, 5000, 5173,
    5174, 5175, 5176, 5177, 5178, 5179, 5180, 8000, 8080, 8081, 8888,
  ]),
).sort((a, b) => a - b);
const PowerSaveBlockerType = {
  PreventAppSuspension: 'prevent-app-suspension',
} as const;
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

interface HtmlShareCreateFromHtmlFileInput {
  sessionId: string;
  artifactId: string;
  filePath: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
}

interface HtmlShareUpdateFromHtmlFileInput extends HtmlShareCreateFromHtmlFileInput {
  shareId: string;
  currentStatus?: HtmlShareStatusValue;
}

interface HtmlShareGetByHtmlFileInput {
  filePath: string;
}

interface HtmlShareCreateFromArtifactFileInput {
  sourceType: ArtifactFileShareSourceType;
  sessionId: string;
  artifactId: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
  fileName?: string;
  filePath?: string;
  content?: string;
  remoteUrl?: string;
}

interface HtmlShareUpdateFromArtifactFileInput extends HtmlShareCreateFromArtifactFileInput {
  shareId: string;
  currentStatus?: HtmlShareStatusValue;
}

interface HtmlShareGetByArtifactFileInput {
  sourceType: ArtifactFileShareSourceType;
  sessionId?: string;
  artifactId?: string;
  filePath?: string;
}

interface HtmlShareCreateFromGeneratedVideoInput {
  taskId: string;
  outputIndex: number;
  sessionId: string;
  artifactId: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
}

interface HtmlShareGetGeneratedVideoSourceInput {
  taskId: string;
  outputIndex: number;
}

interface HtmlShareResolveLegacyGeneratedVideoSourceInput {
  resultUrl: string;
}

interface HtmlShareGetBySourceInput {
  sourceType: HtmlShareSourceTypeValue;
  clientSourceKey: string;
}

interface HtmlShareUpdateStatusInput {
  shareId: string;
  status: HtmlShareConfigurableStatus;
}

interface HtmlShareUpdateAccessModeInput {
  shareId: string;
  accessMode: HtmlShareAccessModeValue;
}

// 数据分析暂未开放（后端无此功能），以下校验函数与 IPC handler 已注释 2026-09-02
// function sanitizeHtmlShareAnalyticsInput(input: unknown): HtmlShareAnalyticsInput {
//   if (!input || typeof input !== 'object' || Array.isArray(input)) {
//     throw new Error('Invalid HTML share analytics request.');
//   }
//   const source = input as Record<string, unknown>;
//   const from = sanitizeOptionalHtmlShareString(source.from, 'from', 10);
//   const to = sanitizeOptionalHtmlShareString(source.to, 'to', 10);
//   if (Boolean(from) !== Boolean(to)) {
//     throw new Error('from and to must be provided together.');
//   }
//   for (const [fieldName, value] of [['from', from], ['to', to]] as const) {
//     if (!value) continue;
//     if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
//       throw new Error(`${fieldName} must use YYYY-MM-DD format.`);
//     }
//     const parsed = new Date(`${value}T00:00:00.000Z`);
//     if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
//       throw new Error(`${fieldName} must be a valid date.`);
//     }
//   }
//   return {
//     shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
//     ...(from ? { from } : {}),
//     ...(to ? { to } : {}),
//   };
// }

interface ShareDeploymentAnalyzeProjectDirectoryInput {
  projectDirectory: string;
  localServiceUrl?: string;
}

function sanitizeHtmlShareString(
  value: unknown,
  fieldName: string,
  maxLength = IPC_STRING_MAX_CHARS,
): string {
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} is required.`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeOptionalHtmlShareString(
  value: unknown,
  fieldName: string,
  maxLength = IPC_STRING_MAX_CHARS,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return sanitizeHtmlShareString(value, fieldName, maxLength);
}

function sanitizeOptionalShareDeploymentCommand(
  value: unknown,
  fieldName: string,
  maxLength = 512,
): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeHtmlShareTitle(value: unknown): string {
  return sanitizeHtmlShareString(value, 'title', 255);
}

function sanitizeArtifactFileShareSourceType(value: unknown): ArtifactFileShareSourceType {
  const sourceType = sanitizeHtmlShareString(value, 'sourceType', 32);
  if (
    sourceType !== HtmlShareSourceType.ImageFile &&
    sourceType !== HtmlShareSourceType.SvgFile &&
    sourceType !== HtmlShareSourceType.DocumentFile &&
    sourceType !== HtmlShareSourceType.MarkdownFile &&
    sourceType !== HtmlShareSourceType.MermaidFile
  ) {
    throw new Error('sourceType must be image_file, svg_file, document_file, markdown_file, or mermaid_file.');
  }
  return sourceType;
}

function sanitizeHtmlShareAccessMode(
  value: unknown,
  defaultValue?: HtmlShareAccessModeValue,
): HtmlShareAccessModeValue | undefined {
  if (value === undefined) return defaultValue;
  const accessMode = sanitizeHtmlShareString(value, 'accessMode', 32);
  if (accessMode !== HtmlShareAccessMode.Code && accessMode !== HtmlShareAccessMode.Public) {
    throw new Error('accessMode must be code or public.');
  }
  return accessMode;
}

function sanitizeHtmlShareConfigurableStatus(
  value: unknown,
): HtmlShareConfigurableStatus | undefined {
  if (value === undefined) return undefined;
  const status = sanitizeHtmlShareString(value, 'status', 32);
  if (status !== HtmlShareStatus.Live && status !== HtmlShareStatus.Disabled) {
    throw new Error('status must be live or disabled.');
  }
  return status;
}

function sanitizeHtmlShareStatus(value: unknown): HtmlShareStatusValue | undefined {
  if (value === undefined) return undefined;
  const status = sanitizeHtmlShareString(value, 'currentStatus', 32);
  if (
    status !== HtmlShareStatus.Live &&
    status !== HtmlShareStatus.Disabled &&
    status !== HtmlShareStatus.Failed
  ) {
    throw new Error('currentStatus must be live, disabled, or failed.');
  }
  return status;
}

function sanitizeCreateFromHtmlFileInput(input: unknown): HtmlShareCreateFromHtmlFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    filePath: sanitizeHtmlShareString(source.filePath, 'filePath', 4096),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
  };
}

function sanitizeUpdateFromHtmlFileInput(input: unknown): HtmlShareUpdateFromHtmlFileInput {
  const source = sanitizeCreateFromHtmlFileInput(input);
  const record = input as Record<string, unknown>;
  return {
    ...source,
    shareId: sanitizeHtmlShareString(record.shareId, 'shareId', 64),
    currentStatus: sanitizeHtmlShareStatus(record.currentStatus),
    accessMode: sanitizeHtmlShareAccessMode(record.accessMode),
  };
}

function sanitizeGetByHtmlFileInput(input: unknown): HtmlShareGetByHtmlFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    filePath: sanitizeHtmlShareString(source.filePath, 'filePath', 4096),
  };
}

function sanitizeCreateFromArtifactFileInput(input: unknown): HtmlShareCreateFromArtifactFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid artifact share request.');
  }
  const source = input as Record<string, unknown>;
  const options: HtmlShareCreateFromArtifactFileInput = {
    sourceType: sanitizeArtifactFileShareSourceType(source.sourceType),
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
    fileName: sanitizeOptionalHtmlShareString(source.fileName, 'fileName', 255),
    filePath: sanitizeOptionalHtmlShareString(source.filePath, 'filePath', 4096),
    content: sanitizeOptionalHtmlShareContent(
      source.content,
      MAX_ARTIFACT_SHARE_CONTENT_CHARS,
    ),
    remoteUrl: sanitizeOptionalHtmlShareString(source.remoteUrl, 'remoteUrl', 4096),
  };
  if (!options.filePath && !options.content && !options.remoteUrl) {
    throw new Error('Artifact share source is required.');
  }
  return options;
}

function sanitizeUpdateFromArtifactFileInput(
  input: unknown,
): HtmlShareUpdateFromArtifactFileInput {
  const source = sanitizeCreateFromArtifactFileInput(input);
  const record = input as Record<string, unknown>;
  return {
    ...source,
    shareId: sanitizeHtmlShareString(record.shareId, 'shareId', 64),
    currentStatus: sanitizeHtmlShareStatus(record.currentStatus),
    accessMode: sanitizeHtmlShareAccessMode(record.accessMode),
  };
}

function sanitizeGetByArtifactFileInput(input: unknown): HtmlShareGetByArtifactFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid artifact share lookup request.');
  }
  const source = input as Record<string, unknown>;
  const options: HtmlShareGetByArtifactFileInput = {
    sourceType: sanitizeArtifactFileShareSourceType(source.sourceType),
    sessionId: sanitizeOptionalHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeOptionalHtmlShareString(source.artifactId, 'artifactId', 128),
    filePath: sanitizeOptionalHtmlShareString(source.filePath, 'filePath', 4096),
  };
  if (!options.filePath && (!options.sessionId || !options.artifactId)) {
    throw new Error('Artifact share lookup source is required.');
  }
  return options;
}

function sanitizeGeneratedVideoTaskId(value: unknown): string {
  const taskId = sanitizeHtmlShareString(value, 'taskId', 19);
  if (!/^[1-9]\d*$/.test(taskId)) {
    throw new Error('taskId must be a positive decimal identifier.');
  }
  return taskId;
}

function sanitizeGeneratedVideoOutputIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9999) {
    throw new Error('outputIndex must be a non-negative integer.');
  }
  return value;
}

function sanitizeCreateFromGeneratedVideoInput(
  input: unknown,
): HtmlShareCreateFromGeneratedVideoInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video share request.');
  }
  const source = input as Record<string, unknown>;
  return {
    taskId: sanitizeGeneratedVideoTaskId(source.taskId),
    outputIndex: sanitizeGeneratedVideoOutputIndex(source.outputIndex),
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
  };
}

function sanitizeGetGeneratedVideoSourceInput(
  input: unknown,
): HtmlShareGetGeneratedVideoSourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video share lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    taskId: sanitizeGeneratedVideoTaskId(source.taskId),
    outputIndex: sanitizeGeneratedVideoOutputIndex(source.outputIndex),
  };
}

function sanitizeResolveLegacyGeneratedVideoSourceInput(
  input: unknown,
): HtmlShareResolveLegacyGeneratedVideoSourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video source resolution request.');
  }
  const source = input as Record<string, unknown>;
  const resultUrl = sanitizeHtmlShareString(source.resultUrl, 'resultUrl', 4096);
  let parsed: URL;
  try {
    parsed = new URL(resultUrl);
  } catch {
    throw new Error('resultUrl must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('resultUrl must be a valid HTTPS URL.');
  }
  return { resultUrl };
}

function sanitizeGetHtmlShareBySourceInput(input: unknown): HtmlShareGetBySourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share source lookup request.');
  }
  const source = input as Record<string, unknown>;
  const sourceType = sanitizeHtmlShareString(source.sourceType, 'sourceType', 32);
  if (!Object.values(HtmlShareSourceType).includes(sourceType as HtmlShareSourceTypeValue)) {
    throw new Error('Invalid HTML share source type.');
  }
  return {
    sourceType: sourceType as HtmlShareSourceTypeValue,
    clientSourceKey: sanitizeHtmlShareString(
      source.clientSourceKey,
      'clientSourceKey',
      128,
    ),
  };
}

function sanitizeUpdateHtmlShareStatusInput(input: unknown): HtmlShareUpdateStatusInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share status request.');
  }
  const source = input as Record<string, unknown>;
  const status = sanitizeHtmlShareConfigurableStatus(source.status);
  if (!status) {
    throw new Error('status is required.');
  }
  return {
    shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
    status,
  };
}

function sanitizeUpdateHtmlShareAccessModeInput(input: unknown): HtmlShareUpdateAccessModeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share access mode request.');
  }
  const source = input as Record<string, unknown>;
  const accessMode = sanitizeHtmlShareAccessMode(source.accessMode);
  if (!accessMode) {
    throw new Error('accessMode is required.');
  }
  return {
    shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
    accessMode,
  };
}

function sanitizeOptionalShareDeploymentCandidateText(
  value: unknown,
  fieldName: string,
  maxLength = 1024,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeShareDeploymentCandidateSource(
  value: unknown,
): ShareDeploymentProjectCandidate['source'] | null {
  if (typeof value !== 'string') return null;
  return SHARE_DEPLOYMENT_CANDIDATE_SOURCES.has(value)
    ? value as ShareDeploymentProjectCandidate['source']
    : null;
}

function sanitizeShareDeploymentCandidateConfidence(value: unknown): number {
  const confidence = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(confidence)) return 0;
  return Math.max(0, Math.min(100, Math.round(confidence)));
}

function sanitizeOptionalShareDeploymentCandidateInteger(
  value: unknown,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  const numberValue = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(numberValue) && numberValue >= 0 ? numberValue : undefined;
}

function sanitizeShareDeploymentProjectCandidate(
  value: unknown,
  index: number,
): ShareDeploymentProjectCandidate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const directory = sanitizeOptionalShareDeploymentCandidateText(
    source.directory,
    `projectCandidates[${index}].directory`,
    4096,
  );
  if (!directory) return null;
  const candidateSource = sanitizeShareDeploymentCandidateSource(source.source);
  if (!candidateSource) return null;
  const reason = sanitizeOptionalShareDeploymentCandidateText(
    source.reason,
    `projectCandidates[${index}].reason`,
  );
  const evidence = sanitizeOptionalShareDeploymentCandidateText(
    source.evidence,
    `projectCandidates[${index}].evidence`,
    2048,
  );
  const messageId = sanitizeOptionalShareDeploymentCandidateText(
    source.messageId,
    `projectCandidates[${index}].messageId`,
    128,
  );
  const artifactId = sanitizeOptionalShareDeploymentCandidateText(
    source.artifactId,
    `projectCandidates[${index}].artifactId`,
    128,
  );
  const pid = sanitizeOptionalShareDeploymentCandidateInteger(source.pid);
  const detectedAt = sanitizeOptionalShareDeploymentCandidateInteger(source.detectedAt);
  return {
    directory,
    source: candidateSource,
    confidence: sanitizeShareDeploymentCandidateConfidence(source.confidence),
    ...(reason ? { reason } : {}),
    ...(evidence ? { evidence } : {}),
    ...(messageId ? { messageId } : {}),
    ...(artifactId ? { artifactId } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(detectedAt !== undefined ? { detectedAt } : {}),
  };
}

function sanitizeShareDeploymentProjectCandidates(value: unknown): ShareDeploymentProjectCandidate[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error('projectCandidates must be an array.');
  }
  return value
    .slice(0, SHARE_DEPLOYMENT_PROJECT_CANDIDATE_MAX_ITEMS)
    .map((candidate, index) => sanitizeShareDeploymentProjectCandidate(candidate, index))
    .filter((candidate): candidate is ShareDeploymentProjectCandidate => Boolean(candidate));
}

function sanitizeShareDeploymentDetectProjectCandidatesInput(
  input: unknown,
): ShareDeploymentDetectCandidatesInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment project detection request.');
  }
  const source = input as Record<string, unknown>;
  return {
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    workingDirectory: sanitizeOptionalHtmlShareString(source.workingDirectory, 'workingDirectory', 4096),
    projectCandidates: sanitizeShareDeploymentProjectCandidates(source.projectCandidates),
    cachedProjectDirectory: sanitizeOptionalHtmlShareString(
      source.cachedProjectDirectory,
      'cachedProjectDirectory',
      4096,
    ),
  };
}

function sanitizeShareDeploymentAnalyzeProjectDirectoryInput(
  input: unknown,
): ShareDeploymentAnalyzeProjectDirectoryInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment project analysis request.');
  }
  const source = input as Record<string, unknown>;
  return {
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    localServiceUrl: sanitizeOptionalHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
  };
}

function sanitizeShareDeploymentPersistenceBinding(value: unknown): ShareDeploymentPersistence['bindings'][number] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const appPath = sanitizeOptionalHtmlShareString(source.appPath, 'appPath', 256);
  const dataPath = sanitizeOptionalHtmlShareString(source.dataPath, 'dataPath', 256);
  if (!appPath || !dataPath) return null;
  const kind = source.kind === ShareDeploymentPersistenceBindingKind.Directory
    ? ShareDeploymentPersistenceBindingKind.Directory
    : ShareDeploymentPersistenceBindingKind.File;
  const sizeBytes = typeof source.sizeBytes === 'number'
    ? Math.max(0, Math.round(source.sizeBytes))
    : undefined;
  return {
    appPath,
    dataPath,
    kind,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function sanitizeShareDeploymentPersistence(value: unknown): ShareDeploymentPersistence | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid service data settings.');
  }
  const source = value as Record<string, unknown>;
  const bindings = Array.isArray(source.bindings)
    ? source.bindings
        .slice(0, 8)
        .map(sanitizeShareDeploymentPersistenceBinding)
        .filter((binding): binding is ShareDeploymentPersistence['bindings'][number] => Boolean(binding))
    : [];
  return {
    enabled: Boolean(source.enabled) && bindings.length > 0,
    provider: ShareDeploymentPersistenceProvider.Filesystem,
    mountPath: sanitizeOptionalHtmlShareString(source.mountPath, 'mountPath', 256),
    quotaBytes: typeof source.quotaBytes === 'number' && source.quotaBytes > 0
      ? Math.round(source.quotaBytes)
      : undefined,
    bindings,
  };
}

function sanitizeShareDeploymentPort(value: unknown): number {
  const port = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('port must be a valid TCP port.');
  }
  return port;
}

function sanitizeShareDeploymentPersistenceUpdateMode(
  value: unknown,
): ShareDeploymentPersistenceUpdateMode {
  if (value === undefined || value === ShareDeploymentPersistenceUpdateMode.Preserve) {
    return ShareDeploymentPersistenceUpdateMode.Preserve;
  }
  if (value === ShareDeploymentPersistenceUpdateMode.Replace) {
    return ShareDeploymentPersistenceUpdateMode.Replace;
  }
  throw new Error('persistenceUpdateMode must be preserve or replace.');
}

function formatShareDeploymentAccessSyncError(
  failures: ShareDeploymentAccessSyncFailure[],
): string | undefined {
  if (failures.length === 0) return undefined;
  const message = failures
    .map(failure => failure.error || (
      failure.operation === ShareDeploymentAccessSyncOperation.AccessMode
        ? t('htmlShareAccessModeUpdateFailed')
        : t('htmlShareStatusUpdateFailed')
    ))
    .join('; ');
  return t('nodeDeploymentAccessStatusApplyFailed', { message });
}

function sanitizeShareDeploymentCreateNodeInput(input: unknown): ShareDeploymentCreateNodeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid node deployment request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
    previousAccessMode: sanitizeHtmlShareAccessMode(source.previousAccessMode),
    nodeVersion: sanitizeHtmlShareString(source.nodeVersion, 'nodeVersion', 32),
    installCommand: sanitizeOptionalShareDeploymentCommand(source.installCommand, 'installCommand'),
    buildCommand: sanitizeOptionalShareDeploymentCommand(source.buildCommand, 'buildCommand'),
    startCommand: sanitizeOptionalShareDeploymentCommand(source.startCommand, 'startCommand'),
    port: sanitizeShareDeploymentPort(source.port),
    persistence: sanitizeShareDeploymentPersistence(source.persistence),
    persistenceUpdateMode: sanitizeShareDeploymentPersistenceUpdateMode(
      source.persistenceUpdateMode,
    ),
    targetShareStatus:
      sanitizeHtmlShareConfigurableStatus(source.targetShareStatus) ?? HtmlShareStatus.Live,
    quotaReservationId: sanitizeOptionalHtmlShareString(
      source.quotaReservationId,
      'quotaReservationId',
      64,
    ),
  };
}

function sanitizeShareDeploymentGetByLocalServiceInput(
  input: unknown,
): ShareDeploymentGetByLocalServiceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
  };
}

function sanitizeShareDeploymentSelectPersistencePathInput(
  input: unknown,
): ShareDeploymentSelectPersistencePathInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid service data path selection request.');
  }
  const source = input as Record<string, unknown>;
  if (
    source.kind !== ShareDeploymentPersistenceBindingKind.Directory &&
    source.kind !== ShareDeploymentPersistenceBindingKind.File
  ) {
    throw new Error('Invalid service data path kind.');
  }
  return {
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    kind: source.kind,
  };
}

function sanitizeShareDeploymentPersistenceDeploymentIdInput(value: unknown): string {
  return sanitizeHtmlShareString(value, 'deploymentId', 128);
}

function sanitizeShareDeploymentDownloadPersistenceInput(
  input: unknown,
): ShareDeploymentDownloadPersistenceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid service data download request.');
  }
  const source = input as Record<string, unknown>;
  return {
    deploymentId: sanitizeShareDeploymentPersistenceDeploymentIdInput(source.deploymentId),
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    shareId: sanitizeOptionalHtmlShareString(source.shareId, 'shareId', 128),
  };
}

const SHARE_DEPLOYMENT_PERSISTENCE_EXCLUDED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.output',
]);

function isSensitiveShareDeploymentPersistenceFileName(fileName: string): boolean {
  const normalized = fileName.trim().toLowerCase();
  return normalized === '.env' ||
    normalized.startsWith('.env.') ||
    /(?:^|[-_.])(secret|credential|credentials|token|private[-_.]?key)(?:[-_.]|$)/i.test(fileName);
}

async function estimateShareDeploymentPersistencePathBytes(filePath: string): Promise<number | undefined> {
  const maxVisited = 2000;
  let visited = 0;
  let total = 0;
  async function visit(currentPath: string): Promise<void> {
    if (visited >= maxVisited) return;
    visited += 1;
    const stats = await fs.promises.lstat(currentPath);
    if (stats.isSymbolicLink()) return;
    if (stats.isFile()) {
      total += stats.size;
      return;
    }
    if (!stats.isDirectory()) return;
    const entries = await fs.promises.readdir(currentPath);
    await Promise.all(entries.map(entry => visit(path.join(currentPath, entry))));
  }
  try {
    await visit(filePath);
    return total;
  } catch {
    return undefined;
  }
}

async function buildShareDeploymentPersistenceBindingFromPath(
  projectDirectory: string,
  selectedPath: string,
): Promise<ShareDeploymentPersistence['bindings'][number]> {
  const projectRoot = await fs.promises.realpath(projectDirectory);
  const targetPath = await fs.promises.realpath(selectedPath);
  const relativePath = path.relative(projectRoot, targetPath).replace(/\\/g, '/');
  if (
    !relativePath ||
    relativePath === '.' ||
    relativePath.startsWith('../') ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error('Selected service data must be inside the project directory.');
  }
  const segments = relativePath.split('/').filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some(segment => SHARE_DEPLOYMENT_PERSISTENCE_EXCLUDED_SEGMENTS.has(segment)) ||
    segments.some(segment => segment === '..' || segment.startsWith('.env'))
  ) {
    throw new Error('Selected service data path is not supported.');
  }
  const stats = await fs.promises.lstat(targetPath);
  if (stats.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be used as service data.');
  }
  const kind = stats.isDirectory()
    ? ShareDeploymentPersistenceBindingKind.Directory
    : stats.isFile()
      ? ShareDeploymentPersistenceBindingKind.File
      : null;
  if (!kind) {
    throw new Error('Selected service data must be a file or directory.');
  }
  if (
    kind === ShareDeploymentPersistenceBindingKind.File &&
    isSensitiveShareDeploymentPersistenceFileName(path.basename(targetPath))
  ) {
    throw new Error('Selected service data path is not supported.');
  }
  const sizeBytes = await estimateShareDeploymentPersistencePathBytes(targetPath);
  return {
    appPath: relativePath,
    dataPath: relativePath,
    kind,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function sanitizeShellGetBrowserAppsInput(input: unknown): ShellGetBrowserAppsInput {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid browser app lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
  };
}

function buildArtifactShareClientSourceKey(options: HtmlShareGetByArtifactFileInput): string {
  if (options.filePath) {
    return buildArtifactFileClientSourceKey(options.sourceType, options.filePath);
  }
  if (!options.sessionId || !options.artifactId) {
    throw new Error('Artifact share source key is missing.');
  }
  return buildArtifactIdentityClientSourceKey(
    options.sourceType,
    options.sessionId,
    options.artifactId,
  );
}

const cleanHtmlTitle = (value: string): string =>
  value.replace(/\s+/g, ' ').trim().slice(0, LOCAL_WEB_SERVICE_TITLE_MAX_LENGTH);

const HTML_SHARE_CODE_CACHE_KEY_PREFIX = 'htmlShareCodeCache:';
const htmlShareCodeCacheKey = (index: string): string =>
  `${HTML_SHARE_CODE_CACHE_KEY_PREFIX}${index}`;

interface HtmlShareCodeCacheEntry {
  shareId: string;
  shareCode: string;
  updatedAt: number;
}

/**
 * 本地记忆分享码：后端只在创建/更新响应当下返回 shareCode，之后列表/详情接口不带。
 * 为了"我的文件"里 Code 分享能复制链接+分享码，创建/更新成功时记一份，查询缺码时回填。
 */
const rememberHtmlShareCode = (
  clientSourceKey: string | undefined,
  shareId: string | undefined,
  shareCode: string | undefined,
): void => {
  if (!shareCode || !shareId || !clientSourceKey) return;
  try {
    const entry: HtmlShareCodeCacheEntry = { shareId, shareCode, updatedAt: Date.now() };
    getStore().set(htmlShareCodeCacheKey(`source:${clientSourceKey}`), entry);
    getStore().set(htmlShareCodeCacheKey(`share:${shareId}`), entry);
  } catch (error) {
    console.warn('[HtmlShare] failed to cache share code:', error);
  }
};

const fillHtmlShareCodeFromCache = (
  clientSourceKey: string | undefined,
  share: { shareId?: string; shareCode?: string; shareCodeUnavailable?: boolean } | null | undefined,
): void => {
  if (!share || share.shareCode || share.shareCodeUnavailable === true) return;
  const candidate = getStore().get<HtmlShareCodeCacheEntry>(
    htmlShareCodeCacheKey(`share:${share.shareId ?? ''}`),
  ) ?? (clientSourceKey
    ? getStore().get<HtmlShareCodeCacheEntry>(
        htmlShareCodeCacheKey(`source:${clientSourceKey}`),
      )
    : undefined);
  if (candidate?.shareCode) {
    share.shareCode = candidate.shareCode;
  }
};

const extractHtmlTitle = (html: string): string => {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return cleanHtmlTitle(
    match[1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'"),
  );
};

const probeLocalWebService = async (port: number): Promise<LocalWebService | null> => {
  const url = `http://localhost:${port}/`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOCAL_WEB_SERVICE_PROBE_TIMEOUT_MS);

  try {
    const response = await session.defaultSession.fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/html')) {
      return null;
    }

    const html = await response.text();
    const title = extractHtmlTitle(html) || `localhost:${port}`;
    return {
      id: `localhost:${port}`,
      title,
      url,
      host: 'localhost',
      port,
      online: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const sanitizeLocalWebServicePorts = (ports: unknown): number[] => {
  if (!Array.isArray(ports)) return [];
  return Array.from(
    new Set(
      ports
        .filter((port): port is number => Number.isInteger(port) && port > 0 && port <= 65535)
        .slice(0, IPC_MAX_ITEMS),
    ),
  );
};

function sanitizeOptionalPatchValue(
  value: unknown,
  maxChars = IPC_STRING_MAX_CHARS,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Session patch value must be a string or null.');
  }
  const trimmed = value.trim();
  if (trimmed.length > maxChars) {
    throw new Error('Session patch value is too long.');
  }
  return trimmed;
}

function sanitizeOpenClawSessionPatch(input: unknown): OpenClawSessionPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid session patch payload.');
  }

  const source = input as Record<string, unknown>;
  const patch: OpenClawSessionPatch = {};

  const model = sanitizeOptionalPatchValue(source.model);
  if (model !== undefined) patch.model = model;

  const thinkingLevel = sanitizeOptionalPatchValue(source.thinkingLevel);
  if (thinkingLevel !== undefined) patch.thinkingLevel = thinkingLevel;

  const reasoningLevel = sanitizeOptionalPatchValue(source.reasoningLevel);
  if (reasoningLevel !== undefined) patch.reasoningLevel = reasoningLevel;

  const elevatedLevel = sanitizeOptionalPatchValue(source.elevatedLevel);
  if (elevatedLevel !== undefined) patch.elevatedLevel = elevatedLevel;

  const responseUsage = sanitizeOptionalPatchValue(source.responseUsage);
  if (responseUsage !== undefined)
    patch.responseUsage = responseUsage as OpenClawSessionPatch['responseUsage'];

  const sendPolicy = sanitizeOptionalPatchValue(source.sendPolicy);
  if (sendPolicy !== undefined) patch.sendPolicy = sendPolicy as OpenClawSessionPatch['sendPolicy'];

  if (Object.keys(patch).length === 0) {
    throw new Error('Session patch is empty.');
  }

  return patch;
}

const sanitizeExportFileName = (value: string): string => {
  const sanitized = value.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'cowork-session';
};

const resolveDefaultAgentModelRef = (): string => {
  const apiResolution = resolveRawApiConfig();
  const config = apiResolution.config;
  if (!config?.model?.trim()) {
    return '';
  }

  return buildProviderSelection({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    modelId: config.model.trim(),
    apiType: config.apiType,
    providerName: apiResolution.providerMetadata?.providerName,
    authType: apiResolution.providerMetadata?.authType,
    codingPlanEnabled: apiResolution.providerMetadata?.codingPlanEnabled,
    supportsImage: apiResolution.providerMetadata?.supportsImage,
    modelName: apiResolution.providerMetadata?.modelName,
  }).primaryModel;
};

const buildAvailableOpenClawProviders = (): Record<string, { models: Array<{ id: string }> }> => {
  const providerMap: Record<string, { models: Array<{ id: string }> }> = {};

  for (const provider of resolveAllEnabledProviderConfigs()) {
    for (const model of provider.models) {
      const selection = buildProviderSelection({
        apiKey: provider.apiKey,
        baseURL: provider.baseURL,
        modelId: model.id,
        apiType: provider.apiType,
        providerName: provider.providerName,
        authType: provider.authType,
        codingPlanEnabled: provider.codingPlanEnabled,
        supportsImage: model.supportsImage,
        modelName: model.name,
      });

      if (!providerMap[selection.providerId]) {
        providerMap[selection.providerId] = { models: [] };
      }
      if (
        !providerMap[selection.providerId].models.some(
          entry => entry.id === selection.sessionModelId,
        )
      ) {
        providerMap[selection.providerId].models.push({ id: selection.sessionModelId });
      }
    }
  }

  const serverModelIds = getAllServerModelMetadata()
    .map(model => model.modelId.trim())
    .filter(Boolean);
  if (serverModelIds.length > 0) {
    const serverProvider = providerMap[OpenClawProviderId.LobsteraiServer]
      ?? { models: [] };
    for (const modelId of serverModelIds) {
      if (!serverProvider.models.some(model => model.id === modelId)) {
        serverProvider.models.push({ id: modelId });
      }
    }
    providerMap[OpenClawProviderId.LobsteraiServer] = serverProvider;
  }

  return providerMap;
};

const openClawConfigHasServerModels = (modelIds: string[]): boolean => {
  const normalizedModelIds = modelIds.map(modelId => modelId.trim()).filter(Boolean);
  if (normalizedModelIds.length === 0) return true;

  try {
    const configPath = getOpenClawEngineManager().getConfigPath();
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      models?: {
        providers?: Record<string, { models?: Array<{ id?: string }> }>;
      };
    };
    const serverProviderModels = parsed.models?.providers?.[OpenClawProviderId.LobsteraiServer]?.models;
    if (!Array.isArray(serverProviderModels)) return false;

    const configuredModelIds = new Set(
      serverProviderModels
        .map(model => (typeof model.id === 'string' ? model.id.trim() : ''))
        .filter(Boolean),
    );
    return normalizedModelIds.every(modelId => configuredModelIds.has(modelId));
  } catch (error) {
    console.debug('[Auth:getModels] OpenClaw config inspection failed; scheduling model sync.', error);
    return false;
  }
};

const openClawAgentAllowlistsHaveServerModels = (modelIds: string[]): boolean => {
  try {
    const configPath = getOpenClawEngineManager().getConfigPath();
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      agents?: {
        defaults?: { models?: Record<string, unknown> };
      };
    };
    return hasCompleteServerModelDefaults(parsed, modelIds);
  } catch (error) {
    console.debug('[Auth:getModels] OpenClaw agent allowlist inspection failed; scheduling model sync.', error);
    return false;
  }
};

/**
 * [2026-11-24] 模型可用性预检（CronJobService.isModelAllowedByEngine 的实现）：
 * 给定模型 ref（`provider/model`），它是否仍在引擎 `agents.defaults.modelPolicy.allow`
 * 白名单里 —— 那正是秒拒 cron run 的那道闸（判词 `automation model override '…'
 * rejected by agents.defaults.modelPolicy.allow`，现场 job 5ae2d03a）。
 *
 * 保守口径（**宁可判不了，绝不误判 false**——误判 false 会把好模型永久留在 Auto）：
 *   - true：白名单是显式非空的精确 ref 数组，且 ref 在其中（忽略首尾空白；
 *     两侧都剥 `#profile` 后缀再比，与引擎 normalizeModelSelection 的宽容一致）；
 *   - null：配置读不到 / manager 未起 / 白名单缺席或为空（引擎走 legacy
 *     `agents.defaults.models` 派生路径，判不了）/ 数组里有任何含 `*` 的通配条目
 *     （本函数不实现通配求值，交给引擎）；
 *   - false：白名单可判且 ref 确定不在。
 *
 * 只读、同步、每次调用现读文件（成功恢复一跳才撞一次，频率 = 任务的调度周期，
 * 不值得缓存）。注意本判据不含 `agents.entries.<agentId>` 的 per-agent 覆盖 ——
 * job 挂自定义 agent 时调用方（restoreAutoFallbackModel）拿不到 agentId，此处
 * 只看 defaults；引擎侧 resolveConfiguredModelPolicyAllow 是 agent 优先，但本
 * App 创建的 cron job 均跑默认 agent（sessionKey `agent:main:cron:…`），口径一致。
 */
const openClawModelAllowedByEnginePolicy = (modelRef: string): boolean | null => {
  const normalizedRef = modelRef.trim().split('#')[0]?.trim() ?? '';
  if (!normalizedRef) return null;
  try {
    const configPath = getOpenClawEngineManager().getConfigPath();
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      agents?: {
        defaults?: { modelPolicy?: { allow?: unknown } };
      };
    };
    const allow = parsed.agents?.defaults?.modelPolicy?.allow;
    if (!Array.isArray(allow) || allow.length === 0) return null; // 无显式白名单 = 判不了
    const entries = allow.filter((entry): entry is string => typeof entry === 'string');
    if (entries.length !== allow.length) return null; // 混入非字符串结构 = 判不了
    if (entries.some(entry => entry.includes('*'))) return null; // 通配条目 = 判不了
    const normalizedAllow = new Set(
      entries.map(entry => entry.trim().split('#')[0]?.trim() ?? '').filter(Boolean),
    );
    return normalizedAllow.has(normalizedRef);
  } catch (error) {
    console.debug('[CronJobService] engine modelPolicy precheck failed; treating as undecidable.', error);
    return null;
  }
};

/**
 * 「配置最后一次**同步成功**」的时刻 —— 只服务于下面 openClawGatewayStartedBeforeConfigWrite。
 *
 * 为什么需要这个锚点（2026-09-28 实测。用户报「改完了感觉中间思考时间、正在准备请求要等
 * 那么久」，紧接着又报「我刚才找了一个账号没钱的，结果她还加载半天离谱？」）：
 *
 * 原判据是 `config.mtime > 网关spawn时刻 + 100`，而这个不等式**一旦为真就永远为真** ——
 * 同步本身会写 openclaw.json（mtime 变成"现在"），网关 spawn 时刻却是个常量，于是：
 *     判据为真 → 触发同步 → 写文件（mtime 更新）→ 引擎 [reload] config change detected
 *   → 下一轮判据仍为真 → 再触发同步 → …
 * 自激循环，永不停歇。当天日志正是这个图案，**每 9 秒一轮**：
 *   `syncOpenClawConfig START reason=server-models-config-newer-than-gateway`
 *   `sync() ok=true changed=true`
 *   `[reload] config change detected (agents.defaults.modelPolicy, agents.defaults.sessionStore)`
 *   `[reload] config hot reload applied`
 * 同一行日志里 metadataChanged / missingFromConfig / agentAllowlistsMissing **全是 false**，
 * 只有 gatewayConfigStale=true 撑着；11 点起连续 22 + 22 + 5 轮全 true，再也回不到 false。
 *
 * 代价（这就是"加载半天"的真身，与账号有没有钱无关）：
 *   - 引擎每 9 秒重建一次 agent runtime，任何请求撞进 reload 窗口都要等 ——
 *     `[CronRunStatus] cron run failed inside a runtime reload window` 是直接证据；
 *   - 13:49 那次 renderer 被每 10 秒一轮的 sessions change 压到持续 UNRESPONSIVE 30 秒
 *     （`MaxListenersExceededWarning: 11 did-stop-loading listeners`、连接被拖到
 *     `downstreamClosedAfterMs=4973` 才关）。
 *
 * 语义修正：这个判据真正想问的是「**自上次同步之后**，config 有没有被外部改过」，
 * 而不是「自网关启动之后有没有被改过」。同步成功即把"已知状态"推进到当下。
 *
 * ⚠️ 不要再把判据改回只比 gatewaySpawnedAt —— 死循环会立刻回来。
 * ⚠️ 只在同步**成功**时更新锚点（见 syncOpenClawConfig）。失败还更新会把真正的 stale
 *    掩盖掉，引擎会拿着旧配置一直跑。
 */
let openClawLastConfigSyncedAt = 0;

const openClawGatewayStartedBeforeConfigWrite = (): boolean => {
  try {
    const manager = getOpenClawEngineManager();
    if (manager.getStatus().phase !== 'running') return false;

    const gatewaySpawnedAt = manager.getGatewaySpawnedAt();
    if (!gatewaySpawnedAt) return false;

    // 锚点取"网关启动"与"上次同步成功"里**较晚**的那个：网关是新起的就比网关，
    // 网关跑着但刚同步过就比那次同步 —— 两者取其一，就不会出现"同步把自己越推越新"
    // 的自激循环（详见 openClawLastConfigSyncedAt 的注释）。
    // +100ms 是文件系统 mtime 精度的容差，保留。
    const anchor = Math.max(gatewaySpawnedAt, openClawLastConfigSyncedAt);
    const configStat = fs.statSync(manager.getConfigPath());
    return configStat.mtimeMs > anchor + 100;
  } catch (error) {
    console.debug('[Auth:getModels] failed to compare OpenClaw gateway/config timestamps:', error);
    return false;
  }
};

/**
 * 某份 openclaw 配置里是否已含全部指定的 server 模型。
 *
 * `openclaw.json` 与 `openclaw.json.last-good` 是同一套 schema，所以解析只此一份。
 */
const openClawConfigFileHasServerModels = (configPath: string, modelIds: string[]): boolean => {
  const normalizedModelRefs = modelIds
    .map(modelId => modelId.trim())
    .filter(Boolean)
    .map(modelId => `${OpenClawProviderId.LobsteraiServer}/${modelId}`);
  if (normalizedModelRefs.length === 0) return true;

  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      models?: {
        providers?: Record<string, { models?: Array<{ id?: string }> }>;
      };
      agents?: {
        defaults?: { models?: Record<string, unknown> };
        list?: Array<{ models?: Record<string, unknown> }>;
      };
    };
    const loadedModelRefs = new Set<string>();
    for (const model of parsed.models?.providers?.[OpenClawProviderId.LobsteraiServer]?.models ?? []) {
      if (typeof model.id === 'string' && model.id.trim()) {
        loadedModelRefs.add(`${OpenClawProviderId.LobsteraiServer}/${model.id.trim()}`);
      }
    }
    for (const modelRef of Object.keys(parsed.agents?.defaults?.models ?? {})) {
      loadedModelRefs.add(modelRef.trim());
    }
    for (const agent of parsed.agents?.list ?? []) {
      for (const modelRef of Object.keys(agent.models ?? {})) {
        loadedModelRefs.add(modelRef.trim());
      }
    }
    const missingRefs = normalizedModelRefs.filter(modelRef => !loadedModelRefs.has(modelRef));
    if (missingRefs.length > 0) {
      console.debug(
        `[OpenClawLastGood] ${path.basename(configPath)} loaded ${loadedModelRefs.size} refs but missing ${missingRefs.join(',')} (providerIds in it: ${(parsed.models?.providers?.[OpenClawProviderId.LobsteraiServer]?.models ?? []).length})`,
      );
    }
    return missingRefs.length === 0;
  } catch (error) {
    console.debug(`[Auth:getModels] failed to verify ${path.basename(configPath)}:`, error);
    return false;
  }
};

const openClawGatewayLastGoodConfigHasServerModels = (modelIds: string[]): boolean => {
  const normalizedModelRefs = modelIds
    .map(modelId => modelId.trim())
    .filter(Boolean)
    .map(modelId => `${OpenClawProviderId.LobsteraiServer}/${modelId}`);
  if (normalizedModelRefs.length === 0) return true;

  try {
    const manager = getOpenClawEngineManager();
    const spawnedAt = manager.getGatewaySpawnedAt();
    if (!spawnedAt) return false;

    const lastGoodPath = path.join(path.dirname(manager.getConfigPath()), 'openclaw.json.last-good');
    const lastGoodStat = fs.statSync(lastGoodPath);
    if (lastGoodStat.mtimeMs < spawnedAt - 1_000) {
      console.debug(
        `[OpenClawLastGood] stale last-good (mtime=${lastGoodStat.mtimeMs} spawned=${spawnedAt} age=${Math.round((spawnedAt - lastGoodStat.mtimeMs) / 1000)}s) for ${normalizedModelRefs.join(',')}`,
      );
      return false;
    }
    return openClawConfigFileHasServerModels(lastGoodPath, modelIds);
  } catch (error) {
    console.debug('[Auth:getModels] failed to verify the gateway last-good config:', error);
    return false;
  }
};

/**
 * 网关是不是"从当前磁盘上的这份 openclaw.json 启动"的（或正按它在启动）。
 *
 * 判据与 syncOpenClawConfig 里的 `bootedFromCurrentConfig` 同源：配置落盘不晚于
 * 网关 spawn（+100ms 容差）。成立即说明网关读到的就是这份内容。
 *
 * phase 收 `running`/`starting` 两态：starting 意味着进程已 spawn、正在加载这份
 * 配置，ready 之后模型必然在里面。`ready`（已安装未启动）与 `error` 不算。
 */
const openClawGatewayBootedFromCurrentConfig = (): boolean => {
  try {
    const manager = getOpenClawEngineManager();
    const phase = manager.getStatus().phase;
    if (phase !== 'running' && phase !== 'starting') return false;
    const spawnedAt = manager.getGatewaySpawnedAt();
    if (!spawnedAt) return false;
    const configStat = fs.statSync(manager.getConfigPath());
    return configStat.mtimeMs <= spawnedAt + 100;
  } catch (error) {
    console.debug('[OpenClawLastGood] failed to compare gateway spawn and config mtime:', error);
    return false;
  }
};

/**
 * 本轮 run 能否认为"网关已加载这些 server 模型"。两条独立证据：
 *
 *  1. last-good 快照新鲜且含该模型 —— 正常路径；
 *  2. 网关已 running、且是从当前这份 openclaw.json 启动的，而这份配置里就含该模型。
 *
 * 第 2 条是 2026-10-29 客户机冷启动误报的修复。last-good 是网关启动成功后
 * `promoteConfigSnapshotToLastKnownGood` 写出的快照，但它排在 `[gateway] ready`
 * 之后，还要跟 ready 之后的工作抢主线程。那台机器 ready 用 43.9s，之后 34 个 agent
 * 的 `[skills] Applying skill filter` 串行解析又占了 17s，last-good 直到 spawn 后
 * 115s 才落盘 —— 而 run gate 只等 25s，于是把"模型明明可用"误报成"平台模型信息
 * 暂不可用"（12:09:43 实录一条，且 recovery 被 bootedFromCurrentConfig 短路由。
 * 快照没写出来 ≠ 模型没加载：网关既然 running 且读的就是这份配置，模型就是可用的。
 */
const isGatewayServingServerModels = (modelIds: string[]): boolean => {
  if (openClawGatewayLastGoodConfigHasServerModels(modelIds)) return true;
  if (!openClawGatewayBootedFromCurrentConfig()) return false;
  try {
    return openClawConfigFileHasServerModels(getOpenClawEngineManager().getConfigPath(), modelIds);
  } catch (error) {
    console.debug('[OpenClawLastGood] failed to verify the running gateway config:', error);
    return false;
  }
};

/**
 * 轮询等网关进入"确实能服务这些 server 模型"的状态。
 *
 * 两条证据任一成立即返回（见 isGatewayServingServerModels）。引擎已停/出错时不再空等。
 * 预算 25s 只覆盖"等 last-good 落盘"这一条；`[gateway] ready` 之后是否还有别的证据
 * 可用，取决于网关是不是从当前这份配置起来的。
 */
const waitForGatewayServingServerModels = async (
  modelIds: string[],
  timeoutMs = 25_000,
): Promise<boolean> => {
  if (isGatewayServingServerModels(modelIds)) return true;
  // F4 同款竞态的 run-gate 补齐：网关冷启动 ~13s 内 last-good 尚未落盘，
  // 立即判 false 会把"引擎还在启动"误报成"平台模型信息暂不可用"。
  // 引擎在 starting/running 时轮询等它写完；引擎已停/出错时不再空等。
  const manager = getOpenClawEngineManager();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(GATEWAY_LAST_GOOD_VERIFY_INTERVAL_MS);
    if (isGatewayServingServerModels(modelIds)) return true;
    const phase = manager.getStatus().phase;
    if (phase !== 'running' && phase !== 'starting' && phase !== 'ready') return false;
  }
  return false;
};

const normalizeOpenClawModelRef = (modelRef: string): string => {
  const normalized = modelRef.trim();
  if (!normalized) return normalized;

  const qualification = resolveQualifiedAgentModelRef({
    agentModel: normalized,
    availableProviders: buildAvailableOpenClawProviders(),
  });

  return qualification.status === 'qualified' ? qualification.primaryModel : normalized;
};

const getLobsteraiServerModelIdFromRef = (modelRef: string): string => {
  const parsed = parsePrimaryModelRef(modelRef.trim());
  if (!parsed || parsed.providerId !== OpenClawProviderId.LobsteraiServer) {
    return '';
  }
  return parsed.modelId;
};

const sanitizeAttachmentFileName = (value?: string): string => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return 'attachment';
  const fileName = path.basename(raw);
  const sanitized = fileName.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'attachment';
};

const inferAttachmentExtension = (fileName: string, mimeType?: string): string => {
  const fromName = path.extname(fileName).toLowerCase();
  if (fromName) {
    return fromName;
  }
  if (typeof mimeType === 'string') {
    const normalized = mimeType.toLowerCase().split(';')[0].trim();
    return MIME_EXTENSION_MAP[normalized] ?? '';
  }
  return '';
};

const resolveInlineAttachmentDir = (cwd?: string): string => {
  const trimmed = typeof cwd === 'string' ? cwd.trim() : '';
  if (trimmed) {
    const resolved = path.resolve(trimmed);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, COWORK_TEMP_DIR_NAME, COWORK_TEMP_ATTACHMENTS_DIR_NAME, 'manual');
    }
  }
  return path.join(app.getPath('temp'), 'lobsterai', 'attachments');
};

const ensurePngFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.png') ? value : `${value}.png`;
};

const ensureZipFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.zip') ? value : `${value}.zip`;
};

const padTwoDigits = (value: number): string => value.toString().padStart(2, '0');

const buildLogExportFileName = (): string => {
  const now = new Date();
  const datePart = `${now.getFullYear()}${padTwoDigits(now.getMonth() + 1)}${padTwoDigits(now.getDate())}`;
  const timePart = `${padTwoDigits(now.getHours())}${padTwoDigits(now.getMinutes())}${padTwoDigits(now.getSeconds())}`;
  return `lobsterai-logs-${datePart}-${timePart}.zip`;
};

const OPENCLAW_DAILY_LOG_RETENTION_DAYS = 7;
const OPENCLAW_DAILY_LOG_RE = /^openclaw-\d{4}-\d{2}-\d{2}\.log$/;

function getRecentOpenClawDailyLogEntries(
  logDir: string | null,
): Array<{ archiveName: string; filePath: string }> {
  if (!logDir || !fs.existsSync(logDir)) return [];

  const cutoffMs = Date.now() - OPENCLAW_DAILY_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  return fs
    .readdirSync(logDir)
    .filter(f => OPENCLAW_DAILY_LOG_RE.test(f))
    .map(f => ({ archiveName: f, filePath: path.join(logDir, f) }))
    .filter(({ filePath }) => {
      try {
        return fs.statSync(filePath).mtimeMs >= cutoffMs;
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.archiveName.localeCompare(b.archiveName));
}

const truncateIpcString = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n...[truncated in main IPC forwarding]`;
};

const sanitizeIpcPayload = (value: unknown, depth = 0, seen?: WeakSet<object>): unknown => {
  const localSeen = seen ?? new WeakSet<object>();
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return truncateIpcString(value, IPC_STRING_MAX_CHARS);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return '[function]';
  }
  if (depth >= IPC_MAX_DEPTH) {
    return '[truncated-depth]';
  }
  if (Array.isArray(value)) {
    const result = value
      .slice(0, IPC_MAX_ITEMS)
      .map(entry => sanitizeIpcPayload(entry, depth + 1, localSeen));
    if (value.length > IPC_MAX_ITEMS) {
      result.push(`[truncated-items:${value.length - IPC_MAX_ITEMS}]`);
    }
    return result;
  }
  if (typeof value === 'object') {
    if (localSeen.has(value as object)) {
      return '[circular]';
    }
    localSeen.add(value as object);
    const entries = Object.entries(value as Record<string, unknown>);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, IPC_MAX_KEYS)) {
      result[key] = sanitizeIpcPayload(entry, depth + 1, localSeen);
    }
    if (entries.length > IPC_MAX_KEYS) {
      result.__truncated_keys__ = entries.length - IPC_MAX_KEYS;
    }
    return result;
  }
  return String(value);
};

const sanitizeCoworkMessageForIpc = (message: unknown): unknown => {
  if (!message || typeof message !== 'object') {
    return message;
  }
  const messageRecord = message as { metadata?: unknown; content?: unknown };

  // Preserve image metadata as-is; previews are already size-bounded, while
  // legacy imageAttachments may contain historical base64 payloads.
  let sanitizedMetadata: unknown;
  if (messageRecord.metadata && typeof messageRecord.metadata === 'object') {
    const { imageAttachments, imageAttachmentPreviews, ...rest } = messageRecord.metadata as Record<string, unknown>;
    const sanitizedRest = sanitizeIpcPayload(rest) as Record<string, unknown> | undefined;
    sanitizedMetadata = {
      ...(sanitizedRest && typeof sanitizedRest === 'object' ? sanitizedRest : {}),
      ...(Array.isArray(imageAttachments) && imageAttachments.length > 0
        ? { imageAttachments }
        : {}),
      ...(Array.isArray(imageAttachmentPreviews) && imageAttachmentPreviews.length > 0
        ? { imageAttachmentPreviews }
        : {}),
    };
  } else {
    sanitizedMetadata = undefined;
  }

  return {
    ...message,
    content:
      typeof messageRecord.content === 'string'
        ? truncateIpcString(messageRecord.content, IPC_MESSAGE_CONTENT_MAX_CHARS)
        : '',
    metadata: sanitizedMetadata,
  };
};

const sanitizePermissionRequestForIpc = (request: unknown): unknown => {
  if (!request || typeof request !== 'object') {
    return request;
  }
  const requestRecord = request as { toolInput?: unknown };
  return {
    ...request,
    toolInput: sanitizeIpcPayload(requestRecord.toolInput ?? {}),
  };
};

type CaptureRect = { x: number; y: number; width: number; height: number };

const normalizeCaptureRect = (rect?: Partial<CaptureRect> | null): CaptureRect | null => {
  if (!rect) return null;
  const normalized = {
    x: Math.max(0, Math.round(typeof rect.x === 'number' ? rect.x : 0)),
    y: Math.max(0, Math.round(typeof rect.y === 'number' ? rect.y : 0)),
    width: Math.max(0, Math.round(typeof rect.width === 'number' ? rect.width : 0)),
    height: Math.max(0, Math.round(typeof rect.height === 'number' ? rect.height : 0)),
  };
  return normalized.width > 0 && normalized.height > 0 ? normalized : null;
};

// 应用级兜底工作目录。initApp 启动时会确保它存在（见那边的注释），
// resolveTaskWorkingDirectory 建不出目标目录时也回退到它 —— 两处必须同源，
// 各写一份路径迟早会漂。
const resolveDefaultProjectDirectory = (): string => getAppStoragePaths().project;

/**
 * 检查（必要时**创建**）工作目录，并把「这次真的新建了哪几级」一并返回。
 *
 * 2026-10-29 客户机 23265 现场留下的坑：产物卡片宣传的路径是
 * `C:\Users\23265\Desktop\NextWork\…md`，而那个 `Desktop\NextWork` 目录的 CreationTime
 * 是 15:35:14 —— **早于会话 22 分钟**，既不可能是这个函数在那次会话建的，也没人能说清
 * 是谁建的。排查时最需要的一句「这个目录是被谁、在什么时候、为哪个会话建出来的」，
 * 恰恰是原先**没有任何痕迹**的：`mkdirSync(recursive: true)` 成功后一声不响，回滚到
 * 日记里只剩一个「目录存在」的既成事实。
 *
 * 所以这里不再用一条 recursive mkdir 完事，而是先把**实际缺失的层级**逐级找出来，
 * 建完之后由调用点记一行日志。取 `createdPaths` 的两个约束：
 *   1. 只列出真正要新建的那几级（已存在的祖先不算）—— 「`C:\Users\23265` 也在里面」
 *      这种噪音反而盖住要看的那一级；
 *   2. 目录**已存在**时返回空数组，保证「正常路径」一行日志都不会多。
 */
const isUsableWorkingDirectory = (dir: string): { usable: boolean; createdPaths: string[] } => {
  try {
    let createdPaths: string[] = [];
    if (!fs.existsSync(dir)) {
      // 逐级向上找到第一个存在的祖先，再把缺失的层级按「从浅到深」排好。
      const missing: string[] = [];
      let probe = path.resolve(dir);
      while (!fs.existsSync(probe)) {
        missing.unshift(probe);
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      fs.mkdirSync(dir, { recursive: true });
      createdPaths = missing;
    }
    return { usable: fs.statSync(dir).isDirectory(), createdPaths };
  } catch {
    return { usable: false, createdPaths: [] };
  }
};

/**
 * 把会话的工作目录落成一个**真实可用**的路径。
 *
 * 2026-10-15 现场：库里 `cowork_config.workingDirectory` 与各 `agents.working_directory`
 * 存的还是另一台机器的 `C:\Users\12315\projects`（那台机器的 home 被整个导进来当测试
 * 数据），本机既没有这个用户、也没有这个目录，`mkdirSync` 便直接抛 EPERM —— 异常冒到
 * startSession 出口，用户看到的是「模型请求失败」，一路往模型和钉钉 MCP 上找，而真正
 * 卡住的是这里建不出目录。
 *
 * 注意 EPERM 而非 ENOENT 是**上级不可写**的签名：递归建 `C:\Users\<别人>\projects`
 * 要先建 `C:\Users\<别人>`，而普通进程无权在 `C:\Users` 下新建用户目录。
 *
 * 所以建不出就回退到应用自己的默认项目目录，而不是让整轮会话死在这一步：
 * 产物落在兜底目录里，远好过消息根本发不出去。
 */
const resolveTaskWorkingDirectory = (workspaceRoot: string): string => {
  const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
  // Reject bare Windows drive roots (e.g. "D:\") — mkdir on drive roots causes EPERM,
  // and some agent engines (OpenClaw) also fail when given a drive root as workspace.
  if (process.platform === 'win32' && /^[a-zA-Z]:\\?$/.test(resolvedWorkspaceRoot)) {
    throw new Error(
      `Cannot use a drive root as the working directory (${resolvedWorkspaceRoot}). Please select a subfolder instead, for example: ${resolvedWorkspaceRoot}Projects`,
    );
  }
  const selected = isUsableWorkingDirectory(resolvedWorkspaceRoot);
  if (selected.usable) {
    if (selected.createdPaths.length > 0) {
      // 原先是**一声不响**地 recursive mkdir 出来（2026-10-29 客户机 23265 现场：
      // `C:\Users\23265\Desktop\NextWork` 的 CreationTime 比那次会话早 22 分钟，而
      // 会话里模型却把产物路径指向它 —— 谁建的、什么时候建的，没有任何痕迹可查）。
      // 正常路径（目录本就在）不会走到这里，所以这里放开说，不算噪音。
      console.warn(
        '[Cowork] created the missing working directory before starting a session:',
        `requested=${resolvedWorkspaceRoot}`,
        `createdLevels=${selected.createdPaths.length}`,
        `created=${selected.createdPaths.join(' | ')}`,
      );
    }
    return resolvedWorkspaceRoot;
  }

  const fallbackDirectory = resolveDefaultProjectDirectory();
  if (resolvedWorkspaceRoot !== fallbackDirectory) {
    const fallback = isUsableWorkingDirectory(fallbackDirectory);
    if (fallback.usable) {
      console.warn(
        `[Cowork] working directory "${resolvedWorkspaceRoot}" is unusable; falling back to "${fallbackDirectory}".`,
        `fallbackCreatedLevels=${fallback.createdPaths.length}`,
        // 空串会留个空尾巴，只在真建了目录时才多打一段。
        ...(fallback.createdPaths.length > 0 ? [`fallbackCreated=${fallback.createdPaths.join(' | ')}`] : []),
      );
      return fallbackDirectory;
    }
  }
  throw new Error(`Selected workspace is not usable: ${resolvedWorkspaceRoot}`);
};

const getDefaultExportImageName = (defaultFileName?: string): string => {
  const normalized =
    typeof defaultFileName === 'string' && defaultFileName.trim()
      ? defaultFileName.trim()
      : `cowork-session-${Date.now()}`;
  return ensurePngFileName(sanitizeExportFileName(normalized));
};

const savePngWithDialog = async (
  webContents: WebContents,
  pngData: Buffer,
  defaultFileName?: string,
): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> => {
  const defaultName = getDefaultExportImageName(defaultFileName);
  const ownerWindow = BrowserWindow.fromWebContents(webContents);
  const saveOptions = {
    title: 'Export Session Image',
    defaultPath: path.join(app.getPath('downloads'), defaultName),
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  };
  const saveResult = ownerWindow
    ? await dialog.showSaveDialog(ownerWindow, saveOptions)
    : await dialog.showSaveDialog(saveOptions);

  if (saveResult.canceled || !saveResult.filePath) {
    return { success: true, canceled: true };
  }

  const outputPath = ensurePngFileName(saveResult.filePath);
  await fs.promises.writeFile(outputPath, pngData);
  return { success: true, canceled: false, path: outputPath };
};

function configureUserDataPath(): void {
  configureAppStorage();
}

function cleanupStaleDisplayNameUserDataPath(): void {
  if (path.join(app.getPath('appData'), PRODUCT_NAME) === app.getPath('userData')) {
    return;
  }

  const staleUserDataPath = path.join(app.getPath('appData'), PRODUCT_NAME);
  try {
    if (!fs.existsSync(staleUserDataPath)) {
      return;
    }

    const entries = fs.readdirSync(staleUserDataPath);
    if (entries.length === 0) {
      fs.rmdirSync(staleUserDataPath);
      console.log(`[Main] removed stale empty display-name directory: ${staleUserDataPath}`);
      return;
    }

    console.warn(
      `[Main] keeping non-empty display-name directory for compatibility: ${staleUserDataPath} (entries=${entries.length})`,
    );
  } catch (error) {
    console.warn(`[Main] failed to clean stale display-name directory: ${staleUserDataPath}`, error);
  }
}

const ensureDevAgentAuthProfiles = (): void => {
  if (
    process.env.NODE_ENV !== 'development'
    || (APP_NAME !== 'KoniKoniDev' && APP_NAME !== 'KoniKoniDevProd')
  ) {
    return;
  }

  try {
    const appDataPath = app.getPath('appData');
    const sourceCandidates = [
      path.join(appDataPath, 'NextClaw', 'openclaw', 'state', 'agents', 'main', 'agent', 'auth-profiles.json'),
      path.join(appDataPath, 'NextWorkDev', 'openclaw', 'state', 'agents', 'main', 'agent', 'auth-profiles.json'),
      path.join(appDataPath, 'NextClaw Dev', 'openclaw', 'state', 'agents', 'main', 'agent', 'auth-profiles.json'),
    ];
    const sourcePath = sourceCandidates.find(candidate => fs.existsSync(candidate));
    const targetDir = path.join(app.getPath('userData'), 'openclaw', 'state', 'agents', 'main', 'agent');
    const targetPath = path.join(targetDir, 'auth-profiles.json');

    if (!sourcePath) {
      return;
    }
    if (fs.existsSync(targetPath)) {
      return;
    }

    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(sourcePath, targetPath);
    console.log(`[Main] copied dev auth profiles: ${sourcePath} -> ${targetPath}`);
  } catch (error) {
    console.warn('[Main] failed to copy auth-profiles.json into dev agent store:', error);
  }
};

ensureDevAgentAuthProfiles();
let startupDataMigrationRestoreResult: DataMigrationLastRestoreResult | null = null;
try {
  startupDataMigrationRestoreResult = performPendingDataMigrationRestoreSync({
    userDataPath: app.getPath('userData'),
    rollbackRootPath: path.join(app.getPath('appData'), `${APP_NAME}-migration-rollbacks`),
  });
} catch (error) {
  console.error('[DataMigration] pending restore failed before logger initialization:', error);
}
initLogger();
cleanupStaleDisplayNameUserDataPath();
// Routing ledger (0913 decision A): lazy dir init — appends no-op until
// initRoutingLedger ran; every write failure is silent (never blocks turns).
initRoutingLedger(app.getPath('userData'));
if (startupDataMigrationRestoreResult) {
  const status = startupDataMigrationRestoreResult.status;
  console.log(`[DataMigration] pending restore finished with status ${status}`);
}

const isDev = process.env.NODE_ENV === 'development';
const isLinux = process.platform === 'linux';
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const DEV_SERVER_URL = process.env.ELECTRON_START_URL || 'http://localhost:5180';
const PACKAGED_RENDERER_ENTRY_PATH = path.join(app.getAppPath(), 'dist', 'index.html');
const shouldOpenDevTools =
  isDev && process.env.ELECTRON_OPEN_DEVTOOLS !== '0';
const enableVerboseLogging =
  process.env.ELECTRON_ENABLE_LOGGING === '1' || process.env.ELECTRON_ENABLE_LOGGING === 'true';
const disableGpu =
  process.env.LOBSTERAI_DISABLE_GPU === '1' ||
  process.env.LOBSTERAI_DISABLE_GPU === 'true' ||
  process.env.ELECTRON_DISABLE_GPU === '1' ||
  process.env.ELECTRON_DISABLE_GPU === 'true';
const reloadOnChildProcessGone =
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === '1' ||
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === 'true';
// Dev-only CDP attach point for scripts/perf/cdp-snap.cjs & perf probing.
const remoteDebuggingPort =
  process.env.ELECTRON_REMOTE_DEBUGGING_PORT
  && /^\d+$/.test(process.env.ELECTRON_REMOTE_DEBUGGING_PORT)
    ? Number(process.env.ELECTRON_REMOTE_DEBUGGING_PORT)
    : null;
// Warm the token-proxy upstream connection right after the proxy starts
// listening (gated by the direct-channel classify/route flags). The first
// chat completion of an app session otherwise pays the gateway's
// cold-connection cost (measured 2.5s+ — classify timeout is 2500ms), and
// that first request is exactly the tier-1 direct window. Fire-and-forget:
// failures (e.g. not logged in yet) stay silent; the user's first real
// request surfaces them. See docs/复杂度路由/问题统计与处置台账.md §二 #6.
const prewarmTokenProxyUpstream = (port: number): void => {
  void (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    const startedAt = Date.now();
    try {
      // The warm request's model matches what classifyDirectComplexity
      // actually uses — the FIXED classifier model (resolveClassifyModel),
      // no longer the agent modelRef (2026-09-13 drift fix: an agent model
      // swap dragged the classifier onto qwen3.6, which always timed out).
      // Fixed model also means no waiting for the agent config to land.
      // (2026-11-04: resolveClassifyModel's default is now the NewAPI mapping
      // key `ic-model` — no hard-wired concrete model anywhere in classify.)
      // Per-model routing warmth, not just the TLS/TCP layer. Gives up
      // silently (offline / not logged in — the user's first real request
      // surfaces it).
      const model = resolveClassifyModel();
      const response = await net.fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          max_tokens: 16,
          messages: [{ role: 'user', content: '1' }],
        }),
        signal: controller.signal,
      });
      console.log(
        `[CoworkDirect] prewarm status=${response.status} model=${model} ` +
        `took=${Date.now() - startedAt}ms`,
      );
    } catch {
      // Not logged in / gateway unreachable / data not ready — silent;
      // prewarm is best-effort.
    } finally {
      clearTimeout(timer);
    }
  })();
};
const TITLEBAR_HEIGHT = 48;
const TITLEBAR_COLORS = {
  dark: { color: '#0F1117', symbolColor: '#E4E5E9' },
  // Align light title bar with app light surface-muted tone to reduce visual contrast.
  light: { color: '#F3F4F6', symbolColor: '#1A1D23' },
} as const;

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const normalizeWindowsShellPath = (inputPath: string): string => {
  const trimmed = inputPath.trim();
  if (!trimmed) return inputPath;

  let normalized = trimmed;
  if (/^(?:file|localfile):\/\//i.test(normalized)) {
    normalized = safeDecodeURIComponent(normalized.replace(/^(?:file|localfile):\/\//i, ''));
  }

  if (!isWindows) {
    return normalized;
  }

  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }

  const unixDriveMatch = normalized.match(/^[/\\]([A-Za-z])[/\\](.+)$/);
  if (unixDriveMatch) {
    const drive = unixDriveMatch[1].toUpperCase();
    const rest = unixDriveMatch[2].replace(/[/\\]+/g, '\\');
    return `${drive}:\\${rest}`;
  }

  if (/^[A-Za-z]:[/\\]/.test(normalized)) {
    const drive = normalized[0].toUpperCase();
    const rest = normalized.slice(1).replace(/\//g, '\\');
    return `${drive}${rest}`;
  }

  return normalized;
};

// 配置应用
// Linux/Windows 禁用 Chromium 沙箱：桌面应用渲染自有代码，风险可控；
// Windows 下以管理员运行时沙箱无法降权会导致 GPU 进程启动失败 (error_code=18)
if (isLinux || isWindows) {
  app.commandLine.appendSwitch('no-sandbox');
}
if (isLinux) {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}
if (disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  // 禁用硬件加速
  if (!app.isReady()) app.disableHardwareAcceleration();
}
if (enableVerboseLogging) {
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');
}
if (remoteDebuggingPort) {
  app.commandLine.appendSwitch('remote-debugging-port', String(remoteDebuggingPort));
}

// 配置网络服务
void app.whenReady().then(() => {
  // 配置网络服务重启策略
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'off',
  });
});

// 添加错误处理
// 渲染进程 console.error 落盘转发：renderer 的报错只存在于 DevTools（一关就
// 没了），转发到主进程 console（electron-log 拦截后写 main-YYYY-MM-DD.log），
// 长时间测试时 UI 侧异常才留得下记录。只转 error 级别防日志爆炸；DevTools
// 自身的 webContents 排除；纯观察不改任何流程。
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (details) => {
    try {
      if (details.level !== 'error') return;
      if ((contents.getURL() || '').startsWith('devtools://')) return;
      const message = String(details.message ?? '').slice(0, 2000);
      const source = details.sourceId ? `${details.sourceId}:${details.lineNumber}` : 'unknown-source';
      console.error(`[Renderer] ${message} (${source})`);
    } catch {
      // 转发失败不影响渲染进程
    }
  });
});

app.on('render-process-gone', (_event, webContents, details) => {
  console.error('Render process gone:', details);
  const shouldReload =
    details.reason === 'crashed' ||
    details.reason === 'killed' ||
    details.reason === 'oom' ||
    details.reason === 'launch-failed' ||
    details.reason === 'integrity-failure';
  if (shouldReload) {
    scheduleReload(`render-process-gone (${details.reason})`, webContents);
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details);
  if (reloadOnChildProcessGone && (details.type === 'GPU' || details.type === 'Utility')) {
    scheduleReload(`child-process-gone (${details.type}/${details.reason})`);
  }
});

// 处理未捕获的异常
process.on('uncaughtException', error => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', error => {
  console.error('Unhandled Rejection:', error);
});

process.on('exit', code => {
  console.log(`[Main] Process exiting with code: ${code}`);
});

let store: SqliteStore | null = null;
let coworkStore: CoworkStore | null = null;
let openClawRuntimeAdapter: OpenClawRuntimeAdapter | null = null;
let coworkEngineRouter: CoworkEngineRouter | null = null;
let agentBrowserHost: AgentBrowserHost | null = null;
let browserCredentialService: BrowserCredentialService | null = null;
let browserCredentialApprovalService: BrowserCredentialApprovalService | null = null;
let skillManager: SkillManager | null = null;
let mcpRuntime: McpRuntime | null = null;
let skinRuntimeController: SkinRuntimeController | null = null;
let imGatewayManager: IMGatewayManager | null = null;
let storeInitPromise: Promise<SqliteStore> | null = null;
let sqliteBackupManager: SqliteBackupManager | null = null;
let openClawEngineManager: OpenClawEngineManager | null = null;
let openClawConfigSync: OpenClawConfigSync | null = null;
let openClawBootstrapPromise: Promise<OpenClawEngineStatus> | null = null;
let openClawTokenProxyRecoveryPromise: Promise<boolean> | null = null;
let cachedSubscriptionStatus: string = AuthSubscriptionStatus.Free;
let cachedMediaGenerationEntitled = false;
let openClawStatusForwarderBound = false;
let coworkRuntimeForwarderBound = false;
const memoryService = createMemoryService({
  getStateDir: () => getOpenClawEngineManager().getStateDir(),
  isEnabled: () => getCoworkStore().getConfig().memoryEnabled !== false,
  authorize: request => authorizeDesktopMemoryWrite(getStore().getDatabase(), getCurrentOwnerAccountKey(), request),
});
let preventSleepBlockerId: number | null = null;
let appUpdateCoordinator: AppUpdateCoordinator | null = null;

const AUTH_USER_STORE_KEY = 'auth_user';

let libraryIndexService: LibraryIndexService | null = null;
let unsubscribeLibrarySessionChanges: (() => void) | null = null;

function setPreventSleepBlockerEnabled(enabled: boolean): void {
  if (enabled) {
    if (preventSleepBlockerId === null || !powerSaveBlocker.isStarted(preventSleepBlockerId)) {
      preventSleepBlockerId = powerSaveBlocker.start(PowerSaveBlockerType.PreventAppSuspension);
    }
    return;
  }

  if (preventSleepBlockerId !== null && powerSaveBlocker.isStarted(preventSleepBlockerId)) {
    powerSaveBlocker.stop(preventSleepBlockerId);
  }
  preventSleepBlockerId = null;
}

const initStore = async (): Promise<SqliteStore> => {
  if (!storeInitPromise) {
    if (!app.isReady()) {
      throw new Error('Store accessed before app is ready.');
    }
    // better-sqlite3 opens the database synchronously, so Promise.resolve() resolves
    // immediately. The timeout acts as a safety net for unexpected OS-level
    // blocking during store initialization and recovery.
    storeInitPromise = Promise.race([
      SqliteStore.create(app.getPath('userData')),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Store initialization timed out after 15s')), 15_000),
      ),
    ]);
  }
  return storeInitPromise;
};

const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

const getOpenClawEngineManager = (): OpenClawEngineManager => {
  if (!openClawEngineManager) {
    openClawEngineManager = new OpenClawEngineManager();
    // 让 fork 自己保证注入给网关的密钥集合是最新的（惰性求值，创建时只登记）。
    // 见 OpenClawEngineManager.setSecretEnvVarsProvider 的注释：任何抢在首次
    // 配置同步之前拉起引擎的调用，都不该 fork 出一个缺密钥的网关——那会让紧随
    // 其后的同步判定 envChanged，把刚 ready 的进程整杀重启。
    openClawEngineManager.setSecretEnvVarsProvider(() => getOpenClawConfigSync().collectSecretEnvVars());
  }
  return openClawEngineManager;
};

const getBrowserCredentialService = (): BrowserCredentialService => {
  if (!browserCredentialService) {
    browserCredentialService = new BrowserCredentialService(
      getStore().getDatabase(),
      safeStorage,
      process.platform,
    );
  }
  return browserCredentialService;
};

const getBrowserCredentialApprovalService = (): BrowserCredentialApprovalService => {
  if (!browserCredentialApprovalService) {
    browserCredentialApprovalService = new BrowserCredentialApprovalService({
      askUser: (questions, timeoutMs, options) => getMcpRuntime().askUserInternal(
        questions,
        timeoutMs,
        options,
      ),
      translate: t,
    });
  }
  return browserCredentialApprovalService;
};

const getAgentBrowserHost = (): AgentBrowserHost => {
  if (!agentBrowserHost) {
    agentBrowserHost = new AgentBrowserHost({
      getMainWindow: () => mainWindow,
      getBrowserConfig: () => getStore().get<AppConfigSettings>('app_config')?.browserWebAccess,
      useSystemProxy: () => {
        const appConfig = getStore().get<AppConfigSettings>('app_config');
        const browserConfig = normalizeBrowserWebAccessConfig(appConfig?.browserWebAccess);
        return getUseSystemProxyFromConfig(appConfig)
          && browserConfig.followGlobalProxy
          && browserConfig.networkMode === BrowserNetworkMode.ProxyCompatible;
      },
      emitState: event => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send(BrowserIpc.HostState, event);
          }
        }
      },
      credentialService: getBrowserCredentialService(),
      credentialApprovalService: getBrowserCredentialApprovalService(),
      resolveSessionKey: sessionId => {
        const normalizedSessionId = sessionId?.trim();
        if (!normalizedSessionId) return undefined;
        return getCoworkStore().getSession(normalizedSessionId, 0)?.claudeSessionId ?? undefined;
      },
    });
  }
  return agentBrowserHost;
};

const formatAutoLaunchStatusForLog = (status: AutoLaunchStatus): string => {
  const launchItems = status.launchItems
    ?.map(item => `${item.name}:${item.enabled ? 'enabled' : 'disabled'}:${item.args.join(' ') || '(no-args)'}`)
    .join(',');

  return [
    `status=${status.status ?? 'unknown'}`,
    `openAtLogin=${status.openAtLogin}`,
    `executableWillLaunchAtLogin=${status.executableWillLaunchAtLogin ?? 'unknown'}`,
    launchItems ? `launchItems=${launchItems}` : null,
  ].filter(Boolean).join(', ');
};

const AUTO_LAUNCH_STATUS_RETRY_DELAYS_MS = [0, 120, 300, 700] as const;

const sleep = (ms: number): Promise<void> => new Promise(resolve => {
  setTimeout(resolve, ms);
});

const waitForExpectedAutoLaunchStatus = async (expectedEnabled: boolean): Promise<AutoLaunchStatus> => {
  let lastStatus = getAutoLaunchStatus();

  for (let index = 0; index < AUTO_LAUNCH_STATUS_RETRY_DELAYS_MS.length; index += 1) {
    const delayMs = AUTO_LAUNCH_STATUS_RETRY_DELAYS_MS[index];
    if (delayMs > 0) {
      await sleep(delayMs);
      lastStatus = getAutoLaunchStatus();
    }

    console.log(
      `[AutoLaunch] verify attempt=${index + 1}/${AUTO_LAUNCH_STATUS_RETRY_DELAYS_MS.length}, expected=${expectedEnabled}, actual=${lastStatus.enabled}; ${formatAutoLaunchStatusForLog(lastStatus)}`,
    );

    if (lastStatus.enabled === expectedEnabled) {
      return lastStatus;
    }
  }

  return lastStatus;
};

/**
 * 【2026-12-08】技能目录与加载上限的对照留痕（判据 `[SkillLoadDiag] skills dir`）。
 *
 * 上限取**引擎配置文件里实际写着的值**，不取客户端常量：配置没写进去时，这里会
 * 直接显示「limit=200 (engine default)」并列出会被截掉的技能，不用再去测试机取
 * 配置文件。引擎重启会反复触发，按结果限频（同一结果 10 分钟内不重复）。
 */
const shouldLogSkillLoadDiagDirectory = createChangeThrottledLogger(10 * 60 * 1000);
const logSkillLoadDiagDirectory = (configPath: string): void => {
  try {
    const limits = readManagedSkillLimitsFromConfig(configPath).limits;
    const summary = describeUserSkillDirectory(
      path.join(app.getPath('userData'), 'SKILLs'),
      limits?.maxSkillsLoadedPerSource,
    );
    if (!shouldLogSkillLoadDiagDirectory(summary)) return;
    console.log(`${SKILL_LOAD_DIAG_TAG} skills dir ${summary}`);
  } catch (error) {
    console.warn(`${SKILL_LOAD_DIAG_TAG} skills dir failed:`, error);
  }
};

const getAppUpdateCoordinator = (): AppUpdateCoordinator => {
  if (!appUpdateCoordinator) {
    appUpdateCoordinator = new AppUpdateCoordinator(getStore());
  }
  return appUpdateCoordinator;
};

const forwardOpenClawStatus = (status: OpenClawEngineStatus): void => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach(win => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send(OpenClawEngineIpc.OnProgress, status);
    } catch (error) {
      console.error('Failed to forward OpenClaw engine status:', error);
    }
  });
};

const bindOpenClawStatusForwarder = (): void => {
  if (openClawStatusForwarderBound) return;
  const manager = getOpenClawEngineManager();
  manager.on('status', status => {
    if (status.phase === 'running' || status.phase === 'ready') {
      const uptimeMs = Math.round(process.uptime() * 1000);
      console.log(`[CoworkStartTiming] engine running at app-uptime +${uptimeMs}ms (phase=${status.phase})`);
      // 【2026-12-08】引擎每次进入运行状态（含重启）都核对一次技能目录：磁盘上有多少
      // 个技能、引擎配置里的加载上限是多少、会不会有技能按字母序被截掉。
      // 判据 `[SkillLoadDiag] skills dir`。
      logSkillLoadDiagDirectory(manager.getConfigPath());
    }
    forwardOpenClawStatus(status);
    // 引擎离开 starting 了（running，或启动失败退回 ready/error）⇒ 把启动窗口里
    // 欠下的配置同步补上。内部自己判断是否还在启动中，无欠账时是空操作。
    openClawConfigSyncDeferral.notifyEngineStateChanged();
  });
  openClawStatusForwarderBound = true;
  forwardOpenClawStatus(manager.getStatus());
};

const getEngineNotReadyResponse = (status: OpenClawEngineStatus) => {
  const fallbackMessage = 'AI engine is initializing. Please try again in a moment.';
  return {
    success: false,
    code: ENGINE_NOT_READY_CODE,
    error: status.message || fallbackMessage,
    engineStatus: status,
  };
};

const bootstrapOpenClawEngine = async (
  options: { forceReinstall?: boolean; reason?: string } = {},
) => {
  if (openClawBootstrapPromise) {
    return openClawBootstrapPromise;
  }

  const manager = getOpenClawEngineManager();
  bindOpenClawStatusForwarder();

  const task = async (): Promise<OpenClawEngineStatus> => {
    const reason = options.reason || 'unknown';
    const t0 = Date.now();
    const elapsed = () => `${Date.now() - t0}ms`;
    try {
      console.log(`[OpenClaw] bootstrap starting (reason=${reason})`);

      // Start AskUser HTTP server before config sync
      await startAskUserServer().catch((err: unknown) => {
        console.error(`[OpenClaw] bootstrap: AskUser server startup failed (non-fatal):`, err);
      });
      console.log(
        `[OpenClaw] bootstrap: AskUser server setup done (${elapsed()}), askUserUrl=${getMcpRuntime().getAskUserCallbackUrl() || 'null'}`,
      );

      // Ensure IDENTITY.md has default content in the main agent workspace
      try {
        ensureDefaultIdentity(getMainAgentWorkspacePath(manager.getStateDir()));
      } catch (err) {
        console.warn('[OpenClaw] bootstrap: ensureDefaultIdentity failed (non-fatal):', err);
      }

      const syncResult = await syncOpenClawConfig({
        reason: `bootstrap:${reason}`,
        restartGatewayIfRunning: false,
      });
      console.log(
        `[OpenClaw] bootstrap: syncOpenClawConfig done (${elapsed()}), success=${syncResult.success}`,
      );
      if (!syncResult.success) {
        return syncResult.status || manager.getStatus();
      }
      if (options.forceReinstall) {
        console.log(
          `${gwDiagTs()} bootstrap: forceReinstall requested, stopping gateway before reinstall`,
        );
        await manager.stopGateway({ restarting: true });
        console.log(`[OpenClaw] bootstrap: stopGateway done (${elapsed()})`);
      }
      const ensuredStatus = await manager.ensureReady();
      console.log(
        `[OpenClaw] bootstrap: ensureReady done (${elapsed()}), phase=${ensuredStatus.phase}`,
      );
      if (ensuredStatus.phase !== OpenClawEnginePhase.Ready
        && ensuredStatus.phase !== OpenClawEnginePhase.Running
        && ensuredStatus.phase !== OpenClawEnginePhase.Starting) {
        return ensuredStatus;
      }
      if (isQuitting || isDataMigrationRestoreInProgress) return manager.getStatus();
      const result = await manager.startGateway(`bootstrap:${reason}`);
      console.log(`[OpenClaw] bootstrap completed (${elapsed()}), phase=${result.phase}`);
      return result;
    } catch (error) {
      console.error(`[OpenClaw] bootstrap failed (${reason}, ${elapsed()}):`, error);
      if (manager.getStatus().phase === OpenClawEnginePhase.Starting) {
        return manager.setExternalError(error instanceof Error ? error.message : '引擎网关启动失败。');
      }
      return manager.getStatus();
    }
  };

  const promise = task().finally(() => {
    if (openClawBootstrapPromise === promise) {
      openClawBootstrapPromise = null;
    }
  });
  openClawBootstrapPromise = promise;
  return promise;
};

// Injected after the auth session manager is created. This keeps gateway startup
// able to await an in-flight refresh without exposing refresh internals globally.
let waitForPendingTokenRefresh: () => Promise<void> = async () => {};

const ensureOpenClawRunningForCowork = async () => {
  // 诊断：每步打时间戳。若会话卡在 loading 且此处某步之后的 trace 不再出现，
  // 即定位到挂起点（waitForOpenClawConfigApply 等无超时的 await 是重点怀疑对象）。
  const traceStart = Date.now();
  const trace = (label: string): void => {
    console.log(`[CoworkTrace:ensureRunning] ${label} at +${Date.now() - traceStart}ms`);
  };
  trace('enter');
  const configApplyStatus = await waitForOpenClawConfigApply('cowork engine startup', {
    // 发消息只看网关能不能收：deferred 期间新配置还没重启生效，但网关是 running，
    // 旧配置照样能跑。拦住只会把「配置待应用」谎报成「引擎启动中」并让产品只读。
    ignoreDeferredRestart: true,
  });
  trace('after waitForOpenClawConfigApply');
  if (configApplyStatus) {
    trace(`returning configApplyStatus phase=${configApplyStatus.phase}`);
    return configApplyStatus;
  }

  const proxyConfigApplied = await ensureOpenClawTokenProxyConfigApplied();
  trace('after ensureOpenClawTokenProxyConfigApplied');
  if (!proxyConfigApplied) {
    return getOpenClawEngineManager().setExternalError(
      '本地 AI 服务连接恢复失败，请稍后重试。',
    );
  }

  const manager = getOpenClawEngineManager();
  const status = manager.getStatus();
  if (status.phase === 'running') {
    // Token proxy handles dynamic token injection — no need to restart
    // the gateway for token changes. Just wait for any in-flight refresh.
    //
    // 但 bridge 必须补一次：gateway 跑着不代表 bridge 起过。渲染层的
    // ChannelSync（`channel-sync-ensure-ready`）会抢在 bootstrap/ensureRunning
    // 之前把 gateway 拉起，这里与下面的 starting 分支都会直接返回，
    // 于是 bridge 永不启动（媒体/皮肤/提问工具整体不可用，见
    // ensureMcpBridgeStarted 的长注释）。幂等，代价近似 0。
    await ensureMcpBridgeStarted('ensureRunning:gateway-already-running');
    await waitForPendingTokenRefresh();
    trace(`returning running (after waitForPendingTokenRefresh, phase=${manager.getStatus().phase})`);
    return manager.getStatus();
  }
  if (status.phase === 'starting') {
    // Gateway is mid-boot. Do NOT return now — the caller would reject the
    // message with a "会话启动失败" error. Instead stay pending until this
    // exact boot reaches a terminal phase, so the renderer keeps showing the
    // optimistic loading state and the message flows through once ready.
    // 同上一分支：这条早退路径也要保证 bridge 就绪。
    await ensureMcpBridgeStarted('ensureRunning:gateway-already-starting');
    const inFlight = manager.getInFlightStartGatewayPromise();
    trace(`phase=starting, awaiting gateway boot (inFlight=${Boolean(inFlight)})`);
    const booted = await (inFlight ?? manager.startGateway('ensure-running-while-starting'));
    trace(`after awaiting gateway boot, phase=${booted.phase}`);
    return booted;
  }

  // Wait for any in-flight token refresh so that the gateway starts with
  // a fresh token rather than the stale one that triggered the refresh.
  await waitForPendingTokenRefresh();
  trace('after waitForPendingTokenRefresh');

  // Ensure AskUser server is started and config is synced before launching the gateway,
  // so that mcp.servers config is available in openclaw.json when the gateway loads.
  await ensureMcpBridgeStarted('ensureRunning');
  trace('after startAskUserServer');
  const syncResult = await syncOpenClawConfig({
    reason: 'ensureRunning:mcpConfig',
    restartGatewayIfRunning: false,
  });
  trace('after syncOpenClawConfig');
  if (!syncResult.success) {
    console.error('[OpenClaw] ensureRunning: config sync failed:', syncResult.error);
  }

  console.log(`${gwDiagTs()} ensureRunning: gateway not running (phase=${status.phase}), starting`);
  const started = await manager.startGateway('ensure-running-for-cowork');
  trace('after startGateway');
  return started;
};

const readConfiguredOpenClawTokenProxyPort = (): number | null => {
  try {
    const config = JSON.parse(fs.readFileSync(getOpenClawEngineManager().getConfigPath(), 'utf8')) as {
      models?: { providers?: Record<string, { baseUrl?: unknown }> };
    };
    const baseUrl = config.models?.providers?.[OpenClawProviderId.LobsteraiServer]?.baseUrl;
    if (typeof baseUrl !== 'string') return null;
    const parsed = new URL(baseUrl);
    return parsed.hostname === '127.0.0.1' ? Number(parsed.port) || null : null;
  } catch (error) {
    console.warn('[OpenClawTokenProxy] failed to inspect configured proxy port:', error);
    return null;
  }
};

const ensureOpenClawTokenProxyConfigApplied = (): Promise<boolean> => {
  if (openClawTokenProxyRecoveryPromise) {
    return openClawTokenProxyRecoveryPromise;
  }

  let promise: Promise<boolean>;
  promise = (async (): Promise<boolean> => {
    let proxyPort = getOpenClawTokenProxyPort();
    if (!isOpenClawTokenProxyRunning() || !proxyPort) {
      console.warn('[OpenClawTokenProxy] proxy is unavailable; restarting before a new conversation.');
      try {
        proxyPort = (await restartOpenClawTokenProxy()).port;
      } catch (error) {
        console.error('[OpenClawTokenProxy] failed to restart proxy:', error);
        return false;
      }
    }

    const configuredPort = readConfiguredOpenClawTokenProxyPort();
    // The provider is absent for users only using non-platform models. In
    // that case a restarted proxy does not need a gateway config update.
    if (configuredPort === null || configuredPort === proxyPort) {
      return true;
    }

    console.warn(
      `[OpenClawTokenProxy] stale gateway proxy config (configured=${configuredPort ?? 'none'}, current=${proxyPort}); resyncing gateway.`,
    );
    const syncResult = await syncOpenClawConfig({
      reason: 'token-proxy-port-recovery',
      restartGatewayIfRunning: true,
      expectedImpact: OpenClawConfigImpact.Restart,
    });
    if (!syncResult.success) {
      console.error('[OpenClawTokenProxy] failed to apply refreshed proxy config:', syncResult.error);
      return false;
    }
    return true;
  })().finally(() => {
    if (openClawTokenProxyRecoveryPromise === promise) {
      openClawTokenProxyRecoveryPromise = null;
    }
  });

  openClawTokenProxyRecoveryPromise = promise;
  return promise;
};

/**
 * 当前登录账号的归属键，只用于**写入** owner_account_key 列。
 *
 * 账号隔离已下线（2026-10-08）：读侧不再按它过滤，各账号数据互相可见。
 * 保留取值是因为列本身不能删 —— cowork_config / user_plugins 的唯一约束是
 * (owner_account_key, <id>) 复合主键，写别的值会让同一 key 在库里留下新旧两行。
 *
 * 直接读 kv 而不复用 getAuthUser()，是为了能在文件靠前的位置定义：
 * getCoworkStore() 需要它，而后者定义在 auth 区块之前。
 * 未登录 / 读不到用户时返回 'local'。
 */
const getCurrentOwnerUser = (): Record<string, unknown> | null => {
  try {
    const store = getStore();
    const tokens = store.get<{ accessToken?: string }>('auth_tokens');
    if (!tokens?.accessToken?.trim()) return null;
    const authUser = store.get<Record<string, unknown>>(AUTH_USER_STORE_KEY) ?? null;
    if (authUser) return authUser;
    // 旧登录通道（多企业短信登录）只往 kv 的 user_config.userInfo 写登录态、不写
    // auth_user，那条通道进来的账号同样要分桶，否则它们的会话会全部挤在 'local' 里。
    const userConfig = store.get<{ userInfo?: Record<string, unknown> }>('user_config');
    return userConfig?.userInfo ?? null;
  } catch (error) {
    console.warn('[Main] failed to read owner account user:', error);
    return null;
  }
};

const getCurrentOwnerAccountKey = (): string => {
  try {
    return buildAccountOwnerKey(getCurrentOwnerUser());
  } catch (error) {
    console.warn('[Main] failed to resolve owner account key:', error);
    return LOCAL_ACCOUNT_OWNER_KEY;
  }
};

const getCoworkStore = () => {
  if (!coworkStore) {
    const sqliteStore = getStore();
    coworkStore = new CoworkStore(sqliteStore.getDatabase(), {
      defaultWorkingDirectory: resolveDefaultProjectDirectory(),
      getOwnerAccountKey: getCurrentOwnerAccountKey,
    });
    const cleaned = coworkStore.autoDeleteNonPersonalMemories();
    if (cleaned > 0) {
      console.info(`[cowork-memory] Auto-deleted ${cleaned} non-personal/procedural memories`);
    }
  }
  return coworkStore;
};

/**
 * 会话 id 越权闸。
 *
 * 账号隔离已下线（2026-10-08）：不再比对会话归属，只剩「id 非空」这一层校验。
 * 保留函数与其调用点，是为了不动 19 个 IPC 出口的守卫结构。
 */
const isSessionAccessibleForCurrentAccount = (sessionId: string | null | undefined): boolean => {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  return id.length > 0;
};

let agentManager: AgentManager | null = null;
const getAgentManager = () => {
  if (!agentManager) {
    agentManager = new AgentManager(getCoworkStore());
  }
  return agentManager;
};

const calculateFileSha256 = async (filePath: string): Promise<string> => {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
};

const resolveAgentDefaultWorkingDirectory = (agentId?: string): string => {
  const resolvedAgentId = agentId?.trim() || 'main';
  const agentWorkingDirectory = getAgentManager()
    .getAgent(resolvedAgentId)
    ?.workingDirectory?.trim();
  if (agentWorkingDirectory) return agentWorkingDirectory;
  return getCoworkStore().getConfig().workingDirectory.trim();
};

const resolveSessionWorkingDirectory = (options: { cwd?: string; agentId?: string }): string => {
  const explicitWorkingDirectory = options.cwd?.trim();
  if (explicitWorkingDirectory) return explicitWorkingDirectory;
  return resolveAgentDefaultWorkingDirectory(options.agentId);
};

/**
 * 主 agent 新建对话的工作目录判定（2026-11-28 用户拍板，口径见 newSessionWorkingDirectory.ts）：
 * 上次工作目录（最近有动静的主 agent 对话的 cwd）还在就用它，已被删除则直接落默认
 * project 目录，不弹窗、不重建。
 *
 * 为什么要抢在 resolveSessionWorkingDirectory / resolveTaskWorkingDirectory 之前：
 * 后两者遇到不存在的目录会 mkdirSync 递归建出来，刚被用户删掉的目录会被原样重建，
 * 永远落不到默认 project 目录。
 *
 * 只管主 agent。数字员工、显式传了目录（首页手选）一律返回 null，调用方照旧走原解析。
 *
 * ⚠️ 必须在 createSession **之前**调用：新会话一落库，它自己就成了 updated_at 最新的
 * 主 agent 对话，「上次工作目录」会被它自己顶掉。
 */
const resolveNewMainAgentSessionWorkingDirectory = (options: { cwd?: string; agentId?: string }): {
  workingDirectory: string;
  fellBackToDefaultProject: boolean;
} | null => {
  const resolved = resolveNewSessionWorkingDirectory({
    cwd: options.cwd,
    agentId: options.agentId,
    lastWorkingDirectory: getCoworkStore().getMainAgentLastWorkingDirectory(),
    fallbackWorkingDirectory: getCoworkStore().getConfig().workingDirectory.trim(),
    defaultProjectDirectory: resolveDefaultProjectDirectory(),
    isExistingDirectory: (dir) => {
      try {
        return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
      } catch {
        return false;
      }
    },
  });
  if (!resolved) return null;
  if (resolved.fellBackToDefaultProject) {
    console.warn(
      `[Cowork] last working directory is missing; new main agent sessions use the default project directory instead: ${resolved.workingDirectory}`,
    );
  }
  return { workingDirectory: resolved.workingDirectory, fellBackToDefaultProject: resolved.fellBackToDefaultProject };
};

/**
 * 会话归属的 agent 必须是真实存在的数字员工。数字员工被删掉之后，renderer 记忆里的
 * currentAgentId（以及已经落库的会话记录）仍可能指着它的 id，于是新会话落库成孤儿
 * 会话，引擎随后打 model patch 时必然失败 —— 2026-09-21 线上那句
 * `Session patch failed unexpectedly. Retry the request.` 就是这么来的（真实异常：
 * published model catalog owner did not identify one configured agent）。
 * 这里按 store 现状归一：查不到的 agent 一律回落 main，宁可落到默认 agent，
 * 也不让孤儿会话产生。
 */
const resolveKnownCoworkAgentId = (agentId?: string | null): string => {
  const trimmed = agentId?.trim();
  if (!trimmed || trimmed === AgentId.Main) return AgentId.Main;
  try {
    return getCoworkStore().getAgent(trimmed) ? trimmed : AgentId.Main;
  } catch {
    // store 还没就绪时不要武断改写归属，落到默认 agent 是安全解。
    return AgentId.Main;
  }
};

const NEW_USER_WELCOME_SESSION_ID_STORE_KEY = 'new_user_welcome_session_id';
const NEW_USER_WELCOME_CONTENT_MAX_LENGTH = 4000;

const isLobsteraiServerModelRef = (modelRef: string): boolean => {
  const normalized = modelRef.trim();
  if (!normalized) return false;

  const parsed = parsePrimaryModelRef(normalized);
  if (parsed) {
    return parsed.providerId === ProviderName.LobsteraiServer;
  }

  return getAllServerModelMetadata().some(model => model.modelId === normalized);
};

/**
 * 引擎以「这个会话还在跑」为由拒绝了本次发送。
 *
 * 与渲染侧的 `isStillRunningError`（src/renderer/services/cowork.ts）**同源同判据**，
 * 两处必须一起改：那边挂在 onStreamError 上决定怎么显示，这边决定要不要把事件送出去。
 *
 * 为什么不跟其它失败走同一条路（2026-10-13 客户机实证，会话 da7f4b16）：
 * 它说的**不是「这一轮失败了」，而是「这次发送根本没发出去」**。两者混在一起，
 * 主进程那套「这一轮已经报过错、别再补」的去重会把事件整条吞掉 —— 用户点了重试，
 * 界面上却一点动静都没有（00:12:24 那次：上一次重试的轮还在跑，runTurn 抛
 * `Session … is still running.`，而尾部正好挂着一条上一周期落下的错误，
 * `tailIsVisibleError` 命中 → 直接 return）。
 */
const isSessionStillRunningErrorMessage = (message: string): boolean =>
  /session .* is still running/i.test(message)
  // 引擎侧 placement 的互斥锁文案（placement-turn-claims.ts 的 ActiveTurnClaimError）。
  // 与 `is still running` 说的是同一件事：「这个会话上还挂着一轮」，只是抛错的位置不同
  // —— 一个在应用侧 activeTurns，一个在引擎的 worker_session_placements.turn_claim。
  // 2026-10-13 客户机会话 19f4780b 实证：上一轮被 chat.abort 打断后 claim 没释放，
  // 之后每一轮都撞这句，而判据只认旧文案 → 既不提示「没发出去」、也不清僵尸轮。
  || /session .* already has an active turn claim/i.test(message);

/**
 * 把一条流式错误推给所有渲染窗口（`cowork:stream:error`）。
 *
 * 只发事件、**不落库、不动会话状态** —— 专给「这次发送根本没发出去」这类
 * 非失败通知用（判据见 isSessionStillRunningErrorMessage）。
 */
const sendCoworkStreamErrorEvent = (sessionId: string, errorMessage: string): void => {
  BrowserWindow.getAllWindows().forEach(win => {
    if (win.isDestroyed()) return;
    win.webContents.send('cowork:stream:error', { sessionId, error: errorMessage });
  });
};

/**
 * 起跑段（pre-engine）失败的就地自动重试 —— 2026-11-17 用户拍板（诊断包
 * 870cb238，会话「生成一份关于保护环境的md」报障定案）。
 *
 * 现场形态：网关进程慢启动（测试机实测 5.5 分钟才 ready），turn 起跑段的 ws
 * 客户端 90s 连接超时（`OpenClaw gateway client connect timeout after
 * 90000ms.`）——请求**从未到达引擎**，runId 未生成，adapter 的 error 出口、
 * maybeAutoRetryTurn 自愈预算（那只覆盖 chat.error / chat.final 之后的失败）
 * 全都够不着。原链路直接 settleCoworkTurnFailure 判死会话：用户看到「发了
 * 消息、没有任何返回」的空跑（错误条还被 hasNamedCause 吞掉，详见
 * settleCoworkTurnFailure 里 2026-11-17 的注释）。
 *
 * 用户口径原话：「不能有空跑……空跑实在不行，当前重试，失败显示warning组件」
 * —— 本函数就是「当前重试」那一半（失败弹 warning 由 settleCoworkTurnFailure
 * 落 errorKey 那半接管）。判据刻意**只收 GatewayConnectTimeout 这一个 key**：
 * 这是唯一实证「网关稍后必然 ready、重试必解」的形态（网关 17:30:01 running，
 * 超时判死于 17:30:08——差 7 秒）；其余 pre-engine 失败（配置错、会话锁死）
 * 原样重发大概率同败，白烧一轮。将来有新形态要收，先拿诊断包实证再加。
 *
 * 每会话一次的闸（preEngineRetryUsedSessionIds）防循环：重试轮又超时 → 不再
 * 二次重试 → 走 settle。redrive 成功后把名额还回去（起跑成功即证明网关活了，
 * 这条会话下次撞窗口仍值得救）。runtime Set，不落库 —— 与
 * coworkTurnRecovery 的 totalSteps 同一取舍（进程重启清零，重启后不盲目续跑）。
 */
const preEngineRetryUsedSessionIds = new Set<string>();
/** 重试前的退避 —— 给慢启动的网关留一点恢复余量；重发本身又有 90s 连接窗口兜。 */
const PRE_ENGINE_RETRY_BACKOFF_MS = 5_000;

const retryPreEngineFailureOnce = async (
  sessionId: string,
  rawError: unknown,
  redrive: () => Promise<unknown>,
): Promise<boolean> => {
  const errorMessage = rawError instanceof Error ? rawError.message : String(rawError);
  if (classifyErrorKey(errorMessage) !== CoworkErrorI18nKey.GatewayConnectTimeout) return false;
  if (preEngineRetryUsedSessionIds.has(sessionId)) return false;
  preEngineRetryUsedSessionIds.add(sessionId);
  console.warn(
    `[CoworkTurnRetry] pre-engine gateway connect timeout; redriving turn once. session=${sessionId}`,
  );
  await sleep(PRE_ENGINE_RETRY_BACKOFF_MS);
  try {
    await redrive();
    // 起跑成功：名额还回（本轮成功不代表网关永远健康，下一轮撞窗口仍该救）。
    preEngineRetryUsedSessionIds.delete(sessionId);
    return true;
  } catch (retryError) {
    console.error('[CoworkTurnRetry] pre-engine redrive failed:', retryError);
    return false;
  }
};

/**
 * IPC 链路 runtime 调用（startSession / continueSession）reject 后的统一收尾
 * （2026-11-30 根治「标准报价不得低于8折」定案：三处 catch 原本是三份漂移实现，
 * startSession 与天气合成轮是贫瘠版 —— 只广播 `cowork:stream:error`，**不写库**。
 * pre-engine 阶段的失败（网关客户端连接超时等，runId 尚未生成、adapter 的
 * error 出口和 AbortDiag 看门狗都够不着）落进来后，DB 状态永远停在 running，
 * 用户切回会话看到的就是「一直在思考/重试」。本函数以主 continue catch 的
 * 完整版为基准收编三处）：
 *
 *  - 「上一轮还在跑」单独开路（isSessionStillRunningErrorMessage）：说的是
 *    「这次发送没发出去」而不是「这一轮失败了」，不置 error —— 置了会把
 *    正在跑的那一轮的终态一起抹掉（2026-10-13 实证）。
 *  - 已 settle（status=error）且失败已可见 → 短路去重。两个条件都是必要条件：
 *    ① 尾条挂着可见错误（adapter 的 emit('error') 链已 persist 过）；② 近 5 条
 *    里有**同文案**的 system 错误（比 content 不比「有没有错误」，只看有没有会把
 *    「旧错误挂着、新一轮用另一个原因失败」误吞成静默 —— 2026-10-10 b8c1ad37
 *    实证「重试后出现两个报错」正是白落一条引起的）。
 *  - 否则：写库 status=error（状态先落定 —— 它是错误条与 settle 的唯一判据，
 *    万一 addMessage 失败也不能让会话回到 running）→ 落一条 system 错误消息
 *    （后台失败必须在 store 留痕，2026-09-27 实证）→ 先 stream:message 后
 *    stream:error(persisted) 广播 → 补 StreamSessionStatus error（左侧红叉
 *    只认这个事件，与 runtime.on('error') 的兜底广播同一理由，2026-11-10 定案）。
 */
const settleCoworkTurnFailure = (sessionId: string, rawError: unknown): void => {
  try {
    const coworkStore = getCoworkStore();
    const existing = coworkStore.getSession(sessionId);
    const errorMessage = rawError instanceof Error ? rawError.message : String(rawError);
    if (isSessionStillRunningErrorMessage(errorMessage)) {
      sendCoworkStreamErrorEvent(sessionId, errorMessage);
      return;
    }
    const tailMessage = existing?.messages?.[existing.messages.length - 1];
    const tailIsVisibleError = Boolean(
      tailMessage
      && (tailMessage.metadata?.isError === true || tailMessage.metadata?.error),
    );
    if (existing?.status === 'error') {
      if (tailIsVisibleError) return;
      const duplicateError = coworkStore
        .getRecentSessionMessages(sessionId, 5)
        .some(message => message.type === 'system'
          // 比对 metadata.error（引擎/主进程原文）而不是 content —— 2026-11-17 起
          // content 落的是中文译文（见下方 errorKey 分支），拿译文比对去重会失配，
          // 同一次失败落两条。历史消息只有 content 时回落到它，判据兼容。
          && (typeof message.metadata?.error === 'string'
            ? message.metadata.error
            : message.content
          ).trim() === errorMessage.trim());
      if (duplicateError) return;
    }
    // 2026-11-17（诊断包 870cb238，起跑段网关连接超时报障）：落库时归类出
    // errorKey、正文落中文译文。此前这句原文（`OpenClaw gateway client connect
    // timeout after 90000ms.`）谁都不认 → 渲染侧 hasNamedCause 全假 → 错误条
    // （warning 组件）一次都不弹，用户看到「发了消息、没有任何返回」的空跑。
    // 用户拍板口径：「要么成功，要么失败；失败显示 warning 组件」—— errorKey
    // 落库后渲染侧第一步判据（key 压过文案）即命中。原始错误文本保留在
    // metadata.error，供技术详情与日志回收。
    const settledErrorKey = classifyErrorKey(errorMessage);
    const settledDisplayMessage = settledErrorKey ? t(settledErrorKey) : errorMessage;
    coworkStore.updateSession(sessionId, { status: 'error' });
    const errorMsg = coworkStore.addMessage(sessionId, {
      type: 'system',
      content: settledDisplayMessage,
      metadata: {
        error: errorMessage,
        isError: true,
        ...(settledErrorKey ? { errorKey: settledErrorKey } : {}),
      },
    });
    BrowserWindow.getAllWindows().forEach(win => {
      if (win.isDestroyed()) return;
      // 先推已落库的错误消息（带真实 id），再推 error 事件：renderer 的
      // onStreamError 看到 persisted=true 只做收尾、不再补一条内存消息。
      win.webContents.send('cowork:stream:message', {
        sessionId,
        message: errorMsg,
      });
      win.webContents.send('cowork:stream:error', {
        sessionId,
        error: errorMessage,
        persisted: true,
      });
      try {
        win.webContents.send(CoworkIpcChannel.StreamSessionStatus, {
          sessionId,
          status: 'error',
        });
      } catch (sendError) {
        console.error('[CoworkRuntime] failed to forward error session status:', sendError);
      }
    });
  } catch (handlerError) {
    console.error(
      '[Cowork] failed to settle the failed turn and notify renderer:',
      handlerError,
    );
  }
};

const shouldRefreshServerQuotaForSession = (sessionId: string): boolean => {
  const session = getCoworkStore().getSession(sessionId);
  const sessionModelRef = session?.modelOverride?.trim();
  if (sessionModelRef) {
    return isLobsteraiServerModelRef(sessionModelRef);
  }

  const agentModelRef = session?.agentId
    ? getAgentManager().getAgent(session.agentId)?.model?.trim()
    : '';
  if (agentModelRef) {
    return isLobsteraiServerModelRef(agentModelRef);
  }

  const apiConfig = resolveCurrentApiConfig();
  return apiConfig.providerMetadata?.providerName === ProviderName.LobsteraiServer;
};

const resolveCoworkAgentEngine = (): CoworkAgentEngine => {
  return 'openclaw';
};

const getOpenClawConfigSync = (): OpenClawConfigSync => {
  if (!openClawConfigSync) {
    openClawConfigSync = new OpenClawConfigSync({
      engineManager: getOpenClawEngineManager(),
      getCoworkConfig: () => getCoworkStore().getConfig(),
      getBrowserWebAccessConfig: () => getStore().get<AppConfigSettings>('app_config')?.browserWebAccess,
      isEnterprise: () => !!getStore().get('enterprise_config'),
      getOpenClawSessionPolicy: () => loadOpenClawSessionPolicyConfig(getStore()),
      // 云平台 Agent-CLI(nextclaw):只捕获闭包,真正读取发生在引擎 fork 前,
      // 那时模块顶层的 getAuthTokens 早已初始化。
      getNextclawAccessToken: () => getAuthTokens()?.accessToken ?? null,
      getSkillsList: () =>
        getSkillManager()
          .listSkills()
          .map(s => ({ id: s.id, name: s.name, skillKey: s.skillKey, enabled: s.enabled })),
      getTelegramInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getTelegramInstances();
        } catch {
          return [];
        }
      },
      getDingTalkInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getDingTalkInstances();
        } catch {
          return [];
        }
      },
      getFeishuInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getFeishuInstances();
        } catch {
          return [];
        }
      },
      getQQInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getQQInstances();
        } catch {
          return [];
        }
      },
      getWecomInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getWecomInstances();
        } catch {
          return [];
        }
      },
      getPopoInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getPopoInstances();
        } catch {
          return [];
        }
      },
      getEmailOpenClawConfig: () => {
        try {
          return getIMGatewayManager().getIMStore().getEmailConfig();
        } catch {
          return { instances: [] };
        }
      },
      getNimInstances: () => {
        try {
          return getIMGatewayManager().getIMStore().getNimInstances();
        } catch {
          return [];
        }
      },
      getNeteaseBeeChanConfig: () => {
        try {
          return getIMGatewayManager().getConfig()['netease-bee'];
        } catch {
          return null;
        }
      },
      getWeixinConfig: () => {
        try {
          return getIMGatewayManager().getConfig().weixin;
        } catch {
          return null;
        }
      },
      getIMSettings: () => {
        try {
          return getIMGatewayManager().getConfig().settings;
        } catch {
          return null;
        }
      },
      getDiscordInstances: () => {
        try {
          return getIMGatewayManager()?.getIMStore()?.getDiscordInstances() ?? [];
        } catch {
          return [];
        }
      },
      getResolvedMcpServers: () => {
        // Synchronous wrapper: returns last resolved servers from cache.
        // The async resolution happens during syncOpenClawConfig via McpRuntime.
        return getMcpRuntime().getResolvedServersCache();
      },
      getAskUserCallbackUrl: () => getMcpRuntime().getAskUserCallbackUrl(),
      getMediaCallbackUrl: () => getMcpRuntime().getMediaCallbackUrl(),
      getWebSearchCallbackUrl: () => getMcpRuntime().getWebSearchCallbackUrl(),
      getWidgetRenderCallbackUrl: () => getMcpRuntime().getWidgetRenderCallbackUrl(),
      getMemoryWriteCallbackUrl: () => getMcpRuntime().getMemoryWriteCallbackUrl(),
      getBrowserCallbackUrl: () => getMcpRuntime().getBrowserCallbackUrl(),
      getLobsterBrowserMcpCommand: () => {
        const mcpRuntime = getMcpRuntime();
        const bridgeUrl = mcpRuntime.getBrowserCallbackUrl();
        if (!bridgeUrl) return null;
        return resolveLobsterBrowserMcpCommand(
          path.join(getOpenClawEngineManager().getStateDir(), 'generated'),
          {
            electronNodeRuntimePath: getElectronNodeRuntimePath(),
            bridgeUrl,
            bridgeSecret: mcpRuntime.getBridgeSecret(),
          },
        );
      },
      getLobsterBrowserMcpStdioLaunch: () => {
        const mcpRuntime = getMcpRuntime();
        const bridgeUrl = mcpRuntime.getBrowserCallbackUrl();
        if (!bridgeUrl) return null;
        return resolveLobsterBrowserMcpStdioLaunch(
          path.join(getOpenClawEngineManager().getStateDir(), 'generated'),
          {
            electronNodeRuntimePath: getElectronNodeRuntimePath(),
            bridgeUrl,
            bridgeSecret: mcpRuntime.getBridgeSecret(),
          },
        );
      },
      getOfficeMcpServers: () => {
        const mcpRuntime = getMcpRuntime();
        const servers = officeEditing.mcpServers(
          path.join(getOpenClawEngineManager().getStateDir(), 'generated'),
          {
            electronNodeRuntimePath: getElectronNodeRuntimePath(),
            bridgeSecret: mcpRuntime.getBridgeSecret(),
            callbackUrl: id => mcpRuntime.getEditorCallbackUrl(id),
          },
        );
        // 要求台账 MCP（P1）：与编辑器 MCP 同机制并入 mcp.servers；失败不拖累其余配置同步。
        const requirementsBridgeUrl = mcpRuntime.getEditorCallbackUrl(REQUIREMENTS_MCP_ROUTE);
        if (requirementsBridgeUrl) {
          try {
            servers[REQUIREMENTS_MCP_SERVER_NAME] = resolveRequirementsMcpLaunch(
              path.join(getOpenClawEngineManager().getStateDir(), 'generated'),
              {
                electronNodeRuntimePath: getElectronNodeRuntimePath(),
                bridgeUrl: requirementsBridgeUrl,
                bridgeSecret: mcpRuntime.getBridgeSecret(),
              },
            );
          } catch (error) {
            console.warn('[OfficeRequirements] Could not prepare the requirements MCP server:', error);
          }
        }
        return servers;
      },
      getMcpBridgeSecret: () => getMcpRuntime().getBridgeSecret(),
      getAgents: () => getCoworkStore().listAgents(),
      getUserPlugins: () =>
        getCoworkStore()
          .listUserPlugins()
          .filter(p => !isHiddenUserPluginId(p.pluginId))
          .map(p => ({ pluginId: p.pluginId, enabled: p.enabled, config: p.config })),
      canUseMediaGeneration: () => cachedMediaGenerationEntitled,
    });
  }
  return openClawConfigSync;
};

// Deferred gateway restart: when a config change requires a gateway restart
// but active cowork sessions or cron jobs exist, we defer the restart until
// all workloads complete.  A polling interval checks periodically; a hard
// timeout ensures the restart eventually happens even if a session hangs.
let deferredRestartTimer: ReturnType<typeof setInterval> | null = null;
let deferredRestartTimeout: ReturnType<typeof setTimeout> | null = null;
const DEFERRED_RESTART_POLL_MS = 3_000;
const DEFERRED_RESTART_MAX_WAIT_MS = 5 * 60_000; // 5 minutes hard cap
/**
 * 硬超时为健康轮顺延的窗口（2026-11-19 年轻轮修复引入，2026-11-24 扩展为
 * 「年轻 ∪ 推进中」健康轮的可续期顺延，见 shouldDeferHardCapForHealthyTurns
 * 的注释）。5 分钟 hard cap + 每轮 2 分钟顺延 × 上限轮数 = 有界总延迟，仍远
 * 小于 1 小时看门狗。窗口内轮跑完时 3s 空闲轮询照常触发重启，不受影响。
 */
const DEFERRED_HARD_CAP_HEALTHY_DEFER_MS = 2 * 60_000;
/**
 * 健康轮顺延的可续期上限轮数：2 分钟一轮，最多续 5 轮 = hard cap 之上最多
 * 再等 10 分钟。续期条件是「到点时全部活跃轮仍然健康（年轻或 90s 内有产出）」
 * ——轮一旦停摆（hang），下一窗口边界立刻杀，防 hang 兜底语义不变。
 */
const DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS = 5;
/** 本轮 deferred 调度周期内健康轮顺延已续的轮数。 */
let deferredHardCapHealthyDeferralRounds = 0;

const hasActiveGatewayWorkloads = (): boolean => {
  if (openClawRuntimeAdapter?.hasActiveSessions()) return true;
  try {
    if (getCronJobService()?.hasRunningJobs()) return true;
  } catch {
    // CronJobService may not be initialized yet.
  }
  return false;
};

/**
 * Extra workload evidence for the automatic config-restart gate.
 *
 * The IM tracker is added on top of the existing ActiveTurn/cron condition,
 * never replacing it: a native IM run is announced by `sessions.changed` and
 * does not register an ActiveTurn, so `hasActiveSessions()` alone called a
 * mid-flight WeChat/DingTalk turn "idle" and let a config restart interrupt it.
 *
 * Uses this fork's `getCronJobService` rather than upstream's `peekCronJobService`
 * accessor: ours throws before init and the catch below already covers that, so
 * a separate non-throwing peek helper would add nothing. (Upstream b9f03477a;
 * its `writeConfigDiagnostic` / `observeConfigRecovery` logging is intentionally
 * not ported — this fork has no consumer for it.)
 */
const getConfigRestartWorkloads = () => {
  const runtime = openClawRuntimeAdapter?.getConfigRestartWorkloadSnapshot();
  let cronBusy: boolean | null = null;
  try {
    cronBusy = getCronJobService()?.hasRunningJobs() ?? null;
  } catch {
    // CronJobService may not be initialized yet.
  }
  const state = runtime?.state === ConfigWorkloadState.Busy || cronBusy === true
    ? ConfigWorkloadState.Busy
    : !runtime || runtime.state === ConfigWorkloadState.Unknown || cronBusy === null
      ? ConfigWorkloadState.Unknown
      : ConfigWorkloadState.Idle;
  return { state, runtime, cronBusy };
};

/**
 * `Unknown` (no client, no poll yet, a probe that failed) never blocks a
 * restart: only positively observed work does. So adding the IM signal can only
 * make the gate more conservative, never more eager.
 */
const hasActiveConfigRestartWorkloads = (): boolean =>
  getConfigRestartWorkloads().state === ConfigWorkloadState.Busy;

const clearDeferredRestart = () => {
  if (deferredRestartTimer) {
    clearInterval(deferredRestartTimer);
    deferredRestartTimer = null;
  }
  if (deferredRestartTimeout) {
    clearTimeout(deferredRestartTimeout);
    deferredRestartTimeout = null;
  }
};

type SyncOpenClawConfigOptions = {
  reason: string;
  canApply?: () => boolean;
  restartGatewayIfRunning?: boolean;
  expectedImpact?: OpenClawConfigImpact;
  expectedServerModelIds?: string[];
  /**
   * 硬超时兜底（executeDeferredGatewayRestart）专用：跳过「有活跃任务就推迟」
   * 守卫，真正执行这次重启。不设时保持原语义（活跃任务 → defer）。
   *
   * 2026-10-09 实录：deferred 的 5 分钟硬超时到点后调回本函数，又撞上同一个
   * 活跃任务守卫 → 再次 defer，reason 前缀逐轮累加 `deferred:deferred:…`，
   * 永不真正重启；`deferredRestartReason` 几乎恒为非空，导致所有会话发消息
   * 都被判成「引擎启动中」。兜底路径必须能穿透它要兜底的那道守卫。
   */
  forceRestart?: boolean;
};

type SyncOpenClawConfigResult = {
  success: boolean;
  changed: boolean;
  status?: OpenClawEngineStatus;
  error?: string;
  /**
   * 这次调用**没有写盘**：引擎正在启动，同步被延后，等引擎离开 starting 后重放
   * （2026-12-01，见 `openClawConfigSyncDeferral.ts`）。
   *
   * `success` 仍为 true（没出错），但**盘上配置此刻还不是最新的**。调用方如果在
   * success 之后要推进「已同步」之类的本地锚点（指纹、lastSynced…），必须先看这个
   * 字段——锚点提前推进会让那次变更在重放前被当成「已同步」而永久跳过。
   */
  deferred?: boolean;
};

type GatewayConfigApplyState = {
  reason: string;
  startedAt: number;
  restartRequired: boolean;
  promise: Promise<void>;
};

/**
 * 引擎启动窗口内的配置同步欠账（2026-12-01）。为什么需要它、判据为什么是
 * 「离开 starting」，见 `openclawConfigSyncDeferral.ts` 文件头——那里有现场的
 * 完整时间线（引擎两次启动到一半被主进程的写盘作废）。
 *
 * ⚠️ 重放走**外层** `syncOpenClawConfig`，不走 `_syncOpenClawConfigImpl`：欠账要重新
 * 过一遍串行队列与屏障，与任何一次正常调用同等对待。
 *
 * ⚠️ `onError` **只记日志，不改引擎状态**。别在这里调 `setExternalError`：它会把 phase
 * 直接置成 error，而重放时引擎多半已经 running —— 一条重放失败（比如 config.set
 * 超时）就会让一个健康的引擎在界面上报故障。真正写盘失败的错误状态由
 * `_syncOpenClawConfigImpl` 自己负责（它拿到的是同步当时的真实上下文）。
 * 失败怎么到这里来的：`syncOpenClawConfig` 自己不抛（返回 success:false），
 * 所以下面的 `sync` 把 success:false 显式转成异常，让失败至少留一条带 reason 的日志。
 */
const openClawConfigSyncDeferral = new OpenClawConfigSyncDeferral<SyncOpenClawConfigOptions>({
  isBlocked: () => shouldDeferConfigSyncForGatewayStartup(getOpenClawEngineManager().getStatus().phase),
  sync: async (options, reason) => {
    // syncOpenClawConfig 失败时返回 success:false 而不抛，这里显式转成异常，
    // 让重放失败至少留一条带 reason 的日志（否则被静默吞掉、事后无从查起）。
    const result = await syncOpenClawConfig({ ...options, reason });
    if (!result.success) throw new Error(result.error || 'deferred config sync failed');
  },
  onError: (error, reason) => {
    console.error(`[OpenClawConfigDeferral] deferred config sync failed (reason=${reason}):`, error);
  },
});

let openClawConfigApplyQueue: Promise<void> = Promise.resolve();
let openClawConfigApplyState: GatewayConfigApplyState | null = null;
let openClawConfigApplyGeneration = 0;
let deferredRestartReason: string | null = null;

// F2(引擎重启修复)：重启成功后记下"本次已生效的预期服务端模型清单"，供 getModels
// 的 re-sync 判定做幂等锚点。避免每次 getModels 都因为"配置比新进程 mtime 新"而
// 自激重启——这组成了空闲期周期性整进程重启的核心。
let lastSyncedServerModelSnapshot: {
  serverModelIds: string[];
  appliedAt: number;
} | null = null;

const buildConfigApplyPendingStatus = (message: string): OpenClawEngineStatus => {
  const current = getOpenClawEngineManager().getStatus();
  return {
    phase: 'starting',
    version: current.version,
    message,
    canRetry: false,
  };
};

/**
 * 配置同步／待应用状态对调用方的收敛点。
 *
 * options.ignoreDeferredRestart：调用方只关心「网关此刻能不能收消息」、不关心
 * 新配置是否已重启生效时传 true。此时 deferred 直接放行 —— 网关仍在 running，
 * deferred 只意味着「新配置等空闲才重启生效」，拿旧配置发消息完全成立。发消息
 * 路径必须走这个分支：否则一次 deferred 就会把整个产品变成只读，还把原因谎报成
 * 「引擎启动中」（2026-10-09 钉钉 MCP 变更 + 长任务实录：硬超时的兜底又被 defer
 * 回来，`deferredRestartReason` 恒非空，所有会话发消息全被拒）。
 */
const waitForOpenClawConfigApply = async (
  context: string,
  options: { ignoreDeferredRestart?: boolean } = {},
): Promise<OpenClawEngineStatus | null> => {
  const pendingApply = openClawConfigApplyState;
  if (pendingApply) {
    console.log(
      '[OpenClawConfigApply] waiting for pending config sync before proceeding.',
      `Context ${context}.`,
      `Reason ${pendingApply.reason}.`,
      `Restart required ${pendingApply.restartRequired}.`,
    );
    // Bound the wait: on a cold openclaw 8.1 boot the sync path can block well
    // over a minute (RPC handshake against a stalled gateway). The config file
    // is already on disk — the gateway reads it at end of boot regardless — so
    // a blocked entrance to a cowork message must never wait this out; treat
    // it as nothing pending and let the boot-completion path take over.
    const BOUNDED_CONFIG_APPLY_WAIT_MS = 15_000;
    const settled = await Promise.race([
      pendingApply.promise.then(() => true),
      // Resolve false on timeout so the waiting caller proceeds without blocking.
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), BOUNDED_CONFIG_APPLY_WAIT_MS);
      }),
    ]);
    if (settled === false) {
      console.warn(
        '[OpenClawConfigApply] pending config sync exceeded bound',
        `${BOUNDED_CONFIG_APPLY_WAIT_MS}ms`,
        `(context ${context}, reason ${pendingApply.reason}); proceeding without waiting.`,
      );
      return null;
    }
  }

  if (deferredRestartReason) {
    if (options.ignoreDeferredRestart) {
      // 网关是 running 的，只是新配置待重启生效 —— 放行，别把它当障碍。
      console.log(
        '[OpenClawConfigApply] deferred restart pending, but caller accepts the running gateway;',
        `proceeding. Context ${context}. Reason ${deferredRestartReason}.`,
      );
      return null;
    }
    return buildConfigApplyPendingStatus(
      'OpenClaw is applying MCP configuration. Please try again shortly.',
    );
  }

  return null;
};

const DEFERRED_SYNC_REASON_PREFIX = 'deferred:';

// Session patch（切 auto/切模型）遇到 pending config apply / deferred 重启时
// 的有界等待。重启通常数秒完成（deferred 重启只挑空闲时机），一拒了之会把
// 一次普通的开关切换变成用户可见报错（toast "切换失败"），等完再 patch 才
// 符合"开关拨了就该生效"的语义。15s 与消息发送路径的 BOUNDED_CONFIG_APPLY_WAIT_MS 同量级。
const SESSION_PATCH_CONFIG_APPLY_WAIT_MS = 15_000;

/**
 * Session patch 专用：pending config apply / deferred 重启期间等待而不是
 * 立刻拒绝。apply promise 与 deferredRestartReason（重启执行时才清空）都
 * 轮询等待，超时后仍挂着才返回错误（与旧行为一致）。
 */
const waitOrRejectForSessionPatch = async (): Promise<OpenClawEngineStatus | null> => {
  const deadline = Date.now() + SESSION_PATCH_CONFIG_APPLY_WAIT_MS;
  while (Date.now() < deadline) {
    const pendingApply = openClawConfigApplyState;
    if (pendingApply) {
      await Promise.race([
        pendingApply.promise.then(() => true),
        new Promise<boolean>((resolve) => {
          setTimeout(() => resolve(false), deadline - Date.now());
        }),
      ]);
    }
    if (pendingApply) {
      // apply 还挂着（超时）：按旧语义报错。
      if (openClawConfigApplyState) {
        return buildConfigApplyPendingStatus(
          'OpenClaw is applying MCP configuration. Please try again shortly.',
        );
      }
    }
    if (!deferredRestartReason && !openClawConfigApplyState) {
      return null;
    }
    // deferred 重启挂着（等空闲轮询触发执行）：短间隔再查，避免空转。
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
  }
  return waitForOpenClawConfigApply('OpenClaw session patch (post-wait)');
};

/**
 * 2026-11-09 投递事故（登出 clobber channels → 重登 im-config-change 热送达 →
 * 钉钉/微信 cron 投递以 "Invalid DingtalkConfig: clientId is required" 全灭）：
 * config.set 热送达只保证「网关内存配置 = 盘上配置」，不保证 channels 段要求的
 * 账号运行时已拉起——连接器账号只在网关 spawn / channels.start 时构建，热应用
 * 不会补。免重启判定（下方 deferred hard-cap 收敛）因此先做运行时对账：按盘上
 * 配置列出 enabled 账号，channels.status 探测，把没跑起来的用 channels.start
 * 逐个拉起。网关侧 startAccount 读的是 getRuntimeConfig()（热应用后的当前配置，
 * 见 gateway-bundle.mjs 的 channels.start handler），clientId 能被正确取到——
 * 微信 QR 登录后的通道恢复走的就是同一条 RPC。拉不起来的返回 satisfied=false，
 * 让硬重启照常兜底。探测本身失败（老网关没有该 RPC 等）维持修复前行为（视作
 * 满足）：RPC client 刚被 config.set ack 过，探测失败属于异常通道，不值得为它
 * 付出杀进程的代价。
 */
type ChannelAccountRuntimeDemand = {
  channel: string;
  accountId: string;
};

const asChannelPlainRecord = (value: unknown): Record<string, unknown> | null => {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
};

const readEnabledChannelAccountDemands = (rawConfig: string): ChannelAccountRuntimeDemand[] => {
  const demands: ChannelAccountRuntimeDemand[] = [];
  const root = asChannelPlainRecord(JSON.parse(rawConfig));
  const channels = asChannelPlainRecord(root?.channels);
  if (!channels) return demands;
  for (const [channel, channelValue] of Object.entries(channels)) {
    const channelConfig = asChannelPlainRecord(channelValue);
    if (!channelConfig || channelConfig.enabled === false) continue;
    const accounts = asChannelPlainRecord(channelConfig.accounts);
    if (!accounts) continue;
    for (const [accountId, accountValue] of Object.entries(accounts)) {
      const accountConfig = asChannelPlainRecord(accountValue);
      if (!accountConfig || !accountConfig.enabled) continue;
      demands.push({ channel, accountId });
    }
  }
  return demands;
};

const reconcileChannelAccountsWithConfig = async (options: {
  ensureRpcClient: () => Promise<OpenClawConfigRpcClient | null>;
  configPath: string;
}): Promise<{ satisfied: boolean; detail: string }> => {
  let demands: ChannelAccountRuntimeDemand[];
  try {
    demands = readEnabledChannelAccountDemands(fs.readFileSync(options.configPath, 'utf8'));
  } catch (error) {
    console.warn('[ChannelReconcile] failed to read gateway config for channel demands:', error);
    return { satisfied: true, detail: 'config unreadable — treated as no channel demand' };
  }
  if (demands.length === 0) {
    return { satisfied: true, detail: 'no enabled channel accounts in config' };
  }

  const client = await options.ensureRpcClient();
  if (!client) {
    return { satisfied: true, detail: 'rpc client unavailable' };
  }

  const readRuntimeAccounts = async (): Promise<Map<string, Array<Record<string, unknown>>>> => {
    const status = await client.request<{ channelAccounts?: Record<string, unknown> }>(
      'channels.status',
      // Mirror the imGatewayManager probe shape (params carry probe:false).
      { probe: false, timeoutMs: 2000 },
    );
    const runtimeAccounts = new Map<string, Array<Record<string, unknown>>>();
    const channelAccounts = asChannelPlainRecord(status?.channelAccounts);
    if (channelAccounts) {
      for (const [channel, accountsValue] of Object.entries(channelAccounts)) {
        const snapshots = Array.isArray(accountsValue)
          ? accountsValue.map((entry) => asChannelPlainRecord(entry)).filter((entry): entry is Record<string, unknown> => Boolean(entry))
          : [];
        runtimeAccounts.set(channel, snapshots);
      }
    }
    return runtimeAccounts;
  };

  let runtimeAccounts: Map<string, Array<Record<string, unknown>>>;
  try {
    runtimeAccounts = await readRuntimeAccounts();
  } catch (error) {
    console.warn('[ChannelReconcile] channels.status probe failed — keeping no-restart behavior:', error);
    return { satisfied: true, detail: 'channels.status unavailable' };
  }

  // 对齐 weixin 侧语义（listStoppedWeixinAccountIds）：running !== true 即视为停。
  const down = demands.filter((demand) => {
    const snapshots = runtimeAccounts.get(demand.channel) ?? [];
    const snapshot = snapshots.find((entry) => entry.accountId === demand.accountId);
    return !snapshot || snapshot.running !== true;
  });
  if (down.length === 0) {
    return { satisfied: true, detail: 'all enabled channel accounts running' };
  }

  const failed: string[] = [];
  // 2026-11-12 补丁（A 腿）：channels.start 不抛错 ≠ 账号起来了。引擎侧
  // startChannel 在 linkState 探测不过（not-linked/unknown）或启动任务被静默跳过
  // 时，RPC 照常 ack，只是 payload.started=false；此前只按「不抛错」判 satisfied，
  // 把本该落地的硬重启掐掉了（1112 事故：16:11 对账 acked，钉钉账号实际从未
  // startAccount，17:30 cron 投递全灭）。现在两级校验：
  //   ① channels.start 响应必须 started===true；
  //   ② 全部 start 后回读 channels.status，复核每个账号 running===true。
  // 任何一级不过 → satisfied=false → 放行硬重启（fail-closed）。
  const notRunning: string[] = [];
  for (const demand of down) {
    try {
      const result = await client.request<{ started?: unknown }>(
        'channels.start',
        { channel: demand.channel, accountId: demand.accountId },
      );
      if (result?.started !== true) {
        notRunning.push(`${demand.channel}/${demand.accountId}: started=${String(result?.started)}`);
        console.warn(
          `[ChannelReconcile] channels.start acked but started=${String(result?.started)} for ${demand.channel}/${demand.accountId}`,
        );
        continue;
      }
      console.log(`[ChannelReconcile] channels.start acked: ${demand.channel}/${demand.accountId}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push(`${demand.channel}/${demand.accountId}: ${message}`);
      console.warn(`[ChannelReconcile] channels.start failed for ${demand.channel}/${demand.accountId}:`, error);
    }
  }
  // ② 回读复核：start acked 只代表「启动请求被受理」；running 标志由引擎在账号
  // 真实接管后写入，linkState unknown / 启动异常都会在此现形。
  if (failed.length === 0 && notRunning.length === 0) {
    try {
      const recheckAccounts = await readRuntimeAccounts();
      for (const demand of down) {
        const snapshots = recheckAccounts.get(demand.channel) ?? [];
        const snapshot = snapshots.find((entry) => entry.accountId === demand.accountId);
        if (!snapshot || snapshot.running !== true) {
          notRunning.push(`${demand.channel}/${demand.accountId}: running !== true after channels.start`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notRunning.push(`channels.status recheck failed: ${message}`);
    }
  }
  if (failed.length > 0 || notRunning.length > 0) {
    const parts: string[] = [];
    if (failed.length > 0) parts.push(`channels.start failed — ${failed.join('; ')}`);
    if (notRunning.length > 0) parts.push(`account not running — ${notRunning.join('; ')}`);
    return { satisfied: false, detail: parts.join(' | ') };
  }
  return {
    satisfied: true,
    detail: `started ${down.length} channel account(s): ${down.map((d) => `${d.channel}/${d.accountId}`).join(', ')}`,
  };
};

/**
 * Re-attempt the RPC config delivery that a fallback restart was scheduled to
 * work around, using only an already-connected client.
 *
 * The fallback fires whenever the gateway is unreachable for the handshake
 * window, which a stalled gateway event loop (e.g. a plugin running a
 * synchronous child process on the start path) trivially exceeds. The client
 * usually reconnects moments later — field logs show a handshake succeeding
 * 645ms after the delivery gave up — and by the time the deferred restart runs,
 * the config is already convergeable over RPC. Killing a healthy, reconnected
 * gateway at that point interrupts the user for nothing and, when the stall is
 * reproducible at startup, feeds a restart loop.
 *
 * Returns true when the config was acked and the restart is therefore moot.
 */
const retryFallbackConfigDeliveryOverRpc = async (reason: string): Promise<boolean> => {
  const client = openClawRuntimeAdapter?.getGatewayClient() ?? null;
  if (!client) {
    return false;
  }
  const manager = getOpenClawEngineManager();
  const delivery = await deliverOpenClawConfigToGateway({
    reason: `deferred-recheck:${reason}`,
    gatewayPhase: manager.getStatus().phase,
    readConfigFile: () => fs.readFileSync(manager.getConfigPath(), 'utf8'),
    // Reuse the live client only. Waiting on a fresh handshake here would
    // reintroduce the very stall this recheck exists to survive.
    ensureRpcClient: async () => client,
    // The restart below is already the fallback; never arm a second one.
    scheduleDeferredRestart: () => {},
  });
  // `Applied` (upstream 0b9842a13) also means the on-disk config is already in
  // effect — the gateway confirmed it by snapshot — so the restart this recheck
  // exists to avoid is equally moot and must not be scheduled.
  return delivery.mode === OpenClawConfigDeliveryMode.Rpc
    || delivery.mode === OpenClawConfigDeliveryMode.Applied;
};

/**
 * 硬上限路径专用的「执行前重判」，只有 maybeExecuteOrDeferHardCap 判「杀」后
 * 的那次执行会调用（executeDeferredGatewayRestart 的 fromHardCap）。空闲轮询
 * 路径不走这里：没有在飞轮，无可保护，照旧立即重启。
 *
 * 判定与真正 SIGTERM 之间有天然空窗——config-delivery 回退的 RPC 重试实测
 * 22s。2026-11-30 现场（诊断包 f298f26e / af4572b2）：17:48:27 判「杀」，
 * 17:48:48 网关恢复，两条轮 17:48:54/55 立刻续上，17:49:12 仍照 27 秒前的
 * 判决杀掉。执行前再看一眼：此刻全部在飞轮健康就重新调度，而不是执行过期
 * 的判决。
 *
 * 复用硬上限的顺延额度（DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS），续满即不再
 * 顺延——有界，不会退化成「永远重启不了」。
 *
 * 返回 true = 已重新调度，调用方必须中止本次重启。
 */
const deferHardCapRestartIfStillHealthy = (reason: string): boolean => {
  const snapshot = openClawRuntimeAdapter?.getConfigRestartWorkloadSnapshot();
  if (!snapshot || snapshot.activeTurns === 0) return false;
  if (deferredHardCapHealthyDeferralRounds >= DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS) {
    console.warn(
      `${gwDiagTs()} executeDeferredGatewayRestart: healthy-turn deferral budget exhausted`
      + ` (${deferredHardCapHealthyDeferralRounds}/${DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS}), proceeding`
      + ` (activeTurns=${snapshot.activeTurns}, tickAgeMs=${snapshot.tickAgeMs}). reason=${reason}`,
    );
    return false;
  }
  let cronBusy: boolean | null = null;
  try {
    cronBusy = getCronJobService()?.hasRunningJobs() ?? null;
  } catch {
    // CronJobService may not be initialized yet.
  }
  const defer = shouldDeferHardCapForHealthyTurns({
    activeTurns: snapshot.activeTurns,
    youngActiveTurns: snapshot.youngActiveTurns,
    progressingActiveTurns: snapshot.progressingActiveTurns,
    pendingTurnStartups: snapshot.pendingTurnStartups,
    imActiveSessions: snapshot.im.activeSessions,
    cronBusy,
    gatewayTickAgeMs: snapshot.tickAgeMs,
    gatewayStruggleAgeMs: snapshot.gatewayStruggleAgeMs,
  });
  if (!defer) return false;

  const nextRound = deferredHardCapHealthyDeferralRounds + 1;
  console.log(
    `${gwDiagTs()} executeDeferredGatewayRestart: verdict re-checked — all active turns healthy now,`
    + ` deferring again (round ${nextRound}/${DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS})`
    + ` (activeTurns=${snapshot.activeTurns}, young=${snapshot.youngActiveTurns}`
    + `, progressing=${snapshot.progressingActiveTurns}, tickAgeMs=${snapshot.tickAgeMs}). reason=${reason}`,
  );
  // 判决已过期：撤销它，回到完整的延迟重启调度（3s 空闲轮询 + 5 分钟硬上限）
  // ——轮在顺延窗口内跑完时照常 3s 内重启，而不是干等到点。
  // 顺序不能反：scheduleDeferredGatewayRestart 会把顺延轮数清零（新调度周期），
  // 那会让下面的上限失效、退化成无限顺延。所以先调度，再把轮数落回去。
  scheduleDeferredGatewayRestart(reason);
  deferredHardCapHealthyDeferralRounds = nextRound;
  return true;
};

/**
 * reason 之后的 `options.fromHardCap` 区分调用来源（见函数注释）：只有硬上限
 * 路径传 true 才做执行前重判；空闲轮询路径没有在飞轮，无可保护，照旧立即重启。
 */
const executeDeferredGatewayRestart = async (
  reason: string,
  options: { fromHardCap?: boolean } = {},
) => {
  clearDeferredRestart();
  deferredRestartReason = null;

  if (reason.startsWith(CONFIG_DELIVERY_FALLBACK_REASON_PREFIX)
    && await retryFallbackConfigDeliveryOverRpc(reason)) {
    console.log(
      `${gwDiagTs()} executeDeferredGatewayRestart: gateway reachable again and config.set acked`
      + ` — restart cancelled (reason: ${reason})`,
    );
    return;
  }

  // 硬上限路径：RPC 重试失败后、真正重启前重判（见函数注释）。
  if (options.fromHardCap && deferHardCapRestartIfStillHealthy(reason)) return;

  console.log(
    `${gwDiagTs()} executeDeferredGatewayRestart: performing deferred restart (reason: ${reason})`,
  );
  // 只补一层 `deferred:` 前缀：reason 可能已经带着它（上一轮 defer 的 reason 被
  // 原样传了回来），无条件再拼会写成 `deferred:deferred:…`（2026-10-09 实录）。
  const deferredReason = reason.startsWith(DEFERRED_SYNC_REASON_PREFIX)
    ? reason
    : `${DEFERRED_SYNC_REASON_PREFIX}${reason}`;
  await syncOpenClawConfig({
    reason: deferredReason,
    restartGatewayIfRunning: true,
    expectedImpact: OpenClawConfigImpact.Restart,
    // 硬超时兜底：穿透活跃任务守卫真正重启。
    // 见 SyncOpenClawConfigOptions.forceRestart 的 2026-10-09 说明。
    forceRestart: true,
  });
};

// A hard restart requested while the gateway is restarting itself (config
// reload → SIGUSR1) is parked here instead of killing the mid-restart process.
// When the gateway client reconnects we either drop it (the self-restart
// already loaded the on-disk config) or replay it (env vars need a respawn).
type PendingSelfRestartReevaluation = {
  reasons: string[];
  requiresRespawn: boolean;
  gatewayPid: number | null;
};
let pendingSelfRestartReevaluation: PendingSelfRestartReevaluation | null = null;

/**
 * True when this sync's restart demand is satisfied by the gateway reloading
 * the on-disk config (which a self-restart does). Env-var changes need a
 * respawn (same-process restart keeps the old environment), and explicit
 * restart flags may depend on out-of-config state — except the
 * config-delivery fallback, whose only goal is on-disk config convergence.
 */
const selfRestartSatisfiesSync = (
  options: SyncOpenClawConfigOptions,
  secretEnvVarsChanged: boolean,
  // 2026-11-12 补丁（B 腿）：SKIP env 脱节只能靠换进程解决，进程内自重启
  // （SIGUSR1，OPENCLAW_NO_RESPAWN）继承原 env、洗不掉 SKIP 标志——它满足不了
  // 这类诉求，必须 requiresRespawn。
  channelSkipEnvStale = false,
): boolean => {
  if (secretEnvVarsChanged) {
    return false;
  }
  if (channelSkipEnvStale) {
    return false;
  }
  if (options.restartGatewayIfRunning === true) {
    return options.reason.startsWith(
      `${DEFERRED_SYNC_REASON_PREFIX}${CONFIG_DELIVERY_FALLBACK_REASON_PREFIX}`,
    );
  }
  return true;
};

const scheduleDeferredGatewayRestart = (reason: string) => {
  // If already scheduled, the latest config is already on disk — just let
  // the existing timer handle the restart.
  if (deferredRestartTimer) {
    console.log(
      `${gwDiagTs()} scheduleDeferredGatewayRestart: already scheduled, skipping (reason: ${reason})`,
    );
    return;
  }

  console.log(
    `${gwDiagTs()} scheduleDeferredGatewayRestart: scheduling deferred restart, polling every ${DEFERRED_RESTART_POLL_MS}ms, max wait ${DEFERRED_RESTART_MAX_WAIT_MS}ms (reason: ${reason})`,
  );
  // 新调度周期：硬超时的健康轮顺延轮数重新清零（可续期，有上限）。同一周期内
  // 续满上限后的到点不再顺延，不会退化成死循环。
  deferredHardCapHealthyDeferralRounds = 0;
  deferredRestartReason = reason;
  deferredRestartTimer = setInterval(() => {
    if (!hasActiveConfigRestartWorkloads()) {
      void executeDeferredGatewayRestart(reason);
    }
  }, DEFERRED_RESTART_POLL_MS);

  // Hard timeout: restart anyway after max wait to avoid config drift.
  // 2026-11-19 修复（诊断包 8b2fcae9 交叉，会话 c30b8502）：到点时若全部活跃
  // 证据都是「起步窗口内、零输出」的年轻轮，先顺延——那年 16:12:01 被杀的轮
  // 刚起跑 20 秒、第一个模型请求还没发出。2026-11-24 治本第二层（诊断包
  // b8eab9f1 / accb3f5c）：顺延判定扩展为「年轻 ∪ 推进中」的健康轮且可续期
  // ——那年被杀的流浪动物 PPT 轮 5m04s 龄、每几秒一次工具产出，只因超龄就
  // 被杀。停摆（hang）轮和 IM / cron 在飞时保持原语义立刻杀（hang 兜底优先）。
  deferredRestartTimeout = setTimeout(() => {
    void maybeExecuteOrDeferHardCap(reason);
  }, DEFERRED_RESTART_MAX_WAIT_MS);
};

const maybeExecuteOrDeferHardCap = (reason: string) => {
  const snapshot = openClawRuntimeAdapter?.getConfigRestartWorkloadSnapshot();
  let cronBusy: boolean | null = null;
  try {
    cronBusy = getCronJobService()?.hasRunningJobs() ?? null;
  } catch {
    // CronJobService may not be initialized yet.
  }
  if (
    snapshot
    && deferredHardCapHealthyDeferralRounds < DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS
    && shouldDeferHardCapForHealthyTurns({
      activeTurns: snapshot.activeTurns,
      youngActiveTurns: snapshot.youngActiveTurns,
      progressingActiveTurns: snapshot.progressingActiveTurns,
      pendingTurnStartups: snapshot.pendingTurnStartups,
      imActiveSessions: snapshot.im.activeSessions,
      cronBusy,
      gatewayTickAgeMs: snapshot.tickAgeMs,
      gatewayStruggleAgeMs: snapshot.gatewayStruggleAgeMs,
    })
  ) {
    deferredHardCapHealthyDeferralRounds += 1;
    console.log(
      `${gwDiagTs()} scheduleDeferredGatewayRestart: hard cap deferred (${DEFERRED_HARD_CAP_HEALTHY_DEFER_MS}ms`
      + `, round ${deferredHardCapHealthyDeferralRounds}/${DEFERRED_HARD_CAP_HEALTHY_MAX_ROUNDS}) — all active turns healthy`
      + ` (activeTurns=${snapshot.activeTurns}, young=${snapshot.youngActiveTurns}, progressing=${snapshot.progressingActiveTurns}`
      + `, pendingStartups=${snapshot.pendingTurnStartups}, tickAgeMs=${snapshot.tickAgeMs}). reason=${reason}`,
    );
    // 到点重判而非无条件杀：仍健康 → 续下一轮；轮停摆（hang）→ 下一窗口边界
    // 立刻杀；续满上限 → 杀。可续期让长而健康的轮跑完，防 hang 兜底语义不变。
    deferredRestartTimeout = setTimeout(() => {
      maybeExecuteOrDeferHardCap(reason);
    }, DEFERRED_HARD_CAP_HEALTHY_DEFER_MS);
    return;
  }
  // 判「杀」时把证据一并留下：下次误杀能直接对出当时的 tick 年龄 / 各计数，
  // 不必再靠「没有 deferred 日志」反推（2026-11-30 取证时的缺口）。
  const forcingEvidence = snapshot
    ? ` (activeTurns=${snapshot.activeTurns}, young=${snapshot.youngActiveTurns}`
      + `, progressing=${snapshot.progressingActiveTurns}, pendingStartups=${snapshot.pendingTurnStartups}`
      + `, im=${snapshot.im.activeSessions}, cronBusy=${cronBusy}, tickAgeMs=${snapshot.tickAgeMs})`
    : ' (no workload snapshot)';
  if (deferredHardCapHealthyDeferralRounds > 0) {
    console.warn(
      `${gwDiagTs()} scheduleDeferredGatewayRestart: healthy-turn deferral exhausted after`
      + ` ${deferredHardCapHealthyDeferralRounds} round(s), forcing restart (reason: ${reason})${forcingEvidence}`,
    );
  } else {
    console.warn(
      `${gwDiagTs()} scheduleDeferredGatewayRestart: max wait exceeded, forcing restart (reason: ${reason})${forcingEvidence}`,
    );
  }
  void executeDeferredGatewayRestart(reason, { fromHardCap: true });
};

// F4(重启死循环修复)：restart 后等待 last-good 落盘的时间窗。OpenClaw 网关完整启动
// 到写出 last-good 通常需数秒；校验窗口太短会误判失败 → 快照不更新 → 死循环。
const GATEWAY_LAST_GOOD_VERIFY_TIMEOUT_MS = 12_000;
const GATEWAY_LAST_GOOD_VERIFY_INTERVAL_MS = 1_000;

const _syncOpenClawConfigImpl = async (
  options: SyncOpenClawConfigOptions = { reason: 'unknown' },
): Promise<SyncOpenClawConfigResult> => {
  const D = gwDiagTs;
  console.log(
    `${D()} ──── syncOpenClawConfig START reason=${options.reason} restartIfRunning=${!!options.restartGatewayIfRunning} expectedImpact=${options.expectedImpact ?? OpenClawConfigImpact.None}`,
  );

  // Resolve MCP servers before sync (async → cache for synchronous callback)
  // Timed apart from the config sync below: this is the only async hop in the
  // startup path and the prime suspect for the ~2.3s `syncOpenClawConfig`
  // profile entry. Without the split the two halves are indistinguishable in
  // the log, and the fix (warm this cache earlier) cannot be proven.
  const mcpResolveStartedAt = Date.now();
  try {
    await getMcpRuntime().refreshResolvedServersCache();
  } catch (err) {
    console.warn(`[OpenClaw] getResolvedMcpServers failed (non-fatal):`, err);
    getMcpRuntime().clearResolvedServersCache();
  }
  const mcpResolveMs = Date.now() - mcpResolveStartedAt;

  if (options.canApply && !options.canApply()) {
    return { success: true, changed: false };
  }

  const configSyncStartedAt = Date.now();
  const syncResult = getOpenClawConfigSync().sync(options.reason);
  const configSyncMs = Date.now() - configSyncStartedAt;
  console.log(
    `${D()} sync() ok=${syncResult.ok} changed=${syncResult.changed} bindingsChanged=${!!syncResult.bindingsChanged} restartImpact=${syncResult.restartImpact ?? OpenClawConfigImpact.None} (mcpResolve=${mcpResolveMs}ms configSync=${configSyncMs}ms)`,
  );
  if (!syncResult.ok) {
    console.log(`${D()} sync FAILED: ${syncResult.error}`);
    // The raw sync error is already logged above; the overlay only renders
    // Chinese, so hand it a Chinese summary instead of the English detail.
    const status = getOpenClawEngineManager().setExternalError(
      '引擎配置同步失败，请重试或使用一键修复。',
    );
    return {
      success: false,
      changed: false,
      status,
      error: syncResult.error,
    };
  }

  try {
    mergeEnterpriseOpenclawConfig(getOpenClawEngineManager().getConfigPath());
  } catch {
    /* non-critical */
  }

  const nextSecretEnvVars = getOpenClawConfigSync().collectSecretEnvVars();
  const prevSecretEnvVars = getOpenClawEngineManager().getSecretEnvVars();
  let referencedSecretEnvVarNames: Set<string> | null = null;
  try {
    const configText = fs.readFileSync(getOpenClawEngineManager().getConfigPath(), 'utf8');
    referencedSecretEnvVarNames = collectReferencedEnvVarNames(configText);
  } catch (error) {
    console.warn('[OpenClawConfigSync] failed to inspect referenced secret env vars, comparing all secrets:', error);
  }
  // nextclaw CLI 的 4 个变量不进占位符（设计取舍见 nextclawAgentCli.ts），单靠
  // referenced 过滤会漏掉「空 token(登出态 fork) → 有值(重登)」的翻转，引擎不换
  // 进程、CLI 读到空 token 报 exit 3（2026-11-16 现场）。并进强制比较集合后，
  // 所有登录路径（OAuth exchange / 短信 auth_tokens 落库）的 sync 都能感知。
  const expandedSecretEnvVarNames = referencedSecretEnvVarNames
    ? expandReferencedSecretEnvVarNames(referencedSecretEnvVarNames)
    : null;
  const effectiveNextSecretEnvVars = expandedSecretEnvVarNames
    ? pickReferencedSecretEnvVars(nextSecretEnvVars, expandedSecretEnvVarNames)
    : nextSecretEnvVars;
  const effectivePrevSecretEnvVars = expandedSecretEnvVarNames
    ? pickReferencedSecretEnvVars(prevSecretEnvVars, expandedSecretEnvVarNames)
    : prevSecretEnvVars;
  const secretEnvVarsChanged = JSON.stringify(effectiveNextSecretEnvVars) !== JSON.stringify(effectivePrevSecretEnvVars);
  getOpenClawEngineManager().setSecretEnvVars(nextSecretEnvVars);

  // Diagnostic: print which env vars changed
  if (secretEnvVarsChanged) {
    const allKeys = new Set([...Object.keys(effectivePrevSecretEnvVars), ...Object.keys(effectiveNextSecretEnvVars)]);
    const added: string[] = [];
    const removed: string[] = [];
    const modified: string[] = [];
    for (const k of allKeys) {
      const prev = effectivePrevSecretEnvVars[k];
      const next = effectiveNextSecretEnvVars[k];
      if (prev === next) continue;
      if (prev === undefined) {
        added.push(k);
      } else if (next === undefined) {
        removed.push(k);
      } else {
        modified.push(k);
      }
    }
    console.log(`${D()} SECRET ENV VARS CHANGED!`);
    if (added.length) console.log(`${D()}   added: ${added.join(', ')}`);
    if (removed.length) console.log(`${D()}   removed: ${removed.join(', ')}`);
    if (modified.length) console.log(`${D()}   modified: ${modified.join(', ')}`);
  } else {
    console.log(`${D()} secretEnvVars unchanged (${Object.keys(effectiveNextSecretEnvVars).length}/${Object.keys(nextSecretEnvVars).length} compared keys)`);
  }

  // Force a hard restart when env/bindings changed, or when the caller explicitly
  // requires a running gateway restart. Some IM account state changes are stored
  // outside openclaw.json, so the explicit flag must not depend on config diffing.
  const expectedRestartImpact =
    syncResult.changed
    && options.expectedImpact === OpenClawConfigImpact.Restart;
  const syncRestartImpact =
    syncResult.restartImpact === OpenClawConfigImpact.Restart;
  // 2026-11-12 补丁（B 腿）：登出态 spawn 的网关进程带着 OPENCLAW_SKIP_CHANNELS=1
  // （enabledChannels=none）。重登后配置恢复了非 lazy 渠道账号，但 SKIP 标志烧在
  // 进程 env 里：config.set 热送达 / SIGUSR1 进程内重启（OPENCLAW_NO_RESPAWN）都
  // 洗不掉它，渠道账号永远起不来，cron 投递静默全灭（1112 事故：钉钉 17:30 轮
  // run 成功、投递死在 clientId 缺失，运行历史仍显示成功）。SKIP env 脱节时唯一
  // 可靠的恢复手段就是换进程重新 spawn（重建 env）。
  const channelSkipEnvStale = getOpenClawEngineManager().gatewayChannelEnvStale();
  const needsHardRestart =
    secretEnvVarsChanged ||
    syncResult.bindingsChanged === true ||
    syncRestartImpact ||
    expectedRestartImpact ||
    channelSkipEnvStale ||
    options.restartGatewayIfRunning === true;

  console.log(
    `${D()} needsHardRestart=${needsHardRestart} (envChanged=${secretEnvVarsChanged} bindingsChanged=${!!syncResult.bindingsChanged} configChanged=${syncResult.changed} restartImpact=${syncResult.restartImpact ?? OpenClawConfigImpact.None} expectedRestart=${expectedRestartImpact} channelSkipEnvStale=${channelSkipEnvStale} restartFlag=${!!options.restartGatewayIfRunning})`,
  );

  if (!needsHardRestart) {
    if (!syncResult.changed) {
      console.log(`${D()} ──── NO RESTART, config unchanged. reason=${options.reason}`);
      return {
        success: true,
        changed: false,
      };
    }
    // The gateway's file watcher can miss writes that land right after a
    // (re)start, so never rely on it alone: push the final on-disk content
    // through config.set for a positive hot-apply ack, or schedule a deferred
    // restart when the RPC path is unavailable.
    const deliveryManager = getOpenClawEngineManager();
    const delivery = await deliverOpenClawConfigToGateway({
      reason: options.reason,
      gatewayPhase: deliveryManager.getStatus().phase,
      readConfigFile: () => fs.readFileSync(deliveryManager.getConfigPath(), 'utf8'),
      configPath: deliveryManager.getConfigPath(),
      ensureRpcClient: async () => (
        openClawRuntimeAdapter ? openClawRuntimeAdapter.ensureGatewayRpcClient() : null
      ),
      scheduleDeferredRestart: scheduleDeferredGatewayRestart,
    });
    console.log(
      `${D()} ──── NO RESTART, hot delivery mode=${delivery.mode} restartScheduled=${delivery.restartScheduled}. reason=${options.reason}`,
    );
    return {
      success: true,
      changed: true,
    };
  }

  const manager = getOpenClawEngineManager();
  let status = manager.getStatus();
  if (status.phase === 'starting') {
    console.log(`${D()} gateway is still starting; waiting before deciding whether the new config was loaded.`);
    status = await manager.waitForGatewayStartup();
    if (status.phase !== 'running') {
      return {
        success: false,
        changed: true,
        status,
        error: status.message || 'OpenClaw gateway did not become ready after config sync.',
      };
    }
  }
  if (status.phase !== 'running') {
    console.log(
      `${D()} ──── RESTART NEEDED but gateway not running (phase=${status.phase}), skipping. reason=${options.reason}`,
    );
    return {
      success: true,
      changed: true,
      status,
    };
  }

  // S(冷启动修复)：`restartGatewayIfRunning:true` 在多数调用点只是"确保引擎拿最新配置"的
  // 惯用手势，并不代表这次同步真的写入了需要整进程重启的新状态。当且仅当：
  //   1. 同步内容无差异(changed=false) 且 env/bindings/restartImpact/expectedRestart 全部无变化
  //   2. 当前 gateway 进程 spawn 晚于（或同期于）本 on-disk 配置最后一次落盘——即它启动读的
  //      就是这份文件，重启没有任何可生效的新状态
  // 时才抑制这次硬重启。否则真实 app 冷启动里，app 在 gateway 刚 ready(~82ms) 就 reboot，
  // 慢插件环境(20~25s boot)下表现为"每次就绪即被杀"的 restart-loop，5/5 后 breaker 熔断引擎不醒
  // (真实日志 2026-09-08/09, 以及 electron-smoke.log 17:31 ready→code=0 循环)。
  const bootedFromCurrentConfig = (() => {
    if (secretEnvVarsChanged) return false;
    if (syncResult.bindingsChanged === true) return false;
    if (syncRestartImpact) return false;
    if (expectedRestartImpact) return false;
    // 2026-11-12 补丁（B 腿）：SKIP env 脱节属进程级过期，「进程启动读的就是这份
    // 文件」不成立——文件内容它读了，但 env 决定的渠道启动行为是登出态的。
    if (channelSkipEnvStale) return false;
    if (syncResult.changed) return false; // 本轮确有写入 → 交 F5 锚定门/F4 轮询正常处理
    if (!options.restartGatewayIfRunning) return false;
    const spawnedAt = manager.getGatewaySpawnedAt();
    if (!spawnedAt) return false;
    try {
      const configMtimeMs = fs.statSync(manager.getConfigPath()).mtimeMs;
      const bootedFromCurrent = configMtimeMs <= spawnedAt + 100;
      console.log(
        `${D()} bootedFromCurrentConfig=${bootedFromCurrent} (configMtime=${new Date(configMtimeMs).toISOString().slice(11, 19)} spawnedAt=${new Date(spawnedAt).toISOString().slice(11, 19)})`,
      );
      return bootedFromCurrent;
    } catch (error) {
      console.warn('[OpenClawConfigSync] failed to stat gateway config for boot-sync check:', error);
      return false;
    }
  })();
  if (bootedFromCurrentConfig) {
    console.log(`${D()} ──── NO RESTART, gateway already running from current config. reason=${options.reason}`);
    return {
      success: true,
      changed: syncResult.changed,
      status,
    };
  }

  // deferred 硬超时兜底：它的存在意义是「等不到空闲也要换进程，避免配置漂移」。但若
  // 本次重入同步显示盘上已无真实变更（changed=false）且无 env/bindings/restartImpact/
  // expectedRestart 类真实重启项——此时兜底的唯一目标「让网关加载盘上配置」可由
  // config.set 热投递正面达成：网关 ack（Rpc acked / Applied no-op）即「网关内存配置
  // = 盘上配置」，硬重启无必要；若网关确实漏了写入（watcher miss），热投递也正面解决
  // 漂移（config.set 推送 → 网关 reload ack）。RPC 失败则落回下方原硬重启路径。
  // 2026-11-02：钉钉 MCP 同步 sessionStore，变更已被网关热应用（[reload] config hot
  // reload applied），5 分钟硬超时仍穿透活跃守卫强杀了 2 条在跑的轮次（ab55d160）。
  // 注意 env 变化不进这里：secretEnvVarsChanged 是真实重启项（无法热应用），触发
  // needsHardRestart 的来源不是兜底意志；本探测只处理「重启需求全部来自兜底意志」。
  // 2026-11-12 补丁（B 腿）：channelSkipEnvStale 同属真实重启项（进程 env 无法热
  // 应用、热拉起也只救当下这一口气，后续 reload 仍会被 SKIP env 跳过渠道重启），
  // 不进本探测。
  if (
    options.forceRestart
    && !syncResult.changed
    && !secretEnvVarsChanged
    && !channelSkipEnvStale
    && syncResult.bindingsChanged !== true
    && !syncRestartImpact
    && !expectedRestartImpact
  ) {
    const convergenceManager = getOpenClawEngineManager();
    const convergenceDelivery = await deliverOpenClawConfigToGateway({
      reason: options.reason,
      gatewayPhase: convergenceManager.getStatus().phase,
      readConfigFile: () => fs.readFileSync(convergenceManager.getConfigPath(), 'utf8'),
      configPath: convergenceManager.getConfigPath(),
      ensureRpcClient: async () => (
        openClawRuntimeAdapter ? openClawRuntimeAdapter.ensureGatewayRpcClient() : null
      ),
      scheduleDeferredRestart: scheduleDeferredGatewayRestart,
    });
    if (
      convergenceDelivery.mode === OpenClawConfigDeliveryMode.Rpc
      || convergenceDelivery.mode === OpenClawConfigDeliveryMode.Applied
    ) {
      // 2026-11-09 投递事故补丁：热送达 ack ≠ 通道账号活着。免重启前先对账
      // channels 运行时（缺的账号 channels.start 补拉，读热应用后的配置）；
      // 拉不起来才放行硬重启——否则钉钉/微信 cron 投递会静默全灭。
      const channelReconciliation = await reconcileChannelAccountsWithConfig({
        ensureRpcClient: async () => (
          openClawRuntimeAdapter ? openClawRuntimeAdapter.ensureGatewayRpcClient() : null
        ),
        configPath: convergenceManager.getConfigPath(),
      });
      if (channelReconciliation.satisfied) {
        console.log(
          `${D()} ──── NO RESTART, deferred hard-cap restart moot: gateway confirmed on-disk config`
          + ` (delivery mode=${convergenceDelivery.mode}, channels=${channelReconciliation.detail}). reason=${options.reason}`,
        );
        return {
          success: true,
          changed: false,
          status,
        };
      }
      console.log(
        `${D()} deferred hard-cap: channel accounts not recoverable via hot start`
        + ` (${channelReconciliation.detail}) — hard restart proceeds. reason=${options.reason}`,
      );
    } else {
      console.log(
        `${D()} deferred hard-cap: config delivery mode=${convergenceDelivery.mode} — hard restart proceeds`,
      );
    }
  }

  // 有活跃任务时推迟重启，避免打断正在跑的 turn。但 forceRestart（deferred 的
  // 5 分钟硬超时兜底）必须能穿透这道守卫：它就是为「等不到空闲也要重启、避免
  // 配置漂移」而存在的，被自己拦下就退化成每 5 分钟空转一轮的死循环
  // （2026-10-09：钉钉 MCP 变更 + 长任务，reason 累加到 `deferred:deferred:…`）。
  if (hasActiveConfigRestartWorkloads() && !options.forceRestart) {
    console.log(`${D()} ──── RESTART DEFERRED (active workloads). reason=${options.reason}`);
    scheduleDeferredGatewayRestart(options.reason);
    return {
      success: true,
      changed: true,
      status,
    };
  }

  if (manager.isGatewaySelfRestartActive()) {
    // Killing the gateway mid self-restart poisons its single-instance lock
    // (empty lock file → 30s of "gateway already running; lock timeout").
    // Park the demand; the gateway-ready callback re-evaluates it.
    const requiresRespawn = !selfRestartSatisfiesSync(options, secretEnvVarsChanged, channelSkipEnvStale);
    pendingSelfRestartReevaluation = {
      reasons: [...(pendingSelfRestartReevaluation?.reasons ?? []), options.reason],
      requiresRespawn: (pendingSelfRestartReevaluation?.requiresRespawn ?? false) || requiresRespawn,
      gatewayPid: pendingSelfRestartReevaluation?.gatewayPid ?? manager.getGatewayProcessPid(),
    };
    console.log(
      `${D()} ──── RESTART PARKED (gateway self-restart in progress). reason=${options.reason}, requiresRespawn=${requiresRespawn}`,
    );
    recordGatewayConnectionEvent('intentional-stop-parked', {
      reason: options.reason,
      requiresRespawn,
    });
    return {
      success: true,
      changed: true,
      status,
    };
  }

  if (isQuitting || isDataMigrationRestoreInProgress) {
    return { success: false, changed: true, status: manager.getStatus() };
  }
  // 刀4(硬重启风暴去重)：从 SIGTERM 到 F4 last-good 验证完成整段持锁。持锁期间
  // getModels 的 model-sync 调度跳过本轮（见 getModels 处的 storm-skip），防止
  // 上一趟快照还没重锚、第二趟又整进程 kill 的 16s 双杀（2026-09-10 13:44 实录）。
  // finally 释放：重启失败绝不能把锁卡死饿死后续 model-sync。
  return withHardRestartGate(options.reason, async () => {
    // [W1-3 预期中断取证] 回调第一行同步写：config-sync 硬重启要杀网关了，留下
    // 时间与原因。必须先于 disconnectGatewayClient——之后的任何一步都可能撞上
    // 硬超时强杀，先写先留痕。fail-open：取证写失败不阻断硬重启本体。
    try {
      recordExpectedInterruption(getStore().getDatabase(), {
        atMs: Date.now(),
        cause: 'config-sync-restart',
        trigger: options.reason,
        gatewaySpawnedAtMs: manager.getGatewaySpawnedAt(),
      });
    } catch (error) {
      console.warn('[Main] expected-interruption ledger write failed (forensics only, restart continues):', error);
    }
    console.log(
      `${D()} ──── HARD RESTART EXECUTING. reason=${options.reason}, phase=${status.phase}, port=${status.message?.match(/loopback:(\d+)/)?.[1] ?? 'unknown'}`,
    );
    if (openClawRuntimeAdapter) {
      // turnErrorReason 必须含 "service restart" 字样（coworkErrorClassify:1108）
      // 才能归到 coworkErrorServiceRestart。被杀轮的用户看到「AI 引擎正在重启，
      // 请稍后重试。」而不是谎报的「连接中断」（2026-11-19 诊断包 8b2fcae9 定案）。
      openClawRuntimeAdapter.disconnectGatewayClient({
        turnErrorReason: 'OpenClaw gateway service restart (config update)',
      });
    }

    recordGatewayConnectionEvent('intentional-stop', {
      kind: 'config-sync-hard-restart',
      reason: options.reason,
    });
    const restarted = await manager.restartGateway(`config-sync:${options.reason}`);
    if (restarted.phase !== 'running') {
      return {
        success: false,
        changed: true,
        status: restarted,
        error: restarted.message || 'Failed to restart OpenClaw gateway after config sync.',
      };
    }
    if (
      options.expectedServerModelIds
      && !isGatewayServingServerModels(options.expectedServerModelIds)
    ) {
      // F4(重启死循环修复)：stopGateway+startGateway 一返回就立即判 last-good，
      // 必然误判——OpenClaw 网关完整启动要数秒，last-good 往往是 spawn 之后才落盘的。
      // 立即判 false → 下方成功路径(见"F2 快照锚定")不执行 → 快照不更新 → 下一轮
      // getModels 又判"模型变了" → 再硬重启，形成死循环(9s 一轮，见 2026-08-27 主日志
      // server-models-restored)。这里轮询等到网关真正能服务这些模型，超时才真正判失败。
      //
      // 判据已从"只认 last-good 落盘"放宽为 isGatewayServingServerModels（2026-10-29）：
      // 慢机上 last-good 会被 ready 之后的技能过滤等活拖上几分钟，只看它就等于把
      // "快照写得慢"误判成"配置没生效"。网关 running 且读的就是这份配置，同样成立。
      const verifyDeadline = Date.now() + GATEWAY_LAST_GOOD_VERIFY_TIMEOUT_MS;
      let servedOk = isGatewayServingServerModels(options.expectedServerModelIds);
      while (!servedOk && Date.now() < verifyDeadline) {
        await sleep(GATEWAY_LAST_GOOD_VERIFY_INTERVAL_MS);
        servedOk = isGatewayServingServerModels(options.expectedServerModelIds);
      }
      if (!servedOk) {
        return {
          success: false,
          changed: true,
          status: restarted,
          error: 'OpenClaw gateway started without the latest server model allowlist.',
        };
      }
    }
    // F2：硬重启真正成功完成 → 记下已生效的预期模型清单快照。这样下一轮 getModels
    // 能确认"内容与上次生效一致"，不再因 mtime/结构误判而重复整进程重启。
    lastSyncedServerModelSnapshot = {
      serverModelIds: options.expectedServerModelIds ? [...options.expectedServerModelIds].sort() : [],
      appliedAt: Date.now(),
    };
    return {
      success: true,
      changed: true,
      status: restarted,
    };
  });
};

/**
 * 让 MCP bridge（主进程内的 loopback HTTP server）先就绪。
 *
 * 谁必须调它：**任何会把 bridge 回调 URL 写进 openclaw.json 的同步**，以及
 * **任何可能绕过启动序列直接让 gateway 跑起来的早退路径**。`syncOpenClawConfig`
 * 入口已经统一调过一次（见那里的长注释），这里提供同一个幂等的函数给
 * `ensureOpenClawRunningForCowork` 的早退分支用。
 *
 * 背景（2026-09-26 定位「NextWork 外观定制套件工具不可用」）：openclaw.json 里
 * ask-user-question / lobster-media-generation / nextwork-web-search 的
 * `config.callbackUrl` 由 `getMcpRuntime().getXxxCallbackUrl()` 提供，而那个
 * server 是**主进程内**的 HTTP server。任何早于它启动的同步都会写出缺 config 的
 * 空壳条目，引擎加载插件时 register 里 `if (!callbackUrl || !secret) return;`
 * 早退、工具**整体**从工具面消失（实测：模型 tool_search 全库找不到
 * `lobsterai_skin_manage` / `nextclaw_image_generate`，皮肤套件因此彻底不可用）。
 *
 * 启动路径上此前只修过 bootstrap（2672 行先起 bridge 再 sync），但
 * `syncOpenClawConfig` 有 40+ 个调用点，其中 initApp 里 `reason: 'startup'`
 * 那次（createWindow 之后、ensureOpenClawRunningForCowork 之前）就排在 bridge
 * 前面。一旦它写出的坏 config 被某个抢先启动的 gateway 读到（渲染层
 * ChannelSync 的 `channel-sync-ensure-ready` 会抢跑 startGateway），坏配置就留在
 * 盘上：`ensureOpenClawRunningForCowork` 看到 phase 已是 running/starting 会直接
 * 早退，连 bridge 也就不会再启动，于是**永久不可用**。本机 2026-09-24 19:44 那次
 * 启动的日志完整复现了这条链：19:44:58 registered（gateway 读到的还是上一轮的好
 * config）→ 19:44:56 `reason=startup` 的同步写坏 → 19:45:17 / 19:45:19
 * `skipped: callbackUrl or secret not configured`。
 *
 * 幂等且廉价：`McpRuntime.startAskUserServer()` 开头 `if (bridgeServer?.port) return;`。
 */
const ensureMcpBridgeStarted = async (reason: string): Promise<void> => {
  try {
    await startAskUserServer();
  } catch (error) {
    // 失败不阻断调用方：openclawConfigSync 侧会保留已有 config
    // （见 pluginEntryWithDefault），不会因此把盘上的好配置打坏。
    console.error(`[OpenClaw] ${reason}: MCP bridge startup failed (non-fatal):`, error);
  }
};

const syncOpenClawConfig = async (
  options: SyncOpenClawConfigOptions = { reason: 'unknown' },
): Promise<SyncOpenClawConfigResult> => {
  // 引擎正在启动时不写 openclaw.json（2026-12-01）：引擎启动途中发现配置变了会
  // 直接退出重试，把这次启动作废。欠下的同步等引擎离开 starting 后重放。
  // ⚠️ 必须排在下面 `++openClawConfigApplyGeneration` / `trackConfigSync` **之前**：
  // 延后的调用不能占用串行队列与屏障，否则「有同步在飞」的状态会一直挂着，
  // 所有会话发消息都要白等屏障超时（2026-10-09 那次「整个产品变只读」的形态）。
  // 返回 success:true 对只判断「有没有出错」的调用方是安全的——真正依赖盘上内容的
  // 逻辑都在 _syncOpenClawConfigImpl 内部，这里根本没进去。但盘上确实还没更新，
  // 所以带 `deferred:true`：会推进本地锚点的调用方（IM 指纹）据此不推进。
  if (shouldDeferConfigSyncForGatewayStartup(getOpenClawEngineManager().getStatus().phase)) {
    console.log(
      `${gwDiagTs()} ──── syncOpenClawConfig DEFERRED reason=${options.reason} (gateway starting; will replay once it leaves the starting phase)`,
    );
    openClawConfigSyncDeferral.defer(options.reason, options);
    return { success: true, changed: false, deferred: true };
  }
  const generation = ++openClawConfigApplyGeneration;
  const startAfterPrevious = openClawConfigApplyQueue.catch(() => {});
  const restartRequired =
    options.restartGatewayIfRunning === true
    || options.expectedImpact === OpenClawConfigImpact.Restart;
  // 登记到 configSyncGate：turn 起跑前会等这次同步（写文件 + config.set 热投递）
  // 收敛，免得投递的 reload 换代掉正在起跑的 turn（0926 22:59 那次 supersede）。
  // 见 src/main/libs/configSyncGate.ts 文件头。登记不改 await 语义。
  const resultPromise = trackConfigSync(
    startAfterPrevious
      .then(() => ensureMcpBridgeStarted('config sync'))
      .then(() => _syncOpenClawConfigImpl(options)),
  );
  const barrierPromise = resultPromise.then((result) => {
    if (!result.success) {
      throw new Error(result.error || 'OpenClaw config sync failed.');
    }
  });
  barrierPromise.catch(() => {
    // The awaiter will surface the error when a user action is blocked by this barrier.
  });

  openClawConfigApplyState = {
    reason: options.reason,
    startedAt: Date.now(),
    restartRequired,
    promise: barrierPromise,
  };

  openClawConfigApplyQueue = resultPromise.then(
    (): void => undefined,
    (): void => undefined,
  );

  try {
    const result = await resultPromise;
    // 同步成功 = 磁盘上的 config 已经等于"我们想要的样子"，把已知状态推进到当下。
    // 这是打断 openClawGatewayStartedBeforeConfigWrite 自激循环的关键一步：不重新锚定的话，
    // 本次同步写下的 config mtime 会让下一轮判据继续为真，于是每 9 秒再来一轮
    // （完整机制与实测代价见 openClawLastConfigSyncedAt 的注释）。
    // ⚠️ 只在 success 时更新。失败还更新会把真正的 stale 掩盖掉，引擎拿着旧配置一直跑。
    if (result.success) {
      openClawLastConfigSyncedAt = Date.now();
    }
    return result;
  } catch (error) {
    return {
      success: false,
      changed: false,
      error: error instanceof Error ? error.message : 'OpenClaw config sync failed.',
    };
  } finally {
    if (generation === openClawConfigApplyGeneration) {
      openClawConfigApplyState = null;
    }
  }
};

// The gateway client reconnected — any self-restart has settled. Resolve the
// parked restart demand: a same-pid (in-process) restart already loaded the
// on-disk config, so only env-var style demands still need a real respawn.
// A changed pid means the process was respawned with fresh env anyway.
const handleGatewaySelfRestartSettled = () => {
  const manager = getOpenClawEngineManager();
  manager.clearGatewaySelfRestart();
  const pending = pendingSelfRestartReevaluation;
  if (!pending) {
    return;
  }
  pendingSelfRestartReevaluation = null;
  const currentPid = manager.getGatewayProcessPid();
  const respawned = pending.gatewayPid != null && currentPid != null && currentPid !== pending.gatewayPid;
  if (pending.requiresRespawn && !respawned) {
    console.log(
      `${gwDiagTs()} parked restart still required after gateway self-restart (reasons: ${pending.reasons.join(', ')}); executing now`,
    );
    void syncOpenClawConfig({
      reason: `self-restart-reevaluate:${pending.reasons[0]}`,
      restartGatewayIfRunning: true,
    });
    return;
  }
  console.log(
    `${gwDiagTs()} parked restart satisfied by gateway self-restart (reasons: ${pending.reasons.join(', ')}, respawned=${respawned})`,
  );
};

/**
 * App 侧的 gateway turn 预热已于 2026-09-24 停用（原「刀3」那套）。
 *
 * 原设计：gateway ready 后延迟 4s，向「最近使用的 main-agent 会话」发一个隐藏
 * 的 'ping'，指望引擎把三段冷准备（skill snapshot / MCP bundle / 插件元数据，
 * 合计约 2s）热起来；中途重启（generation > 1）时重置一次性闩锁让新进程再热
 * 一轮，首启则由 engineManager 给引擎设 OPENCLAW_SKIP_STARTUP_MODEL_PREWARM
 * 让出这条路（那个开关是引擎启动侧的，不受本改动影响，照旧）。
 *
 * 停用原因（docs/NextWork引擎升级补充测试问题清单-开发反馈版-2026-09-23.md
 * 的 ISSUE-03 已定案，其处理方向与本次改动一致）：
 *   1. 它借用户的**真实会话**当探针 —— 引擎把 'ping' 当成"继续上一个任务"
 *      接着往下执行，表现为"几天前发过消息的那条（置顶/第一条）对话，每次
 *      启动都自动跑一遍"。客户端退休挡不住引擎侧那条 run，详见
 *      OpenClawRuntimeAdapter.isPrewarmTurnActive 上的说明。
 *   2. 收益很窄：只在"重启后 4s 内马上发消息"的窗口里省约 1.4s；而且它固定
 *      打 main agent，用户若在数字员工会话里说话就完全白热。
 *   3. 引擎侧本来就有正规预热（server-startup-handler-prewarm /
 *      server-startup-context-cache-prewarm / system-ca-warmup），要补也该走
 *      那边，而不是 app 侧发假消息。连带影响：首启第一轮回到"该冷就冷"，
 *      这是停用的既定代价。
 *
 * 要恢复预热，必须先做出一个**不出现在会话列表里**的专用探针会话，再在这里
 * 重新挂调度 —— 绝不能退回"取用户第一条会话"。
 */

type OpenClawGatewayRepairResult = {
  success: boolean;
  status?: OpenClawEngineStatus;
  originalPath: string;
  backupPath?: string;
  error?: string;
  errorCode?: OpenClawGatewayRepairErrorCode;
  recoverable?: boolean;
};

let openClawGatewayRepairPromise: Promise<OpenClawGatewayRepairResult> | null = null;

const isOpenClawGatewayRepairSuccess = (status: OpenClawEngineStatus): boolean => {
  return status.phase === 'running' || status.phase === 'ready';
};

const buildOpenClawRepairBusyResult = (
  originalPath: string,
  status: OpenClawEngineStatus,
): OpenClawGatewayRepairResult | null => {
  const busyError = getOpenClawGatewayRepairBusyError(hasActiveGatewayWorkloads());
  if (!busyError) {
    return null;
  }
  return {
    success: false,
    status,
    originalPath,
    error: busyError,
    errorCode: OpenClawGatewayRepairErrorCode.Busy,
    recoverable: true,
  };
};

const repairOpenClawGatewayState = (): Promise<OpenClawGatewayRepairResult> => {
  if (openClawGatewayRepairPromise) {
    console.log('[OpenClawRepair] repair already in progress, joining existing request.');
    return openClawGatewayRepairPromise;
  }

  let promise: Promise<OpenClawGatewayRepairResult>;
  promise = (async (): Promise<OpenClawGatewayRepairResult> => {
    const manager = getOpenClawEngineManager();
    const originalPath = manager.getConfigPath();

    const initialBusyResult = buildOpenClawRepairBusyResult(originalPath, manager.getStatus());
    if (initialBusyResult) {
      console.warn('[OpenClawRepair] repair was blocked because gateway work is still running.');
      return initialBusyResult;
    }

    // 同族出口（见 SyncOpenClawConfigOptions 的 2026-10-09 说明）：repair 本就要
    // 停网关重建再启动，完全覆盖 deferred 的意图，不该被它拦成 ConfigApplyPending
    // 让用户看到一个与「修复」无关的「OpenClaw is applying MCP configuration」。
    const pendingApplyStatus = await waitForOpenClawConfigApply('manual OpenClaw repair', {
      ignoreDeferredRestart: true,
    });
    if (pendingApplyStatus) {
      console.warn('[OpenClawRepair] repair was blocked while configuration changes are still applying.');
      return {
        success: false,
        status: pendingApplyStatus,
        originalPath,
        error: pendingApplyStatus.message || 'OpenClaw is still applying configuration changes.',
        errorCode: OpenClawGatewayRepairErrorCode.ConfigApplyPending,
        recoverable: true,
      };
    }

    const postApplyBusyResult = buildOpenClawRepairBusyResult(originalPath, manager.getStatus());
    if (postApplyBusyResult) {
      console.warn('[OpenClawRepair] repair was blocked because gateway work started during the check.');
      return postApplyBusyResult;
    }

    if (openClawBootstrapPromise) {
      console.log('[OpenClawRepair] waiting for the current OpenClaw startup attempt to finish.');
      await openClawBootstrapPromise.catch((error: unknown): null => {
        console.warn('[OpenClawRepair] existing startup attempt failed before repair:', error);
        return null;
      });
    }

    const postBootstrapBusyResult = buildOpenClawRepairBusyResult(originalPath, manager.getStatus());
    if (postBootstrapBusyResult) {
      console.warn('[OpenClawRepair] repair was blocked because gateway work started after startup finished.');
      return postBootstrapBusyResult;
    }

    try {
      console.log('[OpenClawRepair] starting gateway state repair.');
      if (openClawRuntimeAdapter) {
        openClawRuntimeAdapter.disconnectGatewayClient();
      }

      // 停网关是为了「清干净再重建」，不是「重启」：restarting:true 会让 manager
      // 写入一个没有对应启动在跑的 phase:'starting' 占位（openclawEngineManager
      // .stopGateway 的 setStatus），而 doStopGateway 见 restarting 就提前 return，
      // status 从此冻在这个 starting 上。紧接着本函数的 bootstrapOpenClawEngine →
      // syncOpenClawConfig 会把 starting 当成「在途启动」，在 waitForGatewayStartup()
      // 上空等到 GATEWAY_BOOT_TIMEOUT_MS(300s) 超时后判非 running → 整个修复恒报
      // 失败，界面上只剩 stopGateway 写入的那句 "Restarting OpenClaw gateway..."
      // （renderer 经 replaceOpenClawBrandText 显示为 "Restarting NextWork gateway..."）。
      // 走普通 stop：generation 递增以取消在途启动、status 落到 ready/not_installed，
      // sync 才能命中「非 running 且非 starting → 跳过硬重启、交给 ensureReady 启动」
      // 这条修复本就该走的路（2026-10-09 用户实录：任务失败后点「开始修复」卡死 5 分钟）。
      await manager.stopGateway();
      const backupResult = backupOpenClawConfig(originalPath);
      if (backupResult.backupPath) {
        console.log(`[OpenClawRepair] backed up OpenClaw config to ${backupResult.backupPath}.`);
      } else {
        console.log('[OpenClawRepair] no OpenClaw config file was present, continuing with regeneration.');
      }

      const status = await bootstrapOpenClawEngine({
        forceReinstall: false,
        reason: 'manual-repair',
      });
      const success = isOpenClawGatewayRepairSuccess(status);
      if (success) {
        console.log('[OpenClawRepair] gateway state repair completed successfully.');
      } else {
        console.warn('[OpenClawRepair] gateway state repair completed but the gateway is not ready.');
      }

      return {
        success,
        status,
        originalPath: backupResult.originalPath,
        backupPath: backupResult.backupPath,
        error: success ? undefined : status.message || '修复后引擎网关重新启动失败。',
      };
    } catch (error) {
      console.error('[OpenClawRepair] gateway state repair failed:', error);
      const message = error instanceof Error ? error.message : '修复引擎网关状态失败。';
      return {
        success: false,
        status: manager.setExternalError(message),
        originalPath,
        error: message,
      };
    }
  })().finally(() => {
    if (openClawGatewayRepairPromise === promise) {
      openClawGatewayRepairPromise = null;
    }
  });

  openClawGatewayRepairPromise = promise;
  return promise;
};

/**
 * 把运行期错误补落成一条 system 消息。
 *
 * 引擎侧有几处错误落库（openclawRuntimeAdapter 的 emit('error') 前一行），但并非
 * 所有失败路径都走到——用户实测：上游把模型关掉后那几轮报错，库里一条 system
 * 都没有。renderer 那边只把错误放进内存（coworkService 的 onStreamError →
 * dispatch(addMessage)），一旦会话消息重载（切模型触发 reconcile、切走再回来、
 * 刷新），内存那条就被库里的历史顶掉——用户看到的就是"报错记录被隐藏了"。
 * 这里兜底写库，任何重载都能读回来。命中已有同文案错误时跳过，不与引擎自己那条重复。
 * 「同文案」只限**同一轮内**（命中的那条之后还没有用户消息）—— 用户点重试又撞同一堵墙
 * 是新的一轮，必须留下记录，见下面 duplicated 的判据（2026-10-12）。
 *
 * 2026-10-09 从 bindCoworkRuntimeForwarder 提到模块级：IPC handler
 *（`cowork:session:start` / `cowork:session:continue`）跑在另一个作用域里，而服务端
 * 模型 gate 拦下的那一轮同样必须留下记录 —— 同一个出口，同一个形态。
 */
const persistCoworkRunErrorMessage = (
  store: ReturnType<typeof getCoworkStore>,
  sessionId: string,
  rawError: string,
): CoworkMessage | null => {
  const errorText = (rawError ?? '').trim();
  if (!errorText) return null;
  try {
    // ⚠️ 必须用 getRecentSessionMessages，**不许换回 getRecentConversationMessages**。
    //
    // 这里要读的是**错误消息**，而错误消息的 type 是 'system'；偏偏
    // getRecentConversationMessages 的 SQL 写死了 `type IN ('user','assistant')`
    //（那是 ChannelSync 比对网关 user/assistant 窗口用的，**也不要改那个方法**），
    // 于是 `message.type !== 'system'` 对返回的每一条都成立 → duplicated 恒为
    // false → 这段去重自写下那天起就没生效过，永远无条件补一条。
    //
    // 2026-09-28 实证（钉钉私聊会话 f1195055）：库里每条错误都成对出现，
    // seq=21/22、32/33、45/46、49/50 四对，**每对相隔仅 4~6ms**：
    //   - 第一条来自 openclawRuntimeAdapter 的 surfaceCronRunFailureMessage
    //    （addMessage 之后紧跟 emit('message') 和 emit('error')），
    //     形态上只有 `{ error }`；
    //   - 第二条就是这里落下的 —— emit('error') 同步回调进来，兜底去重失效，
    //     于是又写了一条。同一失败在界面上落两遍。
    // 用户 2026-09-28 报的就是这个「每条错误落两遍」。
    //
    // ⚠️ 上面「谁带 errorDetail」这层，同一天下午在 f1195055 的 cron 轮上又出了
    // 一组变体（seq 145/147，**相隔 14.3 秒**、中间还夹着一条 assistant 消息 146），
    // 那一组的形态与这里相反：**先落的那条（145，surfaceCronRunFailureMessage）
    // 只有 `{ error }`，后落的（147，handleChatError）才带 errorDetail**。
    // 两条出口的原文形态不同、谁先到也不固定，所以只在 openclawRuntimeAdapter
    // 内部两两去重就够，这里的判据必须**只比归类后的文案**（下面就是），
    // 拿引擎原文去比必然失灵。
    //
    // openclawRuntimeAdapter 那边 2026-09-27 已经因为同一个坑修过一次
    //（surfaceCronRunFailureMessage 的去重从 getRecentConversationMessages 换成
    // getRecentSessionMessages），这里是漏网的同一处，别再改回去。
    const recent = store.getRecentSessionMessages(sessionId, 5);
    const duplicated = recent.some((message, index) => {
      if (message.type !== 'system') return false;
      const metadataError = typeof message.metadata?.error === 'string'
        ? message.metadata.error.trim()
        : '';
      if (metadataError !== errorText && message.content.trim() !== errorText) return false;
      // 命中的那条之后还有**用户消息**，说明这是用户又发起的一轮在报同一件事，
      // 不是同一次失败的第二条出口 —— 必须落一条新的，否则新一轮的失败会被整条吞掉
      //（用户点重试后界面一点提示都没有）。三处错误落库出口同一口径，见
      // openclawRuntimeAdapter 的 findAlreadySurfacedError。
      return !recent.slice(index + 1).some(later => later.type === 'user');
    });
    if (duplicated) return null;
    return store.addMessage(sessionId, {
      type: 'system',
      content: errorText,
      metadata: { error: errorText },
    });
  } catch (error) {
    console.warn('[Cowork] failed to persist run error message:', error);
    return null;
  }
};

const bindCoworkRuntimeForwarder = (): void => {
  if (coworkRuntimeForwarderBound) return;
  const runtime = getCoworkEngineRouter();

  runtime.on('activity', (activity: CoworkActivityEvent) => {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamActivity, activity);
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward activity:', error);
      }
    });
  });

  runtime.on('message', (sessionId: string, message: unknown, beforeMessageId?: string) => {
    const safeMessage = sanitizeCoworkMessageForIpc(message);
    const windows = BrowserWindow.getAllWindows();
    const messageType = typeof message === 'object' && message && 'type' in message
      ? (message as { type?: unknown }).type
      : undefined;
    if (beforeMessageId) {
      console.log('[ThinkingOrder] IPC forwarding with beforeMessageId=', beforeMessageId, 'type=', messageType);
    }
    coworkTrace(sessionId, 'stream.forward', `type=${String(messageType)}`);
    console.log('[CoworkForwarder] forwarding message: sessionId=', sessionId, 'type=', messageType, 'windowCount=', windows.length);
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:message', { sessionId, message: safeMessage, beforeMessageId });
      } catch (error) {
        console.error('Failed to forward cowork message:', error);
      }
    });
  });

  runtime.on(
    'messageUpdate',
    (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
      const safeContent = truncateIpcString(content, IPC_UPDATE_CONTENT_MAX_CHARS);
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send('cowork:stream:messageUpdate', {
            sessionId,
            messageId,
            content: safeContent,
            metadata,
          });
        } catch (error) {
          console.error('Failed to forward cowork message update:', error);
        }
      });
    },
  );

  runtime.on('sessionStatus', (sessionId: string, status: string, inputLocked?: boolean) => {
    // completed → running 回摆（2026-11-13 cron 空产出补跑实测）：那条会话先前
    // 挂着的「已完成」桌面通知已不成立，按会话撤销（用户手动在同一会话续跑
    // 也走这里，语义同样成立——旧完成事实被新运行取代）。
    if (status === 'running') {
      getDesktopNotificationManager().handleSessionResumed(sessionId);
    }
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamSessionStatus, { sessionId, status, inputLocked });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward session status:', error);
      }
    });
  });

  runtime.on('btwResult', (sessionId: string, result: CoworkBtwEntry) => {
    const safeResult: CoworkBtwEntry = {
      ...result,
      sessionId,
      question: truncateIpcString(result.question, COWORK_BTW_EVENT_QUESTION_MAX_CHARS),
      ...(result.answer !== undefined
        ? { answer: truncateIpcString(result.answer, COWORK_BTW_RESULT_MAX_CHARS) }
        : {}),
      ...(result.error !== undefined
        ? { error: truncateIpcString(result.error, IPC_STRING_MAX_CHARS) }
        : {}),
    };
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamBtwResult, {
          sessionId,
          result: safeResult,
        });
      } catch (error) {
        console.error('[CoworkBtw] failed to forward side-question result:', error);
      }
    });
  });

  runtime.on('contextUsageUpdate', (sessionId: string, usage: unknown) => {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:contextUsage', { sessionId, usage });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward context usage:', error);
      }
    });
  });

  runtime.on('goalUpdate', (sessionId: string, goal: unknown) => {
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamGoal, { sessionId, goal });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward goal update:', error);
      }
    });
  });

  runtime.on('contextMaintenance', (sessionId: string, active: boolean) => {
    const windows = BrowserWindow.getAllWindows();
    console.log(
      `[CoworkRuntime] forwarding context maintenance ${active ? 'start' : 'end'} for session ${sessionId} to ${windows.length} windows.`,
    );
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:contextMaintenance', { sessionId, active });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward context maintenance status:', error);
      }
    });
  });

  runtime.on('permissionRequest', (sessionId: string, request: unknown) => {
    if (runtime.getSessionConfirmationMode(sessionId) === 'text') {
      return;
    }
    const safeRequest = sanitizePermissionRequestForIpc(request);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send('cowork:stream:permission', { sessionId, request: safeRequest });
      } catch (error) {
        console.error('Failed to forward cowork permission request:', error);
      }
    });
    const { requestId, toolName } = (request ?? {}) as { requestId?: unknown; toolName?: unknown };
    if (typeof requestId === 'string' && requestId) {
      getDesktopNotificationManager().handlePermissionRequest(sessionId, {
        requestId,
        toolName: typeof toolName === 'string' ? toolName : '',
      });
    }
  });

  runtime.on('permissionResolved', (_sessionId: string, requestId: string) => {
    getDesktopNotificationManager().handlePermissionResolved(requestId);
  });

  runtime.on('sessionStopped', (sessionId: string) => {
    getDesktopNotificationManager().handleSessionStopped(sessionId);
  });

  runtime.on('complete', (sessionId: string, claudeSessionId: string | null) => {
    mediaSelectionBySession.delete(sessionId);
    skinRuntimeController?.handleRuntimeComplete(sessionId);
    mediaReferencesBySession.delete(sessionId);
    getDesktopNotificationManager().handleComplete(sessionId);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      win.webContents.send('cowork:stream:complete', { sessionId, claudeSessionId });
    });
    // If this session used a server model, notify renderer to refresh quota.
    try {
      if (shouldRefreshServerQuotaForSession(sessionId)) {
        const windows = BrowserWindow.getAllWindows();
        windows.forEach(win => {
          if (win.isDestroyed()) return;
          win.webContents.send(AuthIpcChannel.QuotaChanged);
        });
      }
    } catch {
      // ignore
    }
  });

  runtime.on('error', (sessionId: string, error: string) => {
    mediaSelectionBySession.delete(sessionId);
    skinRuntimeController?.handleRuntimeError(sessionId);
    mediaReferencesBySession.delete(sessionId);
    // Mark session as error in store so the .catch() fallback can detect duplicates.
    let persistedError: CoworkMessage | null = null;
    try {
      const store = getCoworkStore();
      store.updateSession(sessionId, { status: 'error' });
      persistedError = persistCoworkRunErrorMessage(store, sessionId, error);
    } catch {
      /* ignore */
    }
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      // 先推这条已落库的错误消息（带库里真实 id），再推 error 事件：renderer 的
      // onStreamError 有同文案去重（hasRecentMatchingErrorMessage），看到它就不会
      // 再补一条只在内存里的重复消息。
      if (persistedError) {
        try {
          win.webContents.send('cowork:stream:message', {
            sessionId,
            message: sanitizeCoworkMessageForIpc(persistedError),
          });
        } catch (sendError) {
          console.error('Failed to forward persisted cowork error message:', sendError);
        }
      }
      win.webContents.send('cowork:stream:error', { sessionId, error });
      // 补状态广播（2026-11-10「什么是星枢」定案）：runtime 的 error 出口有 16 处
      // 只 emit('error') 不 emitSessionStatus —— renderer 左侧任务列表的红叉只认
      // StreamSessionStatus 事件，不认这条流错误。这里兜底补推一次 error 状态，
      // 上面那些出口就全部覆盖到了；updateSessionStatus 对已是 error 的行是
      // no-op（不重排），对运行中的行则当场点亮红叉。放在 stream:error 之后：
      // renderer 的 onStreamError（showStreamFailure）本身也会写一次 error，
      // 谁先到都收敛到同一终态。
      try {
        win.webContents.send(CoworkIpcChannel.StreamSessionStatus, {
          sessionId,
          status: 'error',
        });
      } catch (sendError) {
        console.error('[CoworkRuntime] failed to forward error session status:', sendError);
      }
    });
  });

  coworkRuntimeForwarderBound = true;
};

// Live catalog snapshot for the auto-failover candidate filter (an empty
// catalog means "no snapshot" → the chain runs unfiltered). Module-level on
// purpose: both the runtime adapter hook and the pre-run gate helper (in the
// auth closure below) must see the SAME availability view.
const getAutoFailoverAvailableModelIds = (): ReadonlySet<string> | null => {
  const models = getAllServerModelMetadata();
  return models.length ? new Set(models.map(model => model.modelId)) : null;
};

// ─────────────────────────────────────────────────────────────────────────
// Medium 轮主力池（2026-11-16 自 model_router 移植）：group=2 主力 ∪ group=1
// 极速。为什么并上 group=1：平台 group=2 只有 4 个模型，glm-5.1 在 8/9 维度
// 池内最高——「按类别」退化成恒选；极速档里的 deepseek-v4-flash-0731
// （reasoning 79.7 / knowledge 61.2 / math 80.0）纳入后三维度才分化。
// 为什么排除 group=3：顶级留给 complex 轮的 strong 链（升档语义）。
// 实时数据源：与 getAutoFailoverAvailableModelIds 同一次快照，两个视图永不
// 打架。池空（平台没配 group）→ 空数组，medium 不换模型。
// ─────────────────────────────────────────────────────────────────────────
let mediumPoolLogged = false;

const getMediumPoolModelIds = (): readonly string[] => {
  const pool = getAllServerModelMetadata()
    .filter(model => isMediumPoolGroup(model.group))
    .map(model => model.modelId);
  // 诊断：medium 池是「平台 group 数据」与「medium 路由」之间的唯一接点，
  // 池为空 = 平台没配 group（medium 不换模型，安全回退）。首次解析时打一行。
  if (!mediumPoolLogged) {
    mediumPoolLogged = true;
    console.log(`[CoworkDirect] medium-pool resolved: ${pool.length} models (group=2|1)${pool.length ? ` → ${pool.join(', ')}` : ' — medium route disabled (empty pool)'}`);
  }
  return pool;
};

// Live image-capable catalog for the auto vision route (2026-09-22: an auto
// turn carrying images must run on a model that can actually see them, see
// resolveVisionCapableModel). Derived from the SAME metadata call as the
// snapshot above so the two views never disagree. Two filters, both reusing
// existing capability code:
// - resolveServerModelSupportsImage re-applies the text-only reverse
//   whitelist (qwen3.7-max is tagged 可读图 server-side yet 400s on any image
//   — the 2026-09-20 incident) plus the known-vision fallback. The cache
//   written by the renderer getModels path does not apply either, so this is
//   not redundant with the cached flag.
// - modelType !== 2 (plus the isDefaultImage flag, the same pair both catalog
//   mappers use) drops image GENERATION models, which they mark supportsImage
//   for. Drawing an image and reading one are different abilities — the live
//   catalog confirms it: seedream / g-image / qwen-image / wan all carry an
//   engine-side image input.
// Catalog order is preserved here; the resolver re-orders by candidate chain.
const getVisionCapableModelIds = (): string[] | null => {
  const ids = getAllServerModelMetadata()
    .filter(model => model.modelType !== 2
      && model.isDefaultImage !== 1
      && resolveServerModelSupportsImage(model.modelId, model.supportsImage === true))
    .map(model => model.modelId)
    .filter(Boolean);
  return ids.length ? ids : null;
};

const getCoworkEngineRouter = () => {
  if (!coworkEngineRouter) {
    if (!openClawRuntimeAdapter) {
      openClawRuntimeAdapter = new OpenClawRuntimeAdapter(
        getCoworkStore(),
        getOpenClawEngineManager(),
        {
          normalizeModelRef: normalizeOpenClawModelRef,
          getAutoFailoverAvailableModelIds: () => getAutoFailoverAvailableModelIds(),
          // Medium 轮主力池（2026-11-16 自 model_router 移植）：与
          // getAutoFailoverAvailableModelIds 同一次 getAllServerModelMetadata 快照。
          getMediumPoolModelIds: () => getMediumPoolModelIds(),
          getVisionCapableModelIds: () => getVisionCapableModelIds(),
          // 【1112】cron 轮的消息模型标签取任务钉住的模型（payload.model），
          // 不取会话/agent 默认 —— 两者是两条不相干的取值链，混用会让同一轮先
          // 显示 agent 默认、再被 cron-history-reconcile 改成引擎真值。见
          // OpenClawRuntimeAdapterOptions.getCronJobModelRef。
          getCronJobModelRef: (jobId: string) => getCronJobService().getJobModelSync(jobId),
          isWidgetRenderDelegated: () => (
            Boolean(getMcpRuntime().getWidgetRenderCallbackUrl())
            && hasBundledOpenClawExtension('nextwork-widget-renderer')
          ),
          onGatewayClientReady: () => {
            const replay = trackConfigSync(openClawConfigApplyQueue.then(() => {
              const manager = getOpenClawEngineManager();
              return flushPendingOpenClawConfigDelivery(manager.getConfigPath(), manager.getStatus().phase);
            }));
            openClawConfigApplyQueue = replay.then(
              (): void => undefined,
              (error): void => { console.error('[ConfigDelivery] Startup replay failed:', error); },
            );
            getCronJobService().notifyGatewayReady();
            handleGatewaySelfRestartSettled();
            setTimeout(() => {
              void refreshSkillCatalogFromGateway('gateway-ready');
            }, 0);
          },
          onBrowserToolEvent: event => {
            const displayMode = normalizeBrowserWebAccessConfig(
              getStore().get<AppConfigSettings>('app_config')?.browserWebAccess,
            ).displayMode;
            if (displayMode === BrowserDisplayMode.InApp) {
              getAgentBrowserHost().handleToolEvent(event);
            }
          },
          // Automatic (online two-stage) skill routing: the adapter shortlists
          // candidates from the enabled skill index, then routes to one skill.
          // Use the same deduplicated catalog that is written to INDEX.md.
          // This keeps automatic routing aware of OpenClaw-only skills as
          // well as local, user-installed, and marketplace skills.
          getEnabledSkillIndex: () => getSkillManager().getSkillCatalogIndexEntries(),
          // Phase 4 只读期（2026-10-03）：与技能索引同批下发给分类器的插件目录。
          // 实例**必须复用** —— listPluginIndexSync 的 5 秒缓存是实例级的，每次现
          // new 一个 PluginManager 会让缓存永不命中，退化成每轮对每个插件各做一次
          // fs.readFileSync。闭包捕获一个实例即可（构造本身只是存下 store 引用）。
          getEnabledPluginIndex: (() => {
            let manager: PluginManager | null = null;
            return () => (manager ??= new PluginManager(getCoworkStore())).listPluginIndexSync();
          })(),
          resolveSkillFilterKeys: skillIds => getSkillManager().resolveSkillKeys(skillIds),
          // 2026-11-24 文字点名技能仲裁：prompt 里点名技能（键名/nameZh）的识别候选
          // 集（见 namedSkillArbiter）。listSkills 含加密技能（元数据已解密读取，
          // skillKey/nameZh 可用），点名匹配只碰名字不碰正文。
          getNamedSkillCandidates: () => getSkillManager().listSkills().map(skill => ({
            skillKey: skill.skillKey,
            name: skill.name,
            nameZh: skill.nameZh,
          })),
          getSkillCatalogEntryCount: () => getSkillManager().getSkillCatalogEntryCount(),
          getSkillCatalogSkillKeys: () => getSkillManager().getSkillCatalogSkillKeys(),
          // 11-12 技能静态加密:加密技能目录名(运行步骤 read 结果遮蔽判据;
          // listSkills 走技能目录扫描+解密读,加密记录的 skillPath 目录名即判据)。
          getEncryptedSkillDirNames: () => getSkillManager()
            .listSkills()
            .filter(skill => skill.encrypted === true)
            .map(skill => path.basename(path.dirname(skill.skillPath))),
        },
        new SubagentRunStore(getStore().getDatabase()),
        new SubagentMessageStore(getStore().getDatabase()),
      );
      // Wire up channel session sync for IM conversations via OpenClaw
      try {
        const imManager = getIMGatewayManager();
        const imStore = imManager.getIMStore();
        if (imStore) {
          const channelSessionSync = new OpenClawChannelSessionSync({
            coworkStore: getCoworkStore(),
            imStore,
            getDefaultCwd: (agentId?: string) =>
              resolveAgentDefaultWorkingDirectory(agentId) || os.homedir(),
            resolveJobName: jobId => getCronJobService().getJobNameSync(jobId),
            resolveJobDelivery: jobId => getCronJobService().getJobDeliverySync(jobId),
            // 微信重扫码换绑后插件会删掉旧 bot 账号：新账号与同一 peer 的会话
            // 接管旧会话，避免左侧同一个人多出一条「[微信] 私聊」。数据源与
            // scheduledTask 的换绑对账同口径（引擎 state 目录 accounts.json）。
            isWeixinAccountLive: (accountId: string) => {
              try {
                const stateDir = getOpenClawEngineManager().getStateDir();
                const indexPath = path.join(stateDir, 'openclaw-weixin', 'accounts.json');
                const parsedIndex: unknown = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
                if (!Array.isArray(parsedIndex)) return null;
                const wanted = accountId.trim().toLowerCase();
                return parsedIndex.some(
                  id => typeof id === 'string' && id.trim().toLowerCase() === wanted,
                );
              } catch {
                return null;
              }
            },
            // 切换 cron 投递渠道时旧会话被 reclaim 删除 —— 主进程发起的写入要
            // 自己推 `cowork:sessions:changed`（渲染侧列表唯一的刷新入口），
            // 否则侧边栏留着死条目、点进去 not found（2026-11-09 现场）。
            notifySessionsRemoved: (sessionIds: string[]) => {
              for (const win of BrowserWindow.getAllWindows()) {
                if (!win.isDestroyed()) {
                  win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds });
                }
              }
            },
          });
          openClawRuntimeAdapter.setChannelSessionSync(channelSessionSync);
        }
      } catch (error) {
        console.warn('[Main] Failed to set up channel session sync:', error);
      }
      // 2026-11-10 agent-missing 自动恢复注入：chat.send 被引擎以
      // `Agent "…" no longer exists in configuration` 拒时（分身配置写盘成功但
      // 网关 watcher 没拾起 + 硬重启被限速，盘上有内存无 —— 11-09/11-10 两诊断
      // 包定案），adapter 调这里把盘上 openclaw.json 再走一次 config.set 热投递，
      // 确认后原参重发一次。与 _syncOpenClawConfigImpl 的热投递同一条通道、
      // 同一份 readConfigFile（读到的是最新盘上内容）。详见
      // openclawRuntimeAdapter 里 tryRecoverChatSendAfterAgentMissing 的注释。
      openClawRuntimeAdapter.setConfigRedeliveryDelegate(() => {
        const manager = getOpenClawEngineManager();
        return deliverOpenClawConfigToGateway({
          reason: 'agent-missing-recovery',
          gatewayPhase: manager.getStatus().phase,
          readConfigFile: () => fs.readFileSync(manager.getConfigPath(), 'utf8'),
          configPath: manager.getConfigPath(),
          ensureRpcClient: async () => (
            openClawRuntimeAdapter ? openClawRuntimeAdapter.ensureGatewayRpcClient() : null
          ),
          scheduleDeferredRestart: scheduleDeferredGatewayRestart,
        });
      });
      // 2026-11-12 cron 空产出补跑注入：无人值守 run 静默完成（模型交白卷、引擎报
      // 成功）时 adapter 调这里把 job 原样再跑一轮。与超时重试（BUG-004）同一个
      // runJob 入口、同一语义：同模型补跑，不换模型（换模型链路已于 11-12 整体删除）。
      openClawRuntimeAdapter.setCronEmptyRunRetryDelegate(async jobId => {
        try {
          await getCronJobService().runJob(jobId);
          console.log(
            `[CronRunStatus] re-ran job ${jobId} after a silent empty run (same model).`,
          );
          return true;
        } catch (error) {
          console.warn(`[CronRunStatus] empty-run re-run failed for job ${jobId}:`, error);
          return false;
        }
      });
    }
    coworkEngineRouter = new CoworkEngineRouter({
      getCurrentEngine: resolveCoworkAgentEngine,
      openclawRuntime: openClawRuntimeAdapter,
    });
  }
  return coworkEngineRouter;
};

let coworkTempJanitor: CoworkTempJanitor | null = null;

const getCoworkTempJanitor = (): CoworkTempJanitor => {
  if (!coworkTempJanitor) {
    coworkTempJanitor = createCoworkTempJanitor({
      listAllCwds: () => getCoworkStore().listRecentSessionCwds(0),
      listActiveCwds: () => {
        try {
          const activeSessionIds = getCoworkEngineRouter().getActiveSessionIds();
          return getCoworkStore().listSessionCwds(activeSessionIds);
        } catch (error) {
          console.warn('[CoworkTempJanitor] failed to resolve active session cwds:', error);
          return [];
        }
      },
    });
  }
  return coworkTempJanitor;
};

const getDesktopNotificationManager = (): DesktopNotificationManager => {
  if (!desktopNotificationManager) {
    desktopNotificationManager = new DesktopNotificationManager({
      getWindow: () => mainWindow,
      getNotificationIconPath,
      getNotificationSettings: () =>
        getStore().get<AppConfigSettings>('app_config')?.notificationSettings,
      getSessionTitle: (sessionId: string) => {
        try {
          return getCoworkStore().getSession(sessionId, 0)?.title ?? null;
        } catch {
          return null;
        }
      },
      focusMainWindow: focusMainWindowForReason,
      openSession: (sessionId: string) => {
        const targetWindow = mainWindow && !mainWindow.isDestroyed()
          ? mainWindow
          : ensureMainWindowForReason?.('desktop notification') ?? null;
        if (!targetWindow || targetWindow.isDestroyed()) {
          console.warn(`[DesktopNotification] could not open session ${sessionId} because no main window was available`);
          return;
        }

        pendingOpenSessionFromNotificationId = sessionId;
        if (targetWindow.webContents.isLoadingMainFrame()) {
          targetWindow.webContents.once('did-finish-load', flushOpenSessionFromNotification);
          return;
        }

        flushOpenSessionFromNotification();
      },
      updateTrayReminder: (count: number, onClick?: () => void) => {
        updateTrayReminder(() => isQuitting ? null : mainWindow, { count, onClick });
      },
    });
  }
  return desktopNotificationManager;
};

const getSkillManager = () => {
  if (!skillManager) {
    // 1118（自进化 S5）：市场更新融合回调——SkillManager 融合段（mergeMarketWithMarketPackage）
    // 经这里调引擎网关 skills.proposals.mergeMarket。SkillManager 保持零引擎依赖可单测。
    // 返回 null = 引擎/网关不可达（连不上/未就绪），SkillManager 侧按「引擎未就绪，无法融合」
    // 报给用户（失败语义不含静默跳过）。
    skillManager = new SkillManager(getStore, async (skillKey, marketContent) => {
      try {
        const adapter = openClawRuntimeAdapter;
        if (!adapter) return null;
        await adapter.connectGatewayIfNeeded();
        const client = adapter.getGatewayClient();
        if (!client) return null;
        const result = await client.request<{
          status: 'ok' | 'error';
          mergedContent?: string;
          error?: string;
        }>(
          'skills.proposals.mergeMarket',
          { agentId: AgentId.Main, skillKey, marketContent },
          { timeoutMs: 6 * 60_000 },
        );
        if (result.status === 'error') {
          return { error: result.error ?? '技能融合失败' };
        }
        if (!result.mergedContent) {
          return { error: '技能融合失败：引擎未返回融合结果' };
        }
        return { mergedContent: result.mergedContent };
      } catch (error) {
        console.warn('[SkillUpgrade][S5] mergeMarket gateway call failed:', error);
        return { error: error instanceof Error ? error.message : String(error) };
      }
    });
  }
  return skillManager;
};

let skillCatalogRefreshPromise: Promise<void> | null = null;

const refreshSkillCatalogFromGateway = (reason: string): Promise<void> => {
  if (skillCatalogRefreshPromise) return skillCatalogRefreshPromise;
  skillCatalogRefreshPromise = (async () => {
    try {
      const adapter = openClawRuntimeAdapter;
      if (!adapter) return;
      await adapter.connectGatewayIfNeeded();
      const client = adapter.getGatewayClient();
      if (!client) return;
      const report = await client.request<{ skills: OpenClawSkillStatusEntry[] }>(
        'skills.status',
        { agentId: AgentId.Main },
        { timeoutMs: 10_000 },
      );
      const manager = getSkillManager();
      manager.syncSkillCatalogFromOpenClaw(report.skills ?? []);
      console.log(
        `[SkillCatalog] Refreshed from OpenClaw (${reason}); visible=${manager.getSkillCatalogEntryCount()}.`,
      );
    } catch (error) {
      console.warn(`[SkillCatalog] Failed to refresh from OpenClaw (${reason}):`, error);
    } finally {
      skillCatalogRefreshPromise = null;
    }
  })();
  return skillCatalogRefreshPromise;
};

const getMcpRuntime = (): McpRuntime => {
  if (!mcpRuntime) {
    mcpRuntime = new McpRuntime({
      getStore,
      getAccountOwnerKey: getCurrentOwnerAccountKey,
      syncOpenClawConfig,
      // Persisted bridge secret: it reaches the engine as
      // LOBSTER_MCP_BRIDGE_SECRET and is substituted into the resolved
      // config's plugin secrets — a random-per-boot value flips the engine's
      // migration checkpoint hash every restart.
      bridgeSecret: getOrCreateStableLoopbackSecret(
        path.join(getOpenClawEngineManager().getStateDir(), 'mcp-bridge-secret'),
      ),
      onAskUserRequested: (sessionId, request) => {
        getDesktopNotificationManager().handlePermissionRequest(sessionId, request);
      },
      onAskUserDismissed: (requestId) => {
        getDesktopNotificationManager().handlePermissionResolved(requestId);
      },
    });
  }
  return mcpRuntime;
};

const startAskUserServer = async (): Promise<void> => {
  const runtime = getMcpRuntime();
  await runtime.startAskUserServer();
  runtime.setBrowserToolHandler(request => getAgentBrowserHost().handleToolRequest(request));
  for (const editor of officeEditing.editors) {
    runtime.setEditorToolHandler(
      editor.id,
      editor.editorName,
      request => officeEditing.callTool(editor.id, request.tool, request.args),
    );
  }
  // 要求台账任务入口（P1）：主进程直接应答，不经渲染层编辑器。
  // P2.0b 强绑定：hook 注入的 sessionKey 须反查到真实会话且 cwd 一致；
  // 无 sessionKey（hook 未加载）时回落允许清单边界（档 2，如实标注）。
  runtime.setEditorToolHandler(REQUIREMENTS_MCP_ROUTE, 'OfficeRequirements', async request => {
    const args = (request.args ?? {}) as Record<string, unknown>;
    if (typeof args.sessionKey === 'string' && args.sessionKey.trim()) {
      const trustedCwd = openClawRuntimeAdapter?.resolveSessionCwdBySessionKey(args.sessionKey) ?? null;
      const claimedCwd = typeof args.cwd === 'string' ? args.cwd : '';
      if (!trustedCwd || path.resolve(trustedCwd) !== path.resolve(claimedCwd)) {
        console.warn('[OfficeRequirements] rejected injected sessionKey/cwd mismatch:', args.sessionKey);
        return {
          content: [{ type: 'text', text: 'session identity does not match the claimed working directory' }],
          isError: true,
        };
      }
    }
    return handleRequirementsToolRequest(request);
  });
  // 会话归属边界：cwd 必须属于配置的工作目录或某个真实会话的 cwd（桥请求无会话上下文的补偿控制）。
  configureRequirementsBoundary({
    getAllowedCwds: () => {
      const store = getCoworkStore();
      return [...new Set([store.getConfig().workingDirectory, ...store.listAllSessionCwds()])].filter(Boolean);
    },
  });
  // 回验 bindingHash 纳入领域规则版本（规则变化→结果失效）
  // 回验 bindingHash 绑定领域规则**内容哈希**（内容变化即失效；读不到=null 显式报告）
  configureVerifyContext({
    getRulesHash: () => {
      try {
        const dir = path.join(app.getPath('userData'), 'SKILLs', 'office-routing', 'domain', 'bid');
        const files = ['manifest.json', 'workflow.md', 'extraction-checklist.md', 'output-schema.md'];
        const hash = crypto.createHash('sha256');
        for (const f of files) hash.update(fs.readFileSync(path.join(dir, f)));
        return hash.digest('hex');
      } catch {
        return null;
      }
    },
  });
  runtime.setMemoryWriteHandler(async request => memoryService.writeFromAgent(request));
};

/**
 * Wait for the OpenClaw engine to reach phase `running` (bounded). Engine boot
 * in progress must be experienced by IM/MCP actions as a quiet wait — never a
 * hard error. With the lazy-startup work the gateway flips ready before its
 * plugins finish loading in the background, so rejecting these actions with an
 * "AI engine is initializing" toast during that window only shows the user a
 * red error while the boot is already succeeding out of view.
 *
 * Throws only when the engine settles into a terminal failure (error /
 * not_installed) or the wait runs past `timeoutMs`.
 */
const waitForOpenClawEngineRunning = async (
  context: string,
  timeoutMs = 45_000,
): Promise<OpenClawEngineStatus> => {
  const manager = getOpenClawEngineManager();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const status = manager.getStatus();
    if (status.phase === 'running' || status.phase === 'ready') {
      return status;
    }
    if (status.phase === 'error' || status.phase === 'not_installed') {
      throw new Error(status.message || `OpenClaw engine is unavailable (${status.phase}).`);
    }
    if (Date.now() >= deadline) {
      const last = manager.getStatus();
      throw new Error(
        last.message ||
          `AI engine is taking longer than expected to be ready (${context}). Please try again in a moment.`,
      );
    }
    // ensureOpenClawRunningForCowork starts the gateway when it is idle and
    // awaits the in-flight boot when one is already underway (bounded
    // internally); either way the non-running phase becomes running or error.
    const driven = await ensureOpenClawRunningForCowork();
    if (driven.phase === 'running' || driven.phase === 'ready') {
      return driven;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }
};

const getIMGatewayManager = () => {
  if (!imGatewayManager) {
    const sqliteStore = getStore();

    imGatewayManager = new IMGatewayManager(sqliteStore.getDatabase(), {
      syncOpenClawConfig: async (
        reason?: string,
        options?: { restartGatewayIfRunning?: boolean },
      ) => {
        await syncOpenClawConfig({
          reason: reason || 'im-gateway-sync',
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
        });
      },
      ensureOpenClawGatewayConnected: async () => {
        await waitForOpenClawEngineRunning('IM gateway client connection');
        const configApplyStatus = await waitForOpenClawConfigApply('IM gateway client connection');
        if (configApplyStatus) {
          throw new Error(configApplyStatus.message || 'OpenClaw is applying configuration changes.');
        }
        if (openClawRuntimeAdapter) {
          await openClawRuntimeAdapter.connectGatewayIfNeeded();
        }
      },
      getOpenClawGatewayClient: () => openClawRuntimeAdapter?.getGatewayClient() ?? null,
      ensureOpenClawGatewayReady: async () => {
        if (!openClawRuntimeAdapter) {
          throw new Error('OpenClaw runtime adapter not initialized.');
        }
        await waitForOpenClawEngineRunning('IM gateway readiness check');
        const configApplyStatus = await waitForOpenClawConfigApply('IM gateway readiness check');
        if (configApplyStatus) {
          throw new Error(configApplyStatus.message || 'OpenClaw is applying configuration changes.');
        }
        await openClawRuntimeAdapter.ensureReady();
        await openClawRuntimeAdapter.connectGatewayIfNeeded();
      },
      getOpenClawSessionKeysForCoworkSession: (sessionId: string) => {
        return openClawRuntimeAdapter?.getSessionKeysForSession(sessionId) ?? [];
      },
    });

    // Initialize with LLM config provider
    imGatewayManager.initialize({
      getLLMConfig: async () => {
        type LlmProviderConfig = {
          enabled?: boolean;
          apiKey?: string;
          baseUrl?: string;
          models?: Array<{ id: string }>;
        };
        type LlmAppConfig = {
          providers?: Record<string, LlmProviderConfig>;
          api?: { key?: string; baseUrl?: string };
          model?: { defaultModel?: string };
        };
        const appConfig = sqliteStore.get<LlmAppConfig>('app_config');
        if (!appConfig) return null;

        // Find first enabled provider
        const providers = appConfig.providers || {};
        for (const [providerName, providerConfig] of Object.entries(providers)) {
          if (providerConfig.enabled && providerConfig.apiKey) {
            const model = providerConfig.models?.[0]?.id;
            return {
              apiKey: providerConfig.apiKey,
              baseUrl: providerConfig.baseUrl,
              model: model,
              provider: providerName,
            };
          }
        }

        // Fallback to legacy api config
        if (appConfig.api?.key) {
          return {
            apiKey: appConfig.api.key,
            baseUrl: appConfig.api.baseUrl,
            model: appConfig.model?.defaultModel,
          };
        }

        return null;
      },
      getSkillsPrompt: async () => {
        return getSkillManager().buildAutoRoutingPrompt();
      },
    });

    // Forward IM events to renderer
    imGatewayManager.on('statusChange', status => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('im:status:change', status);
        }
      });
    });

    imGatewayManager.on('message', message => {
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send('im:message:received', message);
        }
      });
    });

    imGatewayManager.on('error', ({ platform, error }) => {
      console.error(`[IM Gateway] ${platform} error:`, error);
    });
  }
  return imGatewayManager;
};


type CoworkImageAttachmentMain = {
  name: string;
  mimeType: string;
  base64Data: string;
  sizeBytes?: number;
  localPath?: string;
  previewMimeType?: string;
  previewBase64Data?: string;
};

function validateCoworkImageAttachmentsForRuntime(
  imageAttachments?: CoworkImageAttachmentMain[],
): { ok: true } | { ok: false; error: string } {
  for (const attachment of imageAttachments ?? []) {
    const validation = validateCoworkImageAttachmentSize(attachment);
    if (!validation.ok) {
      return {
        ok: false,
        error: `Image attachment ${attachment.name} exceeds the ${formatCoworkImageAttachmentLimit(validation.maxBytes)} limit.`,
      };
    }
  }
  return { ok: true };
}

function buildCoworkUserSelectionMetadata(options: {
  prompt?: string;
  skillIds?: string[];
  skillPlacements?: import('../shared/cowork/skillPlacement').CoworkSkillPlacement[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  imageAttachmentPreviews?: CoworkImageAttachmentPreview[];
  localMediaAttachments?: Array<{ localPath: string; mimeType?: string; name?: string }>;
}): Record<string, unknown> | undefined {
  const metadata: Record<string, unknown> = {
    ...(options.prompt ? buildGoalSettingMessageMetadata(options.prompt) : undefined),
  };

  if (options.skillIds?.length) {
    metadata.skillIds = options.skillIds;
  }
  if (options.skillPlacements?.length) {
    metadata.skillPlacements = options.skillPlacements;
  }
  if (options.kitIds?.length) {
    metadata.kitIds = options.kitIds;
    if (options.kitReferences?.length) {
      metadata.kitReferences = options.kitReferences;
    }
    if (options.resolvedKitCapabilities) {
      metadata.resolvedKitCapabilities = options.resolvedKitCapabilities;
    }
  }
  if (options.imageAttachmentPreviews?.length) {
    metadata.imageAttachmentPreviews = options.imageAttachmentPreviews;
  }
  if (options.localMediaAttachments?.length) {
    metadata.localMediaAttachments = options.localMediaAttachments;
  }
  if (options.selectedTextSnippets?.length) {
    metadata.selectedTextSnippets = options.selectedTextSnippets;
  }
  if (options.browserAnnotations?.length) {
    metadata.browserAnnotations = options.browserAnnotations;
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function normalizeSelectedTextSnippetsForIpc(value: unknown): CoworkSelectedTextSnippet[] {
  const result = normalizeCoworkSelectedTextSnippets(value);
  if (result.success === false) {
    throw new Error(`Invalid selected text snippets: ${result.error}`);
  }
  return result.snippets;
}

// 获取正确的预加载脚本路径
// dev 首选项目根（历史行为）；root 产物缺失时回落 dist-electron（tsc/vite
// 实际产出位置——2026-09-14 真机 renderer 全家 undefined 即 root 无
// preload.js 所致，对齐 browserAnnotationPreload 的多候选兜底模式）。
const PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'preload.js')
  : ([
    path.join(__dirname, '..', 'preload.js'),
    path.join(__dirname, 'preload.js'),
  ].find(p => fs.existsSync(p))
    ?? path.join(__dirname, 'preload.js'));

const resolveBrowserAnnotationPreloadPath = (): string => {
  const candidates = [
    path.join(__dirname, '..', 'browserAnnotationPreload.js'),
    path.join(__dirname, 'browserAnnotationPreload.js'),
    path.join(__dirname, '../dist-electron/browserAnnotationPreload.js'),
  ];

  const existing = candidates.find(candidate => fs.existsSync(candidate));
  if (existing) return existing;

  console.warn('[BrowserAnnotation] preload script not found; using the preferred bundled path.');
  return candidates[0];
};

const BROWSER_ANNOTATION_PRELOAD_PATH = resolveBrowserAnnotationPreloadPath();

// 获取应用图标路径（Windows 使用 .ico，其他平台使用 .png）
const getAppAssetPath = (...segments: string[]): string => {
  const baseDir = app.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, '..', '..');
  return path.join(baseDir, ...segments);
};

const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  return process.platform === 'win32'
    ? getAppAssetPath('resources', 'tray', 'tray-icon.ico')
    : getAppAssetPath('resources', 'tray', 'tray-icon.png');
};

const getNotificationIconPath = (): string | null => {
  const candidates = app.isPackaged
    ? [getAppAssetPath('app-icon', '512x512.png'), getAppAssetPath('icon.icns')]
    : [
        getAppAssetPath('build', 'icons', 'png', '512x512.png'),
        getAppAssetPath('build', 'icons', 'win', 'icon.ico'),
      ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
};

// 保存对主窗口的引用
let mainWindow: BrowserWindow | null = null;
const officeEditing = new OfficeEditing(MAIN_OFFICE_FORMATS);
const imageEditing = new ImageEditingService({
  directory: path.join(app.getPath('userData'), 'image-editing'),
  getMessage: (sessionId, messageId) => {
    const metadata = getCoworkStore().getMessageMetadata(sessionId, messageId);
    return metadata ? { type: 'user', metadata: metadata as Record<string, unknown> } : null;
  },
  saveMessageMetadata: (sessionId, messageId, metadata) => {
    getCoworkStore().updateMessage(sessionId, messageId, { metadata: metadata as CoworkMessageMetadata });
  },
  getCwd: sessionId => getCoworkStore().getSession(sessionId)?.cwd,
  get: key => getStore().get(key),
  set: (key, value) => getStore().set(key, value),
  changed: version => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(ImageEditingIpc.Changed, version);
    }
  },
  publish: version => {
    const content = `[${version.title}](${pathToFileURL(version.filePath).toString()})`;
    let message: CoworkMessage = {
      id: `image-edit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: 'system',
      content,
      timestamp: Date.now(),
      metadata: {
        toolResultDetails: {
          assets: [{ type: 'image', filePath: version.filePath, localPath: version.filePath, filename: version.title }],
        },
      },
    };
    try {
      message = getCoworkStore().addMessage(version.sessionId, {
        type: 'system',
        content,
        metadata: message.metadata,
      });
    } catch {
      // The source session may have been deleted while the editor was open.
    }
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send('cowork:stream:message', { sessionId: version.sessionId, message });
    });
  },
});
let dataMigrationRestoreWindow: BrowserWindow | null = null;
let desktopNotificationManager: DesktopNotificationManager | null = null;
let ensureMainWindowForReason: ((reason: string) => BrowserWindow | null) | null = null;
let isOpenSessionFromNotificationReady = false;
let pendingOpenSessionFromNotificationId: string | null = null;

const flushOpenSessionFromNotification = (): void => {
  if (!pendingOpenSessionFromNotificationId || !isOpenSessionFromNotificationReady) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isLoadingMainFrame()) return;

  const sessionId = pendingOpenSessionFromNotificationId;
  pendingOpenSessionFromNotificationId = null;
  console.log(`[DesktopNotification] opening session ${sessionId} from notification`);
  mainWindow.webContents.send(CoworkIpcChannel.OpenSessionFromNotification, { sessionId });
};

const focusMainWindowForReason = (reason: string): void => {
  // 退出流程里窗口可能已经在收尾，此时重建窗口会把用户已经看不见的界面又拉回来。
  if (isQuitting) return;
  const targetWindow = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow
    : ensureMainWindowForReason?.(reason) ?? null;
  if (!targetWindow || targetWindow.isDestroyed()) {
    console.warn(`[Main] no main window was available after ${reason}`);
    return;
  }
  try {
    if (targetWindow.isMinimized()) targetWindow.restore();
    if (!targetWindow.isVisible()) targetWindow.show();
    if (!targetWindow.isFocused()) targetWindow.focus();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
    console.log(`[Main] focused main window after ${reason}`);
  } catch (error) {
    console.warn(`[Main] failed to focus main window after ${reason}:`, error);
  }
};

let isQuitting = false;
let isDataMigrationRestoreInProgress = false;
let isHidingMainWindowAfterFullScreen = false;

const hideMainWindowForClose = (win: BrowserWindow): void => {
  if (win.isDestroyed()) return;

  if (!isMac || !win.isFullScreen()) {
    console.log(`[Main] hiding main window for close, platform=${process.platform}, fullscreen=${win.isFullScreen()}, maximized=${win.isMaximized()}, visible=${win.isVisible()}`);
    win.hide();
    return;
  }

  if (isHidingMainWindowAfterFullScreen) {
    console.log('[Main] hide after full-screen close is already pending');
    return;
  }

  console.log('[Main] main window close requested while macOS full-screen; leaving full-screen before hiding');
  isHidingMainWindowAfterFullScreen = true;
  let settled = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = (source: 'leave-full-screen' | 'timeout') => {
    if (settled) return;
    settled = true;
    isHidingMainWindowAfterFullScreen = false;
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (!win.isDestroyed()) {
      console.log(`[Main] hiding main window after macOS full-screen exit, source=${source}, fullscreen=${win.isFullScreen()}, visible=${win.isVisible()}`);
      win.hide();
    }
  };

  win.once('leave-full-screen', () => {
    setTimeout(() => finish('leave-full-screen'), 100);
  });
  fallbackTimer = setTimeout(() => finish('timeout'), 1_500);
  try {
    win.setFullScreen(false);
  } catch (error) {
    console.warn('[Main] failed to leave macOS full-screen before hiding main window:', error);
    finish('timeout');
  }
};

// 存储活跃的流式请求控制器
const activeStreamControllers = new Map<string, AbortController>();

// Media generation selection per session (for turn-level tool gating)
const mediaSelectionBySession = new Map<string, MediaSelectionState>();
// Media attachment references per session (for @ mentions, FR-9)
// (pendingCityClarifications now lives in clarifyGate.ts, shared with the
// adapter-level last-line-of-defense gate.)
const mediaReferencesBySession = new Map<string, MediaAttachmentRefMain[]>();
const persistedGeneratedImageAssetsByUrl = new Map<string, PersistedGeneratedImageAsset>();
const persistedGeneratedVideoAssetsByUrl = new Map<string, PersistedGeneratedImageAsset>();

const resolveGeneratedMediaAssetMimeType = (mediaType: 'image' | 'video', url: string): string => {
  if (mediaType === 'image') {
    return inferImageMimeTypeFromDataUrl(url) || 'image/png';
  }
  return 'video/mp4';
};

// Async video task polling (FR-8)
interface MediaTaskTracker {
  taskId: string;
  sessionId: string;
  mediaType: 'image' | 'video';
  model: string;
  imageEdit?: ImageEditRequest;
  backendKind?: 'lobster' | 'newapi-video';
  startedAt: number;
  pollCount: number;
  timeoutMs: number;
  lastPollAt?: number;
}
const pendingMediaTasks = new Map<string, MediaTaskTracker>();
const mediaStatusPollCounts = new Map<string, number>();
const mediaTasksHandledByStatusPolling = new Set<string>();
const persistedGeneratedVideoAssetsInFlightByUrl = new Map<string, Promise<PersistedGeneratedImageAsset | null>>();
let mediaTaskPollTimer: ReturnType<typeof setInterval> | null = null;
const MEDIA_POLL_FIXED_MS = 30_000;
const MEDIA_TASK_DEFAULT_TIMEOUT_MS = 172_800_000;
const TERMINAL_MEDIA_TASK_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

const normalizeOptionalMediaModelId = (modelId: string | undefined): string | undefined => {
  const canonicalModelId = canonicalizeMediaModelId(modelId);
  return canonicalModelId || undefined;
};

const normalizeMediaSelectionState = (selection?: MediaSelectionState): MediaSelectionState | undefined => {
  if (!selection) return undefined;
  const normalized: MediaSelectionState = {
    ...selection,
    modelId: normalizeOptionalMediaModelId(selection.modelId),
    imageModelId: normalizeOptionalMediaModelId(selection.imageModelId),
    videoModelId: normalizeOptionalMediaModelId(selection.videoModelId),
  };
  const displayModelId = normalized.modelId || normalized.imageModelId || normalized.videoModelId;
  if (displayModelId) {
    normalized.modelName = mediaModelDisplayName(displayModelId, selection.modelName);
  }
  return normalized;
};

const describeMediaSelectionState = (selection?: MediaSelectionState): Record<string, unknown> | null => {
  if (!selection) return null;
  return {
    mode: selection.mode,
    modelId: selection.modelId ?? '',
    imageModelId: selection.imageModelId ?? '',
    videoModelId: selection.videoModelId ?? '',
    modelName: selection.modelName ?? '',
  };
};

const resolveMediaSelectionForSession = (sessionId: string | null): MediaSelectionState | undefined => {
  let current = sessionId?.trim() || null;
  const seen = new Set<string>();

  for (let depth = 0; current && depth < 16; depth++) {
    if (seen.has(current)) return undefined;
    seen.add(current);

    const selection = normalizeMediaSelectionState(mediaSelectionBySession.get(current));
    if (selection && selection.mode !== 'none') {
      return selection;
    }

    try {
      current = getCoworkParentSessionId(getStore().getDatabase(), current);
    } catch (error) {
      console.warn('[MediaGeneration] failed to resolve parent media selection:', error);
      return undefined;
    }
  }

  return undefined;
};

const getSkinRuntimeController = (): SkinRuntimeController => {
  if (!skinRuntimeController) {
    skinRuntimeController = new SkinRuntimeController({
      rootDir: path.join(app.getPath('userData'), 'skins'),
      getInstalledKits: () => (
        getStore().get<Record<string, InstalledKitRecord>>(KitStoreKey.Installed) ?? {}
      ),
      getParentSessionId: sessionId => (
        getCoworkParentSessionId(getStore().getDatabase(), sessionId)
      ),
      resolveSessionId: sessionKey => (
        resolveCoworkSessionIdByOpenClawSessionKey(getStore().getDatabase(), sessionKey)
      ),
      resolveMediaSelection: resolveMediaSelectionForSession,
      onChanged: notifySkinChanged,
    });
  }
  return skinRuntimeController;
};

const mediaModelIdForOutput = (model: unknown, fallback?: string): string => {
  const rawModel = typeof model === 'string' && model.trim() ? model : fallback;
  return mediaModelDisplayName(rawModel, rawModel) || 'default';
};

const IMAGE_MODEL_DEFAULT_SIZES: Record<string, string> = {
  'qwen-image-2.0-pro': '1792x1024',
  'qwen-image-2.0': '1792x1024',
  'wan2.7-image': '1792x1024',
  'wan2.7-image-pro': '1792x1024',
};

const shouldUseDirectNewapiImageGeneration = (mediaType: 'image' | 'video'): boolean =>
  mediaType === 'image';

const isDirectNewapiVideoModel = (modelId: string): boolean => {
  const normalized = canonicalizeMediaModelId(modelId).toLowerCase();
  return normalized.startsWith('doubao-seedance')
    || normalized.startsWith('kling/')
    || normalized.includes('video-generation');
};

const shouldUseDirectNewapiVideoStatus = ({
  toolKind,
  type,
  trackedTask,
  selectedModel,
}: {
  toolKind?: 'image' | 'video' | null;
  type?: 'image' | 'video';
  trackedTask?: MediaTaskTracker;
  selectedModel?: string;
}): boolean => {
  const isVideoRequest = toolKind === 'video' || type === 'video';
  if (!isVideoRequest) return false;
  if (trackedTask?.backendKind === 'newapi-video') return true;
  return isDirectNewapiVideoModel(selectedModel || trackedTask?.model || '');
};

const normalizeNewapiBaseUrl = (baseUrl: string): string => {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (!normalized) return '';
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
};

/**
 * 视频直连分支发给网关的时长上限，取自网关自己的报错文案：
 * `{"code":"invalid_seconds","message":"seconds must be between 1 and 3600"}`。
 */
const DIRECT_NEWAPI_VIDEO_SECONDS_MAX = 3600;

/** `resolution` → 短边像素。认不出的档位按 720p 算（客户端默认就是它）。 */
const DIRECT_NEWAPI_VIDEO_SHORT_SIDE: Record<string, number> = {
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
};
const DIRECT_NEWAPI_VIDEO_DEFAULT_SHORT_SIDE = 720;

/**
 * 视频直连要发的 `seconds`（**字符串**，不是数字）。
 *
 * 2026-10-26 实测（测试网关 model-api-test.maas.com.cn，`POST /v1/video/generations`）：
 * 网关的 Go 结构体里 `seconds` 是 `string`，传数字会被 400 拒：
 *   `json: cannot unmarshal number into Go struct field .Alias.seconds of type string`
 * 而客户端此前发的字段名是 `duration`（数字）—— 网关不认这个名字：**没带 `seconds` 时
 * 它被整个丢掉**（两次真机生成，用户选 12 秒 / 16:9，产物恒为 5.088s / 1280×720，
 * 正是上游火山方舟 doubao-seedance 的默认值）；若它真被转到上游，上游反而直接拒绝：
 *   `the parameter duration specified in the request is not valid for model
 *    doubao-seedance-2-0 in t2v`
 * —— 所以 `duration` 这个名字两边都不能留。
 *
 * 插件 schema 允许 `durationSeconds = -1`（交给模型自己定时长），网关不收这个值，
 * 这种情况**不发**，让上游用默认时长，而不是发一个必然 400 的数字。
 */
const resolveDirectNewapiVideoSeconds = (params: Record<string, unknown>): string | undefined => {
  const value = params.durationSeconds;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value < 1 || value > DIRECT_NEWAPI_VIDEO_SECONDS_MAX) return undefined;
  return String(value);
};

/**
 * 视频直连要发的 `size`（`"宽x高"`）：网关只认这一个分辨率字段，比例得先换算成像素。
 *
 * 名字与格式的权威参考是**同一条直连上的图片分支**（下面 `explicitSize` 那段）——
 * 它一直发 `size: "1792x1024"` 且工作正常，这里的形状照抄它。
 *
 * 而 `aspectRatio` / `resolution` 这两个名字网关**一个都不认**：往它们塞数字都不会触发
 * 类型错误（同样试 `size` / `seconds` 就会报 `cannot unmarshal number ... of type string`），
 * 说明结构体里根本没有这两个字段。客户端此前发的 `aspect_ratio` / `resolution` 于是全被
 * 静默丢弃 —— 用户选的比例从来没到过上游。
 *
 * 换算：以 `resolution`（默认 720p）定短边，按 `aspectRatio` 的比算出长边并取偶数。
 * 比例缺失、写不成 `W:H` 或两数含 0 时返回 undefined —— 宁可不发、让上游用默认，
 * 也不猜一个尺寸，猜错会让整条请求在上游失败。
 */
const resolveDirectNewapiVideoSize = (params: Record<string, unknown>): string | undefined => {
  const ratio = typeof params.aspectRatio === 'string' ? params.aspectRatio.trim() : '';
  const matched = /^(\d+)\s*:\s*(\d+)$/.exec(ratio);
  if (!matched) return undefined;
  const ratioWidth = Number(matched[1]);
  const ratioHeight = Number(matched[2]);
  if (!ratioWidth || !ratioHeight) return undefined;

  const resolution = typeof params.resolution === 'string' ? params.resolution.trim().toLowerCase() : '';
  const shortSide = DIRECT_NEWAPI_VIDEO_SHORT_SIDE[resolution] ?? DIRECT_NEWAPI_VIDEO_DEFAULT_SHORT_SIDE;
  const scale = shortSide / Math.min(ratioWidth, ratioHeight);
  const toEven = (value: number): number => Math.max(2, Math.round(value / 2) * 2);
  return `${toEven(ratioWidth * scale)}x${toEven(ratioHeight * scale)}`;
};

/**
 * 直连 NewAPI 的视频任务，产物 URL 该从哪儿取。
 *
 * 2026-11-12 现场（客户机包 b320488b，17 个 taskId **全部** `succeeded` / `100%`）：
 * 磁盘上一支视频都没有，日志里连一条下载失败都没有 —— 因为这里的 `resultUrls` 是空的。
 *
 * 根因：网关 model-api-test 走的是 **OpenAI Sora 风格契约**（同 `docs/2026-10-26-视频时长
 * 比例失效-根因与修法.md` 记的那套）。Sora 风格的 `GET /v1/videos/{id}` 响应里
 * **没有 URL 字段**，产物要另外从 `GET /v1/videos/{id}/content` 拉二进制。客户端只认
 * `metadata.url` / `output.url` / `url` 三个名字，全落空 → `assets = []` →
 * `persistGeneratedVideos` 第一行 `videoAssets.length === 0` 直接返回空 →
 * 成功了、界面显示成功、磁盘什么都没有、**一句告警都不打**。
 *
 * 实测（2026-11-17，本机 newapi 凭证直连）：
 * - `GET /v1/videos/{真实id}` → `{"code":"task_not_exist",...}`（任务早已过期）
 * - `GET /v1/videos/task_fake123/content` → `{"error":{"message":"Task not found",...}}`
 *   —— 401（不带鉴权时）/ 404 `Task not found` 说明**路由存在**，只是任务没了。
 *   乱写的 `/v1/zzzznonexistent` 回的是 `Invalid URL (GET ...)`，形状不同。
 *
 * 所以取产物的顺序是：**先认网关直接给的 URL，一个都没有才回落到 content 端点**。
 * content 端点要 `Authorization: Bearer`，凭据走 asset 的 `requestHeaders` 带下去
 * （图片那条链是带签名的公网 OSS 地址，不需要也不该带）。
 *
 * 只在 `status === 'succeeded'` 时回落到 content 端点：任务还没跑完时那个地址必然
 * 404，把它当结果行展示给用户只是噪音（旧逻辑在 processing 时也确实什么都不显示）。
 */
const resolveDirectNewapiVideoResultAssets = (params: {
  baseUrl: string;
  apiKey: string;
  taskId: string;
  task: Record<string, unknown>;
  status: string;
}): RemoteGeneratedMediaAsset[] => {
  const { baseUrl, apiKey, taskId, task, status } = params;
  const providedUrls = [
    ...(Array.isArray(task.resultUrls) ? task.resultUrls : []),
  ].filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));

  const singleUrl = pickFirstString(
    (task.metadata as Record<string, unknown> | undefined)?.url,
    (task.output as Record<string, unknown> | undefined)?.url,
    task.url,
  );
  if (singleUrl) providedUrls.push(singleUrl);

  if (providedUrls.length > 0) {
    return providedUrls.map((url, outputIndex) => ({
      type: 'video',
      url,
      outputIndex,
      mimeType: resolveGeneratedMediaAssetMimeType('video', url),
    }));
  }

  // `task.id` 在部分网关实现里是数字主键（不是任务 ID），所以调用方传进来的
  // `taskId`（本来就是从任务响应里解出来的那个）优先。
  const taskIdForContent = pickFirstString(taskId, task.id, task.taskId, task.upstreamTaskId);
  if (status !== 'succeeded') {
    return [];
  }
  if (!baseUrl || !apiKey || !taskIdForContent) {
    console.warn('[MediaGeneration] direct NewAPI video succeeded but no result URL and the content endpoint cannot be built:', serializeForLog({
      hasBaseUrl: Boolean(baseUrl),
      hasApiKey: Boolean(apiKey),
      hasTaskId: Boolean(taskIdForContent),
      taskKeys: Object.keys(task),
    }));
    return [];
  }

  // 回落端点：Sora 风格契约下产物就在这上面。鉴权头随 asset 一起带下去。
  return [{
    type: 'video',
    url: `${baseUrl}/videos/${encodeURIComponent(taskIdForContent)}/content`,
    outputIndex: 0,
    mimeType: 'video/mp4',
    requestHeaders: { Authorization: `Bearer ${apiKey}` },
  }];
};

/**
 * 把资产里的 `requestHeaders` 抹掉再往外发。
 *
 * `details` / `toolResultDetails` 会原样进渲染进程、落进会话转录、还可能被打进
 * 用户报障的诊断包。直连 NewAPI 的视频资产在这里面装的是 `Authorization: Bearer
 * <newapi apiKey>` —— **必须**先脱敏，别让 key 顺着工具结果流出去。
 */
const redactMediaAssetHeaders = (assets: RemoteGeneratedMediaAsset[]): RemoteGeneratedMediaAsset[] =>
  assets.map(({ requestHeaders: _requestHeaders, ...rest }) => rest);

const pickFirstString = (...values: unknown[]): string | undefined => {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
};

const readFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const readBooleanFlag = (value: unknown): boolean => (
  value === true || value === 1 || value === '1'
);

/**
 * 读取持久化的 auth token。
 *
 * 必须留在模块顶层：启动预热与 auth:getModels 共用的 loadServerModelCatalog
 * 同样是顶层函数，会直接引用它。此前它定义在 initApp 内部，增量编译缓存掩盖了
 * 这个作用域错误；一旦全量编译（或依赖文件变动触发 main.ts 重检）就会报
 * TS2304 Cannot find name 'getAuthTokens'。
 */
const getAuthTokens = (): { accessToken: string; refreshToken: string } | null => {
  return getStore().get<{ accessToken: string; refreshToken: string }>('auth_tokens') || null;
};

const getAuthUserDepartmentId = (): string => {
  try {
    const user = getStore().get<Record<string, unknown>>(AUTH_USER_STORE_KEY);
    const departmentId = pickFirstString(user?.departmentId, user?.deptId, user?.deptID);
    if (departmentId) return departmentId;

    const userConfig = getStore().get<{ userInfo?: Record<string, unknown> }>('user_config');
    const smsUser = userConfig?.userInfo;
    return pickFirstString(smsUser?.departmentId, smsUser?.deptId, smsUser?.deptID) || '';
  } catch (error) {
    console.warn('[Auth] failed to read auth user department for media models:', error);
    return '';
  }
};

const isPlatformMediaModelMatch = (
  item: Record<string, unknown>,
  mediaType: 'image' | 'video',
): boolean => {
  const modelType = readFiniteNumber(item.type);
  const isDefaultImage = readFiniteNumber(item.isDefaultImage) === 1;

  if (mediaType === 'image') {
    if (modelType != null) return modelType === 2 || isDefaultImage;
    return true;
  }

  if (modelType != null) {
    return modelType !== 1 && modelType !== 2 && modelType !== 3;
  }

  return true;
};

// 平台 modellist 接口限时：test/弱网环境偶发长时间不返回，曾导致启动 IPC
// (auth:getModels) 无限挂起、splash 停在 100%。限时后走对应失败降级路径。
const SERVER_MODEL_FETCH_TIMEOUT_MS = 15_000;

const fetchPlatformMediaModels = async (
  mediaType: 'image' | 'video',
): Promise<Array<Record<string, unknown>>> => {
  const typeLabel = mediaType === 'image' ? '图片生成' : '视频生成';
  const departmentId = getAuthUserDepartmentId();
  const tokens = getStore().get<{ accessToken?: string }>('auth_tokens');
  const accessToken = typeof tokens?.accessToken === 'string' ? tokens.accessToken.trim() : '';
  if (!accessToken) {
    throw new Error('Not logged in');
  }
  const url = new URL(getModelChannelsUrl());
  url.searchParams.set('type', typeLabel);
  if (departmentId) {
    url.searchParams.set('departmentId', departmentId);
  }

  console.log(`[MediaGeneration] listing ${mediaType} models from platform endpoint: ${url.toString()}`);
  const resp = await net.fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'tenant-id': '1',
    },
    signal: AbortSignal.timeout(SERVER_MODEL_FETCH_TIMEOUT_MS),
  });
  console.log(`[MediaGeneration] platform model list returned HTTP ${resp.status} for ${mediaType}.`);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }

  const body = await resp.json() as {
    code?: number;
    success?: boolean;
    msg?: string | null;
    message?: string | null;
    data?: unknown[];
  };
  if (body.code !== 0 && body.success !== true) {
    throw new Error(body.msg || body.message || `Failed to list ${mediaType} models.`);
  }

  const items = Array.isArray(body.data) ? body.data : [];
  return items
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
    .filter(item => readFiniteNumber(item.enabled) !== 0)
    .filter(item => isPlatformMediaModelMatch(item, mediaType))
    .map(item => {
      const modelId = canonicalizeMediaModelId(pickFirstString(item.name, item.modelId, item.id) || '');
      const displayName = mediaModelDisplayName(modelId, modelId);
      return {
        ...item,
        modelId,
        displayName,
        provider: pickFirstString(item.providerLabel, item.provider, item.group) || 'KoniKoni',
        mediaType,
      };
    })
    .filter(item => typeof item.modelId === 'string' && item.modelId.trim() !== '');
};

const fetchTextServerModelMetadata = async (): Promise<ServerModelMetadata[]> => {
  const tokens = getStore().get<{ accessToken?: string }>('auth_tokens');
  const accessToken = typeof tokens?.accessToken === 'string' ? tokens.accessToken.trim() : '';
  if (!accessToken) {
    console.log('[Auth:getModels] No auth tokens available for server model metadata refresh');
    return [];
  }

  const departmentId = getAuthUserDepartmentId();
  const url = new URL(getModelChannelsUrl());
  url.searchParams.set('type', '\u6587\u672c\u751f\u6210');
  if (departmentId) {
    url.searchParams.set('departmentId', departmentId);
  }

  console.log(`[Auth:getModels] requesting available text models at ${url.toString()}`);
  // 限时兜底：模型列表接口偶发无响应时按"无服务器模型"降级返回，不让调用方无限等待。
  let resp;
  try {
    resp = await net.fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'tenant-id': '1',
      },
      signal: AbortSignal.timeout(SERVER_MODEL_FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      '[Auth:getModels] text model request timed out/failed; degrading to no server models:',
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
  console.log('[Auth:getModels] Response status:', resp.status);
  if (!resp.ok) {
    console.log('[Auth:getModels] Response not ok:', resp.status, resp.statusText);
    return [];
  }

  const rawData = (await resp.json()) as {
    code: number;
    success?: boolean;
    data?: Array<{
      name: string;
      type?: number;
      isDefaultText?: number;
      isDefaultImage?: number;
      tags?: string[];
      supportsImage?: boolean;
      enabled?: number;
      score?: unknown;
      scoreAg?: unknown;
      scoreCo?: unknown;
      scoreRe?: unknown;
      scoreMm?: unknown;
      scoreKn?: unknown;
      scoreMl?: unknown;
      scoreIf?: unknown;
      scoreMa?: unknown;
    }>;
  };
  console.log('[Auth:getModels] Response data:', JSON.stringify(rawData).slice(0, 500));
  if (rawData.code !== 0 && rawData.success !== true) return [];
  if (!rawData.data || !Array.isArray(rawData.data)) return [];

  return rawData.data
    .filter(model => model.enabled !== 0)
    .map((model) => ({
      modelId: model.name,
      modelName: model.name,
      provider: 'server',
      apiFormat: 'openai',
      modelType: model.type,
      isDefaultText: model.isDefaultText,
      isDefaultImage: model.isDefaultImage,
      supportsImage: resolveServerModelSupportsImage(
        model.name,
        model.supportsImage === true,
        model.tags,
      ),
      // 模型评分（2026-11-12 补，9 个字段）：与 mapPlatformModelRowsToMetadata /
      // toServerModel 同款。本函数的结果同样经 updateServerModelMetadata 整体
      // 重建缓存，漏映射就会把已拉到的评分洗掉。
      // ⚠️ 本函数只映射了极少数能力字段（比另两条映射腿少得多），整体残缺是
      // 既有问题，不在本次修复范围内；这里只保证评分不再被它单独洗一次。
      score: readFiniteNumber(model.score),
      scoreAg: readFiniteNumber(model.scoreAg),
      scoreCo: readFiniteNumber(model.scoreCo),
      scoreRe: readFiniteNumber(model.scoreRe),
      scoreMm: readFiniteNumber(model.scoreMm),
      scoreKn: readFiniteNumber(model.scoreKn),
      scoreMl: readFiniteNumber(model.scoreMl),
      scoreIf: readFiniteNumber(model.scoreIf),
      scoreMa: readFiniteNumber(model.scoreMa),
    }));
};

// 平台模型清单（/api/platform/modellist）的统一入口：启动预热与 renderer 的
// auth:getModels 打的是同一个端点，这里做一次抓取、进程内缓存、失败回旧值。
//
// 背景（2026-09-27 实测）：该端点在启动窗口期偶发长时间不返回 —— 当天 173 次
// 请求里 39 次卡满超时（09-25 起超时率从 <2% 涨到 ~20%）。旧行为把这个延迟
// 1:1 转成了用户可感知的等待：warmup 串在 createWindow 之前（窗口晚 15.4s），
// auth:getModels 失败即返回 success:false → renderer 不 dispatch setServerModels
// → 模型选择器渲染成"请先在设置中配置模型"，直到 30s 聚焦节流重试才恢复
// （实测空窗 2 分 25 秒）。现在：
//   1) 超时压到 8s；
//   2) TTL 内 + in-flight 复用，启动时不再对同一端点连打两遍；
//   3) 抓不到就回上次成功的清单（内存 → electron-store 持久化），不再退回空数组。
//
// 仍然走 /api/platform/modellist 而非 getServerApiBaseUrl()/api/models/available：
// 后者的 baseUrl 被 newapi_config 覆盖成 model-api-test.maas.com.cn，返回非信封体
// （code=undefined）→ serverModelMetadataCache 空 → 启动同步只写 1 个 primaryModel
// 进 openclaw.json → 网关按 1 模型加载 → run-preflight 误判"缺模型"硬重启 ~47s。
const PLATFORM_MODEL_LIST_TIMEOUT_MS = 8_000;

type PlatformModelCatalogRows = {
  text: Array<Record<string, unknown>>;
  image: Array<Record<string, unknown>>;
};

const requestPlatformModelList = async (
  type: string,
  accessToken: string,
  departmentId: string,
): Promise<Array<Record<string, unknown>> | null> => {
  const url = new URL(getModelChannelsUrl());
  url.searchParams.set('type', type);
  url.searchParams.set('departmentId', departmentId);
  console.log(`[Auth:getModels] requesting ${type} models at ${url.toString()}`);
  let resp;
  try {
    resp = await net.fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'tenant-id': '1',
      },
      signal: AbortSignal.timeout(PLATFORM_MODEL_LIST_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      `[Auth:getModels] ${type} request timed out/failed; degrading to no ${type} models:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
  console.log(`[Auth:getModels] ${type} response status:`, resp.status);
  if (!resp.ok) {
    console.log(`[Auth:getModels] ${type} response not ok:`, resp.status, resp.statusText);
    return null;
  }
  const body = await resp.json() as {
    code?: number;
    success?: boolean;
    msg?: string | null;
    data?: Array<Record<string, unknown>>;
  };
  console.log(`[Auth:getModels] ${type} response data:`, JSON.stringify(body).slice(0, 500));
  if (body.code !== 0 && body.success !== true) {
    console.log(`[Auth:getModels] ${type} response rejected:`, body.msg);
    return null;
  }
  return Array.isArray(body.data) ? body.data : [];
};

const fetchPlatformModelCatalogFromNetwork = async (
  accessToken: string,
  departmentId: string,
): Promise<PlatformModelCatalogRows | null> => {
  // 文本与图像并行：旧的 warmup 抓取器是串行 await，一次超时会把另一条也拖进
  // 下一个超时窗口，最坏翻倍。
  const [text, image] = await Promise.all([
    requestPlatformModelList('文本生成', accessToken, departmentId),
    requestPlatformModelList('图像生成', accessToken, departmentId),
  ]);
  if (!text) return null; // 文本是主列表，缺它不算一次完整抓取
  return { text, image: image ?? [] };
};

const SERVER_MODEL_CATALOG_STORE_KEY = 'server_model_catalog_cache';
const SERVER_MODEL_CATALOG_TTL_MS = 60_000;
// 旧缓存的兜底上限：服务端真的下架模型后，不该一直拿一天前的清单充数。
const SERVER_MODEL_CATALOG_FALLBACK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type ServerModelCatalogCache = PlatformModelCatalogRows & { fetchedAt: number };

let serverModelCatalogCache: ServerModelCatalogCache | null = null;
let serverModelCatalogInFlight: Promise<PlatformModelCatalogRows | null> | null = null;

const normalizeCatalogRows = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => (
      !!row && typeof row === 'object' && !Array.isArray(row)
    ))
    : [];

const readPersistedServerModelCatalog = (): ServerModelCatalogCache | null => {
  try {
    const raw = getStore().get<unknown>(SERVER_MODEL_CATALOG_STORE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as { text?: unknown; image?: unknown; fetchedAt?: unknown };
    const fetchedAt = readFiniteNumber(record.fetchedAt);
    if (fetchedAt == null) return null;
    if (Date.now() - fetchedAt > SERVER_MODEL_CATALOG_FALLBACK_MAX_AGE_MS) return null;
    const text = normalizeCatalogRows(record.text);
    const image = normalizeCatalogRows(record.image);
    if (text.length === 0 && image.length === 0) return null;
    return { text, image, fetchedAt };
  } catch (error) {
    console.debug('[ServerModelCatalog] persisted cache read failed (non-fatal):', error);
    return null;
  }
};

const rememberServerModelCatalog = (rows: PlatformModelCatalogRows): void => {
  const previous = serverModelCatalogCache;
  serverModelCatalogCache = { ...rows, fetchedAt: Date.now() };
  if (
    previous
    && JSON.stringify(previous.text) === JSON.stringify(rows.text)
    && JSON.stringify(previous.image) === JSON.stringify(rows.image)
  ) {
    return; // 内容没变就不写盘
  }
  try {
    getStore().set(SERVER_MODEL_CATALOG_STORE_KEY, serverModelCatalogCache);
  } catch (error) {
    console.debug('[ServerModelCatalog] persisted cache write failed (non-fatal):', error);
  }
};

const getServerModelCatalogFallback = (): ServerModelCatalogCache | null =>
  serverModelCatalogCache ?? readPersistedServerModelCatalog();

/**
 * 启动预热与 auth:getModels 共用的清单入口。
 * @param auth 调用方自己取好的凭据（各调用点分别在 IPC handler / initApp 作用域内
 *   取值，这里不直接引用 getAuthTokens）。null 表示未登录/无部门 id，走缓存兜底。
 * @param options.force 跳过 TTL 强制重新抓取（只在明确的"要一份新裁决"场景用）。
 * @returns rows + stale 标记；stale=true 表示这次是旧缓存兜底。
 */
const loadServerModelCatalog = async (
  auth: { accessToken: string; departmentId: string } | null,
  options: { force?: boolean } = {},
): Promise<{ rows: PlatformModelCatalogRows; stale: boolean } | null> => {
  if (!auth) {
    const fallback = getServerModelCatalogFallback();
    return fallback ? { rows: fallback, stale: true } : null;
  }
  const { accessToken, departmentId } = auth;
  const cached = serverModelCatalogCache;
  if (!options.force && cached && Date.now() - cached.fetchedAt < SERVER_MODEL_CATALOG_TTL_MS) {
    return { rows: cached, stale: false };
  }
  if (!serverModelCatalogInFlight) {
    serverModelCatalogInFlight = fetchPlatformModelCatalogFromNetwork(accessToken, departmentId)
      .finally(() => {
        serverModelCatalogInFlight = null;
      });
  }
  const fetched = await serverModelCatalogInFlight;
  if (fetched && fetched.text.length > 0) {
    rememberServerModelCatalog(fetched);
    return { rows: fetched, stale: false };
  }
  const fallback = getServerModelCatalogFallback();
  if (fallback) {
    console.warn(
      '[Auth:getModels] platform model list unavailable; serving cached catalog'
      + ` (age ${Math.round((Date.now() - fallback.fetchedAt) / 1000)}s,`
      + ` ${fallback.text.length} text / ${fallback.image.length} image models)`,
    );
    return { rows: fallback, stale: true };
  }
  return null;
};

// 平台原始行 → serverModelMetadataCache 的输入形态。warmup 用它填缓存，
// 让启动同步阶段的 resolveMatchedProvider 不必落回 lobsterai-server fallback。
const mapPlatformModelRowsToMetadata = (
  type: string,
  items: Array<Record<string, unknown>>,
): ServerModelMetadataInput[] => {
  const modelSupportsImage = (tags: unknown): boolean => (
    Array.isArray(tags) && tags.some(tag => String(tag).trim() === '可读图')
  );
  const results: ServerModelMetadataInput[] = [];
  for (const model of items) {
    if (!model || typeof model !== 'object' || Array.isArray(model)) continue;
    const enabled = model.enabled;
    if (enabled === 0 || enabled === false || enabled === '0') continue;
    const modelId = pickFirstString(model.name, model.modelId, model.id);
    if (!modelId) continue;
    const modelType = readFiniteNumber(model.type) ?? (type === '图像生成' ? 2 : 1);
    const isImageModel = modelType === 2 || readBooleanFlag(model.isDefaultImage);
    results.push({
      modelId,
      modelName: pickFirstString(model.modelName, model.displayName, model.name) || modelId,
      provider: 'server',
      apiFormat: 'openai',
      supportsImage: isImageModel || modelSupportsImage(model.tags),
      supportsThinking: Array.isArray(model.tags)
        ? model.tags.some(tag => String(tag).trim() === '深度思考')
        : undefined,
      contextWindow: readFiniteNumber(model.contextWindow),
      maxTokens: readFiniteNumber(model.maxTokens),
      costMultiplier: readFiniteNumber(model.priceIndex ?? model.costMultiplier),
      description: pickFirstString(model.description),
      modelType,
      isDefaultText: readBooleanFlag(model.isDefaultText) ? 1 : 0,
      isDefaultImage: readBooleanFlag(model.isDefaultImage) ? 1 : 0,
      iconUrl: pickFirstString(model.iconUrl),
      group: pickFirstString(model.group),
      sortOrder: readFiniteNumber(model.sortOrder),
      tags: Array.isArray(model.tags) ? model.tags.map(tag => String(tag)) : undefined,
      // 模型评分（2026-11-09 新增，9 个字段）：null = 未评测，readFiniteNumber
      // 对 null/非数值返回 undefined —— 刻意走「缺省」而非 0 分语义（对接文档 §4.1）。
      score: readFiniteNumber(model.score) ?? undefined,
      scoreAg: readFiniteNumber(model.scoreAg) ?? undefined,
      scoreCo: readFiniteNumber(model.scoreCo) ?? undefined,
      scoreRe: readFiniteNumber(model.scoreRe) ?? undefined,
      scoreMm: readFiniteNumber(model.scoreMm) ?? undefined,
      scoreKn: readFiniteNumber(model.scoreKn) ?? undefined,
      scoreMl: readFiniteNumber(model.scoreMl) ?? undefined,
      scoreIf: readFiniteNumber(model.scoreIf) ?? undefined,
      scoreMa: readFiniteNumber(model.scoreMa) ?? undefined,
    } as ServerModelMetadataInput);
  }
  return results;
};

type HappyHorse11Selection = {
  type: 't2v' | 'i2v' | 'r2v';
  upstreamModel: string;
  reason: string;
  imageCount: number;
};

const isHappyHorse11Model = (modelId: string): boolean =>
  canonicalizeMediaModelId(modelId) === HAPPYHORSE_1_1_MODEL_ID;

const addImageInputValue = (values: Set<string>, value: unknown): void => {
  if (value == null) return;
  if (Array.isArray(value)) {
    value.forEach(item => addImageInputValue(values, item));
    return;
  }
  const text = String(value).trim();
  if (text) values.add(text);
};

const nestedMediaUrl = (value: unknown): unknown => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as Record<string, unknown>).url;
  }
  return value;
};

const addImageMediaItems = (values: Set<string>, media: unknown): void => {
  if (!Array.isArray(media)) return;
  for (const item of media) {
    if (typeof item === 'string') {
      addImageInputValue(values, item);
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const mediaType = typeof record.type === 'string' ? record.type.toLowerCase() : '';
    if (mediaType.includes('video') || mediaType.includes('audio')) continue;
    addImageInputValue(values, record.url ?? nestedMediaUrl(record.image_url));
  }
};

const countVideoImageInputs = (params: Record<string, unknown>): number => {
  const images = new Set<string>();
  addImageInputValue(images, params.images);
  addImageInputValue(images, params.imageUrls);
  addImageInputValue(images, params.referenceImages);
  addImageInputValue(images, params.firstFrame);
  addImageInputValue(images, params.first_frame);
  addImageInputValue(images, params.firstFrameImage);
  addImageInputValue(images, params.first_frame_image);
  addImageInputValue(images, params.image);
  addImageInputValue(images, params.imageUrl);
  addImageInputValue(images, params.image_url);
  addImageInputValue(images, params.referenceImage);
  addImageInputValue(images, params.lastFrame);
  addImageInputValue(images, params.last_frame);
  addImageInputValue(images, params.lastFrameImage);
  addImageInputValue(images, params.last_frame_image);
  addImageMediaItems(images, params.media);

  const providerOptions = params.providerOptions;
  if (providerOptions && typeof providerOptions === 'object' && !Array.isArray(providerOptions)) {
    addImageMediaItems(images, (providerOptions as Record<string, unknown>).media);
  }
  const input = params.input;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    addImageMediaItems(images, (input as Record<string, unknown>).media);
  }

  return images.size;
};

const resolveHappyHorse11Selection = (
  modelId: string,
  params: Record<string, unknown>,
): HappyHorse11Selection | null => {
  if (!isHappyHorse11Model(modelId)) return null;
  const imageCount = countVideoImageInputs(params);
  if (imageCount === 0) {
    return {
      type: 't2v',
      upstreamModel: 'happyhorse-1.1-t2v',
      reason: '未检测到输入图片，使用文生视频子模型 happyhorse-1.1-t2v',
      imageCount,
    };
  }
  if (imageCount === 1) {
    return {
      type: 'i2v',
      upstreamModel: 'happyhorse-1.1-i2v',
      reason: '检测到 1 张输入图片，使用图生视频子模型 happyhorse-1.1-i2v',
      imageCount,
    };
  }
  return {
    type: 'r2v',
    upstreamModel: 'happyhorse-1.1-r2v',
    reason: `检测到 ${imageCount} 张输入图片，使用参考生视频子模型 happyhorse-1.1-r2v`,
    imageCount,
  };
};

type MediaStatusPollUpdate = {
  sessionId: string;
  toolCallId: string;
  details: Record<string, unknown>;
};
let lastReloadAt = 0;
const MIN_RELOAD_INTERVAL_MS = 5000;
type AppConfigSettings = {
  api?: unknown;
  app?: Record<string, unknown>;
  model?: unknown;
  providers?: Record<string, unknown>;
  shortcuts?: Record<string, unknown>;
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
  sqliteAutoBackupEnabled?: boolean;
  notificationSettings?: Partial<NotificationSettings>;
  browserWebAccess?: Partial<BrowserWebAccessConfig>;
};

const getUseSystemProxyFromConfig = (config?: { useSystemProxy?: boolean }): boolean => {
  return config?.useSystemProxy === true;
};

const hasBrowserWebAccessConfigChanged = (
  previousConfig?: AppConfigSettings,
  nextConfig?: AppConfigSettings,
): boolean => {
  const previousBrowserConfig = normalizeBrowserWebAccessConfig(previousConfig?.browserWebAccess);
  const nextBrowserConfig = normalizeBrowserWebAccessConfig(nextConfig?.browserWebAccess);
  return JSON.stringify({
    ...previousBrowserConfig,
    credentialUseMode: undefined,
    credentialSaveMode: undefined,
  }) !== JSON.stringify({
    ...nextBrowserConfig,
    credentialUseMode: undefined,
    credentialSaveMode: undefined,
  });
};

const hasBrowserHostConfigChanged = (
  previousConfig?: AppConfigSettings,
  nextConfig?: AppConfigSettings,
): boolean => JSON.stringify(normalizeBrowserWebAccessConfig(previousConfig?.browserWebAccess)) !==
  JSON.stringify(normalizeBrowserWebAccessConfig(nextConfig?.browserWebAccess));

const getSqliteAutoBackupEnabledFromConfig = (
  config?: { sqliteAutoBackupEnabled?: boolean },
): boolean => {
  return config?.sqliteAutoBackupEnabled === true;
};

const resolveThemeFromConfig = (config?: AppConfigSettings): 'light' | 'dark' => {
  if (config?.theme === 'dark') {
    return 'dark';
  }
  if (config?.theme === 'light') {
    return 'light';
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};

// 已激活皮肤的偏好外观（深色皮肤如 ocean 为 'dark'，浅色如 sakura 为 'light'）。
// 皮肤外观与 config.theme（主题模式的 light/dark/system）是两套独立状态：
// 激活深色皮肤时 config.theme 可能仍是 light/system，若首帧注入只看 config 就会钉浅色，
// 直到渲染端皮肤同步（+~3s）才变深 → 白→深切换。故 getInitialTheme 需优先皮肤外观。
let activeSkinAppearance: 'light' | 'dark' | null = null;

// 在渲染窗口创建前（renderer 皮肤同步之前）预读激活皮肤的外观，供首帧 ?theme= 注入使用。
// 必须等在 registerSkinElectronIntegration 之后调用，否则 store 尚未就绪。
const preloadActiveSkinAppearance = async (): Promise<void> => {
  try {
    const active = await getSkinRuntimeController().store.getActive();
    const preferred = active?.presentation?.preferredAppearance;
    activeSkinAppearance = preferred === 'light' || preferred === 'dark' ? preferred : null;
  } catch (error) {
    console.warn('[Main] Failed to preload active skin appearance, falling back to config theme', error);
    activeSkinAppearance = null;
  }
};

const getInitialTheme = (): 'light' | 'dark' => {
  if (activeSkinAppearance === 'dark' || activeSkinAppearance === 'light') {
    return activeSkinAppearance;
  }
  const config = getStore().get<AppConfigSettings>('app_config');
  return resolveThemeFromConfig(config);
};

// 把主进程已确认的 config 主题通过 URL query 下发给渲染首帧。
// index.html 的 pre-React splash 与 theme.ts 的 applyPersistedThemeNow()
// 在 localStorage 尚未写入（首开/缓存被清）时以此为准，而不是退化成
// matchMedia —— 否则系统浅色 + config 深色时首帧两帧闪成浅色。
const withInitialThemeQuery = (url: string, theme: 'light' | 'dark'): string => {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}theme=${theme}`;
};

const getMediaStatusPollKey = (sessionId: string | null, taskId: string): string =>
  `${sessionId ?? 'unknown'}:${taskId}`;

const incrementMediaStatusPollCount = (sessionId: string | null, taskId: string): number => {
  const key = getMediaStatusPollKey(sessionId, taskId);
  const nextCount = (mediaStatusPollCounts.get(key) ?? 0) + 1;
  mediaStatusPollCounts.set(key, nextCount);
  return nextCount;
};

const markMediaTaskHandledByStatusPolling = (sessionId: string, taskId: string): void => {
  mediaTasksHandledByStatusPolling.add(getMediaStatusPollKey(sessionId, taskId));
  pendingMediaTasks.delete(taskId);
};

const isMediaTaskHandledByStatusPolling = (sessionId: string, taskId: string): boolean =>
  mediaTasksHandledByStatusPolling.has(getMediaStatusPollKey(sessionId, taskId));

// 模型请求的文件名按 `sessionId:taskId` 记。为什么不挂在 `MediaTaskTracker` 上、
// 以及 2026-11-28 现场 da8db5be 的来龙去脉，见 libs/mediaTaskFileNames.ts。
const mediaTaskRequestedFileNames = new Map<string, string>();

const rememberMediaTaskFileName = (sessionId: string | null | undefined, taskId: unknown, fileName: unknown): void => {
  rememberMediaTaskFileNameIn(mediaTaskRequestedFileNames, sessionId, taskId, fileName);
};

const withMediaTaskRequestedFileName = <T extends object>(
  assets: T[],
  sessionId: string | null | undefined,
  taskId: unknown,
): T[] => withMediaTaskRequestedFileNameFrom(mediaTaskRequestedFileNames, assets, sessionId, taskId);

const clearMediaTaskFileNamesForSession = (sessionId: string): void => {
  clearMediaTaskFileNamesForSessionIn(mediaTaskRequestedFileNames, sessionId);
  clearMediaTaskDurationsForSessionIn(mediaTaskRequestedDurations, sessionId);
};

// 视频任务「用户要求的时长（秒）」，同样按 `sessionId:taskId` 记，生命周期与文件名表一致。
// 2026-12-03 现场 902972c1：工具结果里没有时长，模型照着用户要求回答「时长4秒」，
// 而视频实际约 5 秒。终态轮询落盘时把要求的时长和视频真实时长一起交给模型。
const mediaTaskRequestedDurations = new Map<string, number>();

const rememberMediaTaskRequestedDurationSeconds = (
  sessionId: string | null | undefined,
  taskId: unknown,
  durationSeconds: number | undefined,
): void => {
  rememberMediaTaskRequestedDurationSecondsIn(mediaTaskRequestedDurations, sessionId, taskId, durationSeconds);
};

const readMediaTaskRequestedDurationSeconds = (
  sessionId: string | null | undefined,
  taskId: unknown,
): number | undefined => readMediaTaskRequestedDurationSecondsIn(mediaTaskRequestedDurations, sessionId, taskId);

/**
 * 读取已落盘视频的真实时长，生成给模型看的时长说明行。任何一步失败都返回空数组：
 * 这只是附加信息，不能因为读不到时长让一次成功的生成变成失败。
 */
const readPersistedVideoDurationSeconds = async (filePath: unknown): Promise<number | undefined> => {
  if (typeof filePath !== 'string' || !filePath) return undefined;
  try {
    const { open } = await import('node:fs/promises');
    // mvhd 在 moov 的开头，而 moov 可能在文件头也可能在文件尾。先读文件头，
    // 读不到再读文件尾；绝大部分 mp4 这两处之一就能覆盖，不必把整个文件读进内存。
    const readRegion = async (handle: Awaited<ReturnType<typeof open>>, start: number, end: number) => {
      const length = Math.max(0, Math.min(end, start + 4 * 1024 * 1024) - start);
      if (length <= 0) return Buffer.alloc(0);
      const chunk = Buffer.alloc(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(chunk, filled, length - filled, start + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      return chunk.subarray(0, filled);
    };
    const handle = await open(filePath, 'r');
    try {
      const stats = await handle.stat();
      const fileSize = stats.size;
      const head = await readRegion(handle, 0, fileSize);
      const headDuration = readMp4DurationSeconds(head);
      if (headDuration !== undefined) return headDuration;
      const tail = await readRegion(handle, Math.max(0, fileSize - 4 * 1024 * 1024), fileSize);
      return readMp4DurationSeconds(tail);
    } finally {
      await handle.close();
    }
  } catch (error) {
    console.warn('[MediaGeneration] failed to read the generated video duration:', serializeForLog({
      filePath,
      error: error instanceof Error ? error.message : String(error),
    }));
    return undefined;
  }
};

const buildVideoDurationLinesForAssets = async (
  savedAssets: Array<{ filePath?: unknown }>,
  requestedSeconds: number | undefined,
): Promise<string[]> => {
  const firstVideo = savedAssets[0];
  if (!firstVideo) return [];
  const actualSeconds = await readPersistedVideoDurationSeconds(firstVideo.filePath);
  return buildVideoDurationReportLines({ actualSeconds, requestedSeconds });
};

const clearMediaStatusPollCountsForSession = (sessionId: string): void => {
  for (const key of mediaStatusPollCounts.keys()) {
    if (key.startsWith(`${sessionId}:`)) {
      mediaStatusPollCounts.delete(key);
    }
  }
};

const emitMediaStatusPollUpdate = (update: MediaStatusPollUpdate): void => {
  BrowserWindow.getAllWindows().forEach(win => {
    if (win.isDestroyed()) return;
    win.webContents.send(CoworkIpcChannel.MediaStatusPollUpdate, update);
  });
};

const getTitleBarOverlayOptions = () => {
  const theme = getInitialTheme();
  return {
    color: TITLEBAR_COLORS[theme].color,
    symbolColor: TITLEBAR_COLORS[theme].symbolColor,
    height: TITLEBAR_HEIGHT,
  };
};

const updateTitleBarOverlay = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isMac && !isWindows) {
    mainWindow.setTitleBarOverlay(getTitleBarOverlayOptions());
  }
  // Also update the window background color to match the theme
  const theme = getInitialTheme();
  mainWindow.setBackgroundColor(theme === 'dark' ? '#0F1117' : '#F8F9FB');
};

const applyProxyPreference = async (useSystemProxy: boolean): Promise<void> => {
  setSystemProxyEnabled(useSystemProxy);

  try {
    await session.defaultSession.setProxy({ mode: useSystemProxy ? 'system' : 'direct' });
  } catch (error) {
    console.error('[Main] Failed to apply session proxy mode:', error);
  }

  if (!useSystemProxy) {
    restoreOriginalProxyEnv();
    console.log('[Main] System proxy disabled (direct mode).');
    return;
  }

  const { proxyUrl, targetUrl } = await resolveSystemProxyUrlForTargets();
  applySystemProxyEnv(proxyUrl);

  if (proxyUrl) {
    console.log(`[Main] System proxy enabled for process env via ${targetUrl}:`, proxyUrl);
  } else {
    console.warn('[Main] System proxy mode enabled, but no proxy endpoint was resolved (DIRECT).');
  }
};

const windowStatePersist = createWindowStatePersistManager({
  getMainWindow: () => mainWindow,
  getStore,
});

const showSystemMenu = (position?: { x?: number; y?: number }) => {
  if (!isWindows) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const isMaximized = mainWindow.isMaximized();
  const menu = Menu.buildFromTemplate([
    { label: t('windowMenuRestore'), enabled: isMaximized, click: () => mainWindow.restore() },
    { role: 'minimize', label: t('windowMenuMinimize') },
    { label: t('windowMenuMaximize'), enabled: !isMaximized, click: () => mainWindow.maximize() },
    { type: 'separator' },
    { role: 'close', label: t('windowMenuClose') },
  ]);

  menu.popup({
    window: mainWindow,
    x: Math.max(0, Math.round(position?.x ?? 0)),
    y: Math.max(0, Math.round(position?.y ?? 0)),
  });
};

const scheduleReload = (reason: string, webContents?: WebContents) => {
  const target = webContents ?? mainWindow?.webContents;
  if (!target || target.isDestroyed()) {
    return;
  }
  const now = Date.now();
  if (now - lastReloadAt < MIN_RELOAD_INTERVAL_MS) {
    console.warn(`Skipping reload (${reason}); last reload was ${now - lastReloadAt}ms ago.`);
    return;
  }
  lastReloadAt = now;
  console.warn(`Reloading window due to ${reason}`);
  target.reloadIgnoringCache();
};

// 确保应用程序只有一个实例
const gotTheLock = app.hasSingleInstanceLock() || app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  // Register all supported app protocols. Keep lobsterai for historical OAuth
  // callbacks, and nextclaw/nextclaw-dev for website-to-client entry points.
  for (const protocolName of DEEP_LINK_PROTOCOLS) {
    if (!app.isPackaged) {
      // In dev mode, setAsDefaultProtocolClient needs the electron exe path
      // and the app entry point as extra args so the OS can relaunch correctly.
      app.setAsDefaultProtocolClient(protocolName, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    } else {
      app.setAsDefaultProtocolClient(protocolName);
    }
  }

  type EmployeeOpenRequest = {
    employeeId: number;
    employeeName: string;
  };

  let pendingEmployeeOpenRequest: EmployeeOpenRequest | null = null;

  const getSupportedDeepLink = (args: string[]) =>
    args.find(arg => DEEP_LINK_PROTOCOLS.some(protocolName => arg.startsWith(`${protocolName}://`)));

  const sendEmployeeOpenRequest = (request: EmployeeOpenRequest): boolean => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) {
      pendingEmployeeOpenRequest = request;
      return false;
    }

    mainWindow.webContents.send('employee-protocol:open', request);
    return true;
  };

  const handleEmployeeDeepLink = (parsed: URL): boolean => {
    if (parsed.hostname !== 'open-employee') return false;

    const rawEmployeeId = parsed.searchParams.get('id')
      ?? parsed.searchParams.get('employeeId')
      ?? parsed.searchParams.get('digitalEmployeeId');
    const employeeId = Number.parseInt(rawEmployeeId ?? '', 10);
    if (!Number.isFinite(employeeId) || employeeId <= 0) {
      console.error('[Main] Invalid employee deep link id:', rawEmployeeId);
      return true;
    }

    const employeeName = parsed.searchParams.get('name')
      ?? parsed.searchParams.get('employeeName')
      ?? '';
    const request = { employeeId, employeeName };
    console.log('[Main] Employee deep link received:', request);
    sendEmployeeOpenRequest(request);
    return true;
  };

  const authCallbackRouter = new AuthCallbackRouter({
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      return mainWindow.webContents;
    },
    onParseError: error => {
      console.error('[Main] Failed to parse deep link:', error);
    },
  });

  /**
   * Parse an app deep link and send (or buffer) the auth code.
   */
  const handleDeepLink = (url: string) => {
    try {
      const parsed = new URL(url);
      if (handleEmployeeDeepLink(parsed)) {
        return;
      }
    } catch (error) {
      console.error('[Main] Failed to parse deep link:', error);
    }

    authCallbackRouter.handleDeepLink(url);
  };

  // First-frame gate for window activation. Showing a window whose renderer
  // has never painted produces a stuck plain-white window (field case: slow
  // first load after install while security software scans the fresh files,
  // user clicks the desktop icon, second-instance force-showed the blank
  // window). Activation requests arriving before the first frame are queued
  // and honored from ready-to-show / did-finish-load.
  const macLegacyRetirement = createMacLegacyRetirementStartupGate();
  let hasRenderedFirstFrame = false;
  let pendingShowOnFirstFrame = false;

  const focusMainWindow = (reason: string) => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
    try {
      if (!mainWindow.isVisible() && !hasRenderedFirstFrame) {
        pendingShowOnFirstFrame = true;
        console.log(`[Main] deferred showing main window after ${reason}: renderer has not painted yet`);
        return;
      }
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.moveTop();
      if (!mainWindow.isFocused()) mainWindow.focus();
      if (process.platform === 'darwin') {
        app.focus({ steal: true });
      }
      if (process.platform === 'win32') {
        const wasAlwaysOnTop = mainWindow.isAlwaysOnTop();
        mainWindow.setAlwaysOnTop(true, 'normal');
        mainWindow.show();
        mainWindow.focus();
        mainWindow.setAlwaysOnTop(wasAlwaysOnTop, 'normal');
        mainWindow.flashFrame(false);
      }
      console.log(`[Main] focused main window after ${reason}`);
    } catch (error) {
      console.warn(`[Main] failed to focus main window after ${reason}:`, error);
    }
  };

  ipcMain.on('log:fromRenderer', (_event, level: string, tag: string, message: string) => {
    const fn = level === 'error' ? console.error
      : level === 'warn' ? console.warn
        : level === 'debug' ? console.debug
          : console.log;
    fn(`[Renderer][${tag}] ${message}`);
  });

  // Allow renderer to retrieve a buffered auth code on init
  ipcMain.handle(AuthIpcChannel.GetPendingCallback, () =>
    authCallbackRouter.markListenerReadyAndConsumePending());

  ipcMain.handle('employee-protocol:getPendingOpen', () => {
    const request = pendingEmployeeOpenRequest;
    pendingEmployeeOpenRequest = null;
    return request;
  });

  // macOS: handle open-url event for deep links
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
    focusMainWindow('open-url deep link');
  });

  // Deferred window show: a second-instance activation arriving while the
  // gateway is mid-boot waits for running/ready instead of showing a blank
  // shell. Resolves immediately if the engine is not starting.
  const GATEWAY_SECOND_INSTANCE_WAIT_TIMEOUT_MS = 90_000;
  let pendingOpenClawReadyWaiter: Promise<OpenClawEngineStatus> | null = null;
  const waitForOpenClawReady = (): Promise<OpenClawEngineStatus> => {
    if (pendingOpenClawReadyWaiter) return pendingOpenClawReadyWaiter;
    const manager = getOpenClawEngineManager();
    if (manager.getStatus().phase !== OpenClawEnginePhase.Starting) {
      return Promise.resolve(manager.getStatus());
    }
    pendingOpenClawReadyWaiter = new Promise<OpenClawEngineStatus>((resolve, reject) => {
      const onStatus = (status: OpenClawEngineStatus) => {
        if (
          status.phase !== OpenClawEnginePhase.Starting
          && status.phase !== OpenClawEnginePhase.Installing
        ) {
          clearTimeout(timeout);
          manager.removeListener('status', onStatus);
          resolve(status);
        }
      };
      // Boot timeout: match the gateway boot budget so we never hang the
      // window indefinitely; the fallback shows an error/initializing frame.
      const timeout = setTimeout(() => {
        manager.removeListener('status', onStatus);
        reject(new Error(`timed out waiting for gateway ready (phase=${manager.getStatus().phase})`));
      }, GATEWAY_SECOND_INSTANCE_WAIT_TIMEOUT_MS);
      manager.on('status', onStatus);
    }).finally(() => {
      pendingOpenClawReadyWaiter = null;
    });
    return pendingOpenClawReadyWaiter;
  };

  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    console.debug('[Main] second-instance event', { commandLine, workingDirectory });
    if (isDataMigrationRestoreInProgress) {
      console.log('[DataMigration] ignored second-instance activation while restore is in progress.');
      return;
    }

    // Check for deep link in command line args (Windows/Linux)
    const deepLink = getSupportedDeepLink(commandLine);
    if (deepLink) {
      handleDeepLink(deepLink);
    }

    // Auto-launched prewarm instance is usually already warm by the time the
    // user opens the app. If the engine is still mid-boot (cold start right
    // after OS login, or a config-sync gateway restart), keep the window
    // hidden until the gateway reaches running/ready so the user sees a
    // live chat surface instead of a blank shell waiting on the engine.
    if (getOpenClawEngineManager().getStatus().phase === OpenClawEnginePhase.Starting) {
      console.log('[Main] second-instance: engine still starting, deferring window show until ready');
      waitForOpenClawReady()
        .then(() => focusMainWindow('second-instance engine-ready'))
        .catch((error: unknown) => {
          console.warn('[Main] second-instance: engine did not become ready in time, showing anyway:', error);
          focusMainWindow('second-instance engine-ready-fallback');
        });
      return;
    }

    focusMainWindow('second instance activation');
  });

  // IPC 处理程序
  const tianwenAutoConnector = createTianwenAutoConnector({
    getStore: () => getStore(),
    getAccountOwnerKey: getCurrentOwnerAccountKey,
    syncOpenClawConfig,
  });

  const syncTianwenAfterAccountChange = (previousOwnerKey: string): void => {
    const nextOwnerKey = getCurrentOwnerAccountKey();
    if (previousOwnerKey === nextOwnerKey) return;

    try {
      const previousConfig = getTianwenConfig(getStore(), previousOwnerKey);
      const nextConfig = getTianwenConfig(getStore(), nextOwnerKey);
      const tianwenWasOrIsConnected = Boolean(
        (previousConfig?.apiKey && previousConfig.kbId)
        || (nextConfig?.apiKey && nextConfig.kbId),
      );
      if (!tianwenWasOrIsConnected) return;

      void syncOpenClawConfig({
        reason: 'tianwen:account-changed',
        restartGatewayIfRunning: true,
        expectedImpact: OpenClawConfigImpact.Restart,
      }).catch((error: unknown) => {
        console.warn('[Tianwen] failed to sync OpenClaw config after account change:', error);
      });
    } catch (error) {
      console.warn('[Tianwen] failed to reconcile config after account change:', error);
    }
  };

  ipcMain.handle('store:get', (_event, key) => {
    return getStore().get(key);
  });

  ipcMain.handle('store:set', async (_event, key, value) => {
    const previousOwnerKey = key === AUTH_USER_STORE_KEY
      ? getCurrentOwnerAccountKey()
      : null;
    const previousAppConfig = key === 'app_config'
      ? getStore().get<AppConfigSettings>('app_config')
      : undefined;
    // auth_tokens 的前一版：下面那条登录补同步要判断这笔是不是「从无 token 到有 token」。
    const previousAuthTokens = key === 'auth_tokens'
      ? getStore().get<{ accessToken?: string }>('auth_tokens')
      : undefined;
    // newapi_config 的前一版：下面那条同步要先判断内容是不是真的变了（理由见该分支注释）。
    const previousNewapiConfig = key === 'newapi_config'
      ? getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config')
      : undefined;
    getStore().set(key, value);
    if (previousOwnerKey) {
      syncTianwenAfterAccountChange(previousOwnerKey);
    }
    if (key === AUTH_USER_STORE_KEY || key === 'auth_tokens') {
      tianwenAutoConnector.schedule(`store:${key}`);
    }
    if (key === 'app_config') {
      const nextAppConfig = value as AppConfigSettings | undefined;
      const previousNotificationSettings = normalizeNotificationSettings(
        previousAppConfig?.notificationSettings,
      );
      const nextNotificationSettings = normalizeNotificationSettings(
        nextAppConfig?.notificationSettings,
      );
      if (
        previousNotificationSettings.taskCompletionNotificationMode !== TaskCompletionNotificationMode.Off &&
        nextNotificationSettings.taskCompletionNotificationMode === TaskCompletionNotificationMode.Off
      ) {
        getDesktopNotificationManager().clearAllCompletions('task completion notifications disabled');
      }
      if (
        previousNotificationSettings.permissionNotificationsEnabled &&
        !nextNotificationSettings.permissionNotificationsEnabled
      ) {
        getDesktopNotificationManager().closeWaitingNotifications(
          WaitingNotificationKind.Permission,
          'permission notifications disabled',
        );
      }
      if (
        previousNotificationSettings.questionNotificationsEnabled &&
        !nextNotificationSettings.questionNotificationsEnabled
      ) {
        getDesktopNotificationManager().closeWaitingNotifications(
          WaitingNotificationKind.Question,
          'question notifications disabled',
        );
      }
      const browserWebAccessChanged = hasBrowserWebAccessConfigChanged(previousAppConfig, nextAppConfig);
      const browserHostConfigChanged = hasBrowserHostConfigChanged(previousAppConfig, nextAppConfig);
      if (browserHostConfigChanged || previousAppConfig?.useSystemProxy !== nextAppConfig?.useSystemProxy) {
        agentBrowserHost?.refreshConfig();
      }
      refreshEndpointsTestMode(getStore());
      const impactDecision = classifyAppConfigChange(previousAppConfig, value);
      const proxyChanged = impactDecision.reasons.includes(OpenClawConfigImpactReason.AppUseSystemProxy);
      const actionDecision = removeImpactDecisionReasons(impactDecision, [
        OpenClawConfigImpactReason.AppUseSystemProxy,
      ]);

      if (proxyChanged && getOpenClawEngineManager().getStatus().phase === 'running') {
        console.log('[OpenClaw] Deferred app_config sync to the system proxy watcher.');
        return;
      }

      const shouldSyncOpenClawConfig = actionDecision.impact !== OpenClawConfigImpact.None || browserWebAccessChanged;
      let syncResult: Awaited<ReturnType<typeof syncOpenClawConfig>> | null = null;
      if (shouldSyncOpenClawConfig) {
        syncResult = await syncOpenClawConfig({
          reason: 'app-config-change',
          restartGatewayIfRunning:
            actionDecision.impact === OpenClawConfigImpact.Restart || browserWebAccessChanged,
        });
        if (!syncResult.success) {
          console.error('[OpenClaw] Failed to sync config after app_config update:', syncResult.error);
        }
      }
      if (syncResult?.success && browserWebAccessChanged && !proxyChanged && actionDecision.impact !== OpenClawConfigImpact.Restart) {
        const engineStatus = getOpenClawEngineManager().getStatus();
        if (engineStatus.phase === 'running') {
          console.log(`${gwDiagTs()} browser access settings changed, restarting gateway`);
          void getOpenClawEngineManager().restartGateway('browser-access-settings-change');
        }
      }
    } else if (key === 'newapi_config') {
      // NewAPI 配置变化时也需要同步 OpenClaw 配置
      //
      // 但**内容没变就别 sync**：登录/登出流程会连续写多个 store key
      //（auth_tokens / newapi_config / app_config），每个 key 各触发一次 config sync →
      // 引擎侧连续多次 config reload。而引擎侧用来去重的 `restartPending` 会被新 reload 的
      // `supersedeRequest()` 清掉（连 5 分钟计时器一起 cancel），重启计时器反复归零 ——
      // 2026-10-26 客户现场（诊断包 c60883ef）30 秒内 6 次写入、7 次 reload，全部落在
      //「gateway.auth 需重启」上却一次都没真的重启。详见
      // docs/2026-10-26-网关重启被反复取消-根因与修法.md。
      //
      // 内容相同的一次写入对引擎没有任何新信息，跳过是纯收益。这与本 handler 里
      // app_config 分支「impact 为 None 就不 sync」是同一个思路。
      const nextNewapiConfig = value as { apiKey?: string; apiUrl?: string } | undefined;
      const newapiConfigUnchanged = Boolean(previousNewapiConfig)
        && previousNewapiConfig?.apiKey === nextNewapiConfig?.apiKey
        && previousNewapiConfig?.apiUrl === nextNewapiConfig?.apiUrl;
      if (newapiConfigUnchanged) {
        console.log('[Main] newapi_config unchanged, skipping OpenClaw config sync.');
      } else {
        // 2026-11-12：这里**绝不能 await**。syncOpenClawConfig 进的是
        // openClawConfigApplyQueue 串行队列，而登录/登出期间网关正在冷启动，
        // 队列前面排着的投递要等网关 ready（2026-11-12 实测：logout 那次
        // 28591ms + dingtalk 那次 15669ms）。await 会把这段等待原样转嫁到
        // renderer 的 store.set IPC 返回值上，表现为「登录转圈 37s」——
        // 而登录接口本身 453ms 就完成了，冷启动跟登录界面没有任何关系。
        //
        // 数据在上面 getStore().set 那一行就已经落库，这次同步只负责「最终把
        // 配置推给引擎」：它自己按队列串行、超时会二次确认、失败会走
        // setExternalError 出错误横幅，不需要调用方等。
        //
        // 为什么放开等待是安全的：顺序性由 openClawConfigApplyQueue 保证；
        // turn 起跑侧的 configSyncGate 也照样看得见这次同步
        //（trackConfigSync 在 syncOpenClawConfig 内部登记，与调用方 await
        // 与否无关），所以 2026-10-14「登录后引擎重启报
        // No API key found for provider "lobsterai-server"」那条现场仍然被守住。
        console.log('[Main] newapi_config changed, syncing OpenClaw config (async)...');
        void syncOpenClawConfig({
          reason: 'newapi-config-change',
          restartGatewayIfRunning: false,
        }).then(
          (syncResult) => {
            if (!syncResult.success) {
              console.error('[OpenClaw] Failed to sync config after newapi_config update:', syncResult.error);
            }
          },
          // 不 await 就没有调用方接这个 rejection 了，必须自己被接住，
          // 否则是 unhandled rejection。
          (error) => {
            console.error('[OpenClaw] Failed to sync config after newapi_config update:', error);
          },
        );
      }
    } else if (key === 'auth_tokens') {
      // 登录落地的那一刻补一次 config sync。
      //
      // 为什么光靠上面 newapi_config 那次同步不够：引擎侧
      // `models.providers["lobsterai-server"].apiKey` 是从 auth_tokens /
      // newapi_config 解析出来的（claudeSettings.ts 的 tryLobsteraiServerFallback，
      // 第一道门槛就是 accessToken），而登出时 clearLocalAuthSession 已经先跑过一次
      // sync —— 那次没有凭证，落到 writeMinimalConfig，它**刻意不保留 models 段**
      //（openclawConfigSync.ts:5224），引擎侧 providers 因此被整段抹掉。登录后
      // 必须有一次带着凭证的同步把它写回来，否则引擎一重启就报
      // `No API key found for provider "lobsterai-server"`（2026-10-14 现场：
      // 16:48:00 登出 → 16:48:09 登录 → 16:48:10 引擎重启 → 16:48:30 发消息失败）。
      // 只依赖 newapi_config 那次的副作用并不可靠：服务端没下发 newapi 配置时
      // renderer 根本不会写库，也就没有那次同步。
      //
      // 只在「无 token → 有 token」这一步补，不是每次写都补：token 刷新走的是主进程
      // 内部的 saveAuthTokens（不经过这个 IPC handler），天然被挡在外面；登出清零时
      // nextAccessToken 为空，同样不进这条分支。
      const nextAccessToken = (value as { accessToken?: string } | null)?.accessToken?.trim() ?? '';
      const hadAccessToken = Boolean(previousAuthTokens?.accessToken?.trim());
      if (nextAccessToken && !hadAccessToken) {
        // 2026-11-12：同 newapi_config 分支——**不 await**。这次同步排在
        // openClawConfigApplyQueue 队尾，前面压着登出/换账号触发的整条网关冷启动
        // 投递（2026-11-12 实测 44.2s），await 会让 renderer 的 store.set 一直
        // 转圈，登录界面白等 37s。凭证在上一行 getStore().set 就已落库，同步
        // 迟早会跑完，失败会走 setExternalError 出横幅。
        //
        // 「登录后必须有一次带凭证的同步把 models.providers 写回来」这个约束
        // 依然成立：这次调用的 rest 语义没有变，只是调用方不再等它。
        console.log('[Main] auth tokens saved (logged in), syncing OpenClaw config (async)...');
        void syncOpenClawConfig({
          reason: 'auth-tokens-login',
          restartGatewayIfRunning: false,
        }).then(
          (syncResult) => {
            if (!syncResult.success) {
              console.error('[OpenClaw] Failed to sync config after auth tokens saved:', syncResult.error);
            }
          },
          (error) => {
            console.error('[OpenClaw] Failed to sync config after auth tokens saved:', error);
          },
        );
      }
    }
  });

  ipcMain.handle('store:remove', (_event, key) => {
    getStore().delete(key);
  });

  ipcMain.handle('enterprise:getConfig', async () => {
    try {
      return getStore().get('enterprise_config') ?? null;
    } catch {
      return null;
    }
  });

  // Network status change handler
  // Remove any existing listener first to avoid duplicate registrations
  ipcMain.removeAllListeners('network:status-change');
  ipcMain.on('network:status-change', (_event, status: 'online' | 'offline') => {
    console.log(`[Main] Network status changed: ${status}`);

    if (status === 'online' && imGatewayManager) {
      console.log('[Main] Network restored, reconnecting IM gateways...');
      imGatewayManager.reconnectAllDisconnected();
    }
  });

  // Log IPC handlers
  ipcMain.handle('log:getPath', () => {
    return getLogFilePath();
  });

  ipcMain.handle('log:openFolder', () => {
    const logPath = getLogFilePath();
    if (logPath) {
      shell.showItemInFolder(logPath);
    }
  });

  ipcMain.handle('log:exportZip', async event => {
    try {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      if (!ownerWindow || ownerWindow.isDestroyed()) {
        return { success: false, error: 'Window is not available' };
      }

      const saveOptions = {
        title: 'Export Logs',
        defaultPath: path.join(app.getPath('downloads'), buildLogExportFileName()),
        filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
      };

      const saveResult = await dialog.showSaveDialog(ownerWindow, saveOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, canceled: true };
      }

      const outputPath = ensureZipFileName(saveResult.filePath);
      const manager = getOpenClawEngineManager();
      const windowsInstallTimingLogEntries = process.platform === 'win32'
        ? Array.from(new Set([APP_NAME, 'NextWork', 'NextWorkTest', 'LobsterAI']))
          .map((dirName) => ({
            archiveName: `${dirName}-install-timing.log`,
            filePath: path.join(app.getPath('appData'), dirName, 'install-timing.log'),
          }))
        : [];
      const archiveResult = await exportLogsZip({
        outputPath,
        entries: [
          ...getRecentMainLogEntries(),
          { archiveName: 'cowork.log', filePath: getCoworkLogPath() },
          ...getRecentComputerUseLogEntries(),
          ...manager.getRecentGatewayLogEntries(),
          ...getRecentOpenClawDailyLogEntries(manager.getOpenClawDailyLogDir()),
          ...windowsInstallTimingLogEntries,
        ],
      });

      return {
        success: true,
        canceled: false,
        path: outputPath,
        missingEntries: archiveResult.missingEntries,
      };
    } catch (error) {
      console.error('[LogExport] export failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export logs',
      };
    }
  });

  // Auto-launch IPC handlers
  ipcMain.handle(AppSettingsIpc.GetAutoLaunch, () => {
    const stored = getStore().get<boolean>('auto_launch_enabled');
    try {
      const status = getAutoLaunchStatus();
      if (stored !== undefined && stored !== status.enabled) {
        console.warn(
          `[AutoLaunch] stored state (${stored}) differs from OS state (${status.enabled}); ${formatAutoLaunchStatusForLog(status)}`,
        );
        getStore().set('auto_launch_enabled', status.enabled);
      }
      return { enabled: status.enabled };
    } catch (error) {
      console.error('[AutoLaunch] failed to read OS state; falling back to stored state:', error);
      return { enabled: stored ?? false };
    }
  });

  ipcMain.handle(AppSettingsIpc.SetAutoLaunch, async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      setAutoLaunchEnabled(enabled);
      const status = await waitForExpectedAutoLaunchStatus(enabled);
      console.log(
        `[AutoLaunch] set requested=${enabled}, actual=${status.enabled}; ${formatAutoLaunchStatusForLog(status)}`,
      );
      if (status.enabled !== enabled) {
        return {
          success: false,
          enabled: status.enabled,
          errorCode: status.status === 'requires-approval'
            ? AppSettingsAutoLaunchErrorCode.RequiresApproval
            : AppSettingsAutoLaunchErrorCode.UpdateFailed,
        };
      }
      getStore().set('auto_launch_enabled', status.enabled);
      return { success: true, enabled: status.enabled };
    } catch (error) {
      console.error('[AutoLaunch] failed to update auto-launch setting:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set auto-launch',
      };
    }
  });

  ipcMain.handle(AppSettingsIpc.GetPreventSleep, () => {
    const enabled = getStore().get<boolean>('prevent_sleep_enabled') ?? false;
    return { enabled };
  });

  ipcMain.handle(AppSettingsIpc.SetPreventSleep, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      setPreventSleepBlockerEnabled(enabled);
      getStore().set('prevent_sleep_enabled', enabled);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set prevent-sleep',
      };
    }
  });

  ipcMain.handle('app:relaunch', () => {
    console.log('[Main] app:relaunch requested, scheduling restart...');
    app.relaunch();
    quitAppWithoutConfirmation('app:relaunch');
  });

  // Window control IPC handlers

  // renderer 渲染出对话主界面首帧后通知 main 显示窗口。首次 show 推迟到这个信号：
  // ready-to-show 触发时 #root 还是空背景，立即 show 会闪现"空框架 + 左上角启动条"。
  // 收到后消费 pendingShowOnFirstFrame 排队（focusMainWindow 实施显示），打开瞬间
  // 即是对话界面数据。开机自启场景 ready-to-show 不设 pending，此处仅标记已渲染
  //（供二次实例焦点逻辑使用），不给桌面弹窗。
  ipcMain.on(AppIpcChannel.RendererFirstPaint, (event) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender !== mainWindow.webContents) return;
    hasRenderedFirstFrame = true;
    macLegacyRetirement.onFirstPaint();
    if (pendingShowOnFirstFrame) {
      pendingShowOnFirstFrame = false;
      focusMainWindow('renderer-first-paint');
    }
    // 主界面已画出：此时再恢复知识审计的待跑批次，避免启动期批次推进（任务状态写库、
    // 启动对账）与首帧抢主线程。（文档解析本身已搬到子进程，见 localDocumentParserClient.ts。）
    startKnowledgeAuditResume();
  });

  ipcMain.on('window-minimize', () => {
    mainWindow?.minimize();
  });

  // macOS 侧栏折叠时隐藏红绿灯（腾出左上角给展开按钮），展开时恢复。
  // 需要 titleBarStyle:'hidden'（hiddenInset 下不生效）。
  ipcMain.on('window:setTrafficLightVisibility', (_event, visible: boolean) => {
    if (isMac && mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setWindowButtonVisibility(Boolean(visible));
      } catch (error) {
        console.warn('[Main] setWindowButtonVisibility failed:', error);
      }
    }
  });

  ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });

  ipcMain.on('window-close', (event) => {
    console.log(`[Main] window-close IPC received from renderer, url=${event.sender.getURL()}`);
    mainWindow?.close();
  });

  ipcMain.handle('window:isMaximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.on(
    'window:showSystemMenu',
    (_event, position: { x?: number; y?: number } | undefined) => {
      showSystemMenu(position);
    },
  );

  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('app:getSystemLocale', () => app.getLocale());
  // 工作目录护栏(2026-11-13 杜英含事故):渲染侧选目录后立即比对安装目录,
  // 命中就地 toast 拦下,不依赖保存时的 IPC 报错。
  ipcMain.handle('app:getInstallDirectory', () => getInstallDirectory());
  ipcMain.handle(AppIpcChannel.GetKeyfromAttribution, () => getKeyfromAttribution(getStore()));

  // Document reading IPC handler（登录相关文案/协议文档，供 DocumentModal 使用）
  ipcMain.handle('app:readDocument', async (_event, documentName: string) => {
    try {
      const fs = await import('fs/promises');
      let documentPath: string;

      if (isDev) {
        // In development, read from public folder
        documentPath = path.join(__dirname, '../../public', documentName);
      } else {
        // In production, read from dist folder (bundled with app)
        documentPath = path.join(__dirname, '../../dist', documentName);
      }

      console.log('[Main] Reading document from:', documentPath);
      const content = await fs.readFile(documentPath, 'utf-8');
      return { success: true, content };
    } catch (error) {
      console.error('[Main] Error reading document:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read document',
      };
    }
  });

  ipcMain.handle(AppIpcChannel.OpenSystemNotificationSettings, async () => {
    try {
      let url: string | null = null;
      if (process.platform === 'darwin') {
        // Deep link into this app's notification permission pane. Unpackaged
        // dev builds have no notification registration to open.
        if (!app.isPackaged) return { success: false, error: 'Unavailable in development builds' };
        url = `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${encodeURIComponent(APP_USER_MODEL_ID)}`;
      } else if (process.platform === 'win32') {
        url = 'ms-settings:notifications';
      }
      if (!url) return { success: false, error: 'Unsupported platform' };
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      console.warn('[DesktopNotification] failed to open system notification settings:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to open system notification settings',
      };
    }
  });

  // ── Auth IPC handlers ──

  /**
   * Helper: Persist auth tokens into the kv store.
   */
  const saveAuthTokens = (accessToken: string, refreshToken: string) => {
    getStore().set('auth_tokens', { accessToken, refreshToken });
    tianwenAutoConnector.schedule('auth:tokens-saved');
  };

  const clearAuthTokens = () => {
    getStore().delete('auth_tokens');
  };

  const getAuthUser = (): Record<string, unknown> | null => {
    try {
      return getStore().get<Record<string, unknown>>(AUTH_USER_STORE_KEY) || null;
    } catch (error) {
      console.warn('[Auth] failed to read cached auth user:', error);
      return null;
    }
  };

  const saveAuthUser = (user: Record<string, unknown>) => {
    try {
      const previousOwnerKey = getCurrentOwnerAccountKey();
      getStore().set(AUTH_USER_STORE_KEY, user);
      syncTianwenAfterAccountChange(previousOwnerKey);
      tianwenAutoConnector.schedule('auth:user-saved');
    } catch (error) {
      console.warn('[Auth] failed to save auth user for attribution:', error);
    }
  };

  let authAccountGeneration = 0;

  const serverModelSyncRecovery = new ServerModelSyncRecovery({
    getScope: () => getAuthTokens()
      ? `${authAccountGeneration}:${getCurrentOwnerAccountKey()}`
      : null,
    isBlocked: () => isHardRestartInFlight()
      || getOpenClawEngineManager().getStatus().phase === OpenClawEnginePhase.Starting
      || getOpenClawEngineManager().getStatus().phase === OpenClawEnginePhase.Installing,
    needsSync: request => request.force
      || !openClawConfigHasServerModels(request.modelIds)
      || !openClawAgentAllowlistsHaveServerModels(request.modelIds),
    sync: async (request, isCurrent) => {
      const result = await syncOpenClawConfig({
        reason: 'server-models-restored',
        expectedServerModelIds: request.modelIds,
        canApply: isCurrent,
      });
      if (!result.success) throw new Error(result.error || 'Server model config sync failed.');
    },
    onError: error => console.error('[Auth:getModels] model config recovery failed:', error),
  });
  const notifyServerModelSyncReady = () => serverModelSyncRecovery.notifyReady();
  getOpenClawEngineManager().on('status', notifyServerModelSyncReady);
  const unsubscribeModelSyncRestart = onHardRestartSettled(notifyServerModelSyncReady);

  const getCurrentMediaAccountScope = (): MediaAccountScope | null => {
    if (!getAuthTokens()) return null;
    // 与账号归属键同源（2026-09-27）。原先这里只从 auth_user 里取字符串型 yid/userId，
    // 而多企业短信登录通道两个都不写、也不认它那个 `String(租户内序号)` 的 id ——
    // 那条通道下发媒体/发布一律 fail-closed 报「请登录」。ownerAccountKey 全链路只做
    // 相等比较（见 mediaAccountIsolation.ts），不发给后端，所以与归属键对齐取值即可。
    const ownerAccountKey = getCurrentOwnerAccountKey();
    if (!ownerAccountKey || ownerAccountKey === LOCAL_ACCOUNT_OWNER_KEY) return null;
    return { ownerAccountKey, accountGeneration: authAccountGeneration };
  };

  const capturePublishingRequest = (): {
    accountScope: MediaAccountScope;
    scopedFetch: typeof fetchWithAuth;
  } => {
    const accountScope = getCurrentMediaAccountScope();
    if (accountScope === null) {
      throw new Error(t('authLoginRequired'));
    }
    return {
      accountScope,
      scopedFetch: createAccountScopedFetch(
        accountScope,
        getCurrentMediaAccountScope,
        fetchWithAuth,
      ),
    };
  };

  const getAuthUserId = (): string | null => {
    try {
      const user = getAuthUser();
      const yid = user?.yid;
      if (typeof yid === 'string' && yid.trim()) return yid;
      const userId = user?.userId;
      if (typeof userId === 'string' && userId.trim()) return userId;
    } catch (error) {
      console.warn('[Auth] failed to read auth user for attribution:', error);
    }
    return null;
  };

  const clearAuthUser = () => {
    try {
      getStore().delete(AUTH_USER_STORE_KEY);
    } catch (error) {
      console.warn('[Auth] failed to clear auth user for attribution:', error);
    }
  };

  const getOrCreateInstallationId = (): string | null => {
    try {
      const existing = getStore().get<string>(INSTALLATION_UUID_KEY);
      if (typeof existing === 'string' && existing.trim()) {
        return existing;
      }
      const nextId = crypto.randomUUID();
      getStore().set(INSTALLATION_UUID_KEY, nextId);
      return nextId;
    } catch (error) {
      console.warn('[Auth] failed to get installation uuid:', error);
      return null;
    }
  };

  const buildKeyfromPayload = (): {
    firstKeyfrom: string;
    latestKeyfrom: string;
    uuid?: string;
    userId?: string;
    version: string;
  } => {
    const { firstKeyfrom, latestKeyfrom } = getKeyfromAttribution(getStore());
    const uuid = getOrCreateInstallationId();
    const userId = getAuthUserId();
    return {
      firstKeyfrom,
      latestKeyfrom,
      ...(uuid ? { uuid } : {}),
      ...(userId ? { userId } : {}),
      version: app.getVersion(),
    };
  };

  const withKeyfromBody = <T extends Record<string, unknown>>(body: T) => ({
    ...body,
    ...buildKeyfromPayload(),
  });

  const emitAuthLifecycleEvent = (event: AuthLifecycleEvent): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(AuthIpcChannel.LifecycleEvent, event);
    }
  };

  const emitAuthSessionChanged = (event: AuthSessionChangedEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(AuthIpcChannel.SessionChanged, event);
      }
    }
  };

  const authSessionManager = new AuthSessionManager({
    getTokens: getAuthTokens,
    saveTokens: tokens => saveAuthTokens(tokens.accessToken, tokens.refreshToken),
    fetch: (url, options) => {
      // tenant-id 与 zs-admin 的登录/登出链路保持一致：refresh 打的是同一套网关。
      const headers = new Headers(options?.headers);
      headers.set('tenant-id', '1');
      return net.fetch(url, { ...options, headers });
    },
    // refreshToken 是 zs-admin 签发的，刷新就必须回 zs-admin —— 绝不能复用
    // getServerApiBaseUrl()。那个函数有两个取值，**都到不了 zs-admin**：
    //   ① newapi_config.apiUrl（模型网关）：实测 POST /api/auth/refresh → 404
    //   ② 回退 https://lobsterai-server.youdao.com（门户网关）：不认 zs-admin 的
    //      token，实测 → 401 {"code":40100,"message":"登录已过期，请重新登录"}
    //
    // 2026-10-26 客户现场（诊断包 c60883ef）两条分支先后都撞上了，刷新**从未成功
    // 过一次**：11:39:06 走 ① 拿 404；16:45:31 走 ② 拿 40100。后果是 token 一过期
    // 就只能靠用户手动重登，且重登成功后 787ms，一个登出前遗留的 in-flight 请求拿到
    // 401 又触发这里，被误判终态后把刚写入的新 token 一并清掉（详见下方
    // TERMINAL_REFRESH_ERROR_CODES 与 authSessionManager 的 superseded 检查）。
    //
    // 端点实测（2026-11-04 后端复核更正）：POST /admin-api/system/auth/refresh
    // 在 zs-admin **不存在**，返回的 HTTP 200 + {"code":401,"msg":"账号未登录"} 是
    // 安全链对未知路径的兜底响应 —— 2026-10-26 用假 token 测到 401 后误判为
    //「端点对了、只是 token 无效」，实际上 refresh 从未成功过一次（11-04 两台测试机
    // 重登后 6.5~7.5 分钟即被踢即此因）。真实契约（AuthController，@PermitAll +
    // @RequestParam）：
    //   POST {zs-admin}/admin-api/system/auth/refresh-token?refreshToken=<刷新令牌>
    // 成功: {"code":0,"data":{"accessToken":...,"refreshToken":...,"expiresTime":...}}
    // 失败: {"code":400,"msg":"无效的刷新令牌"}
    // refreshToken 必须走 query —— JSON body 不生效（服务端不读 body）。
    //（11-30 分支 442763602 做了同款修复，走 endpoints.ts 的共享 helper
    //  getEnterpriseRefreshTokenUrl，两端已合流。）
    getRefreshUrl: getEnterpriseRefreshTokenUrl,
    // body 已无参数可传（token 在 query 上）；保留空 JSON 以维持 POST 语义。
    buildRefreshRequestBody: () => JSON.stringify(withKeyfromBody({})),
    // 凭证确认作废时唯一的自救出口：清认证态 + 通知渲染层回登录页（弹
    // coworkErrorNextWorkLoginExpired 提示）。只动认证相关的 kv 与模型元数据，
    // 不碰对话数据，所以清完重新登录即可恢复。
    //
    // 坑：这个回调只在刷新被判为 TerminalFailure 时才触发。若把更多状态码留作
    // 「瞬态」，用户就会卡在「提示稍后重试」的死循环里、永远等不到去重新登录——
    // 触发条件见 authSessionManager.ts 的 REFRESH_REJECTION_TERMINAL_THRESHOLD。
    //
    // 修好刷新路径后，TerminalFailure 只会在凭证**真的**失效时出现（刷新令牌
    // 无效/过期、企业成员被移出），所以这里直接清除是正确的，不需要再探活兜底。
    onTerminalFailure: () => {
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.RefreshRejected,
        notifyRenderer: true,
      });
    },
    onRefreshSuccess: result => {
      syncOpenClawConfig({
        reason: `token-refresh:${result.reason}`,
        restartGatewayIfRunning: false,
      }).catch((error) => {
        console.warn('[Auth] post-refresh OpenClaw config sync failed:', error);
      });
    },
    onLifecycleEvent: emitAuthLifecycleEvent,
    log: {
      info: message => console.log(message),
      warn: (message, error) => {
        if (error === undefined) {
          console.warn(message);
        } else {
          console.warn(message, error);
        }
      },
    },
  });
  waitForPendingTokenRefresh = () => authSessionManager.waitForPendingRefresh();

  const fetchWithAuth = (url: string, options?: RequestInit): Promise<Response> =>
    authSessionManager.fetchWithAuth(url, options);

  // 11-12 技能加密分发(§14.4):懒刷新的鉴权通道——装机 kid miss 时经
  // setDistributionKeysAuthProvider 拉一次 /api/skill-dist-keys。失败静默退化,
  // 永不阻塞明文技能。
  // ⚠️ 2026-11-16 根因勘误:此前这里把 404 归咎于 Electron net.fetch 的代理/路由
  // 怪癖——错。404 是**真 404**:skillDistributionKeys 当时用 getNextclawAdminBaseUrl
  // (zs-admin)拼 URL,而接口部署在 nextclaw-server(getAppBackendBaseUrl,与
  // /api/skills/list 同服务;curl 实测 zs-admin 404 / nextclaw-server 200+keys)。
  // URL 已在 skillDistributionKeys.ts 修正;Node https 传输保留——与技能市场
  // fetchCustomMarketplace 同姿势,实测可用。
  setDistributionKeysAuthProvider((url: string) => new Promise<Response>((resolve, reject) => {
    import('https').then(https => {
      const headers: Record<string, string> = {
        // 某些网关/WAF 会拒绝无 User-Agent 的请求(返回 404/403);curl/浏览器自带 UA,
        // Node https.get 不带——加上以对齐 curl 行为。
        'User-Agent': 'NextWork-Client/1.1.1',
        'Accept': 'application/json',
      };
      const token = getAuthTokens()?.accessToken?.trim();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const req = https.get(url, { timeout: 10000, headers }, (res) => {
        // Response 转 Web Response 供 skillDistributionKeys 统一消费。
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve(new Response(body, {
            status: res.statusCode ?? 500,
            headers: { 'Content-Type': res.headers['content-type'] ?? 'application/json' },
          }));
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      req.on('timeout', () => { req.destroy(); reject(new Error('Request timeout')); });
    }).catch(reject);
  }));

  getMcpRuntime().setWebSearchHandler(createNextWorkWebSearchHandler({
    fetchWithAuth,
    getBaseUrl: getAppBackendBaseUrl,
  }));

  // show_widget 出图委派：讲解文字仍由用户选的模型写，图交给固定出图模型
  // （deepseek-v4.1-flash-1017，同一张图连续两次明确不满改 deepseek-v4-pro-0813，
  // 失败回落本轮原模型）。规则见 libs/agentEngine/widgetRenderRouting.ts。
  const widgetRenderService = createWidgetRenderRuntime({
    getDatabase: () => getStore().getDatabase(),
    getFallbackModel: (sessionId) => (
      openClawRuntimeAdapter?.getActiveTurnModel(sessionId)
      || resolveCoworkRunModelRef({ sessionId })
      || null
    ),
    getSkillsRoots: () => [
      getSkillManager().getSkillsRoot(),
      path.join(app.getAppPath(), 'SKILLs'),
      path.join(process.resourcesPath ?? '', 'SKILLs'),
    ],
    // 2026-12-03：出图规范正文改由 resources/widget-guidelines/*.md 承载
    // （对标 dsh-inline-visualizer 的 _core + 模块装配）。读不到时 runtime 退回
    // 旧的 visualization-guide 全文，不会让出图整体失效。
    getGuidelinesRoots: () => [
      path.join(app.getAppPath(), 'resources', 'widget-guidelines'),
      path.join(process.resourcesPath ?? '', 'resources', 'widget-guidelines'),
    ],
  });
  getMcpRuntime().setWidgetRenderHandler((request, signal) => widgetRenderService.handle(request, signal));

  const loadAvailableServerModels = async (options: {
    reason: string;
    awaitConfigSync?: boolean;
    forceConfigSync?: boolean;
  }): Promise<ServerModelMetadataInput[]> => {
    // 数据源：平台模型清单（/api/platform/modellist），与 renderer 的 auth:getModels、
    // 启动预热 `fetchServerModels` 走同一条**实测可用**的路。**绝不用**
    // getServerApiBaseUrl()/api/models/available —— 该 baseUrl 被 newapi_config
    // 覆盖成 model-api-test.maas.com.cn，那个域名返回非信封体
    //（`{"message":"无权进行此操作，access token 无效","success":false}`，无 code/data），
    // 旧代码在下面 throw，于是整条链路在第一步就炸。
    // 2026-09-27 用户机器实测（定时任务「成语」每 5 分钟一轮、模型 glm-5.1）：
    // 15:15:03.928 `[Auth:getModels] Response data: {...access token 无效...}`
    // → 15:15:03.930 `[CronJobService] model-unavailable auto retry failed`
    // —— 相隔 2ms、每轮恒伴发生：定时任务的「模型不可用」兜底一次都没换成过模型，
    // 任务就一轮轮躺在死模型上失败，用户看到的就是「模型不可用却没自动切」。
    // 同款端点纪律的其它两处头注：startupCacheWarmup.ts 的 fetchServerModels、
    // initApp 里的启动预热闭包。
    const preflightTokens = getAuthTokens();
    const preflightDepartmentId = getAuthUserDepartmentId();
    const catalog = preflightTokens && preflightDepartmentId
      ? await loadServerModelCatalog(
        { accessToken: preflightTokens.accessToken, departmentId: preflightDepartmentId },
        { force: true },
      )
      : null;
    if (!catalog) {
      throw new Error('Server model endpoint unavailable (no catalog).');
    }
    if (catalog.stale) {
      // 只拿到上次成功的旧清单：没有新信息，但**仍然**往下走同步 —— 兜底的目的是
      // 「让引擎的 allowlist 跟上这份目录」，旧目录也比落后的 allowlist 强。
      //（auth:getModels 常规路径在 stale 时跳过同步，两者语义不同，不要互相看齐。）
      console.warn(
        '[Auth:getModels] preflight refresh served a stale model catalog; '
        + 'syncing the allowlist from it anyway',
      );
    }
    const data = {
      code: 0,
      data: [
        ...mapPlatformModelRowsToMetadata('文本生成', catalog.rows.text),
        ...mapPlatformModelRowsToMetadata('图像生成', catalog.rows.image),
      ],
    };

    const serverModelsChanged = updateServerModelMetadata(data.data);
    const serverModelIds = data.data.map(model => model.modelId);
    const serverModelsMissingFromConfig = !openClawConfigHasServerModels(serverModelIds);
    // F3：首次 getModels（快照为空）时直接把快照锚定，无论配置是否已含这些模型——
    // 首个 getModels 永不触发硬重启。若这些模型确实还没进 openclaw.json，由本路径
    // 下方的 `syncServerModelConfigIfNeeded`（restartGatewayIfRunning:false）把 allowlist
    // 写进去，网关下次自然加载；需要整进程重启才真 kill 的由主 handler 的 `server-models-updated`
    // 异步 sync 负责，它复用 bootstrap 正在跑的那趟启动，不额外重载。见主 getModels handler 内同款注释。
    if (!lastSyncedServerModelSnapshot) {
      lastSyncedServerModelSnapshot = {
        serverModelIds: [...serverModelIds].sort(),
        appliedAt: Date.now(),
      };
    }
    const configSyncOptions = {
      metadataChanged: serverModelsChanged,
      modelsMissingFromConfig: serverModelsMissingFromConfig,
      forceConfigSync: options.forceConfigSync,
    };
    if (shouldSyncServerModelConfig(configSyncOptions)) {
      console.log(
        `[Auth:getModels] syncing OpenClaw config for ${serverModelIds.length} server model(s); `
        + `metadataChanged=${serverModelsChanged} missingFromConfig=${serverModelsMissingFromConfig} `
        + `forced=${options.forceConfigSync === true}`,
      );
      const syncPromise = syncServerModelConfigIfNeeded({
        ...configSyncOptions,
        sync: () => syncOpenClawConfig({
          reason: options.reason,
          restartGatewayIfRunning: false,
        }),
      });
      if (options.awaitConfigSync) {
        await syncPromise;
      } else {
        syncPromise.catch((error) => {
          console.warn('[Auth:getModels] failed to sync OpenClaw config after loading server models:', error);
        });
      }
    } else {
      console.debug('[Auth:getModels] server model metadata unchanged, skipping config sync');
    }

    return data.data.map((model) => {
      const metadata = getServerModelMetadata(model.modelId);
      return {
        ...model,
        runtimeProfile: metadata?.runtimeProfile,
        supportsImage: metadata?.supportsImage,
        supportsVideo: metadata?.supportsVideo,
        supportsThinking: metadata?.supportsThinking,
        supportsToolCalling: metadata?.supportsToolCalling,
        agenticReady: metadata?.agenticReady,
        contextWindow: metadata?.contextWindow,
        maxTokens: metadata?.maxTokens,
        explicitContextCache: metadata?.explicitContextCache,
      };
    });
  };

  let pendingServerModelPreflightRefresh: Promise<ServerModelMetadataInput[]> | null = null;

  const refreshServerModelsForRunPreflight = (): Promise<ServerModelMetadataInput[]> => {
    if (pendingServerModelPreflightRefresh) {
      return pendingServerModelPreflightRefresh;
    }
    pendingServerModelPreflightRefresh = loadAvailableServerModels({
      reason: 'server-model-run-preflight',
      awaitConfigSync: true,
      forceConfigSync: true,
    }).finally(() => {
      pendingServerModelPreflightRefresh = null;
    });
    return pendingServerModelPreflightRefresh;
  };



  const resolveCoworkRunModelRef = (options: {
    sessionId?: string;
    modelOverride?: string;
    agentId?: string;
    /**
     * 渲染层手选模型模式。手选态**不清**会话里攥着的模型引用 —— 哪怕它已被服务端
     * 下架：那是用户自己选的，报错就报错（2026-09-22 用户明确要求："不要改，
     * auto 模式才改"）。这一刀只砍 auto 态：auto 轮的模型由引擎路由，会话里那份
     * 陈旧引用是系统留下的脏数据，留着只会让每轮失败。
     */
    manualModelSelection?: boolean;
    /**
     * 本轮是媒体生成轮（生图/生视频），判定口径见 src/main/mediaTurnModelRouting.ts。
     * 媒体轮**忽略手选的对话模型**，直接用 agent 默认模型（2026-10-10 用户要求：
     * 手选模型跑不了不该连累一轮生图）；同时**不动**会话里攥着的手选引用 —— 只是
     * 这一轮不用它。
     */
    mediaGenerationTurn?: boolean;
  }): string => {
    const coworkStore = getCoworkStore();
    const session = options.sessionId
      ? coworkStore.getSession(options.sessionId)
      : null;
    // 会话里攥着已被服务端下架的模型时，先清掉（见 isRetiredServerModelRef 注释，
    // 2026-09-22 实测场景）：不清的话它既会以 sessionOverride 形态让每轮
    // sessions.patch 撞上网关的 "model not allowed"（整轮失败，用户看到
    // "当前模型已不可用，请重新选择"），又会因为短 id 与 agent 默认模型不等而被
    // isSessionModelUserPicked 误判成"用户手选"，把引擎路由、vision 路由和 auto
    // failover 全部挡掉 —— 系统自己写进去的脏数据被当成用户决定。清掉后回落
    // agent 默认模型（配置同步时已换成服务端新的可用基线）。
    //
    // ⚠️ 只清 auto 态（`manualModelSelection !== true`）：手选态下这份引用可能是
    // 用户真的选了它 —— **一个字都不许动**，不清引用、不换模型，让引擎的
    // "model not allowed" 如实展示给用户，由他自己改。完整纪律见
    // coworkAutoFailover.ts 文件头的《改这条链路之前必读》。
    if (
      options.mediaGenerationTurn !== true
      && options.manualModelSelection !== true
      && session?.modelOverride
      && isRetiredServerModelRef(session.modelOverride, getAutoFailoverAvailableModelIds())
    ) {
      console.warn(
        `[CoworkAutoFailover] session ${session.id} still pinned the retired model `
        + `"${session.modelOverride}"; clearing it and falling back to the agent default.`,
      );
      coworkStore.updateSession(session.id, { modelOverride: '' }, { touchUpdatedAt: false });
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(CoworkIpcChannel.SessionModelOverrideChanged, {
            sessionId: session.id,
            modelOverride: '',
          });
        }
      }
      // 局部视图同步，避免下面这条链路继续读到刚清掉的值。
      session.modelOverride = '';
    }
    const agentId = options.agentId?.trim() || session?.agentId || 'main';
    // 媒体轮：本轮忽略手选（options.modelOverride 与 session.modelOverride 都不看），
    // 直接用 agent 默认模型。上面的陈旧引用清理同样被 mediaGenerationTurn 挡着 ——
    // 手选态一个字不动，只是这一轮不用它（2026-10-10 用户要求）。
    const rawModelRef = options.mediaGenerationTurn === true
      ? (getAgentManager().getAgent(agentId)?.model?.trim() || resolveDefaultAgentModelRef())
      : (options.modelOverride?.trim()
        || session?.modelOverride?.trim()
        || getAgentManager().getAgent(agentId)?.model?.trim()
        || resolveDefaultAgentModelRef());
    return rawModelRef?.trim() || '';
  };

  const getServerModelRunGateError = (reason: ServerModelRunGateReason): string => {
    switch (reason) {
      case ServerModelRunGateReason.MetadataMissing:
        return t('serverModelMetadataUnavailable');
      case ServerModelRunGateReason.RuntimeProfileMissing:
      case ServerModelRunGateReason.RuntimeProfileUnsupported:
      case ServerModelRunGateReason.TransportUnsupported:
        return t('serverModelRuntimeProfileUnsupported');
      case ServerModelRunGateReason.ToolCallingUnavailable:
        return t('serverModelToolCallingUnavailable');
      case ServerModelRunGateReason.AgenticNotReady:
        return t('serverModelAgenticNotReady');
    }
  };

  const ensureServerModelReadyForRun = async (
    modelRef: string,
  ): Promise<{ allowed: true } | { allowed: false; error: string }> => {
    const resolveRunModelRef = () => resolveServerModelRefForRun({
      modelRef,
      availableProviders: buildAvailableOpenClawProviders(),
      isKnownServerModelCandidate: isKnownPackageKimiK3ModelId,
    });
    const blockForUnavailableIdentity = (
      status: string,
      modelId: string,
      providerIds?: string[],
    ): { allowed: false; error: string } => {
      console.warn(
        `[Cowork] blocked server model run for "${modelId}"; `
        + `providerResolution=${status}`
        + (providerIds?.length ? ` providers=${providerIds.join(',')}` : ''),
      );
      return {
        allowed: false,
        error: t('serverModelMetadataUnavailable'),
      };
    };

    let resolution = resolveRunModelRef();
    let refreshed = false;
    if (resolution.status === ServerModelRefResolutionStatus.RefreshRequired) {
      try {
        await refreshServerModelsForRunPreflight();
        refreshed = true;
      } catch (error) {
        console.warn(
          `[Cowork] failed to refresh server model metadata before resolving "${resolution.modelId}":`,
          error,
        );
        return {
          allowed: false,
          error: t('serverModelMetadataUnavailable'),
        };
      }
      resolution = resolveRunModelRef();
    }

    if (resolution.status === ServerModelRefResolutionStatus.Ambiguous) {
      return blockForUnavailableIdentity(
        resolution.status,
        resolution.modelId,
        resolution.providerIds,
      );
    }
    if (resolution.status === ServerModelRefResolutionStatus.RefreshRequired) {
      return blockForUnavailableIdentity(resolution.status, resolution.modelId);
    }
    if (
      resolution.status === ServerModelRefResolutionStatus.NonServer
      || resolution.status === ServerModelRefResolutionStatus.Unresolved
    ) {
      return { allowed: true };
    }

    let gate = evaluateServerModelRunGate(resolution.modelId);
    const requiresFreshK3Metadata = gate.allowed === true
      && gate.metadata.runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3;
    if (!refreshed && (gate.allowed === false || requiresFreshK3Metadata)) {
      try {
        await refreshServerModelsForRunPreflight();
        refreshed = true;
      } catch (error) {
        console.warn(
          `[Cowork] failed to refresh server model metadata before run for "${resolution.modelId}":`,
          error,
        );
        return {
          allowed: false,
          error: t('serverModelMetadataUnavailable'),
        };
      }
      const refreshedResolution = resolveRunModelRef();
      if (
        refreshedResolution.status !== ServerModelRefResolutionStatus.Server
        || refreshedResolution.modelId !== resolution.modelId
      ) {
        return blockForUnavailableIdentity(
          refreshedResolution.status,
          refreshedResolution.modelId,
          'providerIds' in refreshedResolution
            ? refreshedResolution.providerIds
            : undefined,
        );
      }
      resolution = refreshedResolution;
      gate = evaluateServerModelRunGate(resolution.modelId);
    }
    if (gate.allowed === true) {
      let servedOk = isGatewayServingServerModels([resolution.modelId]);
      if (!servedOk) {
        // 冷启动窗口（spawn→last-good ~13s）内先等待而非立刻报错；等不到才走 recovery。
        servedOk = await waitForGatewayServingServerModels([resolution.modelId]);
        if (servedOk) {
          console.info(
            `[Cowork] server model "${resolution.modelId}" became available after cold-start wait.`,
          );
        }
      }
      if (!servedOk) {
        console.warn(
          `[Cowork] gateway has not loaded server model "${resolution.modelId}"; forcing config apply before run.`,
        );
        const syncResult = await syncOpenClawConfig({
          reason: 'server-model-run-gateway-allowlist-recovery',
          restartGatewayIfRunning: true,
          expectedServerModelIds: [resolution.modelId],
        });
        if (!syncResult.success) {
          // sync 报失败不等于模型不可用：硬重启后的 last-good 校验（12s）在慢机上
          // 同样会超时，而那时网关其实已经从这份配置跑起来了。以网关实际状态为准，
          // 只把失败记进日志便于取证。
          console.warn(
            `[Cowork] config recovery for "${resolution.modelId}" reported failure (${syncResult.error ?? 'unknown'}); judging by the gateway's actual state instead.`,
          );
        }
        // sync 返回成功**不等于** last-good 已落盘：`restartGatewayIfRunning:true` 在
        // 「配置无变化 + 网关从当前配置启动」时走 `bootedFromCurrentConfig` 短路，
        // 1ms 返回 success 但没重启（2026-10-29 客户机 12:09:43 实录）。原代码在这里
        // 同步复查一次 last-good 就判死，于是短路的成功被读成失败。改成再给一轮等待：
        // 新判据能凭「网关 running + 读的就是这份配置且含该模型」立刻成立；
        // sync 真重启了的场景，也留出 phase 切 running 的余量。
        servedOk = isGatewayServingServerModels([resolution.modelId])
          || await waitForGatewayServingServerModels(
            [resolution.modelId],
            GATEWAY_LAST_GOOD_VERIFY_TIMEOUT_MS,
          );
        if (!servedOk) {
          console.warn(
            `[Cowork] blocked server model run for "${resolution.modelId}"; gateway allowlist is not ready after recovery.`,
          );
          return {
            allowed: false,
            error: t('serverModelMetadataUnavailable'),
          };
        }
      }
      if (!openClawGatewayLastGoodConfigHasServerModels([resolution.modelId])) {
        // 放行了但 last-good 还没落盘 —— 这正是 2026-10-29 那台慢机的形态。
        // 留一条正向记录，下次再有人报「平台模型信息暂不可用」时能一眼区分
        // 「走了新判据放行」还是「根本没走到这里」。
        console.info(
          `[Cowork] server model "${resolution.modelId}" served by the running gateway from the current config; last-good snapshot still pending.`,
        );
      }
      return { allowed: true };
    }

    console.warn(
      `[Cowork] blocked server model run for "${resolution.modelId}"; reason=${gate.reason}.`,
    );
    return {
      allowed: false,
      error: getServerModelRunGateError(gate.reason),
    };
  };

  // Live catalog snapshot for the auto-failover candidate filter comes from
  // the module-level getAutoFailoverAvailableModelIds above so the pre-run
  // gate here and the adapter's in-turn failover see the SAME view.

  /**
   * Pre-run server-model gate with the auto-mode failover (2026-09-17
   * leader decision ①: "auto 模式不能写死，需要有保底" — a model the backend
   * disabled must not surface an error on an auto session). When the gate
   * blocks an AUTO session's baseline before the turn starts, the agent
   * baseline (the auto-mode runtime default — replacing a disabled one is
   * self-healing, not a user decision) switches to the next domestic
   * candidate and the gate re-runs; an exhausted chain returns the block as
   * before. User-picked model overrides never switch — an explicit pick is
   * the user's call, they see the error and choose.
   */
  const ensureServerModelReadyForRunWithAutoFailover = async (options: {
    sessionId?: string;
    modelOverride?: string;
    agentId?: string;
    /**
     * 渲染层手选模型模式。手选模型不可用时**不许**换模型重试 —— 直接把这轮的
     * gate 错误交给用户看（2026-09-22 用户要求：非 auto 模式不要给我切换）。
     */
    manualModelSelection?: boolean;
    /**
     * 本轮是媒体生成轮（见 src/main/mediaTurnModelRouting.ts）。媒体轮**不进**
     * 下面的候选重试循环 —— 那条链会 updateAgent 把用户的 agent 默认模型整条换掉，
     * 违反「忽略手选但不写回」。媒体轮只对 agent 默认模型判一次 gate，允许就放行、
     * 拦下就把错误如实交出去。
     */
    mediaGenerationTurn?: boolean;
  }): Promise<{ allowed: true } | { allowed: false; error: string }> => {
    // auto 态的候选重试：只在引擎 gate 拦下、且用户没手选时才换模型。候选一律由
    // resolveNextAutoFailoverModel 从路由链里取（见下面的循环），**不许**把用户
    // 手选的模型或非 auto 路径上的模型塞进来当候选。手选态（manualModelSelection
    // 或本轮显式 override）直接把 gate 错误返回给用户。完整纪律见
    // coworkAutoFailover.ts 文件头的《改这条链路之前必读》。
    const hasUserOverride = Boolean(options.modelOverride?.trim());
    let modelRef = resolveCoworkRunModelRef(options);
    let gate = await ensureServerModelReadyForRun(modelRef);
    if (
      gate.allowed === true
      || hasUserOverride
      || options.manualModelSelection === true
      || options.mediaGenerationTurn === true
      || !isAutoFailoverEnabled()
      || !isEngineRouteTierEnabled()
    ) {
      return gate;
    }
    const agentId = options.agentId?.trim()
      || (options.sessionId ? getCoworkStore().getSession(options.sessionId)?.agentId : '')
      || 'main';
    const tried: string[] = [];
    for (;;) {
      tried.push(modelRef);
      const next = resolveNextAutoFailoverModel({
        tier: resolveTierForModel(modelRef),
        triedModels: tried,
        availableModelIds: getAutoFailoverAvailableModelIds(),
      });
      if (!next) {
        console.warn(
          `[CoworkAutoFailover] pre-run gate blocked model "${modelRef}" and the candidate chain is exhausted `
          + `(tried: ${tried.map(normalizeModelIdForFailover).join(', ')}); surfacing the gate error.`,
        );
        return gate;
      }
      console.warn(
        `[CoworkAutoFailover] pre-run gate blocked model "${modelRef}"; switching the agent baseline `
        + `for "${agentId}" to "${next}" and re-gating.`,
      );
      modelRef = next;
      getCoworkStore().updateAgent(agentId, { model: next });
      gate = await ensureServerModelReadyForRun(modelRef);
      if (gate.allowed === true) return gate;
    }
  };

  const extractSessionIdFromKey = (sessionKey: string): string | null =>
    resolveCoworkSessionIdByOpenClawSessionKey(getStore().getDatabase(), sessionKey);

  /**
   * Handle media generation tool callbacks from the OpenClaw plugin.
   */
  const handleMediaGenerationCallback = async (request: {
    tool: string;
    args: Record<string, unknown>;
    context: { sessionKey: string; toolCallId: string };
  }): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean; details?: Record<string, unknown> }> => {
    const { tool, args } = request;
    const skinRuntime = getSkinRuntimeController();
    if (skinRuntime.handlesTool(tool)) {
      return skinRuntime.handleToolRequest(request);
    }
    const toolKind = getMediaGenerationToolKind(tool) ?? 'video';
    const action = (args.action as string) || 'generate';
    const serverBaseUrl = getAppBackendBaseUrl();
    const sessionId = extractSessionIdFromKey(request.context.sessionKey);
    const selection = resolveMediaSelectionForSession(sessionId);
    const prompt = typeof args.prompt === 'string' ? args.prompt : '';
    const explicitModel = canonicalizeMediaModelId(typeof args.model === 'string' ? args.model : '');
    // 2026-09-28: `modelId` is the "currently armed media model" and its media
    // type is whatever `mode` says it is — it is NOT a type-agnostic fallback.
    // Using `selection.videoModelId || selection.modelId` for the video tool
    // meant that under `mode:'auto'` (where `modelId` is the image model) the
    // model's explicit video pick was rewritten to the image model:
    //   tool=nextclaw_video_generate selectedModel=wan2.7-image-pro
    //   selectedModelSource=selection-override   (2026-09-28 main log)
    // So: video falls back to `modelId` only when `mode` says that model IS a
    // video model; image keeps the old fallback except under `mode:'video'`.
    // 2026-10-21: `selection-override` 这个 source 取值已移除（见下方 honoring 注释），
    // 上面这行是历史日志原文，别再按它去找当前代码里的分支。
    const selectionModelForTool = isImageMediaGenerationTool(tool)
      ? (selection?.imageModelId
        || (selection?.mode !== MediaSelectionMode.Video ? selection?.modelId : '')
        || '')
      : (selection?.videoModelId
        || (selection?.mode === MediaSelectionMode.Video ? selection?.modelId : '')
        || '');
    const resolvedModelFromSelection = canonicalizeMediaModelId(selectionModelForTool);
    const { model: selectedModel, source: selectedModelSource } = resolveEffectiveMediaModel({
      explicitModel,
      selectionModel: resolvedModelFromSelection,
    });

    if (action === 'generate' && tool === MediaGenerationTool.Image) {
      const skinPreflight = await skinRuntime.preflightLobsterImageGeneration(
        sessionId,
        selection,
      );
      if (skinPreflight) return skinPreflight;
    }

    // 2026-11-17 用户拍板：**图片/视频模型只看用户手选，选了哪个走哪个。**
    // 规则本体与完整取证见 mediaGenerationPolicy 的 `resolveEffectiveMediaModel`。
    // 现场：手选 g-image-2 后说「再生成一个机器风格的」（省略"图片"二字）→
    // 意图判据未命中 → 没注入「必须用 g-image-2」→ 模型从上一轮 tool_call 里
    // 抄了 qwen-image-2.0-pro。旧规则「显式优先」让这个抄来的名字顶掉了手选，
    // 界面标签显示 qwen，g-image-2 全程没生效。
    // 现在的口径：selection 是用户的媒体模型选择，**优先于**调用方点名的模型名；
    // 只有本会话没有任何媒体 selection 时，才回落到 args.model。
    // （2026-10-21 那版翻转的背景是 nextppt 点名 qwen 保中文逐字准确，那份技能
    //   需要特定模型时应由用户手选，详见 mediaGenerationPolicy 的注释。）
    if (action === 'generate' && explicitModel && resolvedModelFromSelection && explicitModel !== resolvedModelFromSelection) {
      console.log(`[MediaGeneration] using session selection "${resolvedModelFromSelection}" over caller-named model "${explicitModel}" (selectionMode=${selection?.mode ?? 'none'}).`);
    }
    console.log('[MediaGeneration] received tool request:', serializeForLog({
      tool,
      action,
      sessionId: sessionId ?? '',
      toolCallId: request.context.toolCallId,
      selectionMode: selection?.mode ?? 'none',
      selectedModel,
      selectedModelSource,
      promptLength: prompt.length,
      promptPreview: prompt.slice(0, 120),
    }));

    // Tool gating: for generate action, check if media selection allows this tool
    if (action === 'generate') {
      const gate = resolveMediaGenerationGate({ action, tool, selection });
      if (gate.allowed === false) {
        if (gate.reason === MediaGenerationGateReason.MediaNotEnabled) {
          console.warn('[MediaGeneration] blocked generate request because no media model was selected for this turn.');
        } else {
          console.warn('[MediaGeneration] blocked generate request because the selected turn model has a different media type.');
        }
        return {
          content: [{ type: 'text', text: gate.message }],
          isError: true,
          details: { status: 'failed', warnings: [gate.reason] },
        };
      }
    }

    try {
      if (action === 'list') {
        const mediaType = toolKind;
        const models = await fetchPlatformMediaModels(mediaType);
        console.log(`[MediaGeneration] platform returned ${models.length} ${mediaType} models.`);
        let text = models.length > 0
          ? `Available ${mediaType} models:\n\n${(models as Array<{ modelId: string; displayName: string; capabilities?: string; parameterSpec?: Record<string, unknown> }>).map(m => {
              let line = `### ${m.displayName} (model: "${m.modelId}")`;
              if (m.capabilities) line += `\n${m.capabilities}`;
              if (m.parameterSpec) line += `\nSupported parameters:\n${JSON.stringify(m.parameterSpec, null, 2)}`;
              return line;
            }).join('\n\n')}`
          : `No ${mediaType} models available.`;
        // 2026-10-21：措辞从「You MUST use this model / Do NOT choose a different model」
        // 改成"不点名才走它"。原来那句把**兜底默认**说成了硬约束：nextppt 技能点名
        // qwen-image-2.0-pro（中文长文本能逐字写对）时，这句要它用 seedream、技能要它用
        // qwen，两边打架（客户机包 d3131d3d，8 页幻灯片中文全糊）。现在显式点名优先，
        // 这句只交代"没点名时的默认是谁"。
        if (resolvedModelFromSelection) {
          text += `\n\n---\n**Note:** If you pass \`model\` explicitly, that choice wins. When you omit \`model\`, generation runs with "${resolvedModelFromSelection}" — the model currently selected in this session.`;
        }
        return { content: [{ type: 'text', text }], details: { status: 'succeeded', models } };
      }

      if (action === 'status') {
        const taskId = args.taskId as string;
        if (!taskId) {
          console.warn('[MediaGeneration] blocked status request because taskId was missing.');
          return { content: [{ type: 'text', text: 'taskId is required for status action.' }], isError: true };
        }
        const pollCount = incrementMediaStatusPollCount(sessionId, taskId);
        const trackedTask = pendingMediaTasks.get(taskId);
        if (shouldUseDirectNewapiVideoStatus({
          toolKind,
          trackedTask,
          selectedModel,
        })) {
          if (sessionId) {
            markMediaTaskHandledByStatusPolling(sessionId, taskId);
          }
          const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
          const baseUrl = normalizeNewapiBaseUrl(String(newapiConfig?.apiUrl || ''));
          const apiKey = String(newapiConfig?.apiKey || '').trim();
          const requestUrl = `${baseUrl}/videos/${encodeURIComponent(taskId)}`;
          console.log(`[MediaGeneration] checking direct NewAPI video task status for task ${taskId}.`);
          console.log([
            '===== VIDEO STATUS DEBUG (DIRECT) =====',
            `taskId: ${taskId}`,
            `url: ${sanitizeUrlForLog(requestUrl)}`,
            'Authorization: Bearer [redacted]',
            '======================================',
          ].join('\n'));
          const resp = await fetch(requestUrl, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          console.log(`[MediaGeneration] direct NewAPI video task status returned HTTP ${resp.status}.`);
          const body = await resp.json() as Record<string, unknown>;
          if (!resp.ok) {
            const errorMessage = pickFirstString(
              (body.error as Record<string, unknown> | undefined)?.message,
              body.message,
              `HTTP ${resp.status}`,
            );
            return { content: [{ type: 'text', text: errorMessage || 'Failed to get task status.' }], isError: true };
          }
          const task = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
          const rawStatus = pickFirstString(task.status, task.state) || 'processing';
          const status = rawStatus === 'completed' ? 'succeeded' : rawStatus;
          const progress = typeof task.progress === 'number'
            ? task.progress
            : typeof task.progress === 'string' && task.progress.trim()
              ? Number(task.progress)
              : undefined;
          const assets = resolveDirectNewapiVideoResultAssets({ baseUrl, apiKey, taskId, task, status });
          const resultUrls = assets.map(asset => asset.url);
          if (sessionId && TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
            pendingMediaTasks.delete(taskId);
          }
          // `details` 会原样进渲染进程（emitMediaStatusPollUpdate / 工具结果），
          // 而直连资产的 `requestHeaders` 里是 NewAPI 的 Bearer key —— 落盘失败
          // 时 detailsAssets 会退回到这一份原始 assets，**必须**先抹掉再往外发。
          let detailsAssets: unknown[] = redactMediaAssetHeaders(assets);
          let resultLines = resultUrls.map(url => `  - ${url}`);
          let durationLines: string[] = [];
          if (status === 'succeeded' && sessionId) {
            const persistResult = await persistGeneratedVideos(
              sessionId,
              withMediaTaskRequestedFileName(assets, sessionId, taskId),
            );
            if (persistResult && persistResult.saved.length > 0) {
              detailsAssets = persistResult.saved;
              resultLines = persistResult.saved.map(asset =>
                `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
              );
              durationLines = await buildVideoDurationLinesForAssets(
                persistResult.saved,
                readMediaTaskRequestedDurationSeconds(sessionId, taskId),
              );
            }
          }
          const resolvedModel = mediaModelIdForOutput(task.model, trackedTask?.model || selectedModel);
          const details = {
            taskId,
            status,
            ...(Number.isFinite(progress) ? { progress } : {}),
            ...(pollCount > 1 ? { pollCount } : {}),
            model: resolvedModel,
            mediaType: 'video',
            ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          };
          if (sessionId) {
            emitMediaStatusPollUpdate({
              sessionId,
              toolCallId: request.context.toolCallId,
              details,
            });
          }
          return {
            content: [{
              type: 'text',
              text: [
                `Task ID: ${taskId}`,
                `Model: ${resolvedModel}`,
                `Status: ${status}`,
                ...(Number.isFinite(progress) ? [`Progress: ${progress}%`] : []),
                ...(resultLines.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
                ...durationLines,
              ].join('\n'),
            }],
            details,
          };
        }
        const mediaType = toolKind === 'image' ? 'images' : 'videos';
        const statusMediaType = toolKind;
        if (sessionId && statusMediaType === 'video') {
          markMediaTaskHandledByStatusPolling(sessionId, taskId);
        }
        console.log(`[MediaGeneration] checking ${mediaType} task status for task ${taskId}.`);
        const resp = await fetchWithAuth(`${serverBaseUrl}/api/media/${mediaType}/tasks/${taskId}`);
        console.log(`[MediaGeneration] server returned HTTP ${resp.status} for ${mediaType} task status.`);
        const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };
        if (body.code !== 0) {
          console.warn('[MediaGeneration] server rejected task status request:', serializeForLog({ mediaType, taskId, code: body.code, message: body.message }));
          return { content: [{ type: 'text', text: body.message || 'Failed to get task status.' }], isError: true };
        }
        const task = body.data!;
        const status = task.status as string;
        const resultUrls = (task.resultUrls as string[]) || [];
        const outputModel = mediaModelIdForOutput(task.model);
        const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
          ? task.upstreamModel.trim()
          : undefined;
        const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
          ? task.modelSelectionReason.trim()
          : undefined;
        if (sessionId && TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          markMediaTaskHandledByStatusPolling(sessionId, taskId);
        }
        const assets = resultUrls.map((url, outputIndex) => ({
          type: statusMediaType,
          url,
          outputIndex,
          mimeType: resolveGeneratedMediaAssetMimeType(statusMediaType, url),
        }));

        let resultLines: string[];
        let detailsAssets: unknown[] = assets;
        let durationLines: string[] = [];
        if (status === 'succeeded' && statusMediaType === 'image' && sessionId) {
          const persistResult = await persistGeneratedImages(
            sessionId,
            assets,
            trackedTask?.imageEdit,
            taskId,
          );
          if (persistResult && persistResult.saved.length > 0) {
            detailsAssets = persistResult.saved;
            resultLines = persistResult.saved.map(asset =>
              `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
            );
          } else {
            resultLines = resultUrls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`);
          }
        } else if (status === 'succeeded' && statusMediaType === 'video' && sessionId) {
          const persistResult = await persistGeneratedVideos(
            sessionId,
            withMediaTaskRequestedFileName(assets, sessionId, taskId),
          );
          if (persistResult && persistResult.saved.length > 0) {
            detailsAssets = persistResult.saved;
            resultLines = persistResult.saved.map(asset =>
              `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
            );
            durationLines = await buildVideoDurationLinesForAssets(
              persistResult.saved,
              readMediaTaskRequestedDurationSeconds(sessionId, taskId),
            );
          } else {
            resultLines = resultUrls.map(url => `  - ${url}`);
          }
        } else {
          resultLines = statusMediaType === 'image'
            ? resultUrls.map((_url, index) => `  - Generated image ${index + 1}`)
            : resultUrls.map(url => `  - ${url}`);
        }

        const lines = [
          `Task ID: ${task.upstreamTaskId || task.taskId}`,
          `Model: ${outputModel}`,
          ...(upstreamModel ? [`Selected model: ${upstreamModel}`] : []),
          ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
          `Status: ${status}`,
          ...(task.progress ? [`Progress: ${task.progress}%`] : []),
          ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
          ...durationLines,
          ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
        ];
        const details = {
          taskId: String(task.taskId),
          ...(task.upstreamTaskId ? { upstreamTaskId: String(task.upstreamTaskId) } : {}),
          status,
          ...(pollCount > 1 ? { pollCount } : {}),
          model: outputModel,
          ...(upstreamModel ? { upstreamModel } : {}),
          ...(modelSelectionReason ? { modelSelectionReason } : {}),
          mediaType: statusMediaType,
          ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          ...(task.quotaRemaining != null ? { billing: { quotaRemaining: task.quotaRemaining } } : {}),
        };
        if (sessionId) {
          emitMediaStatusPollUpdate({
            sessionId,
            toolCallId: request.context.toolCallId,
            details,
          });
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details,
        };
      }

      if (action === 'cancel' && isVideoMediaGenerationTool(tool)) {
        const taskId = args.taskId as string;
        if (!taskId) {
          console.warn('[MediaGeneration] blocked cancel request because taskId was missing.');
          return { content: [{ type: 'text', text: 'taskId is required for cancel action.' }], isError: true };
        }
        const trackedTask = pendingMediaTasks.get(taskId);
        if (trackedTask?.backendKind === 'newapi-video') {
          return {
            content: [{ type: 'text', text: 'Direct NewAPI video tasks currently do not support cancel.' }],
            isError: true,
            details: { taskId, status: 'failed', warnings: ['NEWAPI_VIDEO_CANCEL_UNSUPPORTED'] },
          };
        }
        console.log(`[MediaGeneration] cancelling video task ${taskId}.`);
        const resp = await fetchWithAuth(`${serverBaseUrl}/api/media/videos/tasks/${taskId}/cancel`, { method: 'POST' });
        console.log(`[MediaGeneration] server returned HTTP ${resp.status} for video task cancel.`);
        const body = await resp.json() as { code: number; message?: string };
        if (body.code !== 0) {
          console.warn('[MediaGeneration] server rejected task cancel request:', serializeForLog({ taskId, code: body.code, message: body.message }));
          return { content: [{ type: 'text', text: body.message || 'Failed to cancel task.' }], isError: true };
        }
        return {
          content: [{ type: 'text', text: `Task ${taskId} cancelled successfully.` }],
          details: { taskId, status: 'cancelled' },
        };
      }

      // action === 'generate'
      const mediaType = toolKind;

      if (shouldUseDirectNewapiImageGeneration(mediaType)) {
        const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
        const newapiApiKey = typeof newapiConfig?.apiKey === 'string' ? newapiConfig.apiKey.trim() : '';
        const newapiApiUrl = typeof newapiConfig?.apiUrl === 'string' ? newapiConfig.apiUrl.trim() : '';
        if (!newapiApiKey || !newapiApiUrl) {
          return {
            content: [{ type: 'text', text: 'Image generation is unavailable because NewAPI credentials are missing.' }],
            isError: true,
            details: { status: 'failed', warnings: ['NEWAPI_IMAGE_CONFIG_MISSING'] },
          };
        }
      }

      const endpoint = mediaType === 'image' ? '/api/media/images/generate' : '/api/media/videos/generate';

      // 2026-09-28：视频生成的"确认卡片"按产品要求去掉，与图片生成一致——直接执行。
      //
      // 那张卡片原本是"告知用户耗时/不可取消/链接时效"，但正文早先已经按产品要求
      // 清空（只剩标题 +「当前模型：xxx」，见 i18n 的 mediaVideoConfirm* 词条），
      // 于是它退化成了纯粹的挡路：能走到这一行的调用，selection 里必然已经 armed
      // 了具体模型（gate 只放行这一种），也就是"用哪个模型"早有答案，一张不传递
      // 任何新信息的卡片没有任何可确认的东西。
      // 现场（用户截图 2026-09-28）：全网视频模型只有 doubao-seedance-2-0-260128
      // 一个、且服务端标了 isDefaultVideo=1，模型都已经在调工具了，用户还得点一次
      // "确认生成"才肯跑——「就一个，还是默认的，还得确认？」
      // 真正需要用户拍板的事（例如一个可用模型都没有）不再在这里拦，交给
      // mediaGenerationPolicy 的 gate 文案 + ask_user，文案里按"零个/唯一/多个"
      // 三种情形分别处理。
      const refs = sessionId ? mediaReferencesBySession.get(sessionId) : undefined;
      const imageEditId = mediaType === MediaGenerationRequestType.Image
        ? refs?.find(ref => ref.imageEdit)?.imageEdit?.id
        : undefined;
      const imageEdit = imageEditId && sessionId ? imageEditing.resolve(sessionId, imageEditId) : undefined;
      let generationPrompt = prompt;
      let params: Record<string, unknown> = {};
      if (args.image) {
        const existing = (args.images as string[]) || [];
        params.images = [args.image as string, ...existing];
      } else if (args.images) {
        params.images = args.images;
      }
      if (args.imageRoles) params.imageRoles = args.imageRoles;
      if (args.firstFrame) params.firstFrame = args.firstFrame;
      if (args.lastFrame) params.lastFrame = args.lastFrame;
      if (args.referenceImages) params.referenceImages = args.referenceImages;
      if (args.media) params.media = args.media;
      if (args.video) {
        const existing = (args.videos as string[]) || [];
        params.videos = [args.video as string, ...existing];
      } else if (args.videos) {
        params.videos = args.videos;
      }
      if (args.videoRoles) params.videoRoles = args.videoRoles;
      if (args.aspectRatio) params.aspectRatio = args.aspectRatio;
      if (args.resolution) params.resolution = args.resolution;
      if (args.size) params.size = args.size;
      if (mediaType === 'image') {
        if (args.n != null) params.n = args.n;
        if (args.quality) params.quality = args.quality;
        if (args.outputFormat) params.outputFormat = args.outputFormat;
        if (args.output_format) params.output_format = args.output_format;
        if (args.temperature != null) params.temperature = args.temperature;
        if (args.imageSize) params.imageSize = args.imageSize;
      }
      if (args.count) params.count = args.count;
      // 2026-12-03 现场 902972c1：模型把时长写成了 `duration: 4`（schema 里只有
      // `durationSeconds`），这一行此前只读规范名，4 秒被静默丢掉，上游用了默认的
      // 约 5 秒。这里把常见错名一并认出来，统一成规范名。
      // 只认 1-60 的整数；`-1`（交给上游定）和非法值不写，保持「没传」的行为。
      const requestedVideoDurationSeconds = readRequestedVideoDurationSeconds(args);
      if (requestedVideoDurationSeconds !== undefined) {
        params.durationSeconds = requestedVideoDurationSeconds;
      }
      if (args.audio != null) params.audio = args.audio;
      if (args.watermark != null) params.watermark = args.watermark;
      if (args.seed != null) params.seed = args.seed;
      if (args.returnLastFrame != null) params.returnLastFrame = args.returnLastFrame;
      if (args.cameraFixed != null) params.cameraFixed = args.cameraFixed;
      if (args.filename) params.filename = args.filename;
      if (args.providerOptions) {
        params.providerOptions = args.providerOptions;
        const providerOptions = args.providerOptions;
        if (providerOptions && typeof providerOptions === 'object' && !Array.isArray(providerOptions)) {
          const rawMedia = (providerOptions as Record<string, unknown>).media;
          if (!params.media && Array.isArray(rawMedia)) {
            params.media = rawMedia;
          }
        }
      }

      params = applyMediaReferencesToGenerationParams({
        mediaType: mediaType === MediaGenerationRequestType.Video
          ? MediaGenerationRequestType.Video
          : MediaGenerationRequestType.Image,
        params,
        refs,
      });
      if (imageEdit) {
        const imageModels = await fetchPlatformMediaModels(MediaGenerationRequestType.Image) as Array<{
          modelId?: string;
          capabilities?: string;
          parameterSpec?: Record<string, unknown>;
          pricing?: Record<string, unknown>;
        }>;
        const modelCapability = imageModels.find(model => (
          canonicalizeMediaModelId(model.modelId) === canonicalizeMediaModelId(selectedModel)
        ));
        if (!modelCapability) {
          return {
            content: [{ type: 'text', text: t('imageEditModelUnsupported') }],
            isError: true,
            details: { status: 'failed', warnings: ['IMAGE_EDIT_MODEL_UNSUPPORTED'] },
          };
        }
        const editGeneration = await imageEditing.generation(imageEdit, modelCapability, prompt);
        generationPrompt = editGeneration.prompt;
        params = editGeneration.params;
      }

      // Convert local file paths to data URLs
      const MEDIA_MIME: Record<string, string> = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
        '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
      };
      const resolveRef = async (ref: string): Promise<string> => {
        if (!ref || ref.startsWith('http') || ref.startsWith('oss://') || ref.startsWith('data:')) return ref;
        const filePath = ref.startsWith('file://') ? fileURLToPath(ref) : path.resolve(ref);
        const buf = await fs.promises.readFile(filePath);
        const mime = MEDIA_MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
        return `data:${mime};base64,${buf.toString('base64')}`;
      };
      const resolveStringParam = async (name: string) => {
        if (typeof params[name] === 'string') {
          params[name] = await resolveRef(params[name] as string);
        }
      };
      const resolveStringArrayParam = async (name: string) => {
        if (Array.isArray(params[name])) {
          params[name] = await Promise.all((params[name] as string[]).map(resolveRef));
        }
      };
      const resolveMediaItem = async (item: unknown): Promise<unknown> => {
        if (typeof item === 'string') {
          return resolveRef(item);
        }
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return item;
        }
        const next: Record<string, unknown> = { ...(item as Record<string, unknown>) };
        if (typeof next.url === 'string') {
          next.url = await resolveRef(next.url);
        }
        for (const key of ['image_url', 'video_url', 'audio_url']) {
          const nested = next[key];
          if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
            const nestedRecord = nested as Record<string, unknown>;
            if (typeof nestedRecord.url === 'string') {
              next[key] = { ...nestedRecord, url: await resolveRef(nestedRecord.url) };
            }
          }
        }
        return next;
      };
      if (Array.isArray(params.images)) {
        params.images = await Promise.all((params.images as string[]).map(resolveRef));
      }
      await resolveStringParam('firstFrame');
      await resolveStringParam('lastFrame');
      await resolveStringArrayParam('referenceImages');
      if (Array.isArray(params.videos)) {
        params.videos = await Promise.all((params.videos as string[]).map(resolveRef));
      }
      if (Array.isArray(params.media)) {
        params.media = await Promise.all((params.media as unknown[]).map(resolveMediaItem));
      }

      if (shouldUseDirectNewapiImageGeneration(mediaType)) {
        const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
        const baseUrl = normalizeNewapiBaseUrl(String(newapiConfig?.apiUrl || ''));
        const apiKey = String(newapiConfig?.apiKey || '').trim();
        const images = Array.isArray(params.images)
          ? (params.images as unknown[]).filter((item): item is string => typeof item === 'string' && !!item)
          : [];
        const explicitSize = typeof params.size === 'string' && params.size.trim()
          ? params.size.trim()
          : typeof params.imageSize === 'string' && params.imageSize.trim()
            ? params.imageSize.trim()
            : typeof params.aspectRatio === 'string' && params.aspectRatio.trim() === '16:9'
              ? '1792x1024'
              : IMAGE_MODEL_DEFAULT_SIZES[selectedModel] || '1792x1024';
        const count = typeof params.n === 'number'
          ? Math.max(1, Math.min(params.n, 6))
          : typeof params.count === 'number'
            ? Math.max(1, Math.min(params.count, 6))
            : 1;
        const directPayload: Record<string, unknown> = {
          model: selectedModel,
          prompt: generationPrompt,
          size: explicitSize,
          n: count,
        };
        if (images.length === 1) {
          directPayload.image = images[0];
        } else if (images.length > 1) {
          directPayload.images = images;
        }

        const requestUrl = `${baseUrl}/images/generations`;
        console.log('[MediaGeneration] sending direct NewAPI image generate request:', serializeForLog({
          requestUrl,
          mediaType,
          selectedModel,
          promptLength: generationPrompt.length,
          promptPreview: generationPrompt.slice(0, 120),
          imageCount: images.length,
          size: explicitSize,
          n: count,
        }));

        const resp = await fetch(requestUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(directPayload),
        });
        console.log(`[MediaGeneration] direct NewAPI image generate returned HTTP ${resp.status}.`);
        const body = await resp.json() as {
          data?: Array<{ url?: string; b64_json?: string }>;
          error?: { message?: string } | string;
        };
        if (!resp.ok) {
          const errorMessage = typeof body?.error === 'string'
            ? body.error
            : body?.error?.message || `HTTP ${resp.status}`;
          console.warn('[MediaGeneration] direct NewAPI image generate failed:', serializeForLog({
            selectedModel,
            status: resp.status,
            errorMessage,
          }));
          return {
            content: [{ type: 'text', text: errorMessage || 'Image generation request failed.' }],
            isError: true,
            details: { status: 'failed', warnings: [errorMessage || 'Unknown error'] },
          };
        }

        const resultUrls = Array.isArray(body?.data)
          ? body.data
              .map(item => {
                if (typeof item?.url === 'string' && item.url) return item.url;
                if (typeof item?.b64_json === 'string' && item.b64_json) return `data:image/png;base64,${item.b64_json}`;
                return null;
              })
              .filter((item): item is string => !!item)
          : [];
        const assets = resultUrls.map(url => ({
          type: 'image' as const,
          url,
          mimeType: resolveGeneratedMediaAssetMimeType('image', url),
          ...(args.filename ? { filename: args.filename as string } : {}),
        }));
        let detailsAssets: unknown[] = assets;
        let resultLines = resultUrls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`);
        if (sessionId) {
          const persistResult = await persistGeneratedImages(
            sessionId,
            assets,
            imageEdit,
            request.context.toolCallId,
          );
          if (persistResult && persistResult.saved.length > 0) {
            detailsAssets = persistResult.saved;
            resultLines = persistResult.saved.map(asset =>
              `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
            );
          }
        }

        return {
          content: [{
            type: 'text',
            text: [
              'Image generation task created.',
              `Model: ${mediaModelIdForOutput(selectedModel)}`,
              'Status: succeeded',
              ...(resultLines.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
            ].join('\n'),
          }],
          details: {
            status: 'succeeded',
            model: mediaModelIdForOutput(selectedModel),
            mediaType: 'image',
            ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          },
        };
      }

      if (mediaType === 'video' && isDirectNewapiVideoModel(selectedModel)) {
        const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
        const baseUrl = normalizeNewapiBaseUrl(String(newapiConfig?.apiUrl || ''));
        const apiKey = String(newapiConfig?.apiKey || '').trim();
        const directPayload: Record<string, unknown> = {
          model: selectedModel,
          prompt,
        };
        if (typeof params.firstFrame === 'string' && params.firstFrame) {
          directPayload.image = params.firstFrame;
        } else if (Array.isArray(params.images) && typeof params.images[0] === 'string') {
          directPayload.image = params.images[0];
        }
        // 时长与比例必须发网关认的那两个名字：`seconds`（字符串）和 `size`（"宽x高"）。
        // 为什么不是 duration / aspect_ratio / resolution，见两个 resolve 函数上的注释。
        const seconds = resolveDirectNewapiVideoSeconds(params);
        if (seconds !== undefined) {
          directPayload.seconds = seconds;
        }
        const size = resolveDirectNewapiVideoSize(params);
        if (size !== undefined) {
          directPayload.size = size;
        }

        const requestUrl = `${baseUrl}/video/generations`;
        console.log('[MediaGeneration] sending direct NewAPI video generate request:', serializeForLog({
          requestUrl,
          mediaType,
          selectedModel,
          promptLength: prompt.length,
          promptPreview: prompt.slice(0, 120),
          hasImage: typeof directPayload.image === 'string',
          seconds: directPayload.seconds,
          size: directPayload.size,
        }));

        const resp = await fetch(requestUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(directPayload),
        });
        console.log(`[MediaGeneration] direct NewAPI video generate returned HTTP ${resp.status}.`);
        const body = await resp.json() as Record<string, unknown>;
        if (!resp.ok) {
          const errorMessage = pickFirstString(
            (body.error as Record<string, unknown> | undefined)?.message,
            body.message,
            `HTTP ${resp.status}`,
          );
          console.warn('[MediaGeneration] direct NewAPI video generate failed:', serializeForLog({
            selectedModel,
            status: resp.status,
            errorMessage,
          }));
          return {
            content: [{ type: 'text', text: errorMessage || 'Video generation request failed.' }],
            isError: true,
            details: { status: 'failed', warnings: [errorMessage || 'Unknown error'] },
          };
        }

        const taskData = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
        const taskId = pickFirstString(taskData.task_id, taskData.taskId, taskData.id);
        if (!taskId) {
          return {
            content: [{ type: 'text', text: 'Video generation request succeeded but no task ID was returned.' }],
            isError: true,
            details: { status: 'failed', warnings: ['NEWAPI_VIDEO_TASK_ID_MISSING'] },
          };
        }
        const status = (pickFirstString(taskData.status, taskData.state) || 'processing').replace('completed', 'succeeded');

        // 文件名登记独立于下面的 tracker 登记：tracker 只在未终态时才建，
        // 而任务同步就 succeeded 时同步返回里就会落盘，同样要拿到模型请求的名字。
        rememberMediaTaskFileName(sessionId, taskId, args.filename);
        // 时长同理：终态轮询落盘时要拿它和视频真实时长对比，见 mediaTaskRequestedDurations。
        rememberMediaTaskRequestedDurationSeconds(sessionId, taskId, requestedVideoDurationSeconds);

        if (sessionId && !TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          registerMediaTaskForPolling({
            taskId,
            sessionId,
            mediaType: 'video',
            model: selectedModel,
            backendKind: 'newapi-video',
            startedAt: Date.now(),
            pollCount: 0,
            timeoutMs: MEDIA_TASK_DEFAULT_TIMEOUT_MS,
          });
        }

        return {
          content: [{
            type: 'text',
            text: [
              'Video generation task created.',
              `Task ID: ${taskId}`,
              `Model: ${mediaModelIdForOutput(selectedModel)}`,
              `Status: ${status}`,
            ].join('\n'),
          }],
          details: {
            taskId,
            status,
            model: mediaModelIdForOutput(selectedModel),
            mediaType: 'video',
          },
        };
      }

      const inferVideoGenerationType = (): string => {
        const normalizedModel = selectedModel.toLowerCase();
        if (normalizedModel.includes('happyhorse-1.1-r2v')) return 'r2v';
        if (normalizedModel.includes('happyhorse-1.1-t2v')) return 't2v';
        if (normalizedModel.includes('happyhorse-1.1-i2v')) return 'i2v';
        if (normalizedModel.includes('happyhorse-1.0-r2v')) return 'r2v';
        if (normalizedModel.includes('happyhorse-1.0-t2v')) return 't2v';
        if (normalizedModel.includes('happyhorse-1.0-i2v')) return 'i2v';

        const imageRoles = Array.isArray(params.imageRoles)
          ? (params.imageRoles as unknown[]).map(role => String(role).toLowerCase())
          : [];
        const mediaItems = Array.isArray(params.media) ? params.media as unknown[] : [];
        const mediaTypes = mediaItems
          .filter(item => item && typeof item === 'object' && !Array.isArray(item))
          .map(item => String((item as Record<string, unknown>).type || '').toLowerCase());
        const hasReferenceImage = (Array.isArray(params.referenceImages) && (params.referenceImages as unknown[]).length > 0)
          || imageRoles.some(role => role === 'reference_image' || role === 'reference')
          || mediaTypes.some(type => type === 'reference_image');
        if (hasReferenceImage) return 'r2v';

        const hasFirstFrame = typeof params.firstFrame === 'string'
          || imageRoles.some(role => role === 'first_frame' || role === 'firstframe')
          || mediaTypes.some(type => type === 'first_frame')
          || (Array.isArray(params.images) && (params.images as unknown[]).length > 0);
        return hasFirstFrame ? 'i2v' : 't2v';
      };

      const inferImageGenerationType = (): string => {
        const imageRoles = Array.isArray(params.imageRoles)
          ? (params.imageRoles as unknown[]).map(role => String(role).toLowerCase())
          : [];
        const mediaItems = Array.isArray(params.media) ? params.media as unknown[] : [];
        const mediaTypes = mediaItems
          .filter(item => item && typeof item === 'object' && !Array.isArray(item))
          .map(item => String((item as Record<string, unknown>).type || '').toLowerCase());
        const hasReferenceImage = (Array.isArray(params.images) && (params.images as unknown[]).length > 0)
          || (Array.isArray(params.referenceImages) && (params.referenceImages as unknown[]).length > 0)
          || imageRoles.some(role => role === 'reference_image' || role === 'reference' || role === 'image')
          || mediaTypes.some(type => type === 'reference_image' || type === 'image');
        return hasReferenceImage ? 'i2i' : 't2i';
      };

      const happyHorse11Selection = mediaType === 'video'
        ? resolveHappyHorse11Selection(selectedModel, params)
        : null;
      const generateReq = {
        model: selectedModel,
        type: mediaType === 'video'
          ? (happyHorse11Selection?.type ?? inferVideoGenerationType())
          : inferImageGenerationType(),
        prompt: generationPrompt,
        params,
      };

      console.log('[MediaGeneration] sending generate request to server:', serializeForLog({
        endpoint,
        mediaType,
        selectedModel,
        selectedModelSource,
        ...(happyHorse11Selection ? {
          upstreamModel: happyHorse11Selection.upstreamModel,
          modelSelectionReason: happyHorse11Selection.reason,
          inputImageCount: happyHorse11Selection.imageCount,
        } : {}),
        promptLength: generationPrompt.length,
        promptPreview: generationPrompt.slice(0, 120),
        params: summarizeMediaGenerationParamsForLog(params),
      }));
      const resp = await fetchWithAuth(`${serverBaseUrl}${endpoint}`, {
        method: 'POST',
        headers: buildMediaGenerationRequestHeaders(crypto.randomUUID()),
        body: JSON.stringify(generateReq),
      });
      console.log(`[MediaGeneration] server returned HTTP ${resp.status} for ${mediaType} generate request.`);
      const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };

      if (body.code === 40203) {
        console.warn('[MediaGeneration] server rejected generate request because subscription is required.');
        return {
          content: [{ type: 'text', text: 'Media generation requires an active subscription. Please subscribe to use this feature.' }],
          isError: true,
          details: { status: 'failed', warnings: ['MEDIA_SUBSCRIPTION_REQUIRED'] },
        };
      }
      if (body.code === 40204) {
        console.warn('[MediaGeneration] server rejected generate request because quota was exhausted.');
        return {
          content: [{ type: 'text', text: 'Media generation quota exhausted for this period. Please wait for quota reset or upgrade your plan.' }],
          isError: true,
          details: { status: 'failed', warnings: ['MEDIA_QUOTA_EXHAUSTED'] },
        };
      }
      if (body.code !== 0) {
        console.warn('[MediaGeneration] server rejected generate request:', serializeForLog({ mediaType, selectedModel, code: body.code, message: body.message }));
        return {
          content: [{ type: 'text', text: body.message || 'Media generation request failed.' }],
          isError: true,
          details: { status: 'failed', warnings: [body.message || 'Unknown error'] },
        };
      }

      const task = body.data!;
      const status = task.status as string;
      const resultUrls = (task.resultUrls as string[]) || [];
      const outputModel = mediaModelIdForOutput(task.model, selectedModel);
      const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
        ? task.upstreamModel.trim()
        : happyHorse11Selection?.upstreamModel;
      const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
        ? task.modelSelectionReason.trim()
        : happyHorse11Selection?.reason;
      console.log('[MediaGeneration] server accepted generate request:', serializeForLog({
        mediaType,
        taskId: task.taskId,
        status,
        model: outputModel,
        upstreamModel,
        modelSelectionReason,
        resultCount: resultUrls.length,
        quotaRemaining: task.quotaRemaining,
      }));
      const assets = resultUrls.map((url, outputIndex) => ({
        type: mediaType,
        url,
        outputIndex,
        mimeType: resolveGeneratedMediaAssetMimeType(mediaType, url),
        ...(args.filename ? { filename: args.filename as string } : {}),
      }));
      let detailsAssets: unknown[] = assets;

      const billing: Record<string, unknown> = {};
      if (task.quotaRemaining != null) billing.quotaRemaining = task.quotaRemaining;
      if (mediaType === 'image') {
        if (args.count) billing.frozenImages = args.count;
        else if (args.n) billing.frozenImages = args.n;
      } else {
        if (requestedVideoDurationSeconds !== undefined) {
          billing.frozenVideoSeconds = requestedVideoDurationSeconds;
        }
      }

      const lines = [
        `${mediaType === 'image' ? 'Image' : 'Video'} generation task created.`,
        `Task ID: ${task.upstreamTaskId || task.taskId}`,
        `Model: ${outputModel}`,
        ...(upstreamModel ? [`Selected model: ${upstreamModel}`] : []),
        ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
        `Status: ${status}`,
        ...(task.quotaRemaining != null ? [`Quota remaining: ${task.quotaRemaining}`] : []),
      ];

      if (status === 'succeeded' && mediaType === 'image' && sessionId) {
        const persistResult = await persistGeneratedImages(
          sessionId,
          assets,
          imageEdit,
          String(task.taskId),
        );
        if (persistResult && persistResult.saved.length > 0) {
          detailsAssets = persistResult.saved;
          const fileLines = persistResult.saved.map(asset =>
            `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
          );
          lines.push(`Results:\n${fileLines.join('\n')}`);
        } else if (assets.length > 0) {
          const resultLines = resultUrls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`);
          lines.push(`Results:\n${resultLines.join('\n')}`);
        }
      } else if (status === 'succeeded' && mediaType === 'video' && sessionId) {
        const persistResult = await persistGeneratedVideos(sessionId, assets);
        if (persistResult && persistResult.saved.length > 0) {
          detailsAssets = persistResult.saved;
          const fileLines = persistResult.saved.map(asset =>
            `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
          );
          lines.push(`Results:\n${fileLines.join('\n')}`);
          // 同步就成功的任务：要求的时长此刻就在手上，直接用它，不必查登记表。
          lines.push(...await buildVideoDurationLinesForAssets(persistResult.saved, requestedVideoDurationSeconds));
        } else if (assets.length > 0) {
          const resultLines = resultUrls.map(url => `  - ${url}`);
          lines.push(`Results:\n${resultLines.join('\n')}`);
        }
      } else if (status === 'succeeded' && assets.length > 0) {
        const resultLines = resultUrls.map(url => `  - ${url}`);
        lines.push(`Results:\n${resultLines.join('\n')}`);
      }

      // Register async media tasks for background polling if not already completed.
      // 文件名按 `sessionId:taskId` 记，status 轮询和后台轮询落盘时再取——
      // tracker 会被 `markMediaTaskHandledByStatusPolling` 提前删掉，不能挂在它上面。
      if (sessionId && typeof task.taskId !== 'undefined' && task.taskId !== null) {
        rememberMediaTaskFileName(sessionId, String(task.taskId), args.filename);
        rememberMediaTaskRequestedDurationSeconds(sessionId, String(task.taskId), requestedVideoDurationSeconds);
        // 工具结果给模型看的是 `upstreamTaskId || taskId`，模型会拿它回调 status。
        // 两者不同（HappyHorse 换模型场景）时只记 taskId 的话 status 查表会 miss。
        if (task.upstreamTaskId) {
          rememberMediaTaskFileName(sessionId, String(task.upstreamTaskId), args.filename);
          rememberMediaTaskRequestedDurationSeconds(sessionId, String(task.upstreamTaskId), requestedVideoDurationSeconds);
        }
      }
      if (status !== 'succeeded' && status !== 'failed' && status !== 'cancelled') {
        if (sessionId) {
          const metadata = task.metadata as Record<string, unknown> | undefined;
          const expiresAfterSec = metadata?.execution_expires_after ?? task.execution_expires_after;
          const timeoutMs = typeof expiresAfterSec === 'number' && expiresAfterSec > 0
            ? expiresAfterSec * 1000
            : MEDIA_TASK_DEFAULT_TIMEOUT_MS;
          registerMediaTaskForPolling({
            taskId: String(task.taskId),
            sessionId,
            mediaType,
            model: upstreamModel || outputModel,
            ...(imageEdit ? { imageEdit } : {}),
            startedAt: Date.now(),
            pollCount: 0,
            timeoutMs,
          });
        }
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details: {
          taskId: String(task.taskId),
          ...(task.upstreamTaskId ? { upstreamTaskId: String(task.upstreamTaskId) } : {}),
          status,
          model: outputModel,
          ...(upstreamModel ? { upstreamModel } : {}),
          ...(modelSelectionReason ? { modelSelectionReason } : {}),
          mediaType,
          ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          ...(Object.keys(billing).length > 0 ? { billing } : {}),
        },
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === 'No auth tokens') {
        console.warn('[MediaGeneration] blocked media generation because the user is not logged in.');
        return { content: [{ type: 'text', text: 'Not logged in. Please log in to use media generation.' }], isError: true };
      }
      console.error('[MediaGeneration] media generation request failed:', error);
      return { content: [{ type: 'text', text: error instanceof ImageEditResultError ? msg : `Media generation error: ${msg}` }], isError: true };
    }
  };

  getMcpRuntime().setMediaGenerationHandler(handleMediaGenerationCallback);

  const registerMediaTaskForPolling = (tracker: MediaTaskTracker) => {
    pendingMediaTasks.set(tracker.taskId, tracker);
    ensureMediaPollTimerRunning();
  };

  const ensureMediaPollTimerRunning = () => {
    if (mediaTaskPollTimer) return;
    mediaTaskPollTimer = setInterval(() => {
      void pollPendingMediaTasks();
    }, MEDIA_POLL_FIXED_MS);
  };

  const stopMediaPollTimer = () => {
    if (mediaTaskPollTimer) {
      clearInterval(mediaTaskPollTimer);
      mediaTaskPollTimer = null;
    }
  };

  const pollPendingMediaTasks = async () => {
    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
      return;
    }

    const serverBaseUrl = getAppBackendBaseUrl();
    const now = Date.now();
    const tasksToRemove: string[] = [];

    for (const [taskId, tracker] of pendingMediaTasks) {
      if (isMediaTaskHandledByStatusPolling(tracker.sessionId, taskId)) {
        tasksToRemove.push(taskId);
        continue;
      }

      if (now - tracker.startedAt > tracker.timeoutMs) {
        tasksToRemove.push(taskId);
        emitMediaTaskMessage(tracker.sessionId, `${tracker.mediaType === 'video' ? 'Video' : 'Image'} generation timed out.\nTask ID: ${taskId}\nStatus: timeout`);
        continue;
      }

      const lastPollTime = tracker.lastPollAt ?? tracker.startedAt;
      const sinceLast = now - lastPollTime;
      if (sinceLast < MEDIA_POLL_FIXED_MS) {
        continue;
      }

      tracker.pollCount++;
      tracker.lastPollAt = now;

      try {
        if (tracker.mediaType === 'video' && tracker.backendKind === 'newapi-video') {
          const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
          const baseUrl = normalizeNewapiBaseUrl(String(newapiConfig?.apiUrl || ''));
          const apiKey = String(newapiConfig?.apiKey || '').trim();
          if (!baseUrl || !apiKey) {
            continue;
          }
          const requestUrl = `${baseUrl}/videos/${encodeURIComponent(taskId)}`;
          console.log([
            '===== VIDEO STATUS DEBUG (BACKGROUND) =====',
            `taskId: ${taskId}`,
            `pollCount: ${tracker.pollCount}`,
            `url: ${sanitizeUrlForLog(requestUrl)}`,
            'Authorization: Bearer [redacted]',
            '==========================================',
          ].join('\n'));
          const resp = await fetch(requestUrl, {
            headers: { Authorization: `Bearer ${apiKey}` },
          });
          const body = await resp.json() as Record<string, unknown>;
          if (!resp.ok) continue;
          const task = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
          const rawStatus = pickFirstString(task.status, task.state) || 'processing';
          const status = rawStatus === 'completed' ? 'succeeded' : rawStatus;
          emitMediaStatusPollUpdate({
            sessionId: tracker.sessionId,
            toolCallId: `background-media-status:${taskId}`,
            details: {
              taskId,
              status,
              pollCount: tracker.pollCount,
              mediaType: 'video',
            },
          });
          if (isMediaTaskHandledByStatusPolling(tracker.sessionId, taskId)) {
            tasksToRemove.push(taskId);
            continue;
          }
          if (TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
            tasksToRemove.push(taskId);
            const assets = resolveDirectNewapiVideoResultAssets({ baseUrl, apiKey, taskId, task, status });
            const resultUrls = assets.map(asset => asset.url);
            const persistResult = await persistGeneratedVideos(
              tracker.sessionId,
              withMediaTaskRequestedFileName(assets, tracker.sessionId, taskId),
            );
            if (persistResult && persistResult.saved.length > 0) {
              const fileLines = persistResult.saved.map(asset => `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`);
              const durationLines = await buildVideoDurationLinesForAssets(
                persistResult.saved,
                readMediaTaskRequestedDurationSeconds(tracker.sessionId, taskId),
              );
              emitMediaTaskMessage(
                tracker.sessionId,
                [
                  `Saved generated ${persistResult.saved.length === 1 ? 'video' : 'videos'}:`,
                  fileLines.join('\n'),
                  ...durationLines,
                ].join('\n'),
                {
                  toolResultDetails: {
                    status: 'succeeded',
                    assets: persistResult.saved,
                    taskId,
                    model: mediaModelIdForOutput(tracker.model),
                    mediaType: 'video',
                  },
                },
              );
            } else {
              const resultLines = resultUrls.map(url => `  - ${url}`);
              emitMediaTaskMessage(tracker.sessionId, [
                'Video generation succeeded.',
                `Task ID: ${taskId}`,
                `Model: ${mediaModelIdForOutput(tracker.model)}`,
                ...(resultLines.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
              ].join('\n'), {
                toolResultDetails: {
                  status: 'succeeded',
                  // 同上：`requestHeaders` 里是 NewAPI 的 Bearer key，别外发。
                  assets: redactMediaAssetHeaders(assets),
                  taskId,
                  model: mediaModelIdForOutput(tracker.model),
                  mediaType: 'video',
                },
              });
            }
          }
          continue;
        }

        const endpoint = tracker.mediaType === 'video' ? 'videos' : 'images';
        const resp = await fetchWithAuth(`${serverBaseUrl}/api/media/${endpoint}/tasks/${taskId}`);
        const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };

        if (body.code !== 0) continue;
        const task = body.data!;
        const status = task.status as string;
        emitMediaStatusPollUpdate({
          sessionId: tracker.sessionId,
          toolCallId: `background-media-status:${taskId}`,
          details: {
            taskId,
            ...(task.upstreamTaskId ? { upstreamTaskId: String(task.upstreamTaskId) } : {}),
            status,
            pollCount: tracker.pollCount,
            mediaType: tracker.mediaType,
          },
        });
        if (isMediaTaskHandledByStatusPolling(tracker.sessionId, taskId)) {
          tasksToRemove.push(taskId);
          continue;
        }

        if (TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          tasksToRemove.push(taskId);
          const resultUrls = (task.resultUrls as string[]) || [];
          const outputModel = mediaModelIdForOutput(task.model, tracker.model);
          const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
            ? task.upstreamModel.trim()
            : undefined;
          const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
            ? task.modelSelectionReason.trim()
            : undefined;
          const displayModel = upstreamModel || outputModel;
          const assets = resultUrls.map((url, outputIndex) => ({
            type: tracker.mediaType,
            url,
            outputIndex,
            mimeType: resolveGeneratedMediaAssetMimeType(tracker.mediaType, url),
          }));
          if (status === 'succeeded' && tracker.mediaType === 'image') {
            const persistResult = await persistGeneratedImages(
              tracker.sessionId,
              assets,
              tracker.imageEdit,
              taskId,
            );
            if (persistResult && persistResult.saved.length > 0) {
              const fileLines = persistResult.saved.map(asset => `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`);
              emitMediaTaskMessage(
                tracker.sessionId,
                `Saved generated ${persistResult.saved.length === 1 ? 'image' : 'images'}:\n${fileLines.join('\n')}`,
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'image',
                    assets: persistResult.saved,
                  },
                },
              );
            } else {
              const resultLines = resultUrls.map((_url, index) => `  - Generated image ${index + 1}`);
              emitMediaTaskMessage(tracker.sessionId, [
                'Image generation succeeded.',
                `Task ID: ${taskId}`,
                `Model: ${displayModel}`,
                ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
                ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
              ].join('\n'));
            }
          } else if (status === 'succeeded' && tracker.mediaType === 'video') {
            const persistResult = await persistGeneratedVideos(
              tracker.sessionId,
              withMediaTaskRequestedFileName(assets, tracker.sessionId, taskId),
            );
            if (persistResult && persistResult.saved.length > 0) {
              const fileLines = persistResult.saved.map(asset => `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`);
              const durationLines = await buildVideoDurationLinesForAssets(
                persistResult.saved,
                readMediaTaskRequestedDurationSeconds(tracker.sessionId, taskId),
              );
              emitMediaTaskMessage(
                tracker.sessionId,
                [
                  `Saved generated ${persistResult.saved.length === 1 ? 'video' : 'videos'}:`,
                  `Model: ${displayModel}`,
                  ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                  fileLines.join('\n'),
                  ...durationLines,
                ].join('\n'),
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'video',
                    model: outputModel,
                    ...(upstreamModel ? { upstreamModel } : {}),
                    ...(modelSelectionReason ? { modelSelectionReason } : {}),
                    assets: persistResult.saved,
                  },
                },
              );
            } else {
              const resultLines = resultUrls.map(url => `  - ${url}`);
              emitMediaTaskMessage(
                tracker.sessionId,
                [
                  'Video generation succeeded.',
                  `Task ID: ${taskId}`,
                  `Model: ${displayModel}`,
                  ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                  ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
                  ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
                ].join('\n'),
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'video',
                    assets,
                  },
                },
              );
            }
          } else {
            const resultLines = tracker.mediaType === 'image'
              ? resultUrls.map((_url, index) => `  - Generated image ${index + 1}`)
              : resultUrls.map(url => `  - ${url}`);
            const lines = [
              `${tracker.mediaType === 'video' ? 'Video' : 'Image'} generation ${status}.`,
              `Task ID: ${taskId}`,
              `Model: ${tracker.model}`,
              ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
              ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
            ];
            emitMediaTaskMessage(tracker.sessionId, lines.join('\n'));
          }
          BrowserWindow.getAllWindows().forEach(win => {
            if (!win.isDestroyed()) win.webContents.send(AuthIpcChannel.QuotaChanged);
          });
        }
      } catch {
        // Network error, retry on next poll
      }
    }

    for (const taskId of tasksToRemove) {
      pendingMediaTasks.delete(taskId);
    }

    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
    }
  };

  const emitMediaTaskMessage = (sessionId: string, content: string, metadata?: Record<string, unknown>) => {
    let message: CoworkMessage = {
      id: `media-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: 'system' as const,
      content,
      timestamp: Date.now(),
      ...(metadata ? { metadata } : {}),
    };
    try {
      message = getCoworkStore().addMessage(sessionId, {
        type: 'system',
        content,
        ...(metadata ? { metadata } : {}),
      });
    } catch {
      // Session may have been deleted
    }
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('cowork:stream:message', { sessionId, message });
      }
    });
  };

  const persistGeneratedImages = async (
    sessionId: string,
    assets: RemoteGeneratedMediaAsset[],
    edit?: ImageEditRequest,
    taskId = '',
  ): Promise<PersistGeneratedImageAssetsResult | null> => {
    const finalizeResult = async (
      result: PersistGeneratedImageAssetsResult | null,
    ): Promise<PersistGeneratedImageAssetsResult | null> => {
      if (!edit) return result;
      if (!result || result.saved.length === 0) throw new ImageEditResultError(t('imageEditResultMissing'));
      return {
        ...result,
        saved: await imageEditing.finalize(edit, taskId, result.saved),
      };
    };
    const imageAssets = assets.filter(asset => asset.type === 'image' && asset.url.trim());
    if (imageAssets.length === 0) return finalizeResult(null);

    const sessionForAssets = getCoworkStore().getSession(sessionId);
    const cwd = sessionForAssets?.cwd?.trim();
    if (!cwd) {
      console.warn('[MediaGeneration] skipped image persistence because the session working directory was missing.');
      return finalizeResult(null);
    }

    const cachedAssets: PersistedGeneratedImageAsset[] = [];
    const pendingAssets = imageAssets.filter(asset => {
      const key = `${sessionId}:${asset.url.trim()}`;
      const cached = persistedGeneratedImageAssetsByUrl.get(key);
      if (cached) {
        cachedAssets.push(cached);
        return false;
      }
      return true;
    });
    if (pendingAssets.length === 0) {
      return finalizeResult(cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null);
    }

    try {
      const result = await persistGeneratedImageAssets({
        cwd: edit && composesImageEditLocally(edit.operation)
          ? await imageEditing.downloadDirectory(edit)
          : cwd,
        assets: pendingAssets,
        fetchAsset: url => session.defaultSession.fetch(url),
      });
      for (const saved of result.saved) {
        persistedGeneratedImageAssetsByUrl.set(`${sessionId}:${saved.originalUrl || saved.url}`, saved);
      }
      for (const failed of result.failed) {
        console.warn('[MediaGeneration] failed to persist generated image:', serializeForLog({ sessionId, error: failed.error }));
      }
      return finalizeResult({
        saved: [...cachedAssets, ...result.saved],
        failed: result.failed,
      });
    } catch (error) {
      console.warn('[MediaGeneration] failed to persist generated image assets:', error);
      return finalizeResult(cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null);
    }
  };

  const persistGeneratedVideos = async (
    sessionId: string,
    assets: RemoteGeneratedMediaAsset[],
  ): Promise<PersistGeneratedImageAssetsResult | null> => {
    const videoAssets = assets.filter(asset => asset.type === 'video' && asset.url.trim());
    if (videoAssets.length === 0) {
      // 2026-11-12 现场：这条早退是**完全静默**的——网关回了 `succeeded`，
      // 客户端一个 URL 都没解出来，于是「成功、界面显示成功、磁盘上什么都没有、
      // 日志里零告警」。根因是直连 NewAPI 的产物挂在 `/videos/{id}/content` 上，
      // 见 `resolveDirectNewapiVideoResultAssets`；这里补一句告警，让同类回归
      // 下次能直接从日志认出来，而不是靠翻 messages.jsonl 数 `Results:` 行。
      console.warn('[MediaGeneration] video persistence skipped because no video asset URL was resolved from the task result:', serializeForLog({
        sessionId,
        assetCount: assets.length,
        assetTypes: assets.map(asset => asset.type),
      }));
      return null;
    }

    const sessionForAssets = getCoworkStore().getSession(sessionId);
    const cwd = sessionForAssets?.cwd?.trim();
    if (!cwd) {
      console.warn('[MediaGeneration] skipped video persistence because the session working directory was missing.');
      return null;
    }

    const cachedAssets: PersistedGeneratedImageAsset[] = [];
    const inFlightAssets: PersistedGeneratedImageAsset[] = [];
    const pendingAssets = videoAssets.filter(asset => {
      const key = `${sessionId}:${asset.url.trim()}`;
      const cached = persistedGeneratedVideoAssetsByUrl.get(key);
      if (cached) {
        cachedAssets.push(cached);
        return false;
      }
      const inFlight = persistedGeneratedVideoAssetsInFlightByUrl.get(key);
      if (inFlight) {
        return false;
      }
      return true;
    });
    if (pendingAssets.length === 0) {
      const awaitedInFlight = await Promise.all(videoAssets.map(async asset => {
        const key = `${sessionId}:${asset.url.trim()}`;
        const inFlight = persistedGeneratedVideoAssetsInFlightByUrl.get(key);
        return inFlight ? await inFlight : null;
      }));
      for (const saved of awaitedInFlight) {
        if (saved) inFlightAssets.push(saved);
      }
      const combinedSaved = [...cachedAssets, ...inFlightAssets];
      return combinedSaved.length > 0 ? { saved: combinedSaved, failed: [] } : null;
    }

    try {
      const savePromises = pendingAssets.map(async asset => {
        const key = `${sessionId}:${asset.url.trim()}`;
        const existingInFlight = persistedGeneratedVideoAssetsInFlightByUrl.get(key);
        if (existingInFlight) {
          return existingInFlight;
        }
        const promise = (async () => {
          try {
            const result = await persistGeneratedVideoAssets({
              cwd,
              assets: [asset],
              // `requestHeaders` 是直连 NewAPI 的 `/videos/{id}/content` 端点要的
              // `Authorization: Bearer`（见 `resolveDirectNewapiVideoResultAssets`）。
              // 图片/平台分支的资产没有这个字段，传 undefined，行为不变。
              fetchAsset: (url, init) => session.defaultSession.fetch(url, init),
            });
            const saved = result.saved[0] ?? null;
            if (saved) {
              persistedGeneratedVideoAssetsByUrl.set(`${sessionId}:${saved.originalUrl || saved.url}`, saved);
            }
            if (result.failed[0]) {
              console.warn('[MediaGeneration] failed to persist generated video:', serializeForLog({ sessionId, error: result.failed[0].error }));
            }
            return saved;
          } finally {
            persistedGeneratedVideoAssetsInFlightByUrl.delete(key);
          }
        })();
        persistedGeneratedVideoAssetsInFlightByUrl.set(key, promise);
        return promise;
      });
      const savedResults = await Promise.all(savePromises);
      const savedAssets = savedResults.filter((item): item is PersistedGeneratedImageAsset => Boolean(item));
      const result: PersistGeneratedImageAssetsResult = {
        saved: savedAssets,
        failed: [],
      };
      return {
        saved: [...cachedAssets, ...result.saved],
        failed: result.failed,
      };
    } catch (error) {
      console.warn('[MediaGeneration] failed to persist generated video assets:', error);
      return cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null;
    }
  };

  const MEDIA_ENTITLEMENT_SYNC_REASON = 'media-entitlement-changed';

  const getAuthQuotaGateState = () => ({
    subscriptionStatus: cachedSubscriptionStatus,
    mediaGenerationEntitled: cachedMediaGenerationEntitled,
  });

  const hasAuthQuotaGateStateChanged = (previous: ReturnType<typeof getAuthQuotaGateState>) => (
    cachedSubscriptionStatus !== previous.subscriptionStatus
    || cachedMediaGenerationEntitled !== previous.mediaGenerationEntitled
  );

  const syncOpenClawConfigIfAuthQuotaGateChanged = (previous: ReturnType<typeof getAuthQuotaGateState>) => {
    if (hasAuthQuotaGateStateChanged(previous)) {
      // The auth quota gate is enforced in the main process. Let config sync
      // decide whether its rendered changes require a restart instead of
      // forcing one before the post-login server-model metadata sync.
      syncOpenClawConfig({ reason: MEDIA_ENTITLEMENT_SYNC_REASON, restartGatewayIfRunning: false }).catch((error) => {
        console.warn('[Auth] failed to sync OpenClaw config after quota gate changed:', error);
      });
      return true;
    }
    return false;
  };

  const resetAuthQuotaGateState = () => {
    const defaultGateState = createDefaultAuthQuotaGateState();
    cachedSubscriptionStatus = defaultGateState.subscriptionStatus;
    cachedMediaGenerationEntitled = defaultGateState.mediaGenerationEntitled;
  };

  /**
   * 登出与换账号时的钉钉凭证清理：A 轨同步删、B 轨异步清。
   *
   * 钉钉凭证是「身份」不是缓存，必须随账号生命周期走：换账号后若上一个账号的
   * A 轨令牌还在，引擎 resolve 时照旧注入 dingtalk-mcp-gateway，新账号就用着
   * 上一个账号的钉钉身份发消息（客户机 0926 实测：消息以机器人身份发出、对方
   * 收不到、卡片还显示「已链接」）。在此之前登出链一处都不清（`dingtalkLogout`
   * 是零引用的死代码），所以换账号必然串身份。
   *
   * 分两段是因为两条轨道的代价差三个数量级：
   * - A 轨是本地加密文件，同步删即可，且**必须在下面那次 syncOpenClawConfig
   *   之前**清掉——那一次 sync 就会带上「无令牌」的结果，不必额外再同步一次；
   * - B 轨要 spawn `dws auth logout`，超时上限 15s。`resetDingtalkDwsAuth` 因此整个
   *   是异步的：登出链上同步等 15 秒，用户看到的就是「点完退出登录界面假死」。
   *   清完再补一次 config sync。
   */
  const clearDingtalkCredentials = (reason: string): void => {
    clearDingtalkToken();
    coworkLog(
      'INFO',
      'dingtalk-auth',
      `${reason}：已删 A 轨令牌（dingtalk-token.enc），引擎下次 resolve 不再注入 mcp-gw`,
    );

    void resetDingtalkDwsAuth()
      .then(result => {
        coworkLog('INFO', 'dingtalk-auth', `${reason}：B 轨结果 → ${result.message}`);
        return syncOpenClawConfig({
          reason: 'dingtalk-credentials-cleared',
          restartGatewayIfRunning: false,
        });
      })
      .catch(error => {
        coworkLog(
          'WARN',
          'dingtalk-auth',
          `${reason}：B 轨清理异常：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };

  const DINGTALK_CREDS_OWNER_KEY = 'dingtalk_creds_owner_account_id';

  const resolveAccountIdForOwnership = (user: Record<string, unknown> | null): string | null => {
    if (!user) return null;
    const yid = typeof user.yid === 'string' ? user.yid.trim() : '';
    if (yid) return yid;
    const userId = typeof user.userId === 'string' ? user.userId.trim() : '';
    return userId || null;
  };

  /**
   * 钉钉凭证归属判定：账号换了就清，同账号不动。
   *
   * 补的是「登出」盖不住的那条路——token 过期后被判 RefreshRejected（不清钉钉，
   * 因为用户很可能只是要重登同一个账号），但如果他随后用**另一个账号**登进来，
   * 上一个账号的钉钉身份就会跟着新账号继续用。所以在登录成功点按归属账号再判一次。
   *
   * 拿不到账号标识时**什么都不做**：宁可不清楚，也不能把还能用的凭证误清掉。
   */
  const reconcileDingtalkCredentialOwner = (user: Record<string, unknown> | null): void => {
    const accountId = resolveAccountIdForOwnership(user);
    if (!accountId) {
      coworkLog('WARN', 'dingtalk-auth', '登录后钉钉凭证归属判定：账号标识为空，跳过清理');
      return;
    }

    let previousOwner: string | null = null;
    try {
      const stored = getStore().get(DINGTALK_CREDS_OWNER_KEY);
      previousOwner = typeof stored === 'string' && stored.trim() ? stored.trim() : null;
    } catch (error) {
      coworkLog(
        'WARN',
        'dingtalk-auth',
        `登录后钉钉凭证归属判定：读归属记录失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      getStore().set(DINGTALK_CREDS_OWNER_KEY, accountId);
    } catch (error) {
      coworkLog(
        'WARN',
        'dingtalk-auth',
        `登录后钉钉凭证归属判定：写归属记录失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (previousOwner && previousOwner !== accountId) {
      clearDingtalkCredentials(`换账号（${previousOwner} → ${accountId}）`);
    }
  };

  /**
   * nextclaw CLI 凭证归属判定：账号换了就重启引擎，同账号不动。
   *
   * 与钉钉那条同为「换账号要处理残留」，但生效方式不同：钉钉凭证存在 sqlite，
   * 引擎每次 resolve 时现取，清掉即生效、不必重启。nextclaw CLI 的 4 个变量
   * （accessToken / baseUrl / 两个 AES key）只被引擎内的脚本现读、不写进
   * openclaw.json 的 ${VAR} 占位符（见 nextclawAgentCli.ts 的设计说明），于是
   * 它们只活在引擎进程 fork 那一刻的 env 快照里。
   *
   * 2026-11-16 治本之后这条钩子成了**第二道保险**：syncOpenClawConfig 的
   * secretEnvVarsChanged 比较已通过 openclawSecretEnv 的
   * ALWAYS_COMPARE_SECRET_ENV_VAR_KEYS 覆盖这 4 个变量，任何登录路径触发的
   * sync（含短信登录的 auth-tokens-login）都能感知 token 翻转并硬重启。本钩子
   * 的剩余价值是「不等 sync 排队、换账号立刻换进程」的即时性 —— 尤其覆盖
   * auth:exchange（OAuth 门户通道）这条原本连 sync 都不一定立刻走的路。
   *
   * 只在账号真的变了（含首次登录）时动手：同账号的登录有 env 比较那道闸
   * 兜着（值没变就不重启），这里不做多余动作。
   *
   * 刻意走硬重启（restartGateway）而**不是** syncOpenClawConfig 那套「有活跃任务就
   * 推迟」：换账号那一刻旧凭证已经失效，还在跑的 turn 本来就是在用错身份；而延迟重
   * 启要等 hasActiveGatewayWorkloads() 归零，它把后台会话、定时任务都算在内，可能
   * 十几分钟等不到 —— 用户换完账号立刻提问照样报 exit 3，等于没修（2026-10-09
   * deferred 被自身守卫拦成「永不重启」是同一个坑）。唯一的例外是 phase==='starting'，
   * 见下面 restartGatewayForNextclawCliCredentials。
   */
  const NEXTCLAW_CLI_OWNER_KEY = 'nextclaw_cli_creds_owner_account_id';

  /**
   * 重启判据，按顺序三道：
   *
   * 1. 引擎若是在**凭证更新之后**才 fork 的，它那一刻读到的就是新的，不必重启。
   *    这条挡的是「同一件事别人已经重启过一遍」——登出时 config-sync 会硬重启
   *    （2026-10-26 实测日志：`needsHardRestart=true (envChanged=false
   *    configChanged=true restartImpact=restart)`，服务端模型被清空所致），那次
   *    fork 已经带上了清空后的 token。没有这条守卫的后果实测过：登出后 0.5s 重启
   *    一次、引擎 55s 后刚 ready 又被这个钩子重启一次，两次冷启动叠着白等近一分半。
   *
   * 2. 只有 gateway 真的在跑（phase==='running'）才重启，其余都不必：
   *    not_installed / error 没有进程可刷；'ready' 只代表运行组件在位、网关还没起
   *    （冷启动初期就是这个态），下一次 startGateway 自己会读到新凭证。
   *
   * 3. phase==='starting' 就等它起来再按 1、2 复核：fork 可能已经发生、进程 env
   *    还是登录前那份，而此刻又正是 2026-09-08/09「就绪即被杀」restart-loop 的现场
   *    （见 syncOpenClawConfig 里 bootedFromCurrentConfig 的说明）。只补一次，不是
   *    轮询重启。「开客户端 → 冷启动还没完就登录 → 直接提问」这条路就是这么漏的。
   */
  const NEXTCLAW_CLI_RESTART_SETTLE_TIMEOUT_MS = 60_000;
  const NEXTCLAW_CLI_RESTART_SETTLE_INTERVAL_MS = 1_000;

  const restartGatewayForNextclawCliCredentials = (credentialsUpdatedAt: number): void => {
    const manager = getOpenClawEngineManager();
    const deadline = Date.now() + NEXTCLAW_CLI_RESTART_SETTLE_TIMEOUT_MS;
    const at = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

    const attempt = (): void => {
      const phase = manager.getStatus().phase;
      const spawnedAt = manager.getGatewaySpawnedAt();
      if (spawnedAt && spawnedAt >= credentialsUpdatedAt) {
        coworkLog(
          'INFO',
          'nextclaw-auth',
          `引擎 fork 于 ${at(spawnedAt)}，晚于凭证更新 ${at(credentialsUpdatedAt)}，env 已是最新，跳过重启`,
        );
        return;
      }
      if (phase === 'running') {
        void manager.restartGateway('nextclaw-cli-credentials-changed').catch((error) => {
          coworkLog(
            'WARN',
            'nextclaw-auth',
            `重启引擎以刷新 nextclaw 凭证失败：${error instanceof Error ? error.message : String(error)}`,
          );
        });
        return;
      }
      if (phase !== 'starting') {
        coworkLog('INFO', 'nextclaw-auth', `引擎 phase=${phase}，无需重启（下次启动会带上新凭证）`);
        return;
      }
      if (Date.now() >= deadline) {
        coworkLog(
          'WARN',
          'nextclaw-auth',
          `引擎仍在启动（phase=${phase}），放弃补重启；nextclaw 凭证可能仍是登录前那份`,
        );
        return;
      }
      setTimeout(attempt, NEXTCLAW_CLI_RESTART_SETTLE_INTERVAL_MS);
    };

    // 放到下一个 tick：登录出口后面还跟着服务端模型元数据同步等动作，让它们先把
    // 这一轮跑完，别和 stopGateway 抢。
    setImmediate(attempt);
  };

  const reconcileNextclawCliCredentialOwner = (user: Record<string, unknown> | null): void => {
    const accountId = resolveAccountIdForOwnership(user);
    if (!accountId) {
      coworkLog('WARN', 'nextclaw-auth', '登录后 nextclaw 凭证归属判定：账号标识为空，跳过');
      return;
    }

    let previousOwner: string | null = null;
    try {
      const stored = getStore().get(NEXTCLAW_CLI_OWNER_KEY);
      previousOwner = typeof stored === 'string' && stored.trim() ? stored.trim() : null;
    } catch (error) {
      coworkLog(
        'WARN',
        'nextclaw-auth',
        `登录后 nextclaw 凭证归属判定：读归属记录失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    try {
      getStore().set(NEXTCLAW_CLI_OWNER_KEY, accountId);
    } catch (error) {
      coworkLog(
        'WARN',
        'nextclaw-auth',
        `登录后 nextclaw 凭证归属判定：写归属记录失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (previousOwner === accountId) return;
    coworkLog(
      'INFO',
      'nextclaw-auth',
      `nextclaw CLI 凭证归属变化（${previousOwner ?? '(未登录)'} → ${accountId}）`,
    );
    // 取此刻而非 saveAuthTokens 那一刻：略晚是安全方向（宁多重启一次，不可漏刷）。
    restartGatewayForNextclawCliCredentials(Date.now());
  };

  /**
   * 登出：清归属键，并让引擎把 env 里那份 token 也刷掉。
   *
   * 不清的话，登出后引擎 env 里仍是上一个账号的 token —— 用户明明已登出，问一句
   * 「公司有多少人」照样能拿到数据。RefreshRejected 不走这条（用户是要重登同一个
   * 账号，理由同钉钉）。
   */
  const clearNextclawCliCredentialOwnerOnLogout = (): void => {
    try {
      getStore().delete(NEXTCLAW_CLI_OWNER_KEY);
    } catch (error) {
      coworkLog(
        'WARN',
        'nextclaw-auth',
        `登出清理 nextclaw 凭证归属失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    restartGatewayForNextclawCliCredentials(Date.now());
  };

  const clearLocalAuthSession = (options: {
    reason: AuthSessionChangeReason;
    notifyRenderer: boolean;
  }): void => {
    const previousQuotaGateState = getAuthQuotaGateState();
    authAccountGeneration += 1;
    serverModelSyncRecovery.cancel();
    clearAuthTokens();
    clearAuthUser();
    clearServerModelMetadata();
    resetAuthQuotaGateState();

    // 钉钉凭证跟着「登出」走，但不跟「token 过期」走：RefreshRejected 是用户要
    // 重登同一个账号，清掉等于让人白连一次钉钉（A 轨要重扫码、B 轨要重新授权）。
    if (options.reason === AuthSessionChangeReason.UserLogout) {
      clearDingtalkCredentials('登出清理');
      // nextclaw CLI 同理，但多一步重启引擎：它的 token 活在引擎进程 env 快照里，
      // 不清就一直在 —— 用户已登出，问「公司有多少人」照样能拿到数据。
      clearNextclawCliCredentialOwnerOnLogout();
    }

    // newapi 凭证（登录时服务端下发的 apiKey/apiUrl，落 sqlite 的 `newapi_config`）
    // 同样只跟登出走，理由同钉钉：token 过期时用户是要重登**同一个账号**，此刻清掉
    // 没有意义（重登会重新下发）。
    //
    // 为什么非清不可：`saveNewapiConfig` 是**双写**（renderer localStore + 这里这份
    // sqlite），而 renderer 的 `clearNewapiConfig` 此前只删了自己那份 —— sqlite 这份
    // 一直活到下次登录把它覆盖。token proxy 在 NewAPI 模式下是**直接**拿它当上游
    // key 的（openclawTokenProxy.ts:498-503，不经过 accessToken），于是换账号、或新
    // 账号没重新下发 newapi 配置时，代理会拿上一个账号的 key 打上游。
    //
    // ⚠️ 别把这条当成「登出后报 401」的解药：请求进代理前先要过 accessToken 那道闸
    //（同文件 479-485，缺 token 直接 503 `No auth tokens available`），登出后根本走
    // 不到用 newapi key 那一步。它治的是跨账号残留，不是那条 401。
    if (options.reason === AuthSessionChangeReason.UserLogout) {
      try {
        getStore().delete('newapi_config');
        coworkLog('INFO', 'auth', '登出清理：已删除 sqlite 中的 newapi_config');
      } catch (error) {
        coworkLog(
          'WARN',
          'auth',
          `登出清理 newapi_config 失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const quotaGateSyncScheduled = syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
    if (!quotaGateSyncScheduled) {
      const syncReason = options.reason === AuthSessionChangeReason.RefreshRejected
        ? 'auth-session-expired-server-models-cleared'
        : 'auth-logout-server-models-cleared';
      syncOpenClawConfig({
        reason: syncReason,
        restartGatewayIfRunning: false,
      }).catch(error => {
        console.warn('[Auth] failed to sync OpenClaw config after auth cleanup:', error);
      });
    }

    if (options.notifyRenderer) {
      emitAuthSessionChanged({
        status: AuthSessionStatus.Expired,
        reason: options.reason,
      });
      emitAuthLifecycleEvent({
        eventType: AuthLifecycleEventType.TerminalExpired,
        outcome: AuthSessionStatus.Expired,
        reason: options.reason,
      });
    }
  };

  /**
   * Normalize quota data from various server response formats into a unified shape.
   */
  const normalizeQuota = (raw: Record<string, unknown>) => {
    const quota = normalizeAuthQuota(raw, {
      freePlanName: t('authPlanFree'),
      standardPlanName: t('authPlanStandard'),
      fallbackSubscriptionStatus: cachedSubscriptionStatus,
    });
    const quotaGateState = authQuotaGateStateFromQuota(quota);
    cachedSubscriptionStatus = quotaGateState.subscriptionStatus;
    cachedMediaGenerationEntitled = quotaGateState.mediaGenerationEntitled;
    return quota;
  };

  ipcMain.handle(AuthIpcChannel.Login, async (_event, { loginUrl }: { loginUrl?: string } = {}) => {
    // 2026-11-04：删除 `loginUrl || getServerApiBaseUrl()/login` 门户兜底——后端无此页面，
    // 且 renderer 的 fetchLoginUrl 只信 overmind 下发地址、取不到时明确抛错，
    // loginUrl 恒非空，兜底分支本就不可达。缺 loginUrl 时同样走 fallback 深链。
    const baseUrl = loginUrl;
    const fallbackUrl = appendLoginParams(baseUrl, { source: 'electron' });
    let localCallback: Awaited<ReturnType<typeof startAuthLocalCallback>> | null = null;

    try {
      console.log('[Auth] starting browser login with local callback server');
      localCallback = await startAuthLocalCallback({
        onCode: code => {
          authCallbackRouter.handleAuthCode(code);
          focusMainWindow('local auth callback');
        },
      });
      const returnTo = appendLoginParams(baseUrl, {
        source: 'electron',
        electronLogin: 'success',
      });
      const finalUrl = appendLoginParams(baseUrl, {
        source: 'electron',
        redirect_uri: appendCallbackReturnTo(localCallback.redirectUri, returnTo),
        state: localCallback.state,
      });
      console.log('[Auth] opening portal login with local callback redirect');
      await shell.openExternal(finalUrl);
      return { success: true, redirectUrl: finalUrl };
    } catch (error) {
      // The callback may be shared by another login page and will clean itself up on timeout.
      console.warn('[Auth] local callback login failed, falling back to deep link login:', error);
      try {
        await shell.openExternal(fallbackUrl);
        return { success: true, redirectUrl: fallbackUrl };
      } catch (fallbackError) {
        console.error('[Auth] login failed:', fallbackError);
        return {
          success: false,
          error: fallbackError instanceof Error ? fallbackError.message : 'Failed to open login',
        };
      }
    }
  });

  // 2026-11-04：registerActivityIpcHandlers（签到 / StartupCredit 活动体系）已删除——
  // 活动后端不存在，IPC 链（src/main/ipcHandlers/activity）连同 renderer 侧整套 UI
  //（DailyCheckInActivity / StartupCreditCampaign 等）一并摘除。

  const getInstallationUuidForCommand = (): string | undefined => {
    try {
      const existing = getStore().get<string>('installation_uuid');
      if (typeof existing === 'string' && existing.trim()) {
        return existing;
      }
      const nextId = crypto.randomUUID();
      getStore().set('installation_uuid', nextId);
      return nextId;
    } catch (error) {
      console.warn('[CommandDispatcher] failed to read installation uuid:', error);
      return undefined;
    }
  };

  const getAuthUserIdForCommand = (): string | undefined => {
    const user = getAuthUser();
    const yid = typeof user?.yid === 'string' ? user.yid.trim() : '';
    if (yid) return yid;
    const userId = typeof user?.userId === 'string' ? user.userId.trim() : '';
    return userId || undefined;
  };

  registerCommandDispatcherIpcHandlers({
    fetchImpl: (url, init) => net.fetch(url, init),
    getCommandReportUrl: () => `${getAppBackendBaseUrl()}/api/command/report`,
    getInstallationUuid: getInstallationUuidForCommand,
    getClientVersion: () => app.getVersion(),
    getAuthUserId: getAuthUserIdForCommand,
    getTenantId: () => '1',
    getPlatformParam: () =>
      process.platform === 'win32'
        ? CommandPlatform.Windows
        : process.platform === 'darwin'
          ? CommandPlatform.Mac
          : 'linux',
    requestLogoutAndExit: async () => {
      // Mirrors the AuthIpcChannel.Logout handler: best-effort server logout,
      // then local cleanup, then the full shutdown path (plain app.quit would
      // be intercepted by the before-quit confirmation gate).
      const tokens = getAuthTokens();
      if (tokens) {
        await net
          .fetch(`${getNextclawAdminBaseUrl()}/admin-api/system/auth/logout`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tokens.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(withKeyfromBody({})),
          })
          .catch(() => {
            /* best-effort */
          });
      }
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.UserLogout,
        notifyRenderer: false,
      });
      runAppCleanupAndExit('force-exit');
    },
  });

  ipcMain.handle(AuthIpcChannel.Exchange, async (_event, { code }: { code: string }) => {
    const accountGeneration = authAccountGeneration;
    try {
      const serverBaseUrl = getAppBackendBaseUrl();
      const exchangeUrl = `${serverBaseUrl}/api/auth/exchange`;
      console.log(`[Auth] requesting auth exchange at ${exchangeUrl}`);
      const resp = await net.fetch(exchangeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withKeyfromBody({ authCode: code })),
      });
      if (!resp.ok) {
        return { success: false, error: `Exchange failed: ${resp.status}` };
      }
      const body = (await resp.json()) as {
        code: number;
        message?: string;
        data: {
          accessToken: string;
          refreshToken: string;
          user: Record<string, unknown>;
          quota: Record<string, unknown>;
        };
      };
      if (body.code !== 0 || !body.data) {
        return { success: false, error: body.message || 'Exchange failed' };
      }
      if (accountGeneration !== authAccountGeneration) {
        return { success: false, error: 'Login session changed during exchange' };
      }
      saveAuthTokens(body.data.accessToken, body.data.refreshToken);
      saveAuthUser(body.data.user);
      authAccountGeneration += 1;
      // 钉钉凭证归属：换账号就清（覆盖「token 过期后用另一个账号登录」这条不经
      // 登出的路），同账号重登不动。必须放在 saveAuthUser 之后——判定要用新账号。
      reconcileDingtalkCredentialOwner(body.data.user);
      // nextclaw CLI 凭证归属：同一条判据，但**要重启引擎**才生效（那 4 个变量不在
      // openclaw.json 的占位符里，引擎进程 env 是 fork 快照）。同样放在
      // saveAuthUser 之后 —— 判定与随后的 refreshSecretEnvVarsFromProvider 都要读
      // 新账号。
      reconcileNextclawCliCredentialOwner(body.data.user);
      console.log('[Auth] exchange user data:', JSON.stringify(body.data.user));
      const previousQuotaGateState = getAuthQuotaGateState();
      const quota = normalizeQuota(body.data.quota);
      syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
      return { success: true, user: body.data.user, quota };
    } catch (error) {
      console.error('[Auth] exchange failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Exchange failed',
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetUser, async () => {
    const accountGeneration = authAccountGeneration;
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        return {
          success: false,
          status: AuthSessionStatus.Unauthenticated,
          hasCredentials: false,
        };
      }
      const serverBaseUrl = getAppBackendBaseUrl();
      // Fetch user profile
      if (isBusinessApiOnCooldown('user/profile')) {
        return {
          success: false,
          status: AuthSessionStatus.TemporarilyUnavailable,
          hasCredentials: true,
          cachedUser: getAuthUser(),
        };
      }
      const profileResp = await fetchWithAuth(`${serverBaseUrl}/api/user/profile`);
      if (profileResp.status === 404) noteBusinessApiMeltdown('user/profile');
      if (!profileResp.ok) {
        return {
          success: false,
          status: AuthSessionStatus.TemporarilyUnavailable,
          hasCredentials: true,
          cachedUser: getAuthUser(),
        };
      }
      const profileBody = (await profileResp.json()) as {
        code: number;
        data: Record<string, unknown>;
      };
      if (profileBody.code !== 0 || !profileBody.data) {
        return {
          success: false,
          status: AuthSessionStatus.TemporarilyUnavailable,
          hasCredentials: true,
          cachedUser: getAuthUser(),
        };
      }
      if (accountGeneration !== authAccountGeneration) {
        return { success: false, status: AuthSessionStatus.Unauthenticated, hasCredentials: false };
      }
      saveAuthUser(profileBody.data);
      // Fetch quota separately
      const quotaResp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`);
      let quota = null;
      if (quotaResp.ok) {
        const quotaBody = (await quotaResp.json()) as {
          code: number;
          data: Record<string, unknown>;
        };
        if (accountGeneration !== authAccountGeneration) {
          return { success: false, status: AuthSessionStatus.Unauthenticated, hasCredentials: false };
        }
        if (quotaBody.code === 0 && quotaBody.data) {
          const previousQuotaGateState = getAuthQuotaGateState();
          quota = normalizeQuota(quotaBody.data);
          syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
        }
      }
      console.log('[Auth] getUser profile data:', JSON.stringify(profileBody.data));
      return {
        success: true,
        status: AuthSessionStatus.Authenticated,
        user: profileBody.data,
        quota,
      };
    } catch (error) {
      const status = resolveAuthSessionStatusFromError(error);
      if (status === AuthSessionStatus.TemporarilyUnavailable) {
        console.warn('[Auth] getUser temporarily unavailable:', error);
      }
      return {
        success: false,
        status,
        hasCredentials: status !== AuthSessionStatus.Unauthenticated && Boolean(getAuthTokens()),
        cachedUser: status === AuthSessionStatus.TemporarilyUnavailable
          ? getAuthUser()
          : null,
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetQuota, async () => {
    const accountGeneration = authAccountGeneration;
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const serverBaseUrl = getAppBackendBaseUrl();
      if (isBusinessApiOnCooldown('user/quota')) return { success: false };
      const resp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`);
      if (resp.status === 404) noteBusinessApiMeltdown('user/quota');
      if (!resp.ok) return { success: false };
      const body = (await resp.json()) as { code: number; data: Record<string, unknown> };
      if (accountGeneration !== authAccountGeneration) return { success: false };
      if (body.code !== 0 || !body.data) return { success: false };
      const previousQuotaGateState = getAuthQuotaGateState();
      const quota = normalizeQuota(body.data);
      syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
      return { success: true, quota };
    } catch {
      return { success: false };
    }
  });

  // GetProfileSummary 已于 2026-11-04 删除：/api/user/profile-summary 后端无此路由，
  // 旧实现误用 getServerApiBaseUrl()（登录后被 newapi_config 劫持成 New-API 域名）
  // ——每次启动/开账户菜单必刷 401（即报障日志里的 profile-summary 401 源头）。
  // 账户菜单的积分区数据本就取不到，连带 UI 一并清理（见 renderer 改动）。
  //（11-30 分支 442763602 曾把 baseUrl 换成 getAppBackendBaseUrl()，但后端定案
  //  该接口不存在——维持删除，不采纳那版改法。）

  // ClaimCreditsFinalReward 已于 2026-11-04 删除：积分活动（credits-reset-campaign）
  // 后端无此路由，旧实现还误用 getServerApiBaseUrl()（登录后被 newapi_config
  // 劫持成 New-API 域名）——调用必然 401。渲染层入口与 preload 暴露一并移除。
  //（11-30 分支 442763602 曾把 baseUrl 换成 getAppBackendBaseUrl()，但后端定案
  //  该接口不存在——维持删除，不采纳那版改法。）

  // 侧边栏广告位（client banner）已于 2026-09-29 整体下线：
  // 原 GetActiveClientBanner / GetActiveClientBanners / GetClientBannerSnapshot
  // 三个 handler 连同 shared 常量、preload 暴露与渲染层组件一并移除，
  // 服务端 /api/client-banners/* 不再有客户端调用方。
  ipcMain.handle(AuthIpcChannel.Logout, async (_event, options?: AuthLogoutOptions) => {
    try {
      const tokens = getAuthTokens();
      if (tokens && options?.localOnly !== true) {
        // 同 refresh：token 是 zs-admin 签发的，登出也必须回 zs-admin 作废它。
        // 走 getServerApiBaseUrl() 会打到模型网关/门户域名，服务端那次登出实际没生效。
        const logoutUrl = `${getNextclawAdminBaseUrl()}/admin-api/system/auth/logout`;
        console.log(`[Auth] requesting logout at ${logoutUrl}`);
        await net
          .fetch(logoutUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tokens.accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(withKeyfromBody({})),
          })
          .catch(() => {
            /* best-effort */
          });
      }
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.UserLogout,
        notifyRenderer: false,
      });
      console.log('[Auth] cleared login state and scheduled server model config refresh');
      return { success: true };
    } catch (error) {
      console.warn('[Auth] logout cleanup encountered an error; clearing local state anyway:', error);
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.UserLogout,
        notifyRenderer: false,
      });
      return { success: true };
    }
  });

  ipcMain.handle(AuthIpcChannel.RefreshToken, async () => {
    try {
      const result = await authSessionManager.refresh(AuthRefreshReason.Manual);
      return result.outcome === AuthRefreshOutcome.Success
        ? { success: true, accessToken: result.accessToken, outcome: result.outcome }
        : { success: false, outcome: result.outcome };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetAccessToken, async () => {
    const tokens = getAuthTokens();
    return tokens?.accessToken || null;
  });

  ipcMain.handle(AuthIpcChannel.GetPricingCatalog, async () => {
    try {
      const serverBaseUrl = getAppBackendBaseUrl();
      const url = `${serverBaseUrl}/api/models/pricing-catalog`;
      console.log(`[Auth:getPricingCatalog] requesting public pricing catalog at ${url}`);
      const resp = await net.fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      console.log(`[Auth:getPricingCatalog] server returned HTTP ${resp.status}.`);
      if (!resp.ok) {
        return { success: false, error: `HTTP ${resp.status}` };
      }
      const body = await resp.json() as {
        code: number;
        message?: string;
        data?: {
          textModels?: unknown[];
          imageModels?: unknown[];
          videoModels?: unknown[];
        };
      };
      if (body.code !== 0) {
        console.warn('[Auth:getPricingCatalog] server rejected pricing catalog request:', serializeForLog({
          code: body.code,
          message: body.message,
        }));
        return { success: false, error: body.message || 'Failed to load pricing catalog.' };
      }
      const textModels = Array.isArray(body.data?.textModels) ? body.data.textModels : [];
      const imageModels = Array.isArray(body.data?.imageModels) ? body.data.imageModels : [];
      const videoModels = Array.isArray(body.data?.videoModels) ? body.data.videoModels : [];
      console.log(
        '[Auth:getPricingCatalog] loaded public pricing catalog: '
        + `${textModels.length} text, ${imageModels.length} image, ${videoModels.length} video models.`,
      );
      return { success: true, textModels, imageModels, videoModels };
    } catch (error) {
      console.error('[Auth:getPricingCatalog] pricing catalog request failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetModels, async (_event, options?: { force?: boolean }) => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        console.log('[Auth:getModels] No auth tokens available');
        return { success: false };
      }
      const departmentId = getAuthUserDepartmentId();
      if (!departmentId) {
        console.warn('[Auth:getModels] missing departmentId in auth user; cannot load NextClaw platform models.');
        return { success: false, error: 'MISSING_DEPT_ID' };
      }

      // 共享抓取入口：TTL 内直接复用（启动时 warmup 刚拉过就不重复打）、
      // in-flight 去重、抓不到回上次成功的清单。限时仍在入口内部
      // （PLATFORM_MODEL_LIST_TIMEOUT_MS），无上限等待会把 splash 钉在 100%。
      // force 只由 renderer 的显式刷新（refreshServerModels）给出。
      const catalog = await loadServerModelCatalog(
        { accessToken: tokens.accessToken, departmentId },
        { force: options?.force === true },
      );
      if (!catalog) {
        console.log('[Auth:getModels] no server model catalog available (no tokens/departmentId and no usable cache)');
        return { success: false };
      }
      const textRawModels = catalog.rows.text;
      const imageRawModels = catalog.rows.image;

      const modelSupportsImage = (tags: unknown): boolean => (
        Array.isArray(tags) && tags.some(tag => String(tag).trim() === '可读图')
      );
      const isEnabledModel = (model: Record<string, unknown>): boolean => {
        const enabled = model.enabled;
        return enabled == null || enabled === 1 || enabled === true || enabled === '1';
      };
      const isRawModelRecord = (model: unknown): model is Record<string, unknown> => (
        !!model && typeof model === 'object' && !Array.isArray(model)
      );
      const filterRawModels = (models: unknown[], type: string): Record<string, unknown>[] => {
        const validModels = models.filter(isRawModelRecord);
        if (validModels.length !== models.length) {
          console.warn(`[Auth:getModels] skipped ${models.length - validModels.length} invalid ${type} model entry(s).`);
        }
        return validModels;
      };
      const toServerModel = (
        model: Record<string, unknown>,
        fallbackType: 1 | 2,
      ) => {
        const modelId = pickFirstString(model.name, model.modelId, model.id);
        if (!modelId) return null;
        const modelType = readFiniteNumber(model.type) ?? fallbackType;
        const isImageModel = modelType === 2 || readBooleanFlag(model.isDefaultImage);
        return {
          modelId,
          modelName: pickFirstString(model.modelName, model.displayName, model.name) || modelId,
          provider: 'server',
          apiFormat: 'openai',
          supportsImage: isImageModel || modelSupportsImage(model.tags),
          supportsThinking: Array.isArray(model.tags)
            ? model.tags.some(tag => String(tag).trim() === '深度思考')
            : undefined,
          contextWindow: readFiniteNumber(model.contextWindow),
          maxTokens: readFiniteNumber(model.maxTokens),
          costMultiplier: readFiniteNumber(model.priceIndex ?? model.costMultiplier),
          description: pickFirstString(model.description),
          modelType,
          isDefaultText: readBooleanFlag(model.isDefaultText) ? 1 : 0,
          isDefaultImage: readBooleanFlag(model.isDefaultImage) ? 1 : 0,
          iconUrl: pickFirstString(model.iconUrl),
          iconUrlDark: pickFirstString(model.iconUrlDark),
          group: pickFirstString(model.group),
          priceIndex: readFiniteNumber(model.priceIndex),
          sortOrder: readFiniteNumber(model.sortOrder),
          tags: Array.isArray(model.tags) ? model.tags.map(tag => String(tag)) : undefined,
          // 模型评分（2026-11-12 补，9 个字段）：本函数的结果经
          // updateServerModelMetadata 整体重建 serverModelMetadataCache，
          // 而意图路由（intentModelRouting 的维度分解析、coworkAutoFailover 的
          // 候选链排序）全部读那份缓存 —— 漏映射等于把启动预热（走
          // mapPlatformModelRowsToMetadata，含这 9 字段）辛苦拉到的评分洗成
          // undefined，每成功调一次 getModels 就洗一次。见对接文档 §4.1：
          // null 归一成 undefined（readFiniteNumber 对 null 返回 undefined）。
          score: readFiniteNumber(model.score),
          scoreAg: readFiniteNumber(model.scoreAg),
          scoreCo: readFiniteNumber(model.scoreCo),
          scoreRe: readFiniteNumber(model.scoreRe),
          scoreMm: readFiniteNumber(model.scoreMm),
          scoreKn: readFiniteNumber(model.scoreKn),
          scoreMl: readFiniteNumber(model.scoreMl),
          scoreIf: readFiniteNumber(model.scoreIf),
          scoreMa: readFiniteNumber(model.scoreMa),
        };
      };

      const textModels = filterRawModels(textRawModels, 'text')
        .filter(isEnabledModel)
        .map(model => toServerModel(model, 1))
        .filter((model): model is NonNullable<ReturnType<typeof toServerModel>> => !!model);
      const imageModels = filterRawModels(imageRawModels ?? [], 'image')
        .filter(isEnabledModel)
        .map(model => toServerModel(model, 2))
        .filter((model): model is NonNullable<ReturnType<typeof toServerModel>> => !!model);
      const data = {
        code: 0,
        data: [...textModels, ...imageModels],
      };

      if (data.data.length === 0) {
        console.log('[Auth:getModels] No enabled models returned from platform model list');
        return { success: false };
      }
      if (catalog.stale) {
        // 缓存兜底：这批清单不是这一轮新抓的，没有新信息需要同步。跳过
        // updateServerModelMetadata 与其后 F2-F6 的配置同步/重启判定，避免拿同一批
        // 数据重跑一遍（那会白白多一次 openclaw.json 写入与网关热投递）。
        console.log(
          `[Auth:getModels] serving cached server model catalog (${data.data.length} models); skipping config sync`,
        );
        return { success: true, models: data.data, stale: true };
      }
      // Cache server model metadata for use in OpenClaw config sync (supportsImage, etc.)
      const serverModelsChanged = updateServerModelMetadata(data.data);
      const serverModelIds = data.data.map(model => model.modelId);
      const serverModelsMissingFromConfig = !openClawConfigHasServerModels(serverModelIds);
      // F2：区别于"配置里的 allowlist 是否完备"，这里判定"距上次成功硬重启后是否出现
      // 真·模型集合变化"。用内存快照当锚点，避免 mtime 反推 + main 无 allowlist 导致的
      // 每次 getModels 都误判为需要整进程重启。
      //
      // F3(启动进度重载修复)：首次 getModels 时快照为空。若 bootstrap 已在启动网关**之前**
      // 把服务端模型 allowlist 写进 openclaw.json，那么刚启动的网关本身就权威、已经把这些
      // 模型载入——直接播种快照即可，不必再把刚起好的进程 kill 掉重启一次。
      // 让同步**异步进行**：调用方不 await，it 自己 `syncOpenClawConfig`；这不会让进度条更慢，
      // 因为 `syncOpenClawConfig` 内部驱动的 `startGateway` 本来就是 `bootstrap` 已经跑着的
      // 那一次；只要不走到"kill 再起"的硬重启分支就不会重载。
      recordGatewayConnectionEvent('model-sync-acquire', {
        serverCount: serverModelIds.length,
        missingFromConfig: serverModelsMissingFromConfig,
        gatewayPhase: getOpenClawEngineManager().getStatus().phase,
        hasSnapshot: !!lastSyncedServerModelSnapshot,
      });
      // 首次上报：无论配置是否已含这些模型，都先把快照锚定下来（这批就是"预期生效清单"）。
      // 这样首个 getModels 永不触发硬重启；真正需要把新模型载入网关时由 los之后的
      // `syncOpenClawConfig({ reason:'server-models-updated' })` 去处理——它也复用 bootstrap
      // 正在跑的同一趟网关启动，不会额外 kill。
      if (!lastSyncedServerModelSnapshot) {
        lastSyncedServerModelSnapshot = {
          serverModelIds: [...serverModelIds].sort(),
          appliedAt: Date.now(),
        };
      }
      const agentAllowlistsMissingServerModels = !openClawAgentAllowlistsHaveServerModels(serverModelIds);
      const gatewayConfigIsStale = openClawGatewayStartedBeforeConfigWrite();
      // F5(冷启动死循环修复)：快照在首家getModels播种后不会再更新。当 openclaw.json 本身已含
      // 这批模型（missingFromConfig=false）、allowlist 也齐全、网关又不是在配置写入前启动的——
      // 当前加载的网关就是权威，快照与线上模型的任何差异只可能是平台侧一次不完整 fetch，直接
      // 重播快照锚定，别再硬重启一趟。
      // 线上日志（8.1 冷启动）标志性场景：gateway 每次 cold boot 完都立刻被
      // `server-models-agent-allowlists-restored` kill 再起（两轮各 ~60s），根因是
      // `openClawAgentAllowlistsHaveServerModels` 此前只认 `agents.list`、同步却写在
      // `agents.defaults.models`，allowlist 永不 satisfiable → 每轮都判"变了"。
      if (
        !lastSyncedServerModelSnapshot
        || (
          !serverModelsMissingFromConfig
          && !agentAllowlistsMissingServerModels
          && !gatewayConfigIsStale
        )
      ) {
        lastSyncedServerModelSnapshot = {
          serverModelIds: [...serverModelIds].sort(),
          appliedAt: Date.now(),
        };
      }
      // F6(116s 死循环根因)：serverModelsActuallyChanged 原先在 F5 重锚**之前**计算，用的是
      // 上一轮残留的快照——run-preflight 只传单模型 expectedServerModelIds 会把快照缩成 1 个；
      // deferred 重启不传 expectedServerModelIds 会把快照清空成 []。下一轮 getModels 24≠1 / 24≠[]
      // 恒真 → 再 kill 一趟（每轮 ~47s 停机）→ 116s+ 死循环。把比较挪到 F5 重锚**之后**：重锚把
      // 快照写成正好当前 serverModelIds，比较即等 → not changed → 不重启。真·模型变更时三个
      // 闸门至少一个为 true，F5 不重锚，快照保持旧值，比较检出差异 → 照常重启。
      const serverModelsActuallyChanged =
        !lastSyncedServerModelSnapshot
        || JSON.stringify([...serverModelIds].sort())
          !== JSON.stringify(lastSyncedServerModelSnapshot.serverModelIds);
      const serverModelConfigNeedsSync = shouldSyncServerModelConfig({
        metadataChanged: serverModelsChanged,
        modelsMissingFromConfig: serverModelsMissingFromConfig,
        forceConfigSync: serverModelsActuallyChanged || agentAllowlistsMissingServerModels,
      });
      // Diagnostic: surface exactly WHICH gate decided to restart the gateway on
      // every getModels round, so the sporadic "engine reload" can be pinned to a
      // root cause instead of guessed. Read-only — never alters the decision.
      recordGatewayConnectionEvent('model-sync-decision', {
        serverModelCount: serverModelIds.length,
        serverModelsChanged,
        missingFromConfig: serverModelsMissingFromConfig,
        serverModelsActuallyChanged: serverModelsActuallyChanged,
        agentAllowlistsMissing: agentAllowlistsMissingServerModels,
        gatewayStale: gatewayConfigIsStale,
        hasLastSyncSnapshot: !!lastSyncedServerModelSnapshot,
        triggersConfigSync: serverModelConfigNeedsSync,
      });
      // Re-sync so the gateway picks up the correct model allowlist and metadata.
      // If the gateway already loaded an older config, reuse the existing deferred
      // restart protection so active turns are not interrupted.
      if (serverModelConfigNeedsSync) {
        serverModelSyncRecovery.request({
          modelIds: serverModelIds,
          force: serverModelsChanged || serverModelsActuallyChanged,
        });
      } else {
        console.debug('[Auth:getModels] server model metadata unchanged (against last-applied snapshot), skipping config sync');
      }
      return { success: true, models: data.data };
    } catch (e) {
      console.error('[Auth:getModels] Error:', e);
      return { success: false };
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromHtmlFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const options = sanitizeCreateFromHtmlFileInput(input);
      console.debug(
        `[HtmlShare] received HTML file share request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      console.debug(
        `[HtmlShare] HTML file share uses access mode ${options.accessMode ?? 'server-default'} and source file ${options.filePath}`,
      );
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      const packaged = await packageHtmlFile(options.filePath);
      archivePath = packaged.archivePath;
      console.debug(
        `[HtmlShare] packaged HTML file share with ${packaged.totalFiles} files, ${packaged.totalBytes} bytes, entry ${packaged.entryFile}, and ${packaged.warnings.length} warnings`,
      );
      const result = await uploadHtmlShare(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        {
          archivePath: packaged.archivePath,
          sourceType: HtmlShareSourceType.HtmlFile,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      rememberHtmlShareCode(clientSourceKey, result.shareId, result.shareCode);
      console.debug(
        `[HtmlShare] HTML file share finished with success ${result.success} and code ${result.code ?? 'none'}`,
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to create share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to create share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.GetByHtmlFile, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetByHtmlFileInput(input);
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      const result = await getHtmlShareBySource(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        HtmlShareSourceType.HtmlFile,
        clientSourceKey,
      );
      if (result.success) fillHtmlShareCodeFromCache(clientSourceKey, result.share);
      return result;
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateFromHtmlFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const options = sanitizeUpdateFromHtmlFileInput(input);
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      const packaged = await packageHtmlFile(options.filePath);
      archivePath = packaged.archivePath;
      const result = await updateHtmlShare(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.shareId,
        {
          archivePath: packaged.archivePath,
          sourceType: HtmlShareSourceType.HtmlFile,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      rememberHtmlShareCode(clientSourceKey, options.shareId, result.shareCode);
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to update share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromArtifactFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const options = sanitizeCreateFromArtifactFileInput(input);
      console.debug(
        `[HtmlShare] received ${options.sourceType} share request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const packaged = await packageArtifactFile({
        sourceType: options.sourceType,
        fileName: options.fileName,
        filePath: options.filePath,
        content: options.content,
        remoteUrl: options.remoteUrl,
      });
      archivePath = packaged.archivePath;
      const publicationSourceType = getArtifactFilePublicationSourceType(
        options.sourceType,
        packaged,
      );
      console.debug(
        `[HtmlShare] packaged ${options.sourceType} share with ${packaged.totalBytes} bytes and entry ${packaged.entryFile}; publishing as ${publicationSourceType}`,
      );
      const result = await uploadHtmlShare(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        {
          archivePath: packaged.archivePath,
          sourceType: publicationSourceType,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      rememberHtmlShareCode(clientSourceKey, result.shareId, result.shareCode);
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to create share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to create share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.GetByArtifactFile, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetByArtifactFileInput(input);
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const lookupSourceTypes = getArtifactFileLookupSourceTypes(options.sourceType);
      let lastResult: Awaited<ReturnType<typeof getHtmlShareBySource>> | undefined;
      for (const lookupSourceType of lookupSourceTypes) {
        const result = await getHtmlShareBySource(
          getShareApiBaseUrl(),
          getHtmlSharePublicBaseUrl(),
          fetchWithAuth,
          lookupSourceType,
          clientSourceKey,
        );
        lastResult = result;
        if (!result.success || result.share) {
          if (result.success) fillHtmlShareCodeFromCache(clientSourceKey, result.share);
          return result;
        }
      }
      return lastResult ?? { success: true, share: null };
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromGeneratedVideo, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeCreateFromGeneratedVideoInput(input);
      return await createGeneratedVideoShare(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to create share from generated video:', error);
      return serializeHtmlShareFailure(error, 'Failed to create generated video share');
    }
  });

  ipcMain.handle(HtmlShareIpc.GetGeneratedVideoSource, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeGetGeneratedVideoSourceInput(input);
      return await getGeneratedVideoShareSource(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.taskId,
        options.outputIndex,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to look up generated video share:', error);
      return serializeHtmlShareFailure(error, 'Failed to load generated video share');
    }
  });

  ipcMain.handle(HtmlShareIpc.ResolveLegacyGeneratedVideoSource, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeResolveLegacyGeneratedVideoSourceInput(input);
      const resultUrlSha256 = crypto
        .createHash('sha256')
        .update(options.resultUrl, 'utf8')
        .digest('hex');
      return await resolveLegacyGeneratedVideoSource(
        getShareApiBaseUrl(),
        scopedFetch,
        resultUrlSha256,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to resolve legacy generated video source:', error);
      return serializeHtmlShareFailure(error, 'Failed to verify generated video source');
    }
  });

  ipcMain.handle(HtmlShareIpc.GetBySource, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetHtmlShareBySourceInput(input);
      const result = await getHtmlShareBySource(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.sourceType,
        options.clientSourceKey,
      );
      if (result.success) fillHtmlShareCodeFromCache(options.clientSourceKey, result.share);
      return result;
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from source:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateFromArtifactFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    const startedAt = Date.now();
    try {
      const options = sanitizeUpdateFromArtifactFileInput(input);
      console.info(
        `[HtmlShare] update from artifact file: share ${options.shareId}, ${options.sourceType}, file ${options.fileName || 'inline'}`,
      );
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const packaged = await packageArtifactFile({
        sourceType: options.sourceType,
        fileName: options.fileName,
        filePath: options.filePath,
        content: options.content,
        remoteUrl: options.remoteUrl,
      });
      archivePath = packaged.archivePath;
      console.info(
        `[HtmlShare] update packaged in ${Date.now() - startedAt}ms: entry ${packaged.entryFile}, `
          + `${packaged.totalBytes} bytes, ${packaged.totalFiles} file(s), sourceSha256 ${packaged.sourceSha256}`
          + `${packaged.warnings.length ? `, warnings: ${packaged.warnings.join('; ')}` : ''}`,
      );
      const publicationSourceType = getArtifactFilePublicationSourceType(
        options.sourceType,
        packaged,
      );
      const uploadInput = {
        archivePath: packaged.archivePath,
        sourceType: publicationSourceType,
        clientSourceKey,
        sessionId: options.sessionId,
        artifactId: options.artifactId,
        title: options.title,
        entryFile: packaged.entryFile,
        accessMode: options.accessMode,
        sourceSha256: packaged.sourceSha256,
      };

      let targetShareId = options.shareId;
      let createReplacement = false;
      if (publicationSourceType !== options.sourceType) {
        const publishedLookup = await getHtmlShareBySource(
          getShareApiBaseUrl(),
          getHtmlSharePublicBaseUrl(),
          fetchWithAuth,
          publicationSourceType,
          clientSourceKey,
        );
        if (!publishedLookup.success) return publishedLookup;
        if (publishedLookup.share?.shareId) {
          targetShareId = publishedLookup.share.shareId;
        } else {
          // A legacy document_file share cannot change sourceType via PUT. Create
          // its HTML replacement instead; subsequent lookups prefer this record.
          createReplacement = true;
        }
      }

      const result = createReplacement
        ? await uploadHtmlShare(
            getShareApiBaseUrl(),
            getHtmlSharePublicBaseUrl(),
            fetchWithAuth,
            uploadInput,
          )
        : await updateHtmlShare(
            getShareApiBaseUrl(),
            getHtmlSharePublicBaseUrl(),
            fetchWithAuth,
            targetShareId,
            uploadInput,
          );
      rememberHtmlShareCode(
        clientSourceKey,
        result.shareId || targetShareId,
        result.shareCode,
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to update share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateStatus, async (_event, input: unknown) => {
    try {
      const options = sanitizeUpdateHtmlShareStatusInput(input);
      return await updateHtmlShareStatus(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.shareId,
        options.status,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to update share status:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share status');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateAccessMode, async (_event, input: unknown) => {
    try {
      const options = sanitizeUpdateHtmlShareAccessModeInput(input);
      return await updateHtmlShareAccessMode(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.shareId,
        options.accessMode,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to update share access mode:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share access mode');
    }
  });

  ipcMain.handle(HtmlShareIpc.Get, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      const resp = await fetchWithAuth(
        `${getShareApiBaseUrl()}/api/html-shares/${encodeURIComponent(id)}`,
      );
      const body = (await resp.json().catch((): null => null)) as {
        code?: number;
        message?: string;
        data?: unknown;
      } | null;
      // 自研 nextclaw-server 成功码 200，兼容上游 lobsterai 的 0。
      if (!resp.ok || (body?.code !== 0 && body?.code !== 200)) {
        return { success: false, error: body?.message || `Share lookup failed: ${resp.status}` };
      }
      const rawShare = body?.data && typeof body.data === 'object' && !Array.isArray(body.data)
        ? body.data as Record<string, unknown>
        : null;
      if (rawShare) {
        fillHtmlShareCodeFromCache(
          undefined,
          {
            shareId: typeof rawShare.shareId === 'string' ? rawShare.shareId : undefined,
            shareCode: typeof rawShare.shareCode === 'string' ? rawShare.shareCode : undefined,
            shareCodeUnavailable: typeof rawShare.shareCodeUnavailable === 'boolean'
              ? rawShare.shareCodeUnavailable
              : undefined,
          },
        );
      }
      return { success: true, share: body.data };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load share',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.GetQuota, async () => {
    try {
      return await getHtmlShareQuota(getShareApiBaseUrl(), fetchWithAuth);
    } catch (error) {
      console.error('[HtmlShare] failed to load publishing quota:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load share quota',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.GetTrialPolicy, async () => {
    try {
      return await getPublishingTrialPolicy(
        getShareApiBaseUrl(),
        (url, options) => fetch(url, options),
      );
    } catch (error) {
      console.error('[HtmlShare] failed to load publishing trial policy:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load publishing trial policy',
      };
    }
  });

  // 数据分析暂未开放（后端无此功能），IPC handler 已注释 2026-09-02
  // ipcMain.handle(HtmlShareIpc.GetAnalytics, async (_event, input: unknown) => {
  //   try {
  //     const options = sanitizeHtmlShareAnalyticsInput(input);
  //     return await getHtmlShareAnalytics(
  //       getShareApiBaseUrl(),
  //       fetchWithAuth,
  //       options.shareId,
  //       options,
  //     );
  //   } catch (error) {
  //     console.error('[HtmlShare] failed to load owner analytics:', error);
  //     return {
  //       success: false,
  //       error: error instanceof Error ? error.message : 'Failed to load share analytics',
  //     };
  //   }
  // });

  ipcMain.handle(HtmlShareIpc.Disable, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      return await updateHtmlShareStatus(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        id,
        HtmlShareStatus.Disabled,
      );
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to disable share',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.DeletePermanently, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      return await deleteHtmlSharePermanently(
        getShareApiBaseUrl(),
        fetchWithAuth,
        id,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to permanently delete shared file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete shared file',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.DetectProjectCandidates, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentDetectProjectCandidatesInput(input);
      const candidates = await detectNodeServiceProjectCandidates(options);
      return {
        success: true,
        candidates,
      };
    } catch (error) {
      console.error('[ShareDeployment] failed to detect project candidates:', error);
      return {
        success: false,
        candidates: [],
        error: error instanceof Error ? error.message : 'Failed to detect project candidates',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.AnalyzeProjectDirectory, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentAnalyzeProjectDirectoryInput(input);
      return await analyzeNodeServiceProjectDirectory(options);
    } catch (error) {
      console.error('[ShareDeployment] failed to analyze project directory:', error);
      return {
        success: false,
        projectDirectory: '',
        packageManager: ShareDeploymentPackageManager.Unknown,
        nodeVersion: '20',
        installCommand: 'npm install',
        buildCommand: '',
        startCommand: '',
        totalFiles: 0,
        totalBytes: 0,
        excludedCount: 0,
        warnings: [],
        blockers: [error instanceof Error ? error.message : 'Failed to analyze project directory'],
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.SelectPersistencePath, async (event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentSelectPersistencePathInput(input);
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      let defaultPath: string | undefined;
      try {
        const stats = await fs.promises.stat(options.projectDirectory);
        if (stats.isDirectory()) {
          defaultPath = options.projectDirectory;
        }
      } catch {
        defaultPath = undefined;
      }
      const dialogOptions = {
        properties: options.kind === ShareDeploymentPersistenceBindingKind.File
          ? ['openFile'] as 'openFile'[]
          : ['openDirectory'] as 'openDirectory'[],
        defaultPath,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return {
          success: true,
        };
      }
      const binding = await buildShareDeploymentPersistenceBindingFromPath(
        options.projectDirectory,
        result.filePaths[0],
      );
      return {
        success: true,
        binding,
      };
    } catch (error) {
      console.error('[ShareDeployment] failed to select service data path:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to select service data path',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.CreateNodeDeployment, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const options = sanitizeShareDeploymentCreateNodeInput(input);
      const operationSourceKey = buildNodeDeploymentClientSourceKey({
        sessionId: options.sessionId,
        localServiceUrl: options.localServiceUrl,
        projectDirectory: options.projectDirectory,
      });
      console.debug(
        `[ShareDeployment] received node deployment request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      return await shareDeploymentOperationCoordinator.run(operationSourceKey, async () => {
        const packaged = await packageNodeServiceDeployment({
          projectDirectory: options.projectDirectory,
          localServiceUrl: options.localServiceUrl,
          installCommand: options.installCommand,
          buildCommand: options.buildCommand,
          startCommand: options.startCommand,
          port: options.port,
          persistence: options.persistence,
        });
        archivePath = packaged.archivePath;
        const analysis = options.persistence
          ? {
              ...packaged.analysis,
              persistence: options.persistence,
            }
          : packaged.analysis;
        const isStaticDeployment = packaged.deploymentKind === ShareDeploymentKind.StaticSite;
        const clientSourceKey = isStaticDeployment
          ? buildStaticDeploymentClientSourceKey({
              sessionId: options.sessionId,
              localServiceUrl: options.localServiceUrl,
              projectDirectory: options.projectDirectory,
            })
          : operationSourceKey;
        const serverBaseUrl = getShareApiBaseUrl();
        const publicBaseUrl = getHtmlSharePublicBaseUrl();
        const result = isStaticDeployment
          ? await uploadStaticDeployment(
              serverBaseUrl,
              publicBaseUrl,
              fetchWithAuth,
              {
                ...options,
                archivePath: packaged.archivePath,
                sourceSha256: packaged.sourceSha256,
                analysis,
                archiveBytes: packaged.archiveBytes,
                clientSourceKey,
                deploymentKind: ShareDeploymentKind.StaticSite,
                entryFile: packaged.entryFile ?? 'index.html',
                spaFallback: packaged.spaFallback ?? true,
              },
            )
          : await uploadNodeDeployment(
              serverBaseUrl,
              publicBaseUrl,
              fetchWithAuth,
              {
                ...options,
                archivePath: packaged.archivePath,
                sourceSha256: packaged.sourceSha256,
                analysis,
                archiveBytes: packaged.archiveBytes,
                clientSourceKey,
                deploymentKind: ShareDeploymentKind.NodeService,
              },
            );
        let finalResult = result;
        if (result.success && result.deployment) {
          const accessSync = await reconcileShareDeploymentAccess(
            result.deployment,
            {
              accessMode: options.accessMode ?? HtmlShareAccessMode.Code,
              previousAccessMode: options.previousAccessMode,
              targetShareStatus: options.targetShareStatus ?? HtmlShareStatus.Live,
            },
            {
              updateAccessMode: (shareId, accessMode) => updateHtmlShareAccessMode(
                serverBaseUrl,
                publicBaseUrl,
                fetchWithAuth,
                shareId,
                accessMode,
              ),
              updateStatus: (shareId, status) => updateHtmlShareStatus(
                serverBaseUrl,
                publicBaseUrl,
                fetchWithAuth,
                shareId,
                status,
              ),
            },
          );
          finalResult = {
            ...result,
            deployment: accessSync.deployment,
            accessSyncError: formatShareDeploymentAccessSyncError(accessSync.failures),
          };
        }
        console.debug(
          `[ShareDeployment] local service deployment request finished with kind ${packaged.deploymentKind} success ${finalResult.success} and code ${finalResult.code ?? 'none'}`,
        );
        return finalResult;
      });
    } catch (error) {
      console.error('[ShareDeployment] failed to create node deployment:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create node deployment',
      };
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[ShareDeployment] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[ShareDeployment] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(ShareDeploymentIpc.Get, async (_event, deploymentId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(deploymentId, 'deploymentId', 128);
      return await getNodeDeployment(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        id,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to load deployment:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load deployment',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.GetPersistence, async (_event, deploymentId: unknown) => {
    try {
      const id = sanitizeShareDeploymentPersistenceDeploymentIdInput(deploymentId);
      return await getDeploymentPersistence(getShareApiBaseUrl(), fetchWithAuth, id);
    } catch (error) {
      console.error('[ShareDeployment] failed to load service data:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load service data',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.DownloadPersistenceArchive, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentDownloadPersistenceInput(input);
      return await downloadDeploymentPersistenceArchive(
        getShareApiBaseUrl(),
        fetchWithAuth,
        options,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to download service data:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to download service data',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.GetByLocalService, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentGetByLocalServiceInput(input);
      return await getNodeDeploymentByLocalService(
        getShareApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to load deployment by local service:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load deployment',
      };
    }
  });

  // Media generation IPC handlers
  ipcMain.handle('media:getModels', async (_event, type: 'image' | 'video') => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        console.warn('[Media:getModels] No auth tokens, skipping');
        return { success: false, error: 'Not logged in' };
      }
      const models = await fetchPlatformMediaModels(type);
      return { success: true, models };
    } catch (e) {
      console.error('[Media:getModels] Error:', e);
      return { success: false, error: e instanceof Error ? e.message : 'Unknown error' };
    }
  });

  ipcMain.handle('media:getTaskStatus', async (_event, taskId: string | number, type: 'image' | 'video') => {
    try {
      const normalizedTaskId = String(taskId);
      const trackedTask = pendingMediaTasks.get(normalizedTaskId);
      if (shouldUseDirectNewapiVideoStatus({
        type,
        trackedTask,
      })) {
        const newapiConfig = getStore().get<{ apiKey?: string; apiUrl?: string }>('newapi_config');
        const baseUrl = normalizeNewapiBaseUrl(String(newapiConfig?.apiUrl || ''));
        const apiKey = String(newapiConfig?.apiKey || '').trim();
        if (!baseUrl || !apiKey) {
          return { success: false, error: 'NewAPI credentials are missing' };
        }
        const taskUrl = `${baseUrl}/videos/${encodeURIComponent(normalizedTaskId)}`;
        console.log('[Media:getTaskStatus] Fetching direct NewAPI video task:', taskUrl);
        const resp = await fetch(taskUrl, {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        console.log('[Media:getTaskStatus] Direct NewAPI response status:', resp.status);
        const body = await resp.json() as Record<string, unknown>;
        if (!resp.ok) {
          return {
            success: false,
            error: pickFirstString(
              (body.error as Record<string, unknown> | undefined)?.message,
              body.message,
              `HTTP ${resp.status}`,
            ) || 'Failed to get task status',
          };
        }
        const task = (body.data && typeof body.data === 'object' ? body.data : body) as Record<string, unknown>;
        const rawStatus = pickFirstString(task.status, task.state) || 'processing';
        const status = rawStatus === 'completed' ? 'succeeded' : rawStatus;
        const progress = typeof task.progress === 'number'
          ? task.progress
          : typeof task.progress === 'string' && task.progress.trim()
            ? Number(task.progress)
            : undefined;
        const resultUrls = resolveDirectNewapiVideoResultAssets({ baseUrl, apiKey, taskId: normalizedTaskId, task, status }).map(asset => asset.url);
        const resolvedModel = mediaModelIdForOutput(task.model, trackedTask?.model);
        const normalizedTask = {
          ...task,
          taskId: normalizedTaskId,
          status,
          ...(Number.isFinite(progress) ? { progress } : {}),
          resultUrls,
          model: resolvedModel,
        };
        if (TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          pendingMediaTasks.delete(normalizedTaskId);
        }
        return { success: true, task: normalizedTask };
      }

      const tokens = getAuthTokens();
      if (!tokens) return { success: false, error: 'Not logged in' };
      const serverBaseUrl = getAppBackendBaseUrl();
      const mediaPath = type === 'image' ? 'images' : 'videos';
      const taskUrl = `${serverBaseUrl}/api/media/${mediaPath}/tasks/${normalizedTaskId}`;
      console.log('[Media:getTaskStatus] Fetching:', taskUrl);
      const resp = await fetchWithAuth(taskUrl);
      console.log('[Media:getTaskStatus] Response status:', resp.status);
      if (!resp.ok) return { success: false, error: `HTTP ${resp.status}` };
      const body = await resp.json() as { code: number; data?: unknown; message?: string };
      console.log('[Media:getTaskStatus] Response body:', JSON.stringify(body));
      if (body.code !== 0) return { success: false, error: body.message };
      return { success: true, task: body.data };
    } catch (e) {
      console.error('[Media:getTaskStatus] Error:', e);
      return { success: false, error: e instanceof Error ? e.message : 'Unknown error' };
    }
  });

  // Skills IPC handlers
  registerSkillHandlers({
    getSkillManager,
    getSkillStoreUrl,
    // 11-12 技能加密列表过滤:登录态带 token 调技能市场列表,服务端据此过滤加密
    // 技能(未授权用户看不到);未登录返回空串(不带 Authorization,服务端静默
    // 返回仅明文技能,不报错——服务端对接文档 2026-11-13 上线口径)。
    getAuthorizationToken: () => getAuthTokens()?.accessToken?.trim() ?? '',
    getOpenClawRuntimeRoot: () => getOpenClawEngineManager().getRuntimeRoot(),
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
  });

  // 技能自进化（进化工坊）：转发引擎的 skills.proposals.*，见 ipcHandlers/skills/workshop.ts
  registerSkillWorkshopHandlers({
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
    // 【2026-11-07】只调一次 `getConfig()`：原写法三个字段各调一次，三次独立查询之间
    // 配置可能被别的路径改写，一次响应里三个字段就有来自不同快照的可能（真机上表现为
    // 「开关是开的、周期却是关态下的旧值」这类自相矛盾的组合）。
    getSettings: () => {
      const cfg = getCoworkStore().getConfig();
      return {
        autonomousEnabled: cfg.skillWorkshopAutonomousEnabled,
        scanIntervalDays: cfg.skillWorkshopScanIntervalDays,
        // 「上一次关闭自主进化的时刻」（2026-10-31 调试面板用）。只读，不在下面 saveSettings
        // 的白名单里——它由 coworkStore.setConfig 在开关「开 → 关」那一刻自己写。
        lastDisabledAt: cfg.skillWorkshopLastDisabledAt,
      };
    },
    saveSettings: (patch) => {
      if (patch.autonomousEnabled !== undefined) {
        getCoworkStore().setConfig({ skillWorkshopAutonomousEnabled: patch.autonomousEnabled });
      }
      if (patch.scanIntervalDays !== undefined) {
        getCoworkStore().setConfig({ skillWorkshopScanIntervalDays: patch.scanIntervalDays });
      }
    },
    resolveSessionKey: (coworkSessionId) => {
      const session = getCoworkStore().getSession(coworkSessionId);
      if (!session) return null;
      return {
        // 裸 uuid 形态（遗留 claude_session_id）会被引擎拒收，归一逻辑在这里，
        // 见 openclawChannelSessionSync.resolveEngineSessionKey 的注释。
        sessionKey: resolveEngineSessionKey(coworkSessionId, session.agentId, session.claudeSessionId),
        agentId: session.agentId,
      };
    },
    // 开关值走 openclawConfigSync 的 skills.workshop.autonomous.mode 下发，不用 config.patch：
    // 那份耦合在 openclawConfigSync.ts 有详细说明（全量重写会抹掉 RPC 写进去的值）。
    syncOpenClawConfig: (options) => syncOpenClawConfig(options),
  });

  // Fetch custom skills marketplace (避免 CORS)
  ipcMain.handle('skills:fetchCustomMarketplace', async () => {
    try {
      const https = await import('https');
      const http = await import('http');
      const { getCustomSkillStoreUrl } = await import('./libs/endpoints');

      const url = getCustomSkillStoreUrl();
      console.log('[Skills] 技能市场接口 - 自定义:', url);

      const protocol = url.startsWith('https') ? https : http;

      return new Promise((resolve) => {
        protocol.get(url, (res) => {
          // 设置响应编码为 UTF-8，防止中文乱码
          res.setEncoding('utf8');

          let data = '';

          res.on('data', (chunk) => {
            data += chunk;
          });

          res.on('end', () => {
            try {
              const json = JSON.parse(data);
              resolve({ success: true, data: json });
            } catch (error) {
              console.error('[Skills] Failed to parse custom marketplace response:', error);
              resolve({ success: false, error: 'Failed to parse response' });
            }
          });
        }).on('error', (error) => {
          console.error('[Skills] Failed to fetch custom marketplace:', error);
          resolve({ success: false, error: error.message });
        });
      });
    } catch (error) {
      console.error('[Skills] Failed to fetch custom marketplace:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // Kits IPC handlers
  registerKitHandlers({
    getStore,
    getKitStoreUrl,
    getSkillManager,
    syncOpenClawConfig,
  });

  ipcMain.handle(OpenClawEngineIpc.GetStatus, async () => {
    try {
      const manager = getOpenClawEngineManager();
      return {
        success: true,
        status: manager.getStatus(),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw engine status',
      };
    }
  });

  // Canvas documents are protected by gateway capability auth. Browser iframes
  // cannot attach an Authorization header, so the main process fetches the HTML
  // with its gateway token and hands it to the renderer as a string.
  ipcMain.handle(CanvasIpc.FetchDocumentHtml, async (_event, rawPath: unknown) => {
    try {
      const manager = getOpenClawEngineManager();
      // 先读盘：引擎未就绪时 gateway 不可达，历史卡片也要能看。
      const diskHtml = await readCanvasDocumentHtmlFromDisk(manager.getStateDir(), rawPath as string);
      if (diskHtml != null) {
        return { success: true, html: diskHtml };
      }
      const connection = manager.getGatewayConnectionInfo();
      const token = manager.getGatewayToken();
      if (!connection.port || !token) {
        return { success: false, error: 'Gateway connection unavailable' };
      }
      return await fetchCanvasDocumentHtml(connection.port, token, rawPath as string);
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch canvas document',
      };
    }
  });

  // srcdoc / blob: iframe 继承父页面 CSP（打包版无 unsafe-inline），widget 内联脚本全被拦。
  // 交给本地预览服务以 http 文档托管：不继承父 CSP，也被 frame-src 放行。
  // 会话按 sessionId 只读一次性托管，卡片卸载时释放。
  ipcMain.handle(CanvasIpc.HostDocument, async (_event, html: unknown) => {
    try {
      if (typeof html !== 'string' || !html) {
        return { success: false, error: 'Invalid canvas document html' };
      }
      const { sessionId, url } = await createInlineHtmlPreviewSession(html);
      return { success: true, sessionId, url };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to host canvas document',
      };
    }
  });

  ipcMain.handle(CanvasIpc.ReleaseDocument, (_event, sessionId: unknown) => {
    if (typeof sessionId === 'string' && /^[0-9a-f]{32}$/.test(sessionId)) {
      destroyPreviewSession(sessionId);
    }
    return { success: true };
  });

  ipcMain.handle(OpenClawEngineIpc.Install, async () => {
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: false,
        reason: 'manual-install',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to install OpenClaw engine',
      };
    }
  });

  ipcMain.handle(OpenClawEngineIpc.RetryInstall, async () => {
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: true,
        reason: 'manual-retry',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to retry OpenClaw engine install',
      };
    }
  });

  let restartGatewayPromise: Promise<OpenClawEngineStatus> | null = null;
  ipcMain.handle(OpenClawEngineIpc.RestartGateway, async () => {
    console.log(
      `${gwDiagTs()} IPC ${OpenClawEngineIpc.RestartGateway}: manual restart requested from renderer`,
    );
    if (restartGatewayPromise) {
      console.log(
        `${gwDiagTs()} IPC ${OpenClawEngineIpc.RestartGateway}: restart already in progress, joining existing promise`,
      );
      const status = await restartGatewayPromise;
      return { success: status.phase === 'running' || status.phase === 'ready', status };
    }
    try {
      const manager = getOpenClawEngineManager();
      restartGatewayPromise = manager.restartGateway('ipc-manual');
      const status = await restartGatewayPromise;
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        error: error instanceof Error ? error.message : 'Failed to restart OpenClaw gateway',
      };
    } finally {
      restartGatewayPromise = null;
    }
  });

  ipcMain.handle(OpenClawEngineIpc.RepairGatewayState, async () => {
    try {
      return await repairOpenClawGatewayState();
    } catch (error) {
      const manager = getOpenClawEngineManager();
      return {
        success: false,
        status: manager.getStatus(),
        originalPath: manager.getConfigPath(),
        error: error instanceof Error ? error.message : 'Failed to repair OpenClaw gateway state',
      };
    }
  });

  ipcMain.handle(DataMigrationIpc.Backup, async event => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    try {
      const saveOptions = {
        title: t('dataMigrationBackupDialogTitle'),
        defaultPath: path.join(app.getPath('downloads'), buildDataMigrationBackupFileName()),
        filters: [{ name: t('dataMigrationBackupArchiveFilter'), extensions: ['gz'] }],
      };
      const saveResult = ownerWindow
        ? await dialog.showSaveDialog(ownerWindow, saveOptions)
        : await dialog.showSaveDialog(saveOptions);
      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, canceled: true };
      }

      const outputPath = ensureTarGzFileName(saveResult.filePath);
      if (hasActiveGatewayWorkloads()) {
        return {
          success: false,
          error: t('dataMigrationBackupBlockedByActiveWorkloads'),
        };
      }
      const backupManager = sqliteBackupManager ?? new SqliteBackupManager(app.getPath('userData'));
      const sqliteRecord = await backupManager.createBackup({
        db: getStore().getDatabase(),
        trigger: SqliteBackupTrigger.Manual,
      });
      const sqliteSnapshotPath = path.join(
        backupManager.getPaths().snapshotsDir,
        sqliteRecord.fileName,
      );
      assertDataMigrationSqliteSnapshotMatchesLiveSync(
        path.join(app.getPath('userData'), DB_FILENAME),
        sqliteSnapshotPath,
      );

      const archive = await createMigrationArchive({
        userDataPath: app.getPath('userData'),
        outputPath,
        sqliteSnapshotPath,
        archiveKind: 'backup',
      });
      return {
        success: true,
        canceled: false,
        path: archive.outputPath,
        sizeBytes: archive.sizeBytes,
      };
    } catch (error) {
      console.error('[DataMigration] backup failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to back up KoniKoni data',
      };
    }
  });

  ipcMain.handle(DataMigrationIpc.Restore, async event => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    let rendererReleased = false;
    try {
      const openOptions = {
        title: t('dataMigrationRestoreDialogTitle'),
        properties: ['openFile'] as 'openFile'[],
        filters: [
          { name: t('dataMigrationBackupArchiveFilter'), extensions: ['gz', 'tgz'] },
          { name: t('dataMigrationAllFilesFilter'), extensions: ['*'] },
        ],
      };
      const openResult = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, openOptions)
        : await dialog.showOpenDialog(openOptions);
      if (openResult.canceled || openResult.filePaths.length === 0) {
        return { success: true, canceled: true };
      }

      const archivePath = openResult.filePaths[0];
      await inspectMigrationArchive(archivePath);
      isDataMigrationRestoreInProgress = true;
      isCleanupInProgress = true;
      isQuitting = true;
      await releaseRendererWindowsForDataMigrationRestore();
      rendererReleased = true;
      await showDataMigrationRestoreProgressWindow();
      await runAppCleanup('data migration restore', { requireGatewayStopped: true });
      isCleanupFinished = true;
      isCleanupInProgress = false;

      const restoreResult = performDataMigrationRestoreSync({
        userDataPath: app.getPath('userData'),
        rollbackRootPath: path.join(app.getPath('appData'), `${APP_NAME}-migration-rollbacks`),
        archivePath,
      });
      const success = restoreResult?.status === DataMigrationRestoreStatus.Success;
      console.log(
        `[DataMigration] restore finished with status ${restoreResult?.status ?? 'unknown'}; `
        + `rollback archive ${restoreResult?.rollbackPath ?? 'was not created'}.`,
      );
      if (!success) {
        console.error('[DataMigration] restore failed:', restoreResult?.error ?? 'Unknown restore error');
      }
      if (rendererReleased) {
        setTimeout(() => {
          app.relaunch();
          app.exit(0);
        }, 100);
      }
      return {
        success,
        scheduledRestart: rendererReleased,
        rollbackPath: restoreResult?.rollbackPath,
        error: success ? undefined : restoreResult?.error || 'Failed to import KoniKoni data backup',
      };
    } catch (error) {
      isCleanupInProgress = false;
      const message = error instanceof Error ? error.message : 'Failed to import KoniKoni data backup';
      console.error('[DataMigration] restore scheduling failed:', error);
      if (rendererReleased) {
        dialog.showErrorBox(t('dataMigrationRestoreDialogTitle'), message);
        setTimeout(() => {
          app.relaunch();
          app.exit(0);
        }, 100);
      } else {
        isDataMigrationRestoreInProgress = false;
        isQuitting = false;
      }
      return {
        success: false,
        scheduledRestart: rendererReleased,
        error: message,
      };
    }
  });

  ipcMain.handle(DataMigrationIpc.GetLastRestoreResult, async () => {
    try {
      return {
        success: true,
        result: consumeLastRestoreResultSync(app.getPath('userData')),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read data migration result',
      };
    }
  });

  const requestBrowserControl = async <T,>(
    request: BrowserControlGatewayRequest,
  ): Promise<T> => {
    getCoworkEngineRouter();
    if (!openClawRuntimeAdapter) {
      throw new Error(t('agentBrowserRuntimeUnavailable'));
    }
    return await openClawRuntimeAdapter.requestBrowserControl(request) as T;
  };

  const buildBrowserProfileQuery = (profile?: BrowserRuntimeProfile): Record<string, string> | undefined => (
    profile ? { profile } : undefined
  );

  registerBrowserCredentialHandlers({
    ipcMain,
    getService: getBrowserCredentialService,
  });

  const runBrowserHostAction = async (
    action: () => Promise<ReturnType<AgentBrowserHost['getState']>> | ReturnType<AgentBrowserHost['getState']>,
  ): Promise<AgentBrowserHostResponse> => {
    try {
      return { success: true, state: await action() };
    } catch (error) {
      console.error('[AgentBrowserHost] In-app browser action failed:', error);
      const message = error instanceof Error ? error.message : 'KoniKoni in-app browser action failed.';
      return {
        success: false,
        state: {
          ...getAgentBrowserHost().getState(),
          error: message,
        },
        error: message,
      };
    }
  };

  ipcMain.handle(
    BrowserIpc.GetHostState,
    (_event, _request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().getState()),
  );

  ipcMain.handle(
    BrowserIpc.SetHostView,
    (_event, request?: AgentBrowserHostSetViewRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().setView({
        sessionId: request?.sessionId,
        visible: request?.visible === true,
        bounds: request?.bounds,
      })),
  );

  ipcMain.handle(
    BrowserIpc.NavigateHost,
    (_event, request?: AgentBrowserHostNavigateRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().navigate(
        request?.url ?? '',
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.GoBackHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().goBack()),
  );

  ipcMain.handle(
    BrowserIpc.GoForwardHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().goForward()),
  );

  ipcMain.handle(
    BrowserIpc.ReloadHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().reload()),
  );

  ipcMain.handle(
    BrowserIpc.StopHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().stop()),
  );

  ipcMain.handle(
    BrowserIpc.CreateHostPage,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().newPage(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.SelectHostPage,
    (_event, request?: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().selectPage(
        request?.pageId ?? 0,
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.CloseHostPage,
    (_event, request?: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().closePage(request?.pageId ?? 0)),
  );

  ipcMain.handle(
    BrowserIpc.ShowHostMenu,
    (event, request?: AgentBrowserHostMenuRequest): Promise<AgentBrowserHostMenuResponse> => {
      const targetWindow = BrowserWindow.fromWebContents(event.sender);
      if (!targetWindow || targetWindow.isDestroyed()) {
        return Promise.resolve({
          success: false,
          error: t('agentBrowserMenuUnavailable'),
        });
      }

      const hostState = getAgentBrowserHost().getState();
      const selectedTab = hostState.tabs.find(tab => tab.pageId === hostState.selectedPageId);
      return showAgentBrowserHostMenu({
        targetWindow,
        position: request,
        hasPage: Boolean(selectedTab),
        zoomFactor: selectedTab?.zoomFactor,
        darkMode: request?.darkMode,
        onZoomAction: async action => {
          const host = getAgentBrowserHost();
          const currentState = host.getState();
          const currentTab = currentState.tabs.find(tab => tab.pageId === currentState.selectedPageId);
          if (!currentTab) throw new Error('No KoniKoni browser page is open.');
          const nextFactor = action === AgentBrowserHostMenuAction.ZoomOut
            ? currentTab.zoomFactor - AgentBrowserZoom.Step
            : action === AgentBrowserHostMenuAction.ZoomIn
              ? currentTab.zoomFactor + AgentBrowserZoom.Step
              : AgentBrowserZoom.Default;
          const nextState = host.setZoomFactor(nextFactor, request?.sessionId);
          return nextState.tabs.find(tab => tab.pageId === nextState.selectedPageId)?.zoomFactor
            ?? AgentBrowserZoom.Default;
        },
      });
    },
  );

  ipcMain.handle(
    BrowserIpc.CaptureHostScreenshot,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(async () => {
        const host = getAgentBrowserHost();
        console.debug('[AgentBrowserHost] Capturing the selected page for the clipboard.');
        const image = await host.captureScreenshot(request?.sessionId);
        clipboard.writeImage(image);
        console.debug('[AgentBrowserHost] Browser screenshot copied to the clipboard.');
        return host.getState();
      }),
  );

  ipcMain.handle(
    BrowserIpc.SetHostZoom,
    (_event, request?: AgentBrowserHostZoomRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().setZoomFactor(
        request?.factor ?? Number.NaN,
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.ClearHostCookies,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().clearCookies(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.ClearHostCache,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().clearCache(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.DismissCredentialLoginStatus,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().dismissCredentialLoginStatus(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.ResolveCredentialSavePrompt,
    (_event, request?: AgentBrowserCredentialSavePromptRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => {
        if (!request) {
          throw new Error('A browser credential save decision is required.');
        }
        return getAgentBrowserHost().resolveCredentialSavePrompt(
          request.requestId,
          request.decision,
        );
      }),
  );

  ipcMain.handle(BrowserIpc.GetStatus, async (_event, options?: { profile?: BrowserRuntimeProfile }) => {
    try {
      const status = await requestBrowserControl<Record<string, unknown>>({
        method: BrowserControlRequestMethod.Get,
        path: '/',
        query: buildBrowserProfileQuery(options?.profile),
      });
      return { success: true, status };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get browser status',
      };
    }
  });

  ipcMain.handle(BrowserIpc.ListProfiles, async () => {
    try {
      const result = await requestBrowserControl<{ profiles?: unknown[] }>({
        method: BrowserControlRequestMethod.Get,
        path: '/profiles',
      });
      return { success: true, profiles: result.profiles ?? [] };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list browser profiles',
      };
    }
  });

  ipcMain.handle(BrowserIpc.ResetProfile, async (_event, options?: { profile?: BrowserRuntimeProfile }) => {
    try {
      const profile = options?.profile || BrowserRuntimeProfile.Managed;
      const result = await requestBrowserControl<Record<string, unknown>>({
        method: BrowserControlRequestMethod.Post,
        path: '/reset-profile',
        query: buildBrowserProfileQuery(profile),
        timeoutMs: 20000,
      });
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reset browser profile',
      };
    }
  });

  ipcMain.handle(BrowserIpc.Test, async (_event, options?: { profile?: BrowserRuntimeProfile }) => {
    const steps: BrowserDiagnosticResultStep[] = [];
    const addStep = (step: BrowserDiagnosticStep, status: BrowserDiagnosticStatus, message: string, details?: string) => {
      steps.push({
        step,
        status,
        message,
        ...(details ? { details } : {}),
      });
    };
    const profile = options?.profile;

    try {
      const engineStatus = getOpenClawEngineManager().getStatus();
      if (engineStatus.phase !== 'running') {
        addStep(BrowserDiagnosticStep.GatewayStatus, BrowserDiagnosticStatus.Error, 'browserDiagnosticGatewayNotRunning', engineStatus.message);
        return { success: false, steps, error: engineStatus.message || 'OpenClaw gateway is not running.' };
      }
      addStep(BrowserDiagnosticStep.GatewayStatus, BrowserDiagnosticStatus.Success, 'browserDiagnosticGatewayReady');

      try {
        const profiles = await requestBrowserControl<{ profiles?: unknown[] }>({
          method: BrowserControlRequestMethod.Get,
          path: '/profiles',
        });
        addStep(BrowserDiagnosticStep.Profiles, BrowserDiagnosticStatus.Success, 'browserDiagnosticProfilesReady', `${profiles.profiles?.length ?? 0}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addStep(BrowserDiagnosticStep.Profiles, BrowserDiagnosticStatus.Error, 'browserDiagnosticProfilesFailed', message);
        return { success: false, steps, error: message };
      }

      try {
        await requestBrowserControl<Record<string, unknown>>({
          method: BrowserControlRequestMethod.Get,
          path: '/',
          query: buildBrowserProfileQuery(profile),
        });
        addStep(BrowserDiagnosticStep.BrowserStatus, BrowserDiagnosticStatus.Success, 'browserDiagnosticStatusReady');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addStep(BrowserDiagnosticStep.BrowserStatus, BrowserDiagnosticStatus.Warning, 'browserDiagnosticStatusWarning', message);
      }

      try {
        await requestBrowserControl<Record<string, unknown>>({
          method: BrowserControlRequestMethod.Post,
          path: '/start',
          query: buildBrowserProfileQuery(profile),
          timeoutMs: 20000,
        });
        addStep(BrowserDiagnosticStep.BrowserStart, BrowserDiagnosticStatus.Success, 'browserDiagnosticStartReady');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addStep(BrowserDiagnosticStep.BrowserStart, BrowserDiagnosticStatus.Error, 'browserDiagnosticStartFailed', message);
        return { success: false, steps, error: message };
      }

      try {
        await requestBrowserControl<Record<string, unknown>>({
          method: BrowserControlRequestMethod.Post,
          path: '/tabs/open',
          query: buildBrowserProfileQuery(profile),
          body: { url: 'https://example.com' },
          timeoutMs: 20000,
        });
        addStep(BrowserDiagnosticStep.OpenTestPage, BrowserDiagnosticStatus.Success, 'browserDiagnosticOpenPageReady');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        addStep(BrowserDiagnosticStep.OpenTestPage, BrowserDiagnosticStatus.Error, 'browserDiagnosticOpenPageFailed', message);
        return { success: false, steps, error: message };
      }

      return { success: true, steps };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Browser diagnostic failed';
      if (steps.length === 0) {
        addStep(BrowserDiagnosticStep.GatewayStatus, BrowserDiagnosticStatus.Error, 'browserDiagnosticGatewayFailed', message);
      }
      return { success: false, steps, error: message };
    }
  });

  registerMcpHandlers({ getMcpRuntime, syncOpenClawConfig });

  // 天问知识库集成：IPC handler 注册（能力一/二/三）
  // 启动恢复（schedule('startup-session-restore')）不在这里调度：它要读 kv 里的
  // auth_tokens / auth_user，必须等 initApp 里的 initStore() 完成，见那里的调用点。
  registerTianwenHandlers({
    getStore: () => getStore(),
    getAccountOwnerKey: getCurrentOwnerAccountKey,
    connectCurrentUser: tianwenAutoConnector.connectCurrentUser,
    getDownloadsPath: () => app.getPath('downloads'),
    syncOpenClawConfig,
  });

  // 本地知识库文档分类：IPC handler 注册（退出时 dispose）
  const docClassifyService = registerDocClassifyHandlers({
    getStore: () => getStore(),
    // 统一模型链路：与聊天、冲突检测同一条 token 代理 + 服务端清单，向量模型单独解析。
    resolveModelLink: {
      getProxyPort: getOpenClawTokenProxyPort,
      resolveChatModelId: (preferred) => resolveKnowledgeAuditModelId(preferred),
      resolveEmbedModelId: resolveEmbeddingModelIdFromCatalog,
    },
    // 本地知识库删除文档 = 明确意图信号：联动清理知识审计里该文档的入库足迹。
    // 协调器等 SQLite 就绪后才创建，这里闭包引用即可（删除动作只发生在注册完成之后）。
    onDocumentRemoved: (doc) => knowledgeAuditCoordinator?.handleLocalDocumentRemoved(doc.id),
  });

  // 入云前本地知识审计：接管上传入口（开发方案 §14.6/§16）
  // 协调器依赖 SQLite，实际创建推迟到 initApp 的 initStore() 之后
  // （模块顶层只有惰性 getter，对齐 registerTianwenHandlers 的 getStore 模式）。
  const emitKnowledgeAuditChanged = (payload: KnowledgeAuditChangedEvent): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(KnowledgeAuditIpc.Changed, payload);
    }
  };
  let knowledgeAuditCoordinator: KnowledgeAuditCoordinator | null = null;
  let knowledgeAuditStore: KnowledgeAuditStore | null = null;
  registerKnowledgeAuditHandlers({
    getCoordinator: () => knowledgeAuditCoordinator,
    getAuditStore: () => knowledgeAuditStore,
    getOwnerScope: getCurrentOwnerAccountKey,
    getTianwenConfig: () => getTianwenConfig(getStore(), getCurrentOwnerAccountKey()),
  });
  // 重启恢复的墙钟预算：超预算即停，剩余批次保持可恢复状态，留给下次启动继续。
  const KNOWLEDGE_AUDIT_RESUME_BUDGET_MS = 10_000;
  // 重启恢复（§12.2）的一次性触发：恢复批次会在主进程上推进任务状态、做启动对账；
  // 若在 initApp 里与 createWindow() 并发，会拖慢首帧。因此推迟到窗口首帧
  // （window:renderer-first-paint）之后，并由兜底定时器保证 renderer 永不首帧时也能
  // 恢复。一次性守卫保证候选触发点幂等。
  // （文档解析本身已搬到子进程，见 localDocumentParserClient.ts。）
  //
  // 已知限制（有意为之，不打算在本机制里解决）：
  // 1. setImmediate 只在批次之间让出事件循环；单个超大批次的哈希 / 落库仍会在首帧之后
  //    占用主线程。病态电子表格的解析本身已由子进程 + officeFormatParsers.ts 的两遍探测
  //    兜住，不在本机制。
  // 2. 恢复完成前，知识库面板可能短暂显示上一轮遗留的进行中状态（首帧优先于状态新鲜度）。
  //
  // 注意：resumePendingJobs 因预算被截断时，下面的 reconcileExternalCloudBindings()
  // 仍会无条件运行（与未截断时一致）——启动对账可能在部分批次的本地事实尚未同步时进行。
  let knowledgeAuditResumeStarted = false;
  const startKnowledgeAuditResume = (): void => {
    if (knowledgeAuditResumeStarted) return;
    const coordinator = knowledgeAuditCoordinator;
    if (!coordinator) return;
    knowledgeAuditResumeStarted = true;
    void coordinator
      .resumePendingJobs({ budgetMs: KNOWLEDGE_AUDIT_RESUME_BUDGET_MS })
      .then((batchCount) => {
        if (batchCount > 0) {
          console.log(`[KnowledgeAudit] Resumed ${batchCount} pending audit batch(es) after restart`);
        }
        // 启动对账：已入库但本地从未上传过的文档，收编外部途径上传的云端旧版
        // （本地事实刷到位后即可显示“不同步”徽标，点「解析」即覆盖重传）。
        knowledgeAuditCoordinator?.reconcileExternalCloudBindings();
      })
      .catch((error: unknown) => {
        console.error('[KnowledgeAudit] Failed to resume pending audit jobs', error);
      });
  };

  registerDshHandlers({
    getStore: () => getStore(),
    getProviders: () => {
      const appConfig = getStore().get<{ providers?: Record<string, ProviderConfig> }>('app_config');
      const providers = { ...(appConfig?.providers ?? {}) };
      // The billed built-in provider authenticates through the token proxy;
      // syncing its raw key/baseUrl into dsh would produce a dead route.
      delete providers[ProviderName.LobsteraiServer];
      return providers;
    },
    getPlanProvider: () => {
      // The billed plan has no user-supplied key: requests go to the local
      // token proxy, which swaps in the account's access token. Without a
      // running proxy there is nothing usable to hand dsh.
      const proxyPort = getOpenClawTokenProxyPort();
      if (!proxyPort) return null;
      const planModels = getAllServerModelMetadata();
      if (planModels.length === 0) return null;
      return {
        baseUrl: `http://127.0.0.1:${proxyPort}/v1`,
        displayName: t('dshPlanProviderName'),
        models: planModels.map(model => ({
          modelId: model.modelId,
          modelName: model.modelName,
          apiFormat: model.apiFormat,
          supportsImage: model.supportsImage,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          group: model.group,
          sortOrder: model.sortOrder,
        })),
      };
    },
    getDefaultCwd: () => {
      try {
        const workingDirectory = getCoworkStore().getConfig().workingDirectory?.trim();
        if (workingDirectory) return workingDirectory;
      } catch {
        // Cowork store may not be ready yet; fall through to the home dir.
      }
      return app.getPath('home');
    },
    getWorkbenchTitle: () => t('dshWorkbenchTitle'),
  });

  // Cowork IPC handlers
  ipcMain.handle(
    'cowork:session:start',
    async (
      _event,
      options: {
        prompt: string;
        cwd?: string;
        systemPrompt?: string;
        title?: string;
        activeSkillIds?: string[];
        skillPlacements?: import('../shared/cowork/skillPlacement').CoworkSkillPlacement[];
        runtimeSkillIds?: string[];
        allowAutomaticSkillRouting?: boolean;
        kitIds?: string[];
        kitReferences?: KitReference[];
        resolvedKitCapabilities?: ResolvedKitCapabilities;
        imageAttachments?: CoworkImageAttachmentMain[];
        agentId?: string;
        modelOverride?: string;
        mediaSelection?: {
          mode: 'auto' | 'image' | 'video' | 'none';
          modelId?: string;
          modelName?: string;
          imageModelId?: string;
          videoModelId?: string;
        };
        mediaReferences?: MediaAttachmentRefMain[];
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
        browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
        /** 渲染层处于手选模型模式：不许档位路由 / auto failover 换模型。 */
        manualModelSelection?: boolean;
      },
    ) => {
      try {
        // 数字员工可能刚被删掉，而 renderer 还记着它（见 resolveKnownCoworkAgentId）。
        // 入口处先归一，后面的工作目录、model gate、落库、下发引擎用的是同一个值。
        options.agentId = resolveKnownCoworkAgentId(options.agentId);
        const ipcStartedAtMs = Date.now();
        const requestAccountScope = getCurrentMediaAccountScope();
        console.log(
          '[CoworkFirstResponseTiming] start IPC received.',
          `Prompt length ${options.prompt.length}.`,
          `Image attachments ${options.imageAttachments?.length ?? 0}.`,
          `Agent ${options.agentId || 'main'}.`,
        );
        const engineStatus = await ensureOpenClawRunningForCowork();
        if (engineStatus.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatus);
        }
        // 服务端模型 gate 与它后面的引擎等待都挪到会话落库之后了（2026-10-09），
        // 见下面 addMessage(user) 之后那一段。
        if (!isMediaAccountScopeSnapshotCurrent(
          requestAccountScope,
          getCurrentMediaAccountScope(),
        )) {
          return {
            success: false,
            error: t('authAccountChanged'),
          };
        }

        const coworkStoreInstance = getCoworkStore();
        const config = coworkStoreInstance.getConfig();
        const systemPrompt = options.systemPrompt?.trim() || undefined;
        const selectedTaskDirectory = resolveNewMainAgentSessionWorkingDirectory({
          cwd: options.cwd,
          agentId: options.agentId,
        })?.workingDirectory ?? resolveSessionWorkingDirectory({
          cwd: options.cwd,
          agentId: options.agentId,
        });

        if (!selectedTaskDirectory) {
          return {
            success: false,
            error: 'Please select a task folder before submitting.',
          };
        }
        // 护栏(2026-11-13 杜英含事故):只拦用户显式传入的目录,默认目录来自
        // agent/config 的写入口(已各自设闸),这里再拦会把存量用户卡死。
        if (options.cwd?.trim() && isInsideInstallDirectory(options.cwd)) {
          return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
        }
        const imageAttachmentValidation = validateCoworkImageAttachmentsForRuntime(options.imageAttachments);
        if (imageAttachmentValidation.ok === false) {
          return {
            success: false,
            error: imageAttachmentValidation.error,
          };
        }

        // Strip NUL before this handler persists the message itself; the
        // runtime adapter sanitizes again at the outbound boundary.
        const prompt = stripNullChars(options.prompt);
        const fallbackTitle = buildSessionTitleFromInput(
          prompt,
          t('coworkDefaultSessionTitle'),
        );
        const title = options.title?.trim() || fallbackTitle;
        const taskWorkingDirectory = resolveTaskWorkingDirectory(selectedTaskDirectory);
        const runtimeSkillIds = options.runtimeSkillIds ?? options.activeSkillIds;
        const selectedTextSnippets = normalizeSelectedTextSnippetsForIpc(options.selectedTextSnippets);
        const browserAnnotations = normalizeBrowserAnnotationBatches(options.browserAnnotations);
        if (selectedTextSnippets.length > 0) {
          console.log(
            `[CoworkSelectedText] accepted ${selectedTextSnippets.length} excerpts with `
            + `${selectedTextSnippets.reduce((total, snippet) => total + snippet.text.length, 0)} characters for a new session`,
          );
        }

        const session = coworkStoreInstance.createSession(
          title,
          taskWorkingDirectory,
          '',
          config.executionMode || 'local',
          runtimeSkillIds || [],
          options.agentId || 'main',
          options.modelOverride || '',
        );

        if (options.modelOverride) {
          console.log(
            '[Cowork:StartSession] session created with modelOverride:',
            session.id,
            options.modelOverride,
          );
        }

        const skinTurn = getSkinRuntimeController().prepareTurn({
          sessionId: session.id,
          kitIds: options.kitIds,
          mediaSelection: normalizeMediaSelectionState(options.mediaSelection),
          mediaGenerationEntitled: cachedMediaGenerationEntitled,
        });
        const { workflowKind, mediaSelection: normalizedMediaSelection } = skinTurn;
        console.log('[SkinWorkflow] prepared start turn:', serializeForLog({
          sessionId: session.id,
          workflowKind: workflowKind ?? 'none',
          kitIds: options.kitIds ?? [],
          mediaSelection: describeMediaSelectionState(normalizedMediaSelection),
        }));
        if (normalizedMediaSelection && normalizedMediaSelection.mode !== 'none') {
          mediaSelectionBySession.set(session.id, normalizedMediaSelection);
        } else {
          mediaSelectionBySession.delete(session.id);
        }

        if (options.mediaReferences?.length) {
          mediaReferencesBySession.set(session.id, options.mediaReferences);
        } else {
          mediaReferencesBySession.delete(session.id);
        }

        // 本轮是不是媒体生成轮（口径见 src/main/mediaTurnModelRouting.ts）。判定
        // 必须落在下面的服务端模型 gate **之前**：那个 gate 决定整轮跑不跑得起来，
        // 而它是按模型判的 —— 媒体轮得先把自己认出来，才不会被手选模型的 gate 错误
        // 拦下（2026-10-10 用户实测：手选 kimi-k3 + 「生成一张粉色沙滩大海的图片」
        // 直接弹「当前模型配置暂不兼容」，图根本没生成）。
        //
        // 只看本轮措辞，不带跨轮记忆 —— 跨轮版本会把紧跟生图的一句「你好」也判成
        // 媒体轮、换掉用户手选的模型，当天加当天撤，理由见该模块文件头。
        const mediaGenerationTurn = isMediaGenerationTurn(prompt);

        if (options.imageAttachments?.length) {
          console.log('[Cowork:StartSession] imageAttachments received via IPC:', {
            count: options.imageAttachments.length,
            details: options.imageAttachments.map(img => ({
              name: img.name,
              mimeType: img.mimeType,
              base64Length: img.base64Data?.length ?? 0,
            })),
          });
        }
        const imageAttachmentPreviews = buildCoworkImageAttachmentPreviews(options.imageAttachments);
        const localMediaAttachments = buildCoworkLocalMediaAttachments(options.imageAttachments);
        const messageMetadata = buildCoworkUserSelectionMetadata({
          prompt,
          skillIds: options.activeSkillIds,
          skillPlacements: options.skillPlacements,
          kitIds: options.kitIds,
          kitReferences: options.kitReferences,
          resolvedKitCapabilities: options.resolvedKitCapabilities,
          selectedTextSnippets,
          browserAnnotations,
          imageAttachmentPreviews,
          localMediaAttachments,
        });
        coworkStoreInstance.addMessage(session.id, {
          type: 'user',
          content: prompt,
          metadata: { ...messageMetadata, ...imageEditMessageMetadata(options.mediaReferences) },
        });

        // ⚠️ 服务端模型 gate 原位置在 createSession **之前**（2026-10-09 挪到这里）。
        //
        // 挡在建会话前面时，「这轮模型跑不了」等于把整条任务抹掉：会话从未落库，
        // 左侧历史里查无此任务，界面上只剩一个一闪而过的 toast，点进去也没有任何
        // 报错记录。用户实测原话：「任务报错，就要展示报错记录，结果弹出以后就一个
        // 弹窗，历史对话里面没看到返回结果」。
        //
        // 用户这条消息已经发出去了，它就该留下来 —— 会话照常落库，gate 拦下时补一条
        // system 错误消息（直接走 persistCoworkRunErrorMessage，与引擎运行期错误同一个
        // 出口：形态一致、自带去重，任何消息重载都能读回来）并把会话标 error，然后照常
        // 把 session 回给 renderer：renderer 拿到 session 会进列表并切过去，用户看得见、
        // 点得进、改完模型能接着跑。
        const modelRunGate = await ensureServerModelReadyForRunWithAutoFailover({
          modelOverride: options.modelOverride,
          agentId: options.agentId,
          manualModelSelection: options.manualModelSelection === true,
          mediaGenerationTurn,
        });
        console.log(
          '[CoworkFirstResponseTiming] server model gate.',
          `allowed=${modelRunGate.allowed}`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );
        if (modelRunGate.allowed === false) {
          try {
            persistCoworkRunErrorMessage(coworkStoreInstance, session.id, modelRunGate.error);
            coworkStoreInstance.updateSession(session.id, { status: 'error' });
          } catch (error) {
            console.warn('[Cowork] failed to persist blocked-model run error:', error);
          }
          return {
            success: false,
            session: coworkStoreInstance.getSession(session.id) || session,
            error: modelRunGate.error,
          };
        }

        const engineWaitStartedAtMs = Date.now();
        const enginePhaseBeforeWait = getOpenClawEngineManager().getStatus().phase;
        const engineStatusAfterWait = await ensureOpenClawRunningForCowork();
        const engineWaitMs = Date.now() - engineWaitStartedAtMs;
        console.log(
          '[CoworkFirstResponseTiming] engine wait for start.',
          `phaseBeforeWait=${enginePhaseBeforeWait}.`,
          `phaseAfter=${engineStatusAfterWait.phase}.`,
          `engineWaitMs=${engineWaitMs}ms.`,
        );
        if (engineStatusAfterWait.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatusAfterWait);
        }

        // City-clarification hard gate (2026-09-14): a plain-text weather ask
        // with no named city never reaches the engine — both configured models
        // ignored the AGENTS.md ask-first rule three times today and defaulted
        // to Shanghai while the user is in Beijing. The code decides here:
        // fixed clarifying reply, no model call, session completed. The
        // follow-up city answer is composed back into a full engine query
        // (see the continue handler below).
        // Weather-city gate applies even when skills/kits are attached — a
        // city-less weather ask is missing its city either way (2026-09-14
        // evening: skill-attached weather turns slipped past the earlier
        // "fully plain" guard and the engine burned 25+ tool calls defaulting
        // to Shanghai again). Only genuinely rich payloads skip the gate.
        const gatePayloadIsTextual =
          !options.imageAttachments?.length
          && !options.mediaReferences?.length
          && !selectedTextSnippets?.length
          && !browserAnnotations?.length
          && !workflowKind;
        // mediaSelection deliberately NOT part of this check (2026-09-14 night,
        // root cause of the "correction still answered dessert" regression):
        // it is a skin-panel CONFIGURATION state, not per-turn payload. A
        // weather ask typed with the media panel open is still a plain text
        // turn. Counting it as "rich" silently disabled BOTH gate halves —
        // the ask reached the engine via the adapter-level gate while the
        // follow-up city answer skipped the compose branch entirely, so a
        // bare "北京" hit the engine and the model kept recommending
        // desserts. Same root cause as the 20:39 IPC leak mystery
        // (start passthrough logged mediaSelectionMode:"image").
        // Promote path: the renderer composes "newPrompt + MARKER + direct
        // history" as one replay prompt. Gate on the NEW PROMPT only — the
        // composed form is long, so the 200-char guard inside
        // isWeatherQueryWithoutCity silently waved it through and the engine
        // ran 23 tool calls defaulting to Shanghai again (2026-09-14 evening).
        const gateWeatherPrompt = prompt.includes(DIRECT_REPLAY_PROMPT_MARKER)
          ? prompt.slice(0, prompt.indexOf(DIRECT_REPLAY_PROMPT_MARKER)).trim()
          : prompt;
        if (!isWeatherQueryWithoutCity(gateWeatherPrompt) || !gatePayloadIsTextual) {
          // Diagnostic (2026-09-14 night): a live "明天啥天气" start turn beat
          // this gate and reached the engine — every static check says it
          // cannot, so log the six inputs verbatim for the next occurrence.
          console.log('[CoworkClarifyGate] start passthrough:', serializeForLog({
            sessionId: session.id,
            promptHead: gateWeatherPrompt.slice(0, 60),
            weatherHit: isWeatherQueryWithoutCity(gateWeatherPrompt),
            imageAttachments: options.imageAttachments?.length ?? 0,
            mediaReferences: options.mediaReferences?.length ?? 0,
            selectedTextSnippets: selectedTextSnippets?.length ?? 0,
            browserAnnotations: browserAnnotations?.length ?? 0,
            mediaSelectionMode: normalizedMediaSelection?.mode ?? 'none',
            workflowKind: workflowKind ?? 'none',
          }));
        }
        // A short weather prompt that NAMES a city feeds session city memory
        // (any phrasing counts — a bare ask or one answering the clarify
        // reply). Later city-less asks in the session reuse it instead of
        // re-asking (see lastResolvedCityBySession).
        const startStatedCity = cityTokenFromShortWeatherPrompt(gateWeatherPrompt);
        if (startStatedCity) {
          console.log(
            `[CoworkClarifyGate] start turn feeds session city memory: session=${session.id} city=${startStatedCity}.`,
          );
          lastResolvedCityBySession.set(session.id, startStatedCity);
        }
        if (isCityClarifyGateEnabled() && gatePayloadIsTextual && isWeatherQueryWithoutCity(gateWeatherPrompt)) {
          console.log(
            `[CoworkClarifyGate] intercepted city-less weather ask for session ${session.id}; replying locally.`,
          );          pendingCityClarifications.set(session.id, gateWeatherPrompt);
          const clarifyMessage = coworkStoreInstance.addMessage(session.id, {
            type: 'assistant',
            content: CITY_CLARIFY_REPLY,
            // Structured fingerprint for history-based recovery (see
            // isClarifyReplyMessage): the transcript scanners identify the
            // gate's own reply by this flag, NOT by matching the wording —
            // rewording the reply must not blind the scanners.
            metadata: { clarifyGateReply: true },
          });
          coworkStoreInstance.updateSession(session.id, { status: 'completed' });
          BrowserWindow.getAllWindows().forEach(win => {
            if (win.isDestroyed()) return;
            win.webContents.send('cowork:stream:message', {
              sessionId: session.id,
              message: clarifyMessage,
            });
            win.webContents.send('cowork:stream:sessionStatus', {
              sessionId: session.id,
              status: 'completed',
            });
          });
          const gatedSession = coworkStoreInstance.getSession(session.id) || session;
          return { success: true, session: gatedSession };
        }

        coworkStoreInstance.updateSession(session.id, { status: 'running' });

        const runtime = getCoworkEngineRouter();
        coworkTrace(session.id, 'ipc.startSession', `elapsed=${Date.now() - ipcStartedAtMs}ms`);
        console.log(
          '[CoworkFirstResponseTiming] start IPC dispatched to runtime.',
          `Session ${session.id}.`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );
        // 提成变量供 catch 里的 pre-engine 重试复用（2026-11-17：网关慢启动窗口
        // 的起跑超时要原载荷重发一次，见 retryPreEngineFailureOnce）。
        const startSessionOptions = {
          skipInitialUserMessage: true,
          clarifyGate: true,
          systemPrompt,
          skillIds: runtimeSkillIds,
          allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
          messageSkillIds: options.activeSkillIds,
          skillPlacements: options.skillPlacements,
          kitIds: options.kitIds,
          kitReferences: options.kitReferences,
          resolvedKitCapabilities: options.resolvedKitCapabilities,
          workspaceRoot: taskWorkingDirectory,
          confirmationMode: 'modal' as const,
          imageAttachments: options.imageAttachments,
          agentId: options.agentId,
          mediaSelection: normalizedMediaSelection,
          workflowKind,
          mediaReferences: options.mediaReferences,
          selectedTextSnippets,
          browserAnnotations,
          manualModelSelection: options.manualModelSelection === true,
          mediaGenerationTurn,
        };
        runtime
          .startSession(session.id, prompt, startSessionOptions)
          .catch(async error => {
            console.error('[Cowork] session error:', error);
            // 起跑段网关连接超时（2026-11-17 用户拍板「当前重试」）：原载荷就地
            // 重发一次，redrive 成功则本轮被接住、不落任何错误。判定与每会话
            // 闸见 retryPreEngineFailureOnce。
            if (await retryPreEngineFailureOnce(session.id, error, () =>
              runtime.startSession(session.id, prompt, startSessionOptions))) {
              return;
            }
            // 统一收尾（2026-11-30 根治）：pre-engine 阶段失败（网关客户端连接
            // 超时等）原本只广播不落库，会话在 DB 里永远 running。判据、去重与
            // 广播顺序的完整理由见 settleCoworkTurnFailure 的注释块。
            settleCoworkTurnFailure(session.id, error);
          });

        const sessionWithMessages = coworkStoreInstance.getSession(session.id) || {
          ...session,
          status: 'running' as const,
        };
        // Split the composed direct-replay message (promote path) back into
        // per-turn bubbles before the renderer receives it — setCurrentSession
        // puts these messages straight into the UI, so an unsplit blob would
        // render as one giant user bubble (2026-09-14: exactly what users saw).
        // Same expansion as the getMessages handler; the store keeps the
        // composed form because the engine needs it for context.
        const beforeStartCount = (sessionWithMessages.messages ?? []).length;
        sessionWithMessages.messages = expandDirectReplayMessages(
          sessionWithMessages.messages ?? [],
          () => {
            const existingTotal = coworkStoreInstance.countSessionMessages(session.id);
            return existingTotal > 0
              ? coworkStoreInstance.getPagedSessionMessages(session.id, existingTotal, 0)
              : [];
          },
        );
        if (sessionWithMessages.messages.length !== beforeStartCount) {
          console.log(
            `[CoworkIPC] startSession expanded direct-replay message for ${session.id}: ${beforeStartCount} -> ${sessionWithMessages.messages.length} bubbles.`,
          );
        }
        return { success: true, session: sessionWithMessages };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to start session',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:continue',
    async (
      _event,
      options: {
        sessionId: string;
        prompt: string;
        systemPrompt?: string;
        activeSkillIds?: string[];
        skillPlacements?: import('../shared/cowork/skillPlacement').CoworkSkillPlacement[];
        runtimeSkillIds?: string[];
        allowAutomaticSkillRouting?: boolean;
        kitIds?: string[];
        kitReferences?: KitReference[];
        resolvedKitCapabilities?: ResolvedKitCapabilities;
        imageAttachments?: CoworkImageAttachmentMain[];
        mediaSelection?: {
          mode: 'auto' | 'image' | 'video' | 'none';
          modelId?: string;
          modelName?: string;
          imageModelId?: string;
          videoModelId?: string;
        };
        mediaReferences?: MediaAttachmentRefMain[];
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
        browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
        /** 见 cowork:session:start 的 manualModelSelection。 */
        manualModelSelection?: boolean;
      },
    ) => {
      try {
        // 续跑属于别人的会话：既越权读（引擎会带上它的历史），也越权写（结果回写进去）。
        if (!isSessionAccessibleForCurrentAccount(options?.sessionId)) {
          return { success: false, error: 'Session not found' };
        }
        const ipcStartedAtMs = Date.now();
        const requestAccountScope = getCurrentMediaAccountScope();
        console.log(
          '[CoworkFirstResponseTiming] continue IPC received.',
          `Session ${options.sessionId}.`,
          `Prompt length ${options.prompt.length}.`,
          `Image attachments ${options.imageAttachments?.length ?? 0}.`,
        );
        const engineStatus = await ensureOpenClawRunningForCowork();
        if (engineStatus.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatus);
        }
        // 本轮是不是媒体生成轮：与 startSession 同一口径（判据说明见那里与
        // src/main/mediaTurnModelRouting.ts）。必须落在下面的 gate 之前 —— 否则
        // 手选模型跑不了时，这一轮生图会先被 gate 用旧模型拦下。
        // 同样只看本轮措辞，不带跨轮记忆。
        const mediaGenerationTurn = isMediaGenerationTurn(options.prompt);
        const modelRunGate = await ensureServerModelReadyForRunWithAutoFailover({
          sessionId: options.sessionId,
          manualModelSelection: options.manualModelSelection === true,
          mediaGenerationTurn,
        });
        console.log(
          '[CoworkFirstResponseTiming] continue server model gate.',
          `allowed=${modelRunGate.allowed}`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );
        if (modelRunGate.allowed === false) {
          // 与 startSession 里那一段同一条纪律（2026-10-09）：跑不起来就必须留下记录。
          // 会话本来就在，但 renderer 失败分支补的那条错误消息只活在内存里 ——
          // 切走再回来 / 刷新就被库里的历史顶掉，用户看到的就是「报错记录被隐藏了」
          //（persistCoworkRunErrorMessage 的注释记着同一个症状）。走同一个落库出口。
          try {
            const store = getCoworkStore();
            persistCoworkRunErrorMessage(store, options.sessionId, modelRunGate.error);
            store.updateSession(options.sessionId, { status: 'error' });
          } catch (error) {
            console.warn('[Cowork] failed to persist blocked-model continue error:', error);
          }
          return { success: false, error: modelRunGate.error };
        }
        const engineWaitStartedAtMs = Date.now();
        const enginePhaseBeforeWait = getOpenClawEngineManager().getStatus().phase;
        const engineStatusAfterWait = await ensureOpenClawRunningForCowork();
        const engineWaitMs = Date.now() - engineWaitStartedAtMs;
        console.log(
          '[CoworkFirstResponseTiming] engine wait for continue.',
          `phaseBeforeWait=${enginePhaseBeforeWait}.`,
          `phaseAfter=${engineStatusAfterWait.phase}.`,
          `engineWaitMs=${engineWaitMs}ms.`,
        );
        if (engineStatusAfterWait.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatusAfterWait);
        }
        if (!isMediaAccountScopeSnapshotCurrent(
          requestAccountScope,
          getCurrentMediaAccountScope(),
        )) {
          return {
            success: false,
            error: t('authAccountChanged'),
          };
        }

        const runtime = getCoworkEngineRouter();
        const coworkStoreInstance = getCoworkStore();
        const existingSession = coworkStoreInstance.getSession(options.sessionId);
        // 数字员工：继续对话时把 agent 库里的 working_directory 同步进会话 cwd（保持原行为，
// 让 agent 设置里的改动能作用于其已有会话）。
// 主 agent：会话 cwd 由各会话自行维护（历史选择/会话内修改），不再被 agent 默认目录覆盖，
// 否则改默认文件夹会连带改掉所有历史主对话、并让新建对话跟着历史会话走。
const sessionAgentId = existingSession?.agentId?.trim() || 'main';
        // 会话所属的数字员工已经被删掉：继续轮会拿这个不存在的 agent 去打 model patch，
        // 引擎必然回 `Session patch failed unexpectedly`（2026-09-21 实测下来的报错）。
        // 这种会话恢复不了（引擎侧 transcript 也绑在那个 agent 上），所以直接给出中文
        // 原因，别让用户对着一个「重试」按钮反复点。
        if (
          existingSession
          && sessionAgentId !== 'main'
          && resolveKnownCoworkAgentId(sessionAgentId) !== sessionAgentId
        ) {
          console.warn(
            `[Cowork] refusing to continue session ${options.sessionId}: `
            + `agent ${sessionAgentId} no longer exists`,
          );
          return {
            success: false,
            error: t('coworkErrorAgentMissing'),
          };
        }
if (sessionAgentId !== 'main') {
  const agentWorkingDir = getAgentManager().getAgent(sessionAgentId)?.workingDirectory?.trim();
  if (agentWorkingDir && existingSession && existingSession.cwd?.trim() !== agentWorkingDir) {
    coworkStoreInstance.updateSession(options.sessionId, { cwd: agentWorkingDir });
    console.log(
      `[Cowork] synced session ${options.sessionId} cwd to agent ${sessionAgentId} workingDirectory: ${agentWorkingDir}`,
    );
  }
}
        const continuationSystemPrompt = options.systemPrompt?.trim() || undefined;
        if (existingSession?.systemPrompt) {
          coworkStoreInstance.updateSession(options.sessionId, {
            systemPrompt: '',
          });
          console.log(
            `[Cowork] removed legacy persisted turn instructions from session ${options.sessionId}.`,
          );
        }
        const selectedTextSnippets = normalizeSelectedTextSnippetsForIpc(options.selectedTextSnippets);
        const browserAnnotations = normalizeBrowserAnnotationBatches(options.browserAnnotations);
        if (selectedTextSnippets.length > 0) {
          console.log(
            `[CoworkSelectedText] accepted ${selectedTextSnippets.length} excerpts with `
            + `${selectedTextSnippets.reduce((total, snippet) => total + snippet.text.length, 0)} characters for session ${options.sessionId}`,
          );
        }
        const imageAttachmentValidation = validateCoworkImageAttachmentsForRuntime(options.imageAttachments);
        if (imageAttachmentValidation.ok === false) {
          return {
            success: false,
            error: imageAttachmentValidation.error,
          };
        }

        const skinTurn = getSkinRuntimeController().prepareTurn({
          sessionId: options.sessionId,
          kitIds: options.kitIds,
          mediaSelection: normalizeMediaSelectionState(options.mediaSelection),
          mediaGenerationEntitled: cachedMediaGenerationEntitled,
        });
        const { workflowKind, mediaSelection: normalizedMediaSelection } = skinTurn;
        console.log('[SkinWorkflow] prepared continue turn:', serializeForLog({
          sessionId: options.sessionId,
          workflowKind: workflowKind ?? 'none',
          kitIds: options.kitIds ?? [],
          mediaSelection: describeMediaSelectionState(normalizedMediaSelection),
        }));
        if (normalizedMediaSelection && normalizedMediaSelection.mode !== 'none') {
          mediaSelectionBySession.set(options.sessionId, normalizedMediaSelection);
        } else if (options.mediaSelection?.mode === 'none') {
          mediaSelectionBySession.delete(options.sessionId);
        }

        if (options.mediaReferences?.length) {
          mediaReferencesBySession.set(options.sessionId, options.mediaReferences);
        } else {
          mediaReferencesBySession.delete(options.sessionId);
        }

        if (options.imageAttachments?.length) {
          console.log('[Cowork:ContinueSession] imageAttachments received via IPC:', {
            sessionId: options.sessionId,
            count: options.imageAttachments.length,
            details: options.imageAttachments.map(img => ({
              name: img.name,
              mimeType: img.mimeType,
              base64Length: img.base64Data?.length ?? 0,
            })),
          });
        }

        coworkTrace(options.sessionId, 'ipc.continueSession', `elapsed=${Date.now() - ipcStartedAtMs}ms`);
        console.log(
          '[CoworkFirstResponseTiming] continue IPC dispatched to runtime.',
          `Session ${options.sessionId}.`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );

        // City-clarification hard gate (2026-09-14). Both halves live here:
        //
        // (A) Follow-up: the previous turn was a locally-answered "which
        //     city?" question. A short city-bearing reply gets composed into
        //     the full weather query the engine needs (the engine session has
        //     no context of the gated exchange). The transcript keeps the
        //     user's short reply verbatim — the composed prompt goes to the
        //     engine only.
        // (B) Fresh ask in an EXISTING session: "你好" then "今日啥天气" is a
        //     continue turn, not a start turn — the start-session gate never
        //     saw it, so it reached the engine, which burned 10+ tool calls
        //     and defaulted to Shanghai AGAIN (2026-09-14 evening: three
        //     consecutive Shanghai defaults across two models, with the
        //     AGENTS.md ask-first rule verified live in the workspace). A
        //     plain city-less weather ask gets the same local clarify reply
        //     here, on every channel, regardless of pending state.
        // Textual — NOT plain: skills/kits no longer exempt a turn from the
        // gate. 2026-09-14 night: a weather ask carrying the weather skill
        // sailed through this path and burned 50+ tool calls before defaulting
        // to Shanghai. Missing-city is orthogonal to payload richness: only
        // genuinely rich payloads (images/media/selections/browser/ workflow)
        // bypass.
        const continuePayloadIsTextual =
          !options.imageAttachments?.length
          && !options.mediaReferences?.length
          && !selectedTextSnippets?.length
          && !browserAnnotations?.length
          && !workflowKind;
        console.log(
          '[CoworkClarifyGate] continue turn inputs:',
          `session=${options.sessionId}`,
          `prompt="${options.prompt.slice(0, 60)}"`,
          `textual=${continuePayloadIsTextual}`,
          `images=${options.imageAttachments?.length ?? 0}`,
          `mediaRefs=${options.mediaReferences?.length ?? 0}`,
          `snippets=${selectedTextSnippets?.length ?? 0}`,
          `browserAnn=${browserAnnotations?.length ?? 0}`,
          `workflow=${workflowKind ?? 'none'}`,
          `statedCity=${cityTokenFromShortWeatherPrompt(options.prompt) ?? 'none'}`,
        );
        // mediaSelection is NOT a bypass condition here either (same 2026-09-14
        // night root cause as the start gate): the skin media panel being open
        // made this false, which short-circuited BOTH the compose branch AND
        // the weather intercept — the adapter-level gate caught the ask (pending
        // was recorded), but the city answer then took the normal path as a
        // bare "北京" and the engine, anchored on an earlier mistyped
        // "今日啥甜腻去" dessert exchange, answered desserts three rounds in a
        // row. Rich payload means actual attachments/references/selections/
        // browser batches/workflow — not a panel mode.
        /** Shared sender for composed weather turns: transcript keeps the
         * user's verbatim text, only the ENGINE sees the composed prompt. */
        const dispatchComposedWeatherTurn = (composedPrompt: string, logLine: string) => {
          console.log(logLine);
          const userMessage = coworkStoreInstance.addMessage(options.sessionId, {
            type: 'user',
            content: options.prompt,
          });
          BrowserWindow.getAllWindows().forEach(win => {
            if (win.isDestroyed()) return;
            win.webContents.send('cowork:stream:message', {
              sessionId: options.sessionId,
              message: userMessage,
            });
          });
          coworkStoreInstance.updateSession(options.sessionId, { status: 'running' });
          // 提成变量供 catch 里的 pre-engine 重试复用（同 startSession 那处）。
          const composedContinueOptions = {
            systemPrompt: continuationSystemPrompt,
            skipInitialUserMessage: true,
            clarifyGate: true,
            manualModelSelection: options.manualModelSelection === true,
            // 与原轮同一判定：合成天气轮是这一轮的续传，模型口径不能跳变。
            mediaGenerationTurn,
          };
          runtime
            .continueSession(options.sessionId, composedPrompt, composedContinueOptions)
            .catch(async error => {
              console.error('[Cowork] continue error:', error);
              // 起跑段网关连接超时就地重试（2026-11-17，见 retryPreEngineFailureOnce）。
              if (await retryPreEngineFailureOnce(options.sessionId, error, () =>
                runtime.continueSession(options.sessionId, composedPrompt, composedContinueOptions))) {
                return;
              }
              // 统一收尾（2026-11-30 根治）：与 startSession 同一条缺口——此前
              // 只广播不落库。理由见 settleCoworkTurnFailure 的注释块。
              settleCoworkTurnFailure(options.sessionId, error);
            });
          const gatedSession = coworkStoreInstance.getSession(options.sessionId);
          return { success: true, session: gatedSession };
        };
        // Pending dies with the process: after a restart, an open clarify
        // reply still sitting at the transcript tail (the app asked "which
        // city?", the user restarted, then answered) is recovered from
        // history so the bare city answer composes instead of reaching the
        // engine raw.
        const gateHistorySession = coworkStoreInstance.getSession(options.sessionId, CITY_MEMORY_SCAN_LIMIT);
        const gateHistoryMessages = gateHistorySession?.messages;
        // resolveOpenClarificationOriginalAsk returns null (not undefined) for
        // "nothing open" — normalize to undefined so every `??`/`!== undefined`
        // below behaves (a raw null leaked into the log line's .slice and
        // crashed the whole continue handler on 2026-09-15 morning: every
        // message in every session failed with "Cannot read properties of
        // null (reading 'slice')").
        const openRecoveredAsk = resolveOpenClarificationOriginalAsk(
          // Explicit scan limit: getSession() defaults to a 30-message page,
          // which truncated the window on a real 40-message transcript and
          // blinded the recovery (2026-09-14 night live case).
          gateHistoryMessages,
        ) ?? undefined;
        const pendingWeatherPrompt = pendingCityClarifications.get(options.sessionId)
          ?? openRecoveredAsk;
        console.log(
          '[CoworkClarifyGate] pending lookup:',
          `session=${options.sessionId}`,
          `inMemory=${pendingCityClarifications.has(options.sessionId) ? 'hit' : 'miss'}`,
          `transcript=${gateHistoryMessages?.length ?? 0}/${gateHistorySession?.totalMessages ?? 0} messages`,
          `openRecovered=${openRecoveredAsk ? `"${openRecoveredAsk.slice(0, 40)}"` : 'none'}`,
        );
        if (isCityClarifyGateEnabled() && continuePayloadIsTextual && pendingWeatherPrompt !== undefined && isCityClarificationAnswer(options.prompt)) {
          pendingCityClarifications.delete(options.sessionId);
          // Remember the resolved city for the session: a later city-less
          // weather ask in this session reuses it instead of re-asking
          // (2026-09-14 night live case: the user answered 北京, got the
          // forecast, asked "今日啥天气" again and got the "which city?"
          // reply a second time — the app appeared to forget its own
          // conversation).
          const resolvedCity = findCityToken(options.prompt);
          if (resolvedCity) {
            lastResolvedCityBySession.set(options.sessionId, resolvedCity);
          }
          const composedPrompt = buildCityFollowUpPrompt(pendingWeatherPrompt, options.prompt);
          return dispatchComposedWeatherTurn(
            composedPrompt,
            `[CoworkClarifyGate] composing city follow-up for session ${options.sessionId}; original="${pendingWeatherPrompt.slice(0, 40)}" city=${resolvedCity ?? 'n/a'}; engine prompt length ${composedPrompt.length}.`,
          );
        }
        // Same memory feed as the start gate: a short weather prompt naming
        // a city ("上海天气", or answering the clarify reply with "查北京天
        // 气怎么样" — which carries a weather word so the compose branch skips
        // it) updates the session city. The turn itself passes through
        // untouched; only the memory gains.
        const continueStatedCity = cityTokenFromShortWeatherPrompt(options.prompt);
        if (continueStatedCity) {
          console.log(
            `[CoworkClarifyGate] continue turn feeds session city memory: session=${options.sessionId} city=${continueStatedCity}.`,
          );
          lastResolvedCityBySession.set(options.sessionId, continueStatedCity);
        }
        if (isCityClarifyGateEnabled() && continuePayloadIsTextual && isWeatherQueryWithoutCity(options.prompt)) {
          // Memory first, transcript second: the in-memory map dies with the
          // process, so after a dev/app restart fall back to the session's
          // own transcript (clarify reply followed by the city answer) —
          // otherwise a repeat ask after restart re-asks "which city?" even
          // though the answer sits right there in the history above.
          const rememberedCity = lastResolvedCityBySession.get(options.sessionId)
            ?? resolveCityFromHistory(
              // Same explicit scan limit as the pending recovery above — the
              // 30-message default page cut off the successful exchange and
              // the gate re-asked a city the user had already given.
              gateHistoryMessages,
            );
          console.log(
            '[CoworkClarifyGate] memory lookup:',
            `session=${options.sessionId}`,
            `inMemory=${lastResolvedCityBySession.has(options.sessionId) ? lastResolvedCityBySession.get(options.sessionId) : 'miss'}`,
            `transcript=${gateHistoryMessages?.length ?? 0}/${gateHistorySession?.totalMessages ?? 0} messages`,
            `derived=${rememberedCity ?? 'none'}`,
          );
          if (rememberedCity) {
            lastResolvedCityBySession.set(options.sessionId, rememberedCity);
            // City already resolved in this session — compose the weather turn
            // with it instead of asking again. Re-asking after the user just
            // answered reads as forgetting the conversation; switching cities
            // stays trivial because a prompt naming a city passes the gate.
            const composedPrompt = buildCityResolvedPrompt(options.prompt, rememberedCity);
            return dispatchComposedWeatherTurn(
              composedPrompt,
              `[CoworkClarifyGate] session ${options.sessionId} already resolved city ${rememberedCity}; composing the weather turn without re-asking.`,
            );
          }
          console.log(
            `[CoworkClarifyGate] intercepted city-less weather ask on continue for session ${options.sessionId}; replying locally.`,
          );
          pendingCityClarifications.set(options.sessionId, options.prompt);
          const userMessage = coworkStoreInstance.addMessage(options.sessionId, {
            type: 'user',
            content: options.prompt,
          });
          const clarifyMessage = coworkStoreInstance.addMessage(options.sessionId, {
            type: 'assistant',
            content: CITY_CLARIFY_REPLY,
            // Structured fingerprint for history-based recovery (see
            // isClarifyReplyMessage) — wording-independent.
            metadata: { clarifyGateReply: true },
          });
          coworkStoreInstance.updateSession(options.sessionId, { status: 'completed' });
          BrowserWindow.getAllWindows().forEach(win => {
            if (win.isDestroyed()) return;
            win.webContents.send('cowork:stream:message', {
              sessionId: options.sessionId,
              message: userMessage,
            });
            win.webContents.send('cowork:stream:message', {
              sessionId: options.sessionId,
              message: clarifyMessage,
            });
            win.webContents.send('cowork:stream:sessionStatus', {
              sessionId: options.sessionId,
              status: 'completed',
            });
          });
          const gatedSession = coworkStoreInstance.getSession(options.sessionId);
          return { success: true, session: gatedSession };
        }
        // Not a gate case — drop any stale pending state and take the normal
        // engine path.
        if (pendingWeatherPrompt !== undefined) {
          pendingCityClarifications.delete(options.sessionId);
        }
        // 提成变量供 catch 里的 pre-engine 重试复用（同 startSession 那处）。
        const continueSessionOptions = {
          systemPrompt: continuationSystemPrompt,
          clarifyGate: true,
          skillIds: options.runtimeSkillIds ?? options.activeSkillIds,
          allowAutomaticSkillRouting: options.allowAutomaticSkillRouting,
          messageSkillIds: options.activeSkillIds,
          skillPlacements: options.skillPlacements,
          kitIds: options.kitIds,
          kitReferences: options.kitReferences,
          resolvedKitCapabilities: options.resolvedKitCapabilities,
          imageAttachments: options.imageAttachments,
          mediaSelection: normalizedMediaSelection,
          workflowKind,
          mediaReferences: options.mediaReferences,
          selectedTextSnippets,
          browserAnnotations,
          manualModelSelection: options.manualModelSelection === true,
          mediaGenerationTurn,
        };
        runtime
          .continueSession(options.sessionId, options.prompt, continueSessionOptions)
          .catch(async error => {
            console.error('[Cowork] continue error:', error);
            // 起跑段网关连接超时就地重试（2026-11-17，见 retryPreEngineFailureOnce）。
            if (await retryPreEngineFailureOnce(options.sessionId, error, () =>
              runtime.continueSession(options.sessionId, options.prompt, continueSessionOptions))) {
              return;
            }
            // 本函数是这段收尾逻辑的原始出处（2026-09-27 / 2026-10-10 / 2026-10-13
            // 三次实证的全部判据与去重口径）。2026-11-30 根治「标准报价」时把它
            // 抽成 settleCoworkTurnFailure 统一三处 IPC catch —— 完整理由见该函数
            // 的注释块；此处的行为与抽取前逐字等价（含同文案去重双条件），仅新增
            // StreamSessionStatus 兜底广播（对齐 runtime.on('error') 的 2026-11-10
            // 定案：左侧红叉只认这个事件）。
            settleCoworkTurnFailure(options.sessionId, error);
          });

        const session = getCoworkStore().getSession(options.sessionId);
        return { success: true, session };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to continue session',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.ArchiveWorkspaceArtifact,
    async (
      _event,
      options?: { sessionId?: string; sourcePath?: string },
    ): Promise<{ success: boolean; path?: string; copied?: boolean; error?: string }> => {
      try {
        const sessionId = options?.sessionId?.trim();
        const sourcePath = options?.sourcePath?.trim();
        if (!sessionId || !sourcePath) {
          return { success: false, error: 'Missing session or source file' };
        }
        // 归档是往会话的 cwd 里拷文件，跨账号会把内容投进别人的工作目录。
        if (!isSessionAccessibleForCurrentAccount(sessionId)) {
          return { success: false, error: 'Session not found' };
        }

        const session = getCoworkStore().getSession(sessionId);
        if (!session || session.agentId === AgentId.Main || !session.cwd?.trim()) {
          return { success: false, error: 'Workspace artifact archiving is unavailable for this session' };
        }

        const workspaceRoot = path.join(
          getOpenClawEngineManager().getStateDir(),
          `workspace-${session.agentId}`,
        );
        const [resolvedWorkspaceRoot, resolvedSourcePath] = await Promise.all([
          fs.promises.realpath(workspaceRoot),
          fs.promises.realpath(path.resolve(sourcePath)),
        ]);
        const sourceRelativePath = path.relative(resolvedWorkspaceRoot, resolvedSourcePath);
        if (
          !sourceRelativePath
          || sourceRelativePath.startsWith(`..${path.sep}`)
          || path.isAbsolute(sourceRelativePath)
        ) {
          return { success: false, error: 'Source file is outside the agent workspace' };
        }

        const sourceStat = await fs.promises.stat(resolvedSourcePath);
        if (!sourceStat.isFile()) {
          return { success: false, error: 'Source path is not a file' };
        }

        const destinationDirectory = path.resolve(session.cwd);
        await fs.promises.mkdir(destinationDirectory, { recursive: true });
        const extension = path.extname(resolvedSourcePath);
        const baseName = path.basename(resolvedSourcePath, extension) || 'artifact';
        for (let index = 0; ; index += 1) {
          const fileName = index === 0
            ? `${baseName}${extension}`
            : `${baseName} (${index})${extension}`;
          const destinationPath = path.join(destinationDirectory, fileName);
          try {
            await fs.promises.copyFile(
              resolvedSourcePath,
              destinationPath,
              fs.constants.COPYFILE_EXCL,
            );
            return { success: true, path: destinationPath, copied: true };
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            try {
              const existingStat = await fs.promises.stat(destinationPath);
              if (
                existingStat.isFile()
                && existingStat.size === sourceStat.size
                && await calculateFileSha256(destinationPath) === await calculateFileSha256(resolvedSourcePath)
              ) {
                return { success: true, path: destinationPath, copied: false };
              }
            } catch (existingError) {
              if ((existingError as NodeJS.ErrnoException).code !== 'ENOENT') throw existingError;
            }
          }
        }
      } catch (error) {
        console.error('[Cowork] Failed to archive workspace artifact:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to archive workspace artifact',
        };
      }
    },
  );

  // ── Direct channel: stream the model through the token proxy while the
  // engine is still booting, then hand the same worker over to the engine's
  // real session once it reports ready. Renderer-side messages always land in
  // coworkStore (single source of truth) regardless of which channel produced
  // them, so a handoff never loses or duplicates text.
  const directChannel = new DirectCoworkChannel();
  {
    // Strong-tier model for Step 2 complexity routing on the direct channel.
    let startDirectRequestSeq = 0;
    const broadcastToRenderer = (channel: string, payload: unknown): void => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(channel, payload);
        }
      }
    };
    directChannel.attachBridge((event, payload) => broadcastToRenderer(event, payload));

    const resolveDirectModel = (options: {
      sessionId?: string;
      modelOverride?: string;
      agentId?: string;
      /** 见 resolveCoworkRunModelRef：手选态不清会话里的模型引用。 */
      manualModelSelection?: boolean;
    }): { modelRef: string; modelId: string } => {
      const modelRef = resolveCoworkRunModelRef(options);
      const serverModels = getAllServerModelMetadata();
      // primary 是 direct 通道的 auto 兜底模型（引擎接管前的流式通道），必须跳过
      // 手选专用模型（xjyh-ds-flash：自部署、容量有限，进了 auto 兜底会被打满 ——
      // 2026-11-09 用户需求「不要进入 auto 模型了，要使用的话让用户手动选」）。
      // 三级顺延：isDefaultText 的非手选专用 → 清单首个非手选专用 → 静态兜底 id。
      const primary = serverModels.find(model => model.isDefaultText === 1 && !isAutoFailoverManualOnlyModel(model.modelId))?.modelId
        || serverModels.find(model => !isAutoFailoverManualOnlyModel(model.modelId))?.modelId
        || 'qwen3.6-flash';
      const slashAt = modelRef.lastIndexOf('/');
      const modelId = (slashAt >= 0 ? modelRef.slice(slashAt + 1) : modelRef).trim() || primary;
      return { modelRef, modelId };
    };

    ipcMain.handle(CoworkIpcChannel.DirectStart, async (
      _event,
      request: {
        sessionId?: string;
        prompt?: string;
        systemPrompt?: string;
        modelOverride?: string;
        agentId?: string;
        historyUserMessages?: string[];
        conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
        /** 手选模型模式（渲染层按会话判定后下发）：跳过档位分类。 */
        manualModelSelection?: boolean;
      },
    ): Promise<{ ok: boolean; error?: string; sessionId?: string; classification?: DirectClassification | null; clarifyReply?: string; engineHandoff?: boolean; handoffPrompt?: string }> => {
      const sessionId = typeof request?.sessionId === 'string' && request.sessionId.trim()
        ? request.sessionId.trim()
        : '';
      const prompt = typeof request?.prompt === 'string' && request.prompt.trim()
        ? request.prompt.trim()
        : '';
      if (!sessionId || !prompt) {
        return { ok: false, error: 'direct_request_incomplete' };
      }
      // temp- 会话只活在 renderer 内存里（没有库记录），只对已落库的真 id 校验归属。
      if (!sessionId.startsWith('temp-') && !isSessionAccessibleForCurrentAccount(sessionId)) {
        return { ok: false, error: 'direct_session_not_found' };
      }
      // 已落库的直连会话（真 id）：每一轮的 user 消息都在这里写库，assistant
      // 回复由 renderer 在 finalize 时经 appendDirectReply 补上。会话行本身由
      // 'cowork:session:createDirect' 建好（它只建行、不写消息，避免首轮重复）。
      // temp- 会话没有库记录，跳过。
      if (!sessionId.startsWith('temp-')) {
        try {
          getCoworkStore().addMessage(sessionId, { type: 'user', content: prompt });
        } catch (error) {
          console.error('[CoworkDirect] failed to persist direct user message:', error);
        }
      }
      const started = directChannel.start({ sessionId, prompt });
      if (!started.ok) {
        return { ok: false, error: started.error };
      }
      // Prior direct turns of this conversation, sanitized and bounded. The
      // renderer owns the transcript (directPendingRef) and passes it so
      // continue turns keep context (see DirectConversationTurn docs).
      const conversationHistory = (Array.isArray(request?.conversationHistory) ? request.conversationHistory : [])
        .filter((turn): turn is { role: 'user' | 'assistant'; content: string } =>
          (turn?.role === 'user' || turn?.role === 'assistant')
          && typeof turn?.content === 'string'
          && turn.content.trim().length > 0)
        .slice(-10)
        .map(turn => ({ role: turn.role, content: turn.content.slice(0, 2000) }));
      // City-clarification hard gate, direct-channel half: a FIRST direct
      // turn asking about weather without naming a city never calls the
      // model. The fixed reply rides the IPC RESULT, not the chunk stream —
      // chunk events and the invoke result race in the renderer (2026-09-14:
      // the reply streamed via pushChunk/finishChunk arrived after the invoke
      // had already finalized the turn, leaving an EMPTY assistant bubble).
      // Continue turns are NOT gated here: with the conversation history
      // threaded the model already sees its own clarify question.
      if (
        isCityClarifyGateEnabled()
        && conversationHistory.length === 0
        && isWeatherQueryWithoutCity(prompt)
      ) {
        console.log(
          `[CoworkClarifyGate] direct channel intercepted city-less weather ask for session ${sessionId}; replying via IPC result.`,
        );
        // Reset channel state without emitting a done chunk (which would
        // race the renderer's finalize): stop() only flips to idle.
        directChannel.stop({ sessionId });
        return { ok: true, sessionId, classification: null, clarifyReply: CITY_CLARIFY_REPLY };
      }
      // City-answer interception, direct half: the user just answered the
      // hard gate's "which city?" — do NOT hand this turn to a model. The
      // direct channel has no tools, so the model's honest best degenerates
      // into deflecting the user elsewhere (2026-09-14: "北京今日天气需实时
      // 数据支持，建议直接查看手机天气App" — immediately after the gate itself
      // promised "马上帮你查"). No ack bubble: the user said "北京" and the
      // engine handoff starts immediately. The handoff prompt pins the
      // corrected intent explicitly: the direct transcript replayed into the
      // engine may carry earlier mistyped turns (2026-09-14 night: "今日啥甜
      // 腻去" → dessert recommendations dragged the final answer off-task
      // even AFTER the user corrected to the weather ask) — the pin keeps
      // the engine on the query the user actually meant.
      const lastAssistantTurn = [...conversationHistory].reverse().find(t => t.role === 'assistant');
      if (
        isCityClarifyGateEnabled()
        && lastAssistantTurn?.content?.trim() === CITY_CLARIFY_REPLY
        && isCityClarificationAnswer(prompt)
      ) {
        const city = findCityToken(prompt);
        const handoffPrompt = city
          ? `用户澄清了此前的询问：请查询${city}的天气并直接给出结果。这就是用户当前想要的任务——以本次查询为准，忽略会话中此前的模糊或已被纠正的话题。`
          : '用户澄清了此前的询问：请查询该城市的天气并直接给出结果。以本次查询为准，忽略此前被纠正的话题。';
        console.log(
          `[CoworkClarifyGate] direct city answer intercepted for session ${sessionId}; engine handoff armed.`,
        );
        directChannel.stop({ sessionId });
        return { ok: true, sessionId, classification: null, clarifyReply: '', engineHandoff: true, handoffPrompt };
      }
      const enginePhase = getOpenClawEngineManager().getStatus().phase;
      const proxyPort = getOpenClawTokenProxyPort();
      if (!proxyPort) {
        directChannel.finishChunk(sessionId, 'token_proxy_unavailable');
        return { ok: false, error: 'token_proxy_unavailable' };
      }
      const { modelId } = resolveDirectModel({
        sessionId,
        modelOverride: request.modelOverride,
        agentId: request.agentId,
        manualModelSelection: request.manualModelSelection === true,
      });
      const requestId = ++startDirectRequestSeq;
      // Complexity classifier (Step 1 signal, off by default; enable with
      // COWORK_DIRECT_CLASSIFY=1 — or implicitly via COWORK_DIRECT_ROUTE_TIER=1,
      // Step 2 needs its output). Runs before the model turn; a slow/failed
      // call silently yields null and the direct turn proceeds as before.
      const routeTierEnabled = process.env.COWORK_DIRECT_ROUTE_TIER === '1';
      const classifyEnabled = process.env.COWORK_DIRECT_CLASSIFY === '1' || routeTierEnabled;
      // 手选模型模式下连分类都不跑：没有分类结果就没有升档依据，本轮走用户
      // 选定的模型（2026-09-22 用户要求：没选 auto 不要给我切换路由）。
      const manualModelSelection = request.manualModelSelection === true;
      let classification: DirectClassification | null = null;
      let classifyTookMs = 0;
      /** Winning race leg's model (dual-model classify, 0914 领导评审#2) —
       * the ledger's model field records the classifier actually used. */
      let classifyRaceModel = '';
      let classifyRaceFailure: L2FailureReason | null = null;
      let classifyRuleHit: ClassificationRuleHit | null = null;
      // L2-chain（2026-11-16 自 model_router 移植）：laya/race 两臂共用的「生效
      // complexity」消费口径。在 classifyEnabled 判定块外声明（块外升档块/台账
      // 写入也要读它）。
      let l2ChainMode: 'race' | 'laya' = 'race';
      let l2EffectiveComplexity: ValidComplexity | null = null;
      // 2026-11-15（海总追加）单事实降档：laya/race 共用的「生效 category」——
      // 降档白名单以 L2 category 为门槛，与 l2EffectiveComplexity 同生命周期。
      let l2EffectiveCategory: string | null = null;
      // 升档块内计算（demote 需 L3 结论）、块外台账消费——directTierDecision 同模式。
      let directSingleFactDemote: { complexity: ValidComplexity | null; demoted: boolean } | null = null;
      let l2LayaComplexity: 'simple' | 'medium' | 'complex' | null = null;
      let l2LayaLatencyMs: number | null = null;
      let l2LayaFallbackApplied = false;
      let l2LayaFallbackComplexity: 'simple' | 'medium' | 'complex' | 'reasoning' | null = null;
      // 2026-11-27 三层降级链（laya 挂 → 双腿竞速 → default 补跑）。
      // 与 engine 通道同构：这四枚答「兜底怎么走的、走了多远、最终挂在什么」，
      // 不参与档位合并，只进台账。
      let l2FallbackStage: 'race' | 'default_chain' | null = null;
      let l2FallbackLegCount: number | null = null;
      let l2FallbackFailure: L2FailureReason | null = null;
      let l2FallbackLatencyMs: number | null = null;
      // L2-chain 影子 race（C3-radical）：laya 主路径起跑同一 tick 火 off，race
      // promise settle 后 fire-and-forget 写独立 trace（layaTierChain.
      // settleShadowRaceTrace），turn 路径零等待、零串行。
      if (classifyEnabled && !manualModelSelection) {
        // Step 4 rule layer (0913 decision ⑤): deterministic classes skip
        // the model call. B1（2026-11-05，与引擎侧同构）：旧短指代族 + 宽承接族
        // （「照刚才的方法再来一份」—— 0923 事故句式）继承台账最新**合法分类**
        // （维度上下文）与**有效档位下限**（0916：nullFallback→strong 的长任务
        // 「继续」保持 strong）。台账读只对接承形态的 prompt 收费。
        // tier-only 继承轮 classification 留 null（不再伪造 'inherited:strong'），
        // 档位语义由 classifyRuleHit.tierFloor 承载。
        const anaphoraLedgerVerdict = isShortAnaphoraShaped(prompt)
          ? readLastRoutingVerdictBySession(sessionId)
          : null;
        classifyRuleHit = matchClassificationRules({
          prompt,
          inheritedClassification: anaphoraLedgerVerdict?.classification ?? null,
          inheritedTier: anaphoraLedgerVerdict?.tier ?? null,
          // B5 补口：继承来源（latest-turn vs 更早轮）透传进 ruleHit → 台账 l1HistorySource。
          inheritedClassificationSource: anaphoraLedgerVerdict?.classificationSource ?? null,
        });
        if (classifyRuleHit) {
          classification = classifyRuleHit.classification
            ? {
                category: classifyRuleHit.classification.category,
                complexity: classifyRuleHit.classification.complexity,
              }
            : null;
          console.log(
            `[CoworkDirect] classify #${requestId} session=${sessionId} ` +
            `result=${classification ? `${classification.category}/${classification.complexity}` : 'null'} ` +
            `rule=${classifyRuleHit.ruleId}` +
            (classifyRuleHit.tierFloor ? ` tierFloor=${classifyRuleHit.tierFloor}` : '') +
            ' took=0ms',
          );
        } else {
          const classifyStartedAt = Date.now();
          // L2-chain（2026-11-16 自 model_router 移植，拍板 P1–P5）：本轮走 race
          // （旧实现）还是 laya（新实现：Laya 推理 + 单腿兜底）。两条路径共享
          // race 调用形状，下游消费位根据 D1（B 臂 laya valid 时产出真实
          // classification）逐位适配。回退 = 一行 env `COWORK_L2_CHAIN=race`。
          l2ChainMode = resolveL2ChainMode();
          const historyUserMessages = Array.isArray(request?.historyUserMessages)
            ? request.historyUserMessages
            : [];
          const sharedRaceOptions = {
            prompt,
            historyUserMessages,
            port: proxyPort,
            // FIXED classifier model — the direct turn's modelId may follow
            // the user's model pick, but the classifier must not (drift fix
            // 2026-09-13: agent → qwen3.6 meant classify → qwen3.6, which
            // always exceeded the 2.5s window).
            model: resolveClassifyModel(),
            extraBody: resolveClassifyExtraBody(),
            // Dev/verification override for the classification window
            // (production default 2500ms since 2026-09-14 §十#3 — the
            // dual-model race covers 429/slow tails, long deliverable
            // prompts are handled by the long-task fallback).
            timeoutMs: process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS
              ? Number(process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS)
              : undefined,
            // Catalog snapshot (2026-09-17): classifier legs retired
            // server-side are chain-replaced instead of erroring every
            // turn — same source the auto-failover candidate filter uses.
            availableModelIds: getAutoFailoverAvailableModelIds(),
          };
          if (l2ChainMode === 'laya') {
            // ─ L2-chain B 主路径：Laya 推理 + 单腿兜底（不走 race 竞速）──
            // C3 影子 race：与 Laya 主路径**同一 tick** 火 off，settle 后由
            // fire-and-forget 回调写独立 trace（零 bounded-await，零 turn
            // 路径开销）。direct 通道无 runId 概念——退化 sessionId+ts 派生键。
            if (isL2ShadowRaceEnabled()) {
              const shadowStartedAtMs = Date.now();
              settleShadowRaceTrace({
                promise: classifyDirectComplexityRace(sharedRaceOptions)
                  .catch((): ClassifyDirectRaceResult | null => null),
                runId: `direct:${sessionId}:${shadowStartedAtMs}`,
                sessionId,
                channel: 'direct',
                startedAtMs: shadowStartedAtMs,
              });
            }
            const l2 = await classifyDirectByLayaChain({
              taskText: [
                `任务：${prompt.trim().slice(0, 2000)}`,
                // D8 信息面公平——与 race 的 historyUserMessages 同源。
                ...(historyUserMessages.length > 0
                  ? [`[历史用户消息] ${historyUserMessages.join(' | ').slice(0, 500)}`]
                  : []),
              ].join('\n'),
              timeoutMs: readL2LayaTimeoutMs(),
              deps: {
                // 2026-11-27 海总裁决：laya 挂不再回退单腿，改回原双腿竞速；
                // 竞速全灭后由 race 内部补跑 default 链 head（方案 A，固定 1 条）。
                // 直接复用 sharedRaceOptions —— 与影子 race 同参数（D8 信息面公平），
                // 且 availableModelIds 已在上面统一注入。
                runFallbackChain: async (budgetMs) => runL2FallbackChain({
                  budgetMs,
                  options: sharedRaceOptions,
                  classifyRace: classifyDirectComplexityRace,
                }),
              },
            });
            // 2026-11-11（D1 修订）：B 臂**产出真实 classification**——category 是
            // 动态路由链的第一环（→ directDimension → 维度重排 → 该维度 head 模型）。
            classification = l2.classification
              ? {
                  category: l2.classification.category,
                  complexity: l2.classification.complexity as DirectClassification['complexity'],
                }
              : null;
            classifyRaceModel = l2.model;
            classifyRaceFailure = l2.failure;
            classifyTookMs = Date.now() - classifyStartedAt;
            l2EffectiveComplexity = l2.complexity;
            // 单事实降档：laya 臂的 category 同样提到块外（D1 修订后 laya valid
            // 时 classification 携带真 category——降档白名单的门槛输入）。
            l2EffectiveCategory = l2.classification?.category ?? null;
            // L2-chain 的 layaComplexity 只允许三档（simple/medium/complex，
            // 不含 reasoning——裁决⑫主判把 reasoning 与 complex 合臂处理，
            // criteria 也只下发作三档）。laya 返回 reasoning 会被
            // parseLayaTierDecision 容错映到 complex；这里再做一道窄化防御。
            l2LayaComplexity = l2.source === 'laya' && l2.complexity !== 'reasoning'
              ? l2.complexity
              : null;
            l2LayaLatencyMs = l2.latencyMs;
            l2LayaFallbackApplied = l2.fallbackApplied;
            l2LayaFallbackComplexity = l2.fallbackComplexity;
            // 2026-11-27 三层降级链字段（与 engine 通道同构）。
            l2FallbackStage = l2.fallbackStage;
            l2FallbackLegCount = l2.fallbackLegCount;
            l2FallbackFailure = l2.fallbackFailure;
            l2FallbackLatencyMs = l2.fallbackLatencyMs;
            console.log(
              `[CoworkDirect] l2-chain=laya #${requestId} session=${sessionId} ` +
              `complexity=${l2.complexity ?? 'null'} source=${l2.source} ` +
              `fallback=${l2.fallbackApplied ? `${l2.fallbackStage}/${l2.fallbackLegCount}legs` : 'none'} ` +
              `took=${classifyTookMs}ms layaLatency=${l2.latencyMs}ms`,
            );
          } else {
            // Dual-model race (0914 领导评审#2): the fixed classifier must not
            // be a single point of failure — a 429/slow tail on one leg is
            // covered by the other. extraBody lets thinking-disable experiments
            // run without code changes (§十#3).
            const race = await classifyDirectComplexityRace(sharedRaceOptions);
            classification = race.classification;
            classifyRaceModel = race.model;
            classifyRaceFailure = race.failure ?? null;
            classifyTookMs = Date.now() - classifyStartedAt;
            console.log(
              `[CoworkDirect] l2-chain=race #${requestId} session=${sessionId} ` +
              `result=${classification ? `${classification.category}/${classification.complexity}` : 'null'} ` +
              `took=${classifyTookMs}ms` +
              (classifyRaceModel && classifyRaceModel !== resolveClassifyModel() ? ` raceWon=${classifyRaceModel}` : ''),
            );
          }
        }
      }
      // Step 2: route the direct turn to the strong tier for complex /
      // reasoning prompts. Respects an explicit model choice — mirrors the
      // engine-side rule that a user-selected model suppresses automatic
      // fallback chains. "Explicit" means the modelOverride diverges from the
      // agent default: the UI pre-fills new sessions/direct calls with the
      // agent's current model as modelOverride (CoworkView), which is a
      // remembered default, not a user decision.
      // Strong-tier pick = the STRONG CHAIN HEAD (2026-09-21), no longer the
      // frozen deepseek-v4-pro-0813 constant: the chain order decides which
      // model complex turns run on, and a head retired server-side falls
      // through to the next live candidate. Domestic only (0914 领导评审#1:
      // auto mode never routes to overseas models). Chain-head history —
      // deepseek-v4-pro-0813 measured gateway ttft 2.71s (vs flash 1.59s),
      // qwen3.7-max 9.0s / glm-5 14.8s disqualified; g-5.5 was faster (1.88s)
      // but is GPT-5.5 (overseas) and stays excluded.
      // Phase 3 (2026-10-01): 与引擎侧同构 —— category 换出的榜单维度决定升到哪个
      // 强档模型。classification 为 null（分类器没出结果 / 超时）时维度为 null，
      // 强链走恒等分支，与本改动之前逐字相同。direct 通道没有 vision 路由，所以
      // 不需要引擎侧那个 visionOverride 例外。
      const directDimension: IntentDimension | null = resolveDimensionForClassification(classification);
      // 清单快照取一次，两个用途共用：目录过滤 + 方向闸的「current 已被下架」判定
      // （下架即放行换掉，见 isStrongTierUpgradeAllowed 2026-10-02 补的分支）。
      const directAvailableModelIds = getAutoFailoverAvailableModelIds();
      const strongTierModel = resolveStrongTierModel(
        directAvailableModelIds,
        directDimension,
      );
      let turnModelId = modelId;
      const requestModelOverride = request.modelOverride?.trim() || '';
      const agentDefaultModelRef = getAgentManager()
        .getAgent(request.agentId?.trim() || 'main')?.model?.trim()
        || resolveDefaultAgentModelRef();
      const userPickedModel = Boolean(requestModelOverride) && requestModelOverride !== agentDefaultModelRef;
      let directRouteUpgraded = false;
      // medium 路由（2026-11-11）：medium 轮在 group=2 主力池内换模型。台账的
      // tierEffective 必须据此写 'medium' —— 池内模型可能恰好在 strong 链上
      // （glm-5.1），按名字反查会把这轮误记成「申请 default 却升成 strong」。
      let directMediumRouteApplied = false;
      let directRouteVia: 'direct-route' | 'null-fallback' | 'long-task-shape' | 'l1-inherited' = 'direct-route';
      // B3：L3 判决要写进台账，而台账写入在升档块之外，所以声明提到块外；
      // 升档块没跑（手选模型 / 路由关闭）时保持 null，不写 L3 字段。
      let directL3Decision: ReturnType<typeof decideL3> | null = null;
      // B5：合并层结论与方向闸结果同样要进块外的台账写入。
      let directTierDecision: ReturnType<typeof decideTurnTier> | null = null;
      let directGateBlocked = false;
      // B4/F5：申请 strong 但没升成的原因（六枚口径：让统计脚本能区分
      // 「手选/路由关闭（未参与）」「方向闸/无目标/目标不可用（申请被拦）」）。
      // 没申请 strong、或升档成功 → null。tierRequested 缺省 = 合并层没跑。
      let directBlockedReason: RoutingLedgerEntry['upgradeBlockedReason'] = null;
      // T3 形态 A：legacy 判定在升档块内算、块外台账写入要引用——块外先声明
      //（null = next 轮 / 升档块没跑，两种语义在台账上都表现为「无 T3 字段」）。
      let legacyTierDecision: LegacyTierDecision | null = null;
      // L2-chain：链路 B（laya 主路径）的 effectiveComplexity 来自
      // classifyDirectByLayaChain 返回的 l2.complexity；race 臂 classification 直接
      // 提供。本变量统一两臂的「生效 complexity」消费口径，下游所有原本读
      // `classification?.complexity` 的位置（wantsStrongTier / nullInheritedVerdict /
      // decideTurnTier）都改用该 effectiveComplexity——避免出现 classification
      // 恒 null 的 B 臂把所有下游当「null 轮」误记。
      const effectiveComplexity = l2ChainMode === 'laya' ? l2EffectiveComplexity : (classification?.complexity ?? null);
      if (routeTierEnabled && !userPickedModel) {
        // Null fallback (0913 §九, same contract as the engine side): a null
        // verdict is an absence, not a verdict — a long-task-shaped prompt
        // that timed out takes the conservative strong tier for THIS turn.
        // Direct is per-turn routing (no pin map), and one-shot long tasks
        // never reach a retry turn: the conservative upgrade is the only
        // safety net for the null + long deliverable combination.
        // 2026-09-23 并集扩展（与 engine 侧同构）：上一轮实际跑的档位同样是
        // 独立信号 —— 上一轮 strong 的会话在分类器失败时保守继承。
        // L2-chain：null 触发条件按 effectiveComplexity 判空，B 臂 classification
        // 恒 null 不会误当 null 轮。
        const nullInheritedVerdict = !effectiveComplexity && !classifyRuleHit
          ? readLastRoutingVerdictBySession(sessionId)
          : null;
        // 【硬规则 · 2026-09-28】长任务形态与分类结论取并集，命中即升档 ——
        // 与引擎侧同构（详见 openclawRuntimeAdapter 的 longTaskShapeHit 段：
        // 分类器正常返回 writing:draft/simple 掐死 PPT 升档的 09-26 台账实证）。
        // B3（2026-11-16 自 model_router 移植）：宽词表退役为 legacy 影子，
        // strict 四规则（l3-strict-four-v1）接任——decideL3 按模式分派。
        const l3Decision = decideL3(prompt, { legacy: isLongTaskShaped });
        directL3Decision = l3Decision;
        const longTaskShapeHit = l3Decision.strong;
        // 2026-11-15（海总追加）：单事实降档——判档模型把「查一个值」误判 complex
        // 的客户端止血，详见 demoteSingleFactComplexity 头注释。L1 strong 下限/
        // L3 高置信在此让位；台账一律消费降档后的值。
        directSingleFactDemote = demoteSingleFactComplexity({
          prompt,
          complexity: effectiveComplexity,
          category: l2ChainMode === 'laya'
            ? l2EffectiveCategory
            : (classification?.category ?? null),
          l1TierFloor: classifyRuleHit?.tierFloor ?? null,
          l3Strong: longTaskShapeHit,
        });
        const tierDecision = decideTurnTier({
          prompt,
          l2Complexity: directSingleFactDemote.complexity,
          l1RuleHit: !!classifyRuleHit,
          l1TierFloor: classifyRuleHit?.tierFloor ?? null,
          l3Strong: longTaskShapeHit,
          inherited: nullInheritedVerdict,
        });
        // ── T3 旁路对比（形态 A，裁决⑥）：direct 通道同构接线 ─────────────
        // 与引擎侧同一套纪律：legacy 判定只在 legacy/compare 轮计算，输入共用
        // 本轮分类结果与 null 轮台账读取；era 的 direct 继承臂没有轻交互否决
        //（era 快照的一字之差锚，见 decideLegacyTurnTier 的 channel 分支）。
        const routingChainMode = resolveRoutingChainMode();
        legacyTierDecision = LEGACY_COMPUTE_MODES.has(routingChainMode)
          ? decideLegacyTurnTier({
              prompt,
              // L2-chain：legacy 判定同样消费 effectiveComplexity（与合并层对齐），
              // B 臂 classification 恒 null 不应让 legacy 把本轮当「分类失败」。
              l2Complexity: effectiveComplexity,
              inheritedClassification: nullInheritedVerdict?.classification ?? null,
              inheritedTier: nullInheritedVerdict?.tier ?? null,
              channel: 'direct',
            })
          : null;
        // 生效位（裁决⑪）：compare/legacy 轮由 legacy 结论定档；swap 轮由新链
        //（tierDecision）定档——legacyTierDecision 在 swap 下照算但只作影子记账。
        const wantsStrongTierForTurn = LEGACY_LIVE_MODES.has(routingChainMode) && legacyTierDecision
          ? legacyTierDecision.tier === 'strong'
          : tierDecision.tier === 'strong';
        directTierDecision = tierDecision;
        directGateBlocked = wantsStrongTierForTurn
          && !!strongTierModel
          && modelId !== strongTierModel
          && !isStrongTierUpgradeAllowed(modelId, strongTierModel, directDimension, directAvailableModelIds);
        // B4/F5：申请了 strong 才谈被拦；没申请（L2=medium 等）保持 null。
        // direct 的目标恒从强链解析（resolveStrongTierModel 已做目录过滤），
        // 所以没有 unavailable-model 分支；vision-override 也只有引擎侧有。
        if (wantsStrongTierForTurn) {
          if (!strongTierModel) directBlockedReason = 'no-target';
          else if (modelId === strongTierModel) directBlockedReason = 'no-model-change';
          else if (directGateBlocked) directBlockedReason = 'direction-gate';
        }
        if (
          wantsStrongTierForTurn
          && !!strongTierModel
          && modelId !== strongTierModel
          // 与引擎侧同一道方向闸：只在换到一个**位次更靠前**的强档候选时才升。
          // 位次口径随 directDimension 走（2026-10-02 修正）：目标取自维度重排链，
          // 闸就在同一条链上比 —— 用原链位次会让「基线落在强链靠前的会话」把
          // 所有维度升档永久拦死（见 coworkAutoFailover.isStrongTierUpgradeAllowed
          // 的实测证据）。
          && isStrongTierUpgradeAllowed(modelId, strongTierModel, directDimension, directAvailableModelIds)
        ) {
          turnModelId = strongTierModel;
          directRouteUpgraded = true;
          // via 取生效方（legacy 轮）的结论；era direct 通道的折算口径不变。
          const activeVia = legacyTierDecision
            ? legacyViaForChannel(legacyTierDecision.via, 'direct')
            : tierSourceToLedgerVia(tierDecision.source);
          directRouteVia = activeVia === 'engine-route'
            ? 'direct-route'
            : activeVia as typeof directRouteVia;
          const directDimensionTrace = directDimension && directDimension !== 'general'
            ? ` dim=${directDimension}/${DIMENSION_LABEL[directDimension]}`
              + ` target=${describeModelDimensionScore(strongTierModel, directDimension)}`
            : (directDimension === 'general' ? ' dim=general(链序)' : ' dim=none');
          console.log(
            `[CoworkDirect] route #${requestId} session=${sessionId} ` +
            `tier=${tierDecision.tier} src=${tierDecision.source}` +
            (longTaskShapeHit ? ' longTaskShape=hit' : '') +
            (tierDecision.tier === 'undecided' ? ' undecided' : '') +
            ` → strong tier ${strongTierModel}` +
            directDimensionTrace,
          );
        } else if (
          // ── Medium 轮按 category 维度路由到「主力模型池」（2026-11-11 海总拍板）──
          // 修复前 medium 轮 `turnModelId` 保持 agent 默认模型、根本不参与选择，
          // 「按类别动态选模型」在 medium 档缺失（实测 5 个任务 4 个 medium 全跑
          // 默认 qwen3.7-max）。这里在 group=2 主力池内按维度重排选 head。
          // 方向闸 `isMediumRouteAllowed` 保证：当前已是强档模型时不降级、
          // 目标必须在池内、位次只能更靠前。
          !wantsStrongTierForTurn
          && isMediumRouteEnabled()
          && effectiveComplexity === 'medium'
          && !userPickedModel
        ) {
          const mediumPool = getMediumPoolModelIds();
          if (mediumPool.length > 0) {
            const mediumTarget = resolveMediumTierModel(
              mediumPool,
              directAvailableModelIds,
              directDimension,
            );
            if (
              mediumTarget
              && mediumTarget !== turnModelId
              && isMediumRouteAllowed(
                turnModelId,
                mediumTarget,
                mediumPool,
                directDimension,
                directAvailableModelIds,
              )
            ) {
              const mediumFrom = turnModelId;
              turnModelId = mediumTarget;
              directMediumRouteApplied = true;
              console.log(
                `[CoworkDirect] medium-route #${requestId} session=${sessionId} ` +
                `${mediumFrom || '(default)'} → ${mediumTarget}` +
                (directDimension && directDimension !== 'general'
                  ? ` dim=${directDimension}/${DIMENSION_LABEL[directDimension]}`
                    + ` target=${describeModelDimensionScore(mediumTarget, directDimension)}`
                  : ' dim=general(链序)'),
              );
            }
          }
        } else if (
          // ── Simple 轮收敛到「极速池 head」（2026-11-12 海总拍板）──
          // 修复前 simple 轮（含打招呼 rule=greeting 腿）turnModelId 保持 agent
          // 默认模型 —— 而后端目录 isDefaultText=1 落在 qwen3.7-max（group3 旗舰）
          // 时，最轻的寒暄跑最贵的档（2026-11-12 测试机与 dev 双复现；后端已确认
          // 默认模型不会改）。与 medium 路由同结构、同一个门：strong 决不让位、
          // 手选模型（userPickedModel）一律豁免；COWORK_SIMPLE_ROUTE=0 可整体
          // 回退。目标恒取 group=1 综合分 head（resolveSimpleBaselineModel 已做
          // 目录过滤与 honest-error 空串），目标与当前相同则不换。
          !wantsStrongTierForTurn
          && isSimpleRouteEnabled()
          && effectiveComplexity === 'simple'
          && !userPickedModel
        ) {
          const simpleTarget = resolveSimpleBaselineModel(directAvailableModelIds);
          if (simpleTarget && simpleTarget !== turnModelId) {
            console.log(
              `[CoworkDirect] simple-route #${requestId} session=${sessionId} ` +
              `${turnModelId || '(default)'} → ${simpleTarget}` +
              (classifyRuleHit ? ` rule=${classifyRuleHit.ruleId}` : ''),
            );
            turnModelId = simpleTarget;
          }
        }
      }
      // Routing ledger W1 (direct channel, 0913 decision A): success and null
      // both land — the record is the cross-channel consultation sheet. Write
      // is fire-and-forget and its failure is silent by contract.
      if (classifyEnabled) {
        const classifyTimeoutMs = process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS
          ? Number(process.env.COWORK_DIRECT_CLASSIFY_TIMEOUT_MS)
          : DEFAULT_CLASSIFY_TIMEOUT_MS;
        const ledgerUpgrade: RoutingLedgerUpgrade[] | undefined = directRouteUpgraded
          ? [{ ts: new Date().toISOString(), from: modelId, to: strongTierModel, via: directRouteVia }]
          : undefined;
        // C3-radical：不再做 bounded-await——shadow race 数据由独立 trace 文件
        // （getNativeTraceDir()/l2-shadow-race.jsonl）承载；本分 append 即刻完成，
        // turn 路径零影子开销。
        // 2026-11-15 单事实降档：台账 result 一律反映降档后的生效 complexity
        //（race 臂同 laya 臂——demote 动作在升档块内，块未跑时回落原值）。
        const complexityForLedger = directSingleFactDemote
          ? directSingleFactDemote.complexity
          : effectiveComplexity;
        appendRoutingLedgerEntry({
          ts: new Date().toISOString(),
          sessionId,
          channel: 'direct',
          enginePhase,
          input: {
            recentUserMessages: Array.isArray(request?.historyUserMessages)
              ? [...request.historyUserMessages, prompt].slice(-3)
              : [prompt],
          },
          result: classification
            ? {
                category: classification.category,
                complexity: complexityForLedger ?? classification.complexity,
              }
            : complexityForLedger
              // L2-chain（D1 修订）：laya 臂 valid 时产出真实 classification；
              // 仅当 classification 为 null 而 effectiveComplexity 有效（兜底腿
              // 判出但未透传为 classification 的形态）时用哨兵 category 记账，
              // 与「分类失败 = result=null」语义分开。
              ? { category: 'laya-tier-chain', complexity: complexityForLedger }
              : null,
          // Phase 3：与引擎侧台账同字段同语义（缺省 = 维度未参与；'general' =
          // 参与了但 category 无对应维度）。两处写入点必须同步。
          dimension: directDimension ?? undefined,
          // L2-chain：按生效 complexity（effectiveComplexity）判本行
          // result 是否 null——race 臂等价于 classification；laya 臂
          // classification 恒 null，必须用 effectiveComplexity。
          nullReason: classifyRuleHit || complexityForLedger !== null
            ? null
            : classifyNullReason(classification, classifyTookMs, classifyTimeoutMs),
          // Ledger records the classifier that actually produced the verdict
          // (the winning race leg); an all-null race keeps the primary —
          // that is the leg whose timeout the row's tookMs measures.
          model: classifyRaceModel || resolveClassifyModel(),
          tookMs: classifyTookMs,
          tier: directRouteUpgraded ? 'strong' : 'default',
          pinned: false,
          ruleId: classifyRuleHit?.ruleId
            // 2026-11-15 单事实降档：L1 未命中的降档轮在此露出可排查标记。
            ?? (directSingleFactDemote?.demoted ? SINGLE_FACT_DEMOTE_RULE_ID : undefined),
          l3RuleId: directL3Decision?.ruleId ?? undefined,
          l3PolicyVersion: directL3Decision ? L3_POLICY_VERSION : undefined,
          l3Mode: directL3Decision?.mode,
          // L2-chain 台账字段：链路 B 一轮写全；race 臂 / rule 命中轮均缺省
          //（不写 l2Chain='race'——保留旧行形态，让「链路 B 启用前」与
          // 「race arm」仍可在统计端区分）。
          ...(l2ChainMode === 'laya' && !classifyRuleHit ? {
            l2Chain: 'laya' as const,
            layaComplexity: l2LayaComplexity,
            layaLatencyMs: l2LayaLatencyMs,
            layaFallbackApplied: l2LayaFallbackApplied,
            layaFallbackComplexity: l2LayaFallbackComplexity,
            // 2026-11-27 三层降级链：兜底怎么走的、走了多远、最终挂在什么。
            l2FallbackStage,
            l2FallbackLegCount,
            l2FallbackFailure,
            l2FallbackLatencyMs,
            // C3-radical：shadow race 数据走独立 trace 文件（layaTierChain），
            // 台账不写 shadowRace* 字段，避免与 trace 文件双源歧义。
            // P0 修正：routingPolicyVersion 不覆写——B 臂行语义版本仍是
            // l1-l3-v3（判档合并层未变），实验轴标签由 l2Chain='laya' 独担。
          } : {}),
          // P1-03（2026-11-13 审计）：启动门只看「合并层是否真的跑了」的
          // 两个产物（directTierDecision / directL3Decision）；compare/legacy
          // 形态下两者照算非 null，原 tier 组照写——行为对既有形态零变化。
          ...(directTierDecision && directL3Decision
            ? {
                ...buildTierLedgerFields({
                  decision: directTierDecision,
                  l1RuleHit: !!classifyRuleHit,
                  l1TierFloor: classifyRuleHit?.tierFloor ?? null,
                  // L2-chain：hasClassification 用的是「本行是否拿到了有效
                  // complexity」，不是 classification 对象本身。
                  hasClassification: effectiveComplexity !== null,
                  l2Failure: classifyRaceFailure,
                  pluginIssue: classification?.pluginIssue ?? null,
                  l3: directL3Decision,
                  l3Evidence: directL3Decision,
                  upgradeApplied: directRouteUpgraded,
                  directionGateBlocked: directGateBlocked,
                  hasUpgradeTarget: !!strongTierModel,
                }),
                // B4/F5：被拦原因按本通道的六枚口径展开。direct 没有 vision
                // 抢占（枚举在引擎侧才有），升档成功 → null。
                upgradeBlockedReason: directRouteUpgraded ? null : directBlockedReason,
                // B4/F5：实际执行模型的档位 —— 与 tier（申请侧旧字段）分开。
                // medium 路由换到的模型可能恰好在 strong 链上（glm-5.1），
                // 显式写 'medium'，避免按名字反查把 default 轮误记成 strong。
                tierEffective: resolveTierEffective(turnModelId, directMediumRouteApplied),
                // B5 补口（缺陷 1）：direct 轮的模型恒经 resolveDirectModel 解析
                //（手选/会话 override → agent 默认），升档时 turnModelId 已是目标、
                // 未升时即基线——它就是实际执行模型，直接落 effectiveModel。
                effectiveModel: turnModelId || null,
                // B5 补口（缺陷 2）：L1 规则 id 独立成字段（与引擎侧同口径）。
                l1RuleId: classifyRuleHit?.ruleId,
                // B5 补口（缺陷 3）：继承来源，ruleHit 未命中时缺省。
                l1HistorySource: classifyRuleHit?.historySource ?? undefined,
                // T3（compare 双判记账）：与引擎写入点同构。
                ...(legacyTierDecision && directTierDecision ? {
                  legacyTier: legacyTierDecision.tier,
                  nextTier: directTierDecision.tier,
                  nextTierSource: directTierDecision.source,
                  chainDivergent: legacyTierDecision.tier !== directTierDecision.tier,
                  chainDivergence: legacyTierDecision.tier === directTierDecision.tier
                    ? null
                    : (legacyTierDecision.tier === 'strong' ? 'legacy-only-strong' : 'next-only-strong'),
                } : {}),
              }
            : {
                // 合并层没跑：手选（manual-selection）或路由关闭（disabled-route）。
                // 分类器轮仍要记账，tierRequested 保持缺省（=「合并层未参与」），
                // 不伪造申请值。
                upgradeBlockedReason: userPickedModel ? 'manual-selection' as const : 'disabled-route' as const,
                tierEffective: resolveTierEffective(turnModelId),
                effectiveModel: turnModelId || null,
                l1RuleId: classifyRuleHit?.ruleId,
                l1HistorySource: classifyRuleHit?.historySource ?? undefined,
              }),
          upgradeTrail: ledgerUpgrade,
        });
      }
      console.log(
        `[CoworkDirect] start #${requestId} session=${sessionId} enginePhase=${enginePhase} ` +
        `model=${turnModelId} proxyPort=${proxyPort}`,
      );
      setDirectChunkBroadcast((payload) => {
        const chunk = payload as { sessionId: string; delta: string; reasoning?: string };
        directChannel.pushChunk(chunk.sessionId, chunk.delta, chunk.reasoning);
      });
      const systemPrompt = typeof request.systemPrompt === 'string' ? request.systemPrompt : undefined;
      // Dispatch the model turn WITHOUT awaiting it: the renderer's submit
      // path clears the input box only after this IPC resolves, so awaiting
      // the full stream held the submitted text in the input box for the
      // whole 1.6-6.3s+ turn (2026-09-14: "北京" lingered in the box while
      // the reply streamed, then vanished only when the turn ended). Deltas
      // and the terminal done/error already travel on the chunk stream; the
      // IPC result only needs to say "accepted".
      void runDirectTurn({
        sessionId,
        prompt,
        systemPrompt,
        model: turnModelId,
        port: proxyPort,
        fallbackModel: 'qwen3.6-flash',
        conversationHistory,
      })
        .then(turn => {
          directChannel.finishChunk(sessionId, turn.ok ? undefined : (turn.error ?? 'direct_turn_failed'));
          console.log(
            `[CoworkDirect] done #${requestId} session=${sessionId} ok=${turn.ok} chars=${turn.streamedChars ?? 0} ` +
            `error=${turn.error ?? 'none'}`,
          );
        })
        .catch(error => {
          directChannel.finishChunk(sessionId, error instanceof Error ? error.message : 'direct_turn_failed');
        });
      return { ok: true, sessionId, classification };
    });

    // ── Direct-channel persistence (2026-09-15) ──────────────────────────
    // 引擎启动窗口期的直连轮以前只活在 renderer 内存里（`temp-` 前缀），既进不了
    // 左侧会话列表（列表只认 cowork_sessions 表），重启也找不回来 —— 用户实测：
    // "产生的对话不在左侧的对话列表里面，等引擎出来才有"。这两个 handler 给直连
    // 路径一条**纯落库**通道：不 gate 引擎、不触发 run，只建会话行 / 追加消息。
    // 引擎侧真正的交接仍由 renderer 的 promote 完成（它负责把转录重放给引擎）。
    ipcMain.handle('cowork:session:createDirect', async (
      _event,
      options: {
        prompt?: string;
        cwd?: string;
        systemPrompt?: string;
        title?: string;
        agentId?: string;
        modelOverride?: string;
        /** 带显式 title 的非对话用途（如进化工坊的修订会话）允许空 prompt：
         * 那条链路不起首轮用户消息、标题自己给全，prompt 的「非空」校验对它没有
         * 语义。2026-10-25 真机实测：修订提交传 prompt='' 被这里拒掉，报
         * 「请先在对话里发起一次会话再试」——那条路从没通过过（App 侧一直是空串）。 */
        allowEmptyPrompt?: boolean;
      },
    ): Promise<{ success: boolean; session?: CoworkSession; error?: string }> => {
      try {
        // 同 'cowork:session:start'：agent 已经不存在的话，这条直连会话永远打不通模型。
        options.agentId = resolveKnownCoworkAgentId(options.agentId);
        const prompt = stripNullChars(options?.prompt ?? '');
        if (!prompt.trim() && !(options?.allowEmptyPrompt && options?.title?.trim())) {
          return { success: false, error: 'direct_session_prompt_missing' };
        }
        const store = getCoworkStore();
        const config = store.getConfig();
        // 产品与 Agent 指令现在由 OpenClaw workspace 承载（app 侧不再拼装），
        // 这里只落库本轮选中的能力上下文，与 'cowork:session:start' 保持一致。
        const systemPrompt = options.systemPrompt?.trim() || undefined;
        const selectedTaskDirectory = resolveNewMainAgentSessionWorkingDirectory({
          cwd: options.cwd,
          agentId: options.agentId,
        })?.workingDirectory ?? resolveSessionWorkingDirectory({
          cwd: options.cwd,
          agentId: options.agentId,
        });
        if (!selectedTaskDirectory) {
          return { success: false, error: 'Please select a task folder before submitting.' };
        }
        // 护栏(2026-11-13 杜英含事故):只拦用户显式传入的目录。
        if (options.cwd?.trim() && isInsideInstallDirectory(options.cwd)) {
          return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
        }
        const title = options.title?.trim()
          || buildSessionTitleFromInput(prompt, t('coworkDefaultSessionTitle'));
        const session = store.createSession(
          title,
          resolveTaskWorkingDirectory(selectedTaskDirectory),
          systemPrompt,
          config.executionMode || 'local',
          [],
          options.agentId || 'main',
          options.modelOverride || '',
        );
        // 这里只建会话行（标题由 prompt 推出），不写消息：user 消息统一由
        // DirectStart 处理器落库，避免首轮被写两次。
        console.log(
          `[CoworkDirect] persisted session ${session.id} for the booting-engine window `
          + `(promptChars=${prompt.length}, agent=${options.agentId || 'main'})`,
        );
        return { success: true, session };
      } catch (error) {
        console.error('[CoworkDirect] failed to persist direct session:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'direct_session_create_failed',
        };
      }
    });

    ipcMain.handle('cowork:session:appendDirectReply', async (
      _event,
      options: { sessionId?: string; content?: string; error?: string },
    ): Promise<{ ok: boolean }> => {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const content = typeof options?.content === 'string' ? options.content : '';
      if (!sessionId || !content.trim()) return { ok: false };
      // 往会话追写 assistant 回复：跨账号写入会污染别人的历史记录。
      if (!isSessionAccessibleForCurrentAccount(sessionId)) return { ok: false };
      try {
        getCoworkStore().addMessage(sessionId, {
          type: 'assistant',
          content,
          metadata: options.error
            ? { isDirect: true, error: options.error, isError: true }
            : { isDirect: true },
        });
        return { ok: true };
      } catch (error) {
        console.error('[CoworkDirect] failed to persist direct reply:', error);
        return { ok: false };
      }
    });

    ipcMain.handle(CoworkIpcChannel.DirectStop, async (
      _event,
      request: { sessionId?: string; handoff?: boolean },
    ): Promise<{ ok: boolean }> => {
      const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : '';
      if (!sessionId) return { ok: false };
      // 打断属于别人的会话。
      if (!isSessionAccessibleForCurrentAccount(sessionId)) return { ok: false };
      directChannel.stop({ sessionId, handoff: Boolean(request.handoff) });
      return { ok: true };
    });

    ipcMain.handle(CoworkIpcChannel.DirectStatus, async (): Promise<{
      status: DirectChannelStatus;
    }> => {
      return { status: directChannel.getStatus() };
    });

    // Surface engine-ready handoff notifications while a direct stream is live.
    const manager = getOpenClawEngineManager();
    const notifyEnginePhase = (phase: string): void => {
      directChannel.notifyEnginePhase(phase);
    };
    manager.on?.('status', () => {
      notifyEnginePhase(manager.getStatus().phase);
    });
  }

  ipcMain.handle(CoworkIpcChannel.SubmitBtw, async (
    _event,
    options: CoworkBtwSubmitRequest,
  ): Promise<CoworkBtwSubmitResponse> => {
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
    const question = typeof options?.question === 'string'
      ? normalizeCoworkBtwQuestion(options.question)
      : '';
    const runId = typeof options?.runId === 'string' ? options.runId.trim() : '';
    if (!sessionId || !question || !runId) {
      return {
        success: false,
        runId,
        error: t('coworkBtwRequestRequired'),
      };
    }
    if (
      sessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || runId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        runId: runId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }
    if (/[\r\n]/.test(question)) {
      return {
        success: false,
        runId,
        error: t('coworkBtwSingleLine'),
      };
    }
    // 侧问会带出该会话的上下文，必须限定在当前账号内。
    if (!isSessionAccessibleForCurrentAccount(sessionId)) {
      return {
        success: false,
        runId,
        error: 'Session not found',
      };
    }
    try {
      console.debug(
        '[CoworkBtw] side-question IPC received.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Question chars ${question.length}.`,
      );
      const engineStatus = await ensureOpenClawRunningForCowork();
      if (engineStatus.phase !== 'running') {
        return {
          ...getEngineNotReadyResponse(engineStatus),
          runId,
        };
      }
      const runtime = getCoworkEngineRouter();
      if (!runtime.submitBtw) {
        return {
          success: false,
          runId,
          error: t('coworkBtwUnavailable'),
        };
      }
      const result = await runtime.submitBtw(sessionId, question, runId);
      console.debug(
        '[CoworkBtw] side-question IPC completed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Success ${result.success ? 'yes' : 'no'}.`,
      );
      return result;
    } catch (error) {
      console.error(
        '[CoworkBtw] side-question IPC failed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        error,
      );
      return {
        success: false,
        runId,
        error: error instanceof Error ? error.message : t('coworkBtwSubmitFailed'),
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.AbortBtw, async (
    _event,
    options: CoworkBtwAbortRequest,
  ): Promise<CoworkBtwAbortResponse> => {
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
    const runId = typeof options?.runId === 'string' ? options.runId.trim() : '';
    if (
      !sessionId
      || !runId
      || sessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || runId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        aborted: false,
        runId: runId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }

    if (!isSessionAccessibleForCurrentAccount(sessionId)) {
      return {
        success: false,
        aborted: false,
        runId,
        error: 'Session not found',
      };
    }

    try {
      console.debug(
        '[CoworkBtw] side-question stop IPC received.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
      );
      const runtime = getCoworkEngineRouter();
      if (!runtime.abortBtw) {
        return {
          success: false,
          aborted: false,
          runId,
          error: t('coworkBtwUnavailable'),
        };
      }
      const result = await runtime.abortBtw(sessionId, runId);
      console.debug(
        '[CoworkBtw] side-question stop IPC completed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Aborted ${result.aborted ? 'yes' : 'no'}.`,
      );
      return result;
    } catch (error) {
      console.error(
        '[CoworkBtw] side-question stop IPC failed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        error,
      );
      return {
        success: false,
        aborted: false,
        runId,
        error: t('coworkBtwStopFailed'),
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.SubmitSteer, async (
    _event,
    options: { sessionId: string; text: string; clientSteerId: string },
  ) => {
    const clientSteerId = typeof options?.clientSteerId === 'string' && options.clientSteerId.trim()
      ? options.clientSteerId.trim()
      : `steer-${Date.now()}`;
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const text = typeof options?.text === 'string' ? options.text.trim() : '';
      if (!sessionId || !text) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.EmptyInput,
          error: 'Session id and steer input are required.',
        };
      }
      console.debug(
        '[CoworkSteer] steer IPC received.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Chars ${text.length}.`,
      );
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
          error: 'Session not found',
        };
      }

      const engineStatus = await ensureOpenClawRunningForCowork();
      if (engineStatus.phase !== 'running') {
        return {
          ...getEngineNotReadyResponse(engineStatus),
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
        };
      }

      const runtime = getCoworkEngineRouter();
      if (!runtime.submitSteer) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeUnsupported,
          error: 'Steer is not supported by the current runtime.',
        };
      }

      const result = await runtime.submitSteer(sessionId, text, clientSteerId);
      console.debug(
        '[CoworkSteer] steer IPC completed.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Status ${result.status}.`,
        `Reason ${result.reason ?? 'none'}.`,
      );
      return result;
    } catch (error) {
      console.error('[CoworkSteer] steer IPC failed:', error);
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.Unknown,
        error: error instanceof Error ? error.message : 'Failed to submit steer input',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.GoalCommand, async (
    _event,
    options: { sessionId: string; command: string },
  ) => {
    try {
      const engineStatus = await ensureOpenClawRunningForCowork();
      if (engineStatus.phase !== 'running') {
        return getEngineNotReadyResponse(engineStatus);
      }
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const command = typeof options?.command === 'string' ? options.command.trim() : '';
      if (!sessionId || !command) {
        return {
          success: false,
          error: 'Session id and goal command are required.',
        };
      }
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return { success: false, error: 'Session not found' };
      }
      const runtime = getCoworkEngineRouter();
      if (!runtime.runGoalCommand) {
        return {
          success: false,
          error: 'Goal commands are not supported by the current runtime.',
        };
      }
      const action = command.split(/\s+/, 2)[1] ?? 'status';
      console.debug(
        '[CoworkGoal] goal command IPC received.',
        `Session ${sessionId}.`,
        `Action ${action}.`,
      );
      const goal = await runtime.runGoalCommand(sessionId, command);
      return { success: true, goal };
    } catch (error) {
      console.error('[CoworkGoal] goal command IPC failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run goal command',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.StopSession, async (_event, sessionId: string) => {
    try {
      // 停掉属于别人的会话：会打断对方正在跑的任务。
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return { success: false, error: 'Session not found' };
      }
      const runtime = getCoworkEngineRouter();
      runtime.stopSession(sessionId);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop session',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.MarkSessionViewed, async (_event, sessionId: string) => {
    try {
      getDesktopNotificationManager().markSessionViewed(sessionId);
      return { success: true };
    } catch (error) {
      console.warn(`[DesktopNotification] failed to mark session ${sessionId} viewed:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to mark session viewed',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.SetActiveSession, async (event, sessionId: string | null) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id) {
      return { success: false, error: 'Unknown renderer' };
    }
    try {
      getDesktopNotificationManager().setActiveSession(
        typeof sessionId === 'string' && sessionId ? sessionId : null,
      );
      return { success: true };
    } catch (error) {
      console.warn('[DesktopNotification] failed to update active session:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update active session',
      };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.SeedNewUserWelcomeTask,
    async (_event, options: { title?: string; content?: string }) => {
      try {
        const title = options.title?.trim();
        const content = options.content?.trim();
        if (!title || !content) {
          return { success: false, error: 'Missing new user welcome task content' };
        }
        if (content.length > NEW_USER_WELCOME_CONTENT_MAX_LENGTH) {
          return { success: false, error: 'New user welcome task content is too long' };
        }

        const existingSessionId = getStore().get<string>(NEW_USER_WELCOME_SESSION_ID_STORE_KEY);
        if (existingSessionId) {
          const coworkStoreInstance = getCoworkStore();
          const existingSession = coworkStoreInstance.getSession(existingSessionId);
          if (existingSession) {
            if (existingSession.title !== title) {
              coworkStoreInstance.updateSession(existingSessionId, { title }, { touchUpdatedAt: false });
            }
            const normalizedExistingSession = existingSession.title === title
              ? existingSession
              : { ...existingSession, title };
            console.debug(`[Onboarding] reused seeded new user welcome task session=${existingSessionId}`);
            return { success: true, session: normalizedExistingSession, created: false };
          }
          console.warn(
            `[Onboarding] stored new user welcome task session was missing; session=${existingSessionId}`,
          );
        }

        const coworkStoreInstance = getCoworkStore();
        const config = coworkStoreInstance.getConfig();
        const cwd = resolveSessionWorkingDirectory({ agentId: 'main' });
        const session = coworkStoreInstance.createSession(
          title,
          cwd,
          config.systemPrompt,
          config.executionMode || 'local',
          [],
          'main',
          '',
        );
        coworkStoreInstance.addMessage(session.id, {
          type: 'assistant',
          content,
          metadata: {
            kind: CoworkOnboardingMessageKind.NewUserWelcome,
          },
        });
        coworkStoreInstance.updateSession(session.id, { status: 'completed' });
        getStore().set(NEW_USER_WELCOME_SESSION_ID_STORE_KEY, session.id);

        const sessionWithMessages = coworkStoreInstance.getSession(session.id) || session;
        console.log(`[Onboarding] seeded new user welcome task session=${session.id}`);
        return { success: true, session: sessionWithMessages, created: true };
      } catch (error) {
        console.warn('[Onboarding] failed to seed new user welcome task:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to seed new user welcome task',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.OpenSessionFromNotificationReady, async event => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id) {
      console.warn('[DesktopNotification] ignored notification open readiness from an unknown renderer');
      return { success: false, error: 'Unknown renderer' };
    }

    isOpenSessionFromNotificationReady = true;
    console.log('[DesktopNotification] renderer is ready to open sessions from notifications');
    flushOpenSessionFromNotification();
    return { success: true };
  });

  ipcMain.handle(CoworkIpcChannel.DeleteSession, async (_event, sessionId: string) => {
    try {
      getCoworkEngineRouter().stopSession(sessionId);
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.deleteSession(sessionId);
      mediaSelectionBySession.delete(sessionId);
      skinRuntimeController?.handleSessionDeleted(sessionId);
      mediaReferencesBySession.delete(sessionId);
      getDesktopNotificationManager().handleSessionDeleted(sessionId);
      // Remove any pending media tasks for this session
      for (const [taskId, tracker] of pendingMediaTasks) {
        if (tracker.sessionId === sessionId) pendingMediaTasks.delete(taskId);
      }
      for (const key of mediaTasksHandledByStatusPolling) {
        if (key.startsWith(`${sessionId}:`)) mediaTasksHandledByStatusPolling.delete(key);
      }
      clearMediaStatusPollCountsForSession(sessionId);
      clearMediaTaskFileNamesForSession(sessionId);
      // Clean up IM session mapping so that new channel messages
      // create a fresh session instead of referencing a deleted one.
      try {
        getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
      } catch {
        // IM store may not be initialised yet; safe to ignore.
      }
      // Notify runtime to purge in-memory caches for this session
      // so that channel messages can create a fresh session.
      try {
        getCoworkEngineRouter().onSessionDeleted(sessionId);
      } catch {
        // Router may not be initialised yet; safe to ignore.
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete session',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.DeleteSessions, async (_event, sessionIds: string[]) => {
    try {
      const runtime = getCoworkEngineRouter();
      sessionIds.forEach(sessionId => {
        runtime.stopSession(sessionId);
      });
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.deleteSessions(sessionIds);
      const router = getCoworkEngineRouter();
      for (const sessionId of sessionIds) {
        skinRuntimeController?.handleSessionDeleted(sessionId);
        getDesktopNotificationManager().handleSessionDeleted(sessionId);
        try {
          getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
        } catch {
          // IM store may not be initialised yet; safe to ignore.
        }
        try {
          router.onSessionDeleted(sessionId);
        } catch {
          // Router may not be initialised yet; safe to ignore.
        }
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to batch delete sessions',
      };
    }
  });

  ipcMain.handle(
    'cowork:session:pin',
    async (_event, options: { sessionId: string; pinned: boolean }) => {
      try {
        const coworkStoreInstance = getCoworkStore();
        const pinOrder = coworkStoreInstance.setSessionPinned(options.sessionId, options.pinned);
        return { success: true, pinOrder };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update session pin',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:rename',
    async (_event, options: { sessionId: string; title: string }) => {
      try {
        const title = options.title.trim();
        if (!title) {
          return { success: false, error: 'Title is required' };
        }
        const coworkStoreInstance = getCoworkStore();
        coworkStoreInstance.updateSession(options.sessionId, { title }, { touchUpdatedAt: false });
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to rename session',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.UpdateSessionCwd,
    async (_event, options: { sessionId: string; cwd: string }) => {
      try {
        const sessionId = options?.sessionId?.trim();
        const cwd = options?.cwd?.trim();
        if (!sessionId || !cwd) {
          return { success: false, error: 'Session id and cwd are required' };
        }
        // 护栏(2026-11-13 杜英含事故):会话 cwd 同样禁止落在程序安装目录内。
        if (isInsideInstallDirectory(cwd)) {
          return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
        }
        const coworkStoreInstance = getCoworkStore();
        const existing = coworkStoreInstance.getSession(sessionId);
        if (!existing) {
          return { success: false, error: 'Session not found' };
        }
        coworkStoreInstance.updateSession(sessionId, { cwd }, { touchUpdatedAt: false });
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update session cwd',
        };
      }
    },
  );

  /**
   * 会话工作目录**只读**校验（2026-11-19 工作目录改名/丢失恢复弹窗的数据腿）。
   *
   * 绝不能用 isUsableWorkingDirectory / resolveTaskWorkingDirectory 来查：那两个
   * 会顺手 mkdirSync 把目录建出来，这里要的恰恰是「目录真没了」这个事实，建了
   * 目录用户就永远看不到恢复弹窗了。只用 existsSync + statSync 判断。
   *
   * renderer 在打开历史会话准备继续对话时调一次；cwd 没了会弹恢复弹窗
   * （选新目录 / 落默认目录），见 CoworkSessionDetail 的 WorkdirRestoreModal。
   * 返回 defaultDirectory 是为了让「否」分支和 resolveTaskWorkingDirectory 的
   * 静默回退落同一个目录（resolveDefaultProjectDirectory，~/NextWork/project），
   * 别在 renderer 里再写一份路径字面量。
   */
  ipcMain.handle(
    CoworkIpcChannel.VerifySessionWorkingDirectory,
    async (_event, sessionId: string) => {
      try {
        const normalizedSessionId = sessionId?.trim();
        if (!normalizedSessionId) {
          return { success: false, error: 'Session id is required' };
        }
        if (!isSessionAccessibleForCurrentAccount(normalizedSessionId)) {
          return { success: false, error: 'Session not found' };
        }
        const session = getCoworkStore().getSession(normalizedSessionId);
        if (!session) {
          return { success: false, error: 'Session not found' };
        }
        const cwd = session.cwd?.trim() ?? '';
        // 没绑目录的会话（新会话/从未发过消息）没有可校验的东西，不算缺失。
        if (!cwd) {
          return { success: true, exists: true, cwd: '', defaultDirectory: '' };
        }
        let exists = false;
        try {
          exists = fs.existsSync(cwd) && fs.statSync(cwd).isDirectory();
        } catch {
          // statSync 抛错（如盘符被拔掉后的 EPERM/ENOENT）一律按不存在处理。
          exists = false;
        }
        if (!exists) {
          console.warn(
            `[Cowork] session ${normalizedSessionId} working directory is missing on disk: ${cwd}`,
          );
        }
        return {
          success: true,
          exists,
          cwd,
          defaultDirectory: resolveDefaultProjectDirectory(),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to verify working directory',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.ForkSession,
    async (
      _event,
      options?: {
        sessionId: string;
        forkedFromMessageId?: string | null;
        title?: string;
        /**
         * 交接模式（长会话「换车」）：只把连续性胶囊的精华带到新会话，
         * 不复制源历史、不继承 ForkCompactionSummary。
         */
        handoff?: boolean;
        /**
         * 换绑定时任务的会话归属（超限卡片「新建对话」那条路）。
         *
         * 为真且**源会话确实是某定时任务的会话**时：
         *   1. **先停掉源会话在引擎侧的运行**（`runtime.stopSession`）—— 换绑只改
         *      「以后往哪写」，拦不住一个已经启动的 run，那一轮跑完仍会把结果落回源
         *      会话。2026-10-15 用户实证：点了「新建对话」，老的又执行了一次。
         *   2. fork 之后在同一个同步回合里把任务的三层绑定一起换到新会话上：内存
         *      `cron:<jobId>` 缓存 + `cowork_sessions.scheduled_task_id` 列 + 引擎的
         *      sessionIdBySessionKey。
         * 不换绑的话，用户开了新对话，任务下一次运行还是落回那个已经装不下的旧会话
         *（2026-10-14 用户实证）。
         *
         * 默认 false：通用 fork（长会话「换车」、侧边栏复制对话）不该顺手改任务归属，
         * 更不该停别人的运行。
         */
        rebindScheduledTask?: boolean;
      },
    ) => {
      try {
        const sessionId = options?.sessionId?.trim();
        if (!sessionId) {
          return { success: false, error: 'Session id is required' };
        }

        if (!isSessionAccessibleForCurrentAccount(sessionId)) {
          console.warn('[CoworkFork] fork request referenced a session owned by another account');
          return { success: false, error: 'Session not found' };
        }

        const runtime = getCoworkEngineRouter();
        const coworkStoreInstance = getCoworkStore();
        let sourceSession = coworkStoreInstance.getSession(sessionId);
        if (!sourceSession) {
          console.warn('[CoworkFork] fork request referenced a missing session');
          return { success: false, error: 'Session not found' };
        }

        // 换绑（超限卡片「新建对话」）要**先停掉源会话在引擎侧的运行**。
        //
        // 换绑只改「以后往哪写」——内存 `cron:<jobId>` 缓存 + `scheduled_task_id` 列 +
        // 引擎的 sessionIdBySessionKey —— 拦不住一个**已经启动**的 run：引擎的 run 在
        // 创建时就把 sessionKey 绑死了，事件照那个 key 广播回来。而用户在超限时刻点
        // 「新建对话」，源会话恰恰常有一轮在跑：引擎报错后会在同一个 sessionKey 上自己
        // 重试（先自动压缩、再续跑），本地那一刻却早已是终态。
        // 2026-10-15 现场（会话 da69d32e，job 7a8de524）：10:39:04 换绑完成，
        // 10:39:09 那个自动重试轮才刚开跑（turn c64fd611），10:39:17 把结果落回源会话
        // —— 用户看到的就是「说了新建继续执行，结果老的也执行了一次」。
        //
        // 放在守卫**之前**是刻意的：「新建对话」的意图本来就是「这一轮别在老会话里接着
        // 跑了」，让它因为「还在跑」而被拒才是反的。stopSessionForScheduledTaskHandoff
        // 在本地已经没有活跃 turn 时也会按 sessionKey 停（见 openclawRuntimeAdapter 里
        // 的同名实现），并会把该会话标成手动停止 —— 之后 late event 不会再把它拉活，
        // 正是用户要的「老的不执行」。
        const shouldRebindScheduledTask = options?.rebindScheduledTask === true
          && Boolean(sourceSession.scheduledTaskId);
        if (shouldRebindScheduledTask) {
          runtime.stopSessionForScheduledTaskHandoff(sessionId);
          // 重新读一次：上面那次停止刚把状态置成 idle，这份对象还是停止前的旧值。
          sourceSession = coworkStoreInstance.getSession(sessionId) ?? sourceSession;
        }

        if (sourceSession.status === 'running' || runtime.isSessionActive(sessionId)) {
          console.warn('[CoworkFork] fork request was rejected because the session is still running');
          return { success: false, error: 'Please stop the current task before forking it.' };
        }

        const forkedFromMessageId = options?.forkedFromMessageId?.trim() || null;
        const handoff = options?.handoff === true;
        const forkedFromTimestamp = forkedFromMessageId
          ? coworkStoreInstance.getMessageTimestamp(sessionId, forkedFromMessageId)
          : null;
        const forkContextMessages: CoworkForkContextMessage[] = [];
        // 交接模式刻意跳过压缩摘要桥：精华由胶囊（copyContinuityCapsuleToFork）带过去，
        // 再挂一份摘要就等于把源会话的老上下文又搬回来了。
        const compactionSummary = handoff
          ? null
          : await runtime.getForkCompactionSummary(
            sessionId,
            forkedFromTimestamp ?? undefined,
          );
        if (compactionSummary) {
          forkContextMessages.push({
            content: compactionSummary.summary,
            metadata: {
              kind: CoworkSystemMessageKind.ForkCompactionSummary,
              sourceSessionId: sessionId,
              sourceSessionKey: compactionSummary.sessionKey,
              checkpointId: compactionSummary.checkpointId ?? null,
              checkpointReason: compactionSummary.reason ?? null,
              checkpointCreatedAt: compactionSummary.createdAt ?? null,
              tokensBefore: compactionSummary.tokensBefore ?? null,
              tokensAfter: compactionSummary.tokensAfter ?? null,
              truncated: compactionSummary.truncated === true,
            },
          });
          console.log(`[CoworkFork] attached a compaction summary bridge from source session ${sessionId}`);
        }

        if (handoff) {
          // 交接模式统一用 [SessionHandoff] 前缀：真机取证时 `grep SessionHandoff`
          // 能把渲染侧判定 → IPC → store 三层串成一条链。
          console.log(`[SessionHandoff] creating a capsule-only handoff session from session ${sessionId}`);
        } else {
          console.log(`[CoworkFork] creating a local conversation fork from session ${sessionId}`);
        }
        const session = coworkStoreInstance.forkSession({
          sourceSessionId: sessionId,
          forkMode: handoff ? CoworkForkMode.CapsuleOnly : CoworkForkMode.Conversation,
          forkedFromMessageId,
          title: options?.title,
          contextMessages: forkContextMessages,
        });
        console.log(
          handoff
            ? `[SessionHandoff] created handoff session ${session.id} (capsule-only, ${session.messages.length} messages)`
            : `[CoworkFork] created local conversation fork ${session.id} successfully`,
        );

        // 换绑：超限卡片「新建对话」那条路 —— 任务以后往**这条新会话**写。
        // 三层绑定一起换，理由见 coworkStore.rebindScheduledTaskSession 的说明。
        // 在同一个同步回合里做完，渲染侧一次通知就看到最终状态。
        if (shouldRebindScheduledTask && sourceSession.scheduledTaskId) {
          const jobId = sourceSession.scheduledTaskId;
          const previousSessionId = coworkStoreInstance.rebindScheduledTaskSession({
            scheduledTaskId: jobId,
            agentId: session.agentId,
            newSessionId: session.id,
          });
          // 旧会话**保留为普通历史**（用户拍板，不删对话），但得把 `[定时] ` 前缀
          // 摘掉 —— 不摘的话它仍会被认作定时任务会话，侧边栏同时挂着两行。
          // `touchUpdatedAt: false`：这次改名不该把它顶到会话列表最前面。
          if (previousSessionId && previousSessionId !== session.id) {
            const previousSession = coworkStoreInstance.getSession(previousSessionId);
            if (previousSession && hasLegacyScheduledTaskTitle(previousSession.title)) {
              coworkStoreInstance.updateSession(
                previousSessionId,
                { title: getScheduledTaskDisplayTitle(previousSession.title) },
                { touchUpdatedAt: false },
              );
            }
          }
          openClawRuntimeAdapter?.rebindCronSession(jobId, session.id);
          console.log('[CoworkFork] rebound scheduled task binding:', {
            jobId,
            previousSessionId,
            newSessionId: session.id,
          });
          // 返回**重新读一次**的会话：换绑改了 scheduled_task_id 与
          // parent_session_id，把 fork 那一刻的对象交给渲染侧，侧边栏会带着
          // 换绑前的空值挂上去（要等投影通知才纠正，中间那一瞬是错的）。
          return { success: true, session: coworkStoreInstance.getSession(session.id) ?? session };
        }

        return { success: true, session };
      } catch (error) {
        console.error('[CoworkFork] failed to fork session:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fork session',
        };
      }
    },
  );

  ipcMain.handle('cowork:session:get', async (_event, sessionId: string) => {
    try {
      // 按 id 直取的读出口：不过这道闸，拿到别人的会话 id 就能读到全量消息正文。
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        console.warn('[CoworkIPC] session:get rejected a session that belongs to another account.');
        return { success: false, error: 'Session not found' };
      }
      // 2026-11-25 修复（会话 7d755520 报障「底部没模型名」）：进程硬杀会跳过全部
      // 流式收尾路径，悬空消息（isStreaming:true / isFinal:false）永远停在库里——
      // 正文半截、模型名缺失。读会话前先收口：置终态 + 按 routing 台账回填模型名。
      // 护栏与口径见 interruptedStreamReconcile.ts 文件头；必须放在 getSession
      // 之前，下面的返回值才能带着收口后的 metadata。
      reconcileInterruptedStreamingMessages(getCoworkStore(), sessionId);
      const session = getCoworkStore().getSession(sessionId);
      if (session) {
        // Same composed-replay expansion as startSession/getMessages: this
        // handler backs coworkService.loadSession, which onSessionsChanged and
        // window-focus re-fire constantly while a promoted session runs. An
        // unsplit return here re-injected the composed blob over the already
        // expanded bubbles (2026-09-14: survived two fixes because those only
        // covered the other two read paths).
        const beforeCount = session.messages.length;
        // getSession 返回的是会话全量消息，正好可以当作去重基准（展开会往同一
        // 数组上写，所以先留一份引用）。
        const existingMessagesForDedup = session.messages;
        session.messages = expandDirectReplayMessages(
          session.messages,
          () => existingMessagesForDedup,
        );
        if (session.messages.length !== beforeCount) {
          console.log(
            `[CoworkIPC] session:get expanded direct-replay message for ${sessionId}: ${beforeCount} -> ${session.messages.length} bubbles.`,
          );
        }
        console.log(
          `[CoworkIPC] loaded session ${sessionId}; returned ${session.messages.length} of ${session.totalMessages} messages from offset ${session.messagesOffset}.`,
        );
      } else {
        console.warn(`[CoworkIPC] session ${sessionId} was not found during load.`);
      }
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session',
      };
    }
  });

  ipcMain.handle('cowork:session:remoteManaged', async (_event, sessionId: string) => {
    try {
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return { success: true, remoteManaged: false };
      }
      const mapping = getIMGatewayManager()
        ?.getIMStore()
        ?.getSessionMappingByCoworkSessionId(sessionId);
      return { success: true, remoteManaged: !!mapping };
    } catch (error) {
      return {
        success: false,
        remoteManaged: false,
        error: error instanceof Error ? error.message : 'Failed to check remote managed session',
      };
    }
  });

  ipcMain.handle(
    'cowork:session:list',
    async (_event, options?: { limit?: number; offset?: number; agentId?: string; searchQuery?: string; includeSubagentChildren?: boolean }) => {
      try {
        const limit = options?.limit ?? COWORK_SESSION_PAGE_SIZE;
        const offset = options?.offset ?? 0;
        const agentId = options?.agentId;
        const searchQuery = options?.searchQuery?.trim() ?? '';
        const store = getCoworkStore();
        const startedAt = searchQuery ? Date.now() : 0;
        // includeSubagentChildren 只给 library 历史回填（逐页遍历全部会话抽产物）；
        // 搜索是展示口径，永远不带它。详见 coworkStore 的 VISIBLE_SESSION_PREDICATE。
        const sessions = searchQuery
          ? store.searchSessions({ query: searchQuery, limit, offset, agentId })
          : store.listSessions(limit, offset, agentId, {
            includeSubagentChildren: options?.includeSubagentChildren,
          });
        const total = searchQuery
          ? store.countSearchSessions({ query: searchQuery, agentId })
          : store.countSessions(agentId);
        if (searchQuery) {
          console.debug(
            `[CoworkIPC] searched sessions; query length ${searchQuery.length}, returned ${sessions.length} of ${total} from offset ${offset} in ${Date.now() - startedAt}ms.`,
          );
        }
        return { success: true, sessions, hasMore: offset + sessions.length < total };
      } catch (error) {
        console.error('[CoworkIPC] failed to list sessions:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list sessions',
        };
      }
    },
  );

  /**
   * Expand a composed direct-replay user message back into per-turn bubbles.
   *
   * When a direct-channel (cold-start) exchange is promoted into an engine
   * session, the replay prompt is stored as ONE user message
   * ("<newPrompt>\n\n<MARKER>\n用户：…\n助手：…"). The engine needs that
   * composed form, but the transcript UI must show the original exchange as
   * separate bubbles (2026-09-14: users saw their history collapse into a
   * quoted blob). This splits the stored message back into:
   *   user: <newPrompt> (the turn that triggered promotion)
   *   user/assistant: each replayed line as its own bubble.
   * Non-matching pages pass through untouched.
   */
  const expandDirectReplayMessages = (
    messages: CoworkMessage[],
    loadExistingMessages?: () => CoworkMessage[],
  ): CoworkMessage[] => {
    // 直连会话现在会先落库（2026-09-15），所以重放的转录行在库里往往已经有对应的
    // 原始消息 —— 展开时按 role+content 指纹跳过已经存在的那一份，否则交接之后
    // 整段历史会出现两遍。惰性求值：只有真的遇到组合消息才去查库。
    let existingFingerprints: Set<string> | null = null;
    const fingerprintsOfExistingMessages = (): Set<string> => {
      if (!existingFingerprints) {
        existingFingerprints = new Set(
          (loadExistingMessages?.() ?? [])
            .filter(existing => !existing.metadata?.replayedFromDirect)
            .map(existing => `${existing.type}\u0000${existing.content ?? ''}`),
        );
      }
      return existingFingerprints;
    };
    const expanded: CoworkMessage[] = [];
    for (const message of messages) {
      if (
        message.type === 'user'
        && typeof message.content === 'string'
        && message.content.includes(DIRECT_REPLAY_PROMPT_MARKER)
      ) {
        const markerIdx = message.content.indexOf(DIRECT_REPLAY_PROMPT_MARKER);
        const newPrompt = message.content.slice(0, markerIdx).trim();
        const historyBlock = message.content.slice(markerIdx + DIRECT_REPLAY_PROMPT_MARKER.length);
        // Conversation order: the replayed history happened BEFORE the new
        // prompt, so bubbles go history-lines first, new prompt last — matching
        // how the exchange actually unfolded (2026-09-14 order fix: newPrompt
        // used to be pushed first, landing the newest turn above its history).
        let lineIdx = 0;
        for (const rawLine of historyBlock.split('\n')) {
          const line = rawLine.trim();
          if (!line) continue;
          const userMatch = line.startsWith('用户：') ? line.slice(3).trim() : null;
          const assistantMatch = line.startsWith('助手：') ? line.slice(3).trim() : null;
          const role = userMatch !== null ? 'user' : (assistantMatch !== null ? 'assistant' : null);
          const text = userMatch ?? assistantMatch;
          if (role && text) {
            if (fingerprintsOfExistingMessages().has(`${role}\u0000${text}`)) continue;
            expanded.push({
              id: `${message.id}-replay-${lineIdx}`,
              type: role as CoworkMessage['type'],
              content: text,
              // Keep the bubbles inside the same turn: base timestamp minus
              // remaining count so ordering stays stable without DB changes.
              timestamp: message.timestamp - 1000 + lineIdx,
              metadata: { replayedFromDirect: true },
            });
            lineIdx += 1;
          }
        }
        if (newPrompt) {
          expanded.push({ ...message, content: newPrompt });
        }
        continue;
      }
      expanded.push(message);
    }
    return expanded;
  };

  ipcMain.handle(
    'cowork:session:getMessages',
    async (_event, options: { sessionId: string; limit?: number; offset?: number }) => {
      try {
        const { sessionId, limit = COWORK_MESSAGE_PAGE_SIZE, offset = 0 } = options;
        if (!isSessionAccessibleForCurrentAccount(sessionId)) {
          console.warn('[CoworkIPC] session:getMessages rejected a session that belongs to another account.');
          return { success: false, error: 'Session not found' };
        }
        const store = getCoworkStore();
        const total = store.countSessionMessages(sessionId);
        const messages = expandDirectReplayMessages(
          store.getPagedSessionMessages(sessionId, limit, offset),
          () => (total > 0 ? store.getPagedSessionMessages(sessionId, total, 0) : []),
        );
        console.log(
          `[CoworkIPC] loaded message page for session ${sessionId}; returned ${messages.length} of ${total} messages from offset ${offset} with limit ${limit}.`,
        );
        return { success: true, messages, offset, total };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to get session messages',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.GetSessionMessageRailIndex, async (_event, sessionId: string) => {
    try {
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return { success: false, error: 'Session not found' };
      }
      const store = getCoworkStore();
      const items = store.getSessionMessageRailIndex(sessionId);
      console.log(
        `[CoworkIPC] loaded message rail index for session ${sessionId}; returned ${items.length} items.`,
      );
      return { success: true, items };
    } catch (error) {
      console.error('[CoworkIPC] failed to load message rail index:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session message rail index',
      };
    }
  });

  ipcMain.handle('cowork:session:contextUsage', async (_event, sessionId: string) => {
    try {
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return {
          success: false,
          error: 'Session not found',
          reason: CoworkContextUsageFailureReason.GatewayError,
        };
      }
      const usage = await getCoworkEngineRouter().getContextUsage(sessionId);
      return {
        success: true,
        usage,
        source: usage ? CoworkContextUsageSource.Live : CoworkContextUsageSource.Unavailable,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get context usage',
        reason: CoworkContextUsageFailureReason.GatewayError,
      };
    }
  });

  ipcMain.handle('cowork:session:compactContext', async (_event, sessionId: string) => {
    try {
      if (!isSessionAccessibleForCurrentAccount(sessionId)) {
        return { success: false, error: 'Session not found' };
      }
      const result = await getCoworkEngineRouter().compactContext(sessionId);
      return { success: true, ...result };
    } catch (error) {
      console.warn(`[CoworkIPC] manual context compaction failed for session ${sessionId}:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to compact context',
      };
    }
  });

  const resolveAgentWorkspacePath = (agentId: string): string => {
    const stateDir = getOpenClawEngineManager().getStateDir();
    return agentId === AgentId.Main
      ? getMainAgentWorkspacePath(stateDir)
      : path.join(stateDir, `workspace-${agentId}`);
  };

  const resolveExistingAgentWorkspacePath = (agentId?: string): string => {
    const normalizedAgentId = agentId?.trim() || AgentId.Main;
    if (normalizedAgentId !== AgentId.Main && getAgentManager().getAgent(normalizedAgentId) === null) {
      throw new Error(`Agent ${normalizedAgentId} not found`);
    }
    return resolveAgentWorkspacePath(normalizedAgentId);
  };

  registerAgentHandlers({
    getAgentManager,
    getCoworkStore,
    getCoworkEngineRouter,
    getIMGatewayManager,
    resolveAgentWorkspacePath,
    syncOpenClawConfig,
  });

  ipcMain.handle(
    'cowork:session:exportResultImage',
    async (
      event,
      options: {
        rect: { x: number; y: number; width: number; height: number };
        defaultFileName?: string;
      },
    ) => {
      try {
        const { rect, defaultFileName } = options || {};
        const captureRect = normalizeCaptureRect(rect);
        if (!captureRect) {
          return { success: false, error: 'Capture rect is required' };
        }

        const image = await event.sender.capturePage(captureRect);
        return savePngWithDialog(event.sender, image.toPNG(), defaultFileName);
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to export session image',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:captureImageChunk',
    async (
      event,
      options: {
        rect: { x: number; y: number; width: number; height: number };
      },
    ) => {
      try {
        const captureRect = normalizeCaptureRect(options?.rect);
        if (!captureRect) {
          return { success: false, error: 'Capture rect is required' };
        }

        const image = await event.sender.capturePage(captureRect);
        const pngBuffer = image.toPNG();

        return {
          success: true,
          width: captureRect.width,
          height: captureRect.height,
          pngBase64: pngBuffer.toString('base64'),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to capture session image chunk',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:saveResultImage',
    async (
      event,
      options: {
        pngBase64: string;
        defaultFileName?: string;
      },
    ) => {
      try {
        const base64 = typeof options?.pngBase64 === 'string' ? options.pngBase64.trim() : '';
        if (!base64) {
          return { success: false, error: 'Image data is required' };
        }

        const pngBuffer = Buffer.from(base64, 'base64');
        if (pngBuffer.length <= 0) {
          return { success: false, error: 'Invalid image data' };
        }

        return savePngWithDialog(event.sender, pngBuffer, options?.defaultFileName);
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save session image',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:exportText',
    async (
      event,
      options: {
        content: string;
        defaultFileName?: string;
        fileExtension?: string;
      },
    ) => {
      try {
        const content = typeof options?.content === 'string' ? options.content : '';
        if (!content) {
          return { success: false, error: 'Export content is empty' };
        }

        const ext = options?.fileExtension || 'md';
        const filterName = ext === 'json' ? 'JSON' : 'Markdown';
        const defaultName = options?.defaultFileName || `session-export.${ext}`;
        const ownerWindow = BrowserWindow.fromWebContents(event.sender);
        const saveOptions = {
          title: 'Export Session',
          defaultPath: path.join(app.getPath('downloads'), defaultName),
          filters: [{ name: filterName, extensions: [ext] }],
        };
        const saveResult = ownerWindow
          ? await dialog.showSaveDialog(ownerWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);

        if (saveResult.canceled || !saveResult.filePath) {
          return { success: true, canceled: true };
        }

        await fs.promises.writeFile(saveResult.filePath, content, 'utf-8');
        return { success: true, canceled: false, path: saveResult.filePath };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to export session',
        };
      }
    },
  );

  // ── Session diagnostics IPC ────────────────────────────────────────────

  registerSessionDiagnosticsHandlers({
    getDatabase: () => getStore().getDatabase(),
    getAppVersion: () => app.getVersion(),
    getDownloadsPath: () => app.getPath('downloads'),
    isSessionAccessibleForCurrentAccount,
    // Whole-machine logs. Earlier revisions cherry-picked them with per-source
    // date regexes and mtime windows, which silently dropped exactly the
    // evidence a report needs: gateway-connection-diagnostics.log never matched
    // the dated gateway pattern and cowork.log.old was never listed. Retention
    // is each source's own business now (its pruner already enforces it), so the
    // package enumerates what is on disk instead of re-filtering it.
    collectLogEntries: () => {
      const manager = getOpenClawEngineManager();
      // The engine's stdout log can sit in the drive-root tmp (the historical
      // preference) or in the system temp dir. Taking whichever "preferred" dir
      // exists first loses the real log whenever a stale root dir survives — on
      // this machine D:\tmp\openclaw holds a lone June file while the live log
      // is under %TEMP%. Scan both; the slugs keep same-named files apart.
      const systemTempLogDir = path.join(os.tmpdir(), 'openclaw');
      const runtimeLogDirs = Array.from(new Set(
        [manager.getOpenClawDailyLogDir(), systemTempLogDir]
          .filter((dir): dir is string => Boolean(dir)),
      ));

      const specs: LogSourceSpec[] = [
        { kind: 'dir', source: 'app', dir: path.dirname(getLogFilePath()) },
        { kind: 'dir', source: 'engine', dir: path.dirname(manager.getGatewayLogPath()) },
        ...runtimeLogDirs.map((dir, index) => ({
          kind: 'dir' as const,
          source: index === 0 ? 'engine-runtime' : 'engine-runtime-sys-tmp',
          dir,
        })),
        { kind: 'dir', source: 'computer-use', dir: getComputerUseLogDir() },
      ];

      if (process.platform === 'win32') {
        for (const dirName of Array.from(new Set([APP_NAME, 'NextWork', 'NextWorkTest', 'LobsterAI']))) {
          specs.push({
            kind: 'file',
            source: 'install',
            archiveName: `logs/install/${dirName}-install-timing.log`,
            filePath: path.join(app.getPath('appData'), dirName, 'install-timing.log'),
          });
        }
      }

      return collectMachineLogEntries(specs);
    },
    // Raw engine-side evidence (transcript_events, trajectories, transcript
    // files) plus the app tables the conversation rail never shows. The package
    // used to carry only cowork_messages, so "what the model actually received"
    // could not be proven from a report at all.
    collectEvidence: (session) => {
      const engine = collectEngineEvidence({
        stateDir: getOpenClawEngineManager().getStateDir(),
        agentId: session.agent_id || 'main',
        coworkSessionId: session.id,
        persistedSessionKey: session.claude_session_id,
      });
      const appSide = collectAppEvidence({
        db: getStore().getDatabase(),
        userDataPath: app.getPath('userData'),
        sessionId: session.id,
      });
      // 环境证据与会话无关（整机一份），但正是它解释得了「会话里只有一句
      // 凭证同步失败」的那类故障 —— 见 environment.ts 的文件头注释。
      // 引擎根目录与 config 路径由 engineManager 解析（它已经处理了 packaged 的
      // resources/cfmind、dev 的 vendor 软链，以及 Win32 命名空间路径的拒收），
      // 这里不另起一套；拿不到就如实写进包，不阻断导出。
      const engineManager = getOpenClawEngineManager();
      const environment = collectEnvironmentEvidence({
        runtimeRoot: engineManager.getRuntimeRoot(),
        configPath: engineManager.getConfigPath(),
      });
      return {
        entries: [...engine.entries, ...appSide.entries, ...environment.entries],
        sections: [...engine.sections, ...appSide.sections, ...environment.sections],
      };
    },
  });

  // ── Subagent tracking IPC ──────────────────────────────────────────────

  registerCoworkSubagentHandlers({
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
    getCoworkEngineRouter,
    isSessionAccessibleForCurrentAccount,
  });

  ipcMain.handle('cowork:media:cancel', async (_event, taskId: string) => {
    try {
      const trackedTask = pendingMediaTasks.get(taskId);
      if (trackedTask?.backendKind === 'newapi-video') {
        return { success: false, message: 'Direct NewAPI video tasks currently do not support cancel.' };
      }
      const serverBaseUrl = getAppBackendBaseUrl();
      const resp = await fetchWithAuth(`${serverBaseUrl}/api/media/videos/tasks/${taskId}/cancel`, { method: 'POST' });
      const body = await resp.json() as { code: number; message?: string };
      if (body.code === 0) {
        return { success: true };
      }
      const msg = body.message || '';
      if (msg.includes('409') || msg.includes('running') || msg.includes('Conflict')) {
        return { success: false, message: 'Task is already running and cannot be cancelled.' };
      }
      return { success: false, message: msg || 'Cancel failed' };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : 'Cancel failed' };
    }
  });

  ipcMain.handle('cowork:permission:respond', async (_event, options: {
    requestId: string;
    result: PermissionResult;
  }) => {
    try {
      // Dual-dispatch pattern: permission responses arrive through one IPC channel
      // but may target either of two independent subsystems.
      //
      // - resolveAskUser() handles AskUserQuestion plugin requests routed through
      //   the McpBridgeServer HTTP callback. It is a no-op when the requestId does
      //   not match a pending bridge request (i.e. for normal SDK permission requests).
      //
      // - respondToPermission() handles standard Claude Agent SDK permission requests
      //   managed by the CoworkEngineRouter. It is a no-op when the requestId does
      //   not match a pending SDK permission (i.e. for bridge plugin requests).
      //
      // Both calls are safe to invoke unconditionally; exactly one will match.

        // AskUserQuestion plugin responses go to the bridge server, not the runtime
        if (options.requestId) {
          const result = options.result;
          const askUserResponse: AskUserResponse = {
            behavior: result.behavior === 'allow' ? 'allow' : 'deny',
            answers:
              result.behavior === 'allow' &&
              result.updatedInput &&
              typeof result.updatedInput === 'object'
                ? ((result.updatedInput as Record<string, unknown>).answers as
                    | Record<string, string>
                    | undefined)
                : undefined,
          };
          getMcpRuntime().resolveAskUser(options.requestId, askUserResponse);
        }

        const runtime = getCoworkEngineRouter();
        await runtime.respondToPermission(options.requestId, options.result);
        // Close the desktop notification for this request regardless of which
        // subsystem handled it (runtime approvals emit permissionResolved on
        // their own; AskUserQuestion bridge requests do not).
        getDesktopNotificationManager().handlePermissionResolved(options.requestId);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to respond to permission',
        };
      }
    },
  );

  ipcMain.handle('cowork:config:get', async () => {
    try {
      const config = getCoworkStore().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get config',
      };
    }
  });

  /**
   * 主 agent **新建对话**将使用的默认工作目录（2026-11-28 用户拍板）：上次工作目录
   * （最近有动静的主 agent 对话的 cwd）还在就返回它；已被删除则返回默认 project 目录。
   * 给首页回显用——让「显示的目录」与 cowork:session:start 实际落库的 cwd 同源。
   *
   * 只读，不建目录、不改库：谁都不会被这条查询改写。
   */
  ipcMain.handle(CoworkIpcChannel.ResolveNewSessionWorkingDirectory, async () => {
    try {
      const resolved = resolveNewMainAgentSessionWorkingDirectory({ agentId: AgentId.Main });
      const defaultProjectDirectory = resolveDefaultProjectDirectory();
      return {
        success: true,
        workingDirectory: resolved?.workingDirectory || defaultProjectDirectory,
        defaultProjectDirectory,
        fellBackToDefaultProject: resolved?.fellBackToDefaultProject ?? true,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to resolve the working directory',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.TempStorageUsage, async () => {
    try {
      const preview = await getCoworkTempJanitor().preview();
      return { success: true, ...preview };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to measure temp storage',
      };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.TempStorageClean,
    async (_event, options?: { cwds?: string[] }) => {
      try {
        const selectedCwds = Array.isArray(options?.cwds)
          ? options.cwds.filter((cwd): cwd is string => typeof cwd === 'string' && cwd.trim() !== '')
          : undefined;
        const summary = await getCoworkTempJanitor().clean(selectedCwds);
        return { success: true, ...summary };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to clean temp storage',
        };
      }
    },
  );

  ipcMain.handle(OpenClawSessionPolicyIpc.Get, async () => {
    try {
      const config = loadOpenClawSessionPolicyConfig(getStore());
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw session policy',
      };
    }
  });

  ipcMain.handle(OpenClawSessionPolicyIpc.Set, async (_event, config: unknown) => {
    try {
      const saved = saveOpenClawSessionPolicyConfig(getStore(), config);
      // Persist first and let the caller decide when to perform a unified sync/restart.
      await syncOpenClawConfig({
        reason: 'session-policy-updated',
        restartGatewayIfRunning: false,
      });
      return { success: true, config: saved };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save OpenClaw session policy',
      };
    }
  });

  ipcMain.handle(OpenClawSessionIpc.Patch, async (_event, input: unknown) => {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Invalid OpenClaw session patch input.');
      }

      const request = input as { sessionId?: unknown; patch?: unknown };
      const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
      if (!sessionId) {
        throw new Error('Session ID is required.');
      }

      const patch = sanitizeOpenClawSessionPatch(request.patch);
      if (patch.model) {
        patch.model = normalizeOpenClawModelRef(patch.model);
        const lobsteraiServerModelId = getLobsteraiServerModelIdFromRef(patch.model);
        if (lobsteraiServerModelId && !openClawConfigHasServerModels([lobsteraiServerModelId])) {
          const refreshedModels = await fetchTextServerModelMetadata();
          if (refreshedModels.length > 0) {
            updateServerModelMetadata(refreshedModels);
          }
          console.log(
            `[OpenClawSessionPatch] restoring missing server model ${lobsteraiServerModelId} before patching session ${sessionId}.`,
          );
          const syncResult = await syncOpenClawConfig({
            reason: `session-patch-model-restored:${lobsteraiServerModelId}`,
            restartGatewayIfRunning: false,
          });
          if (!syncResult.success) {
            console.warn(
              `[OpenClawSessionPatch] failed to restore server model ${lobsteraiServerModelId} before session patch:`,
              syncResult.error,
            );
          }
        }
      }
      // 开关拨回 auto/切模型撞上引擎配置重启（deferred 重启只挑空闲时机，用户
      // 点开关恰恰是"空闲"）：有界等待重启完成再 patch，而不是立刻报
      // "applying MCP configuration" 让用户重试。
      const pendingConfigApply = await waitOrRejectForSessionPatch();
      if (pendingConfigApply) {
        throw new Error(pendingConfigApply.message || 'OpenClaw is applying model configuration. Please try again shortly.');
      }
      const runtime = getCoworkEngineRouter();
      let patchResult;
      try {
        patchResult = await runtime.patchSession(sessionId, patch);
      } catch (error) {
        const lobsteraiServerModelId = patch.model
          ? getLobsteraiServerModelIdFromRef(patch.model)
          : '';
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (
          lobsteraiServerModelId
          && errorMessage.includes('model not allowed')
        ) {
          const refreshedModels = await fetchTextServerModelMetadata();
          if (refreshedModels.length > 0) {
            updateServerModelMetadata(refreshedModels);
          }
          console.warn(
            `[OpenClawSessionPatch] session patch rejected for ${lobsteraiServerModelId}; re-syncing config and retrying once.`,
          );
          const syncResult = await syncOpenClawConfig({
            reason: `session-patch-model-retry:${lobsteraiServerModelId}`,
            restartGatewayIfRunning: false,
          });
          if (syncResult.success) {
            patchResult = await runtime.patchSession(sessionId, patch);
          } else {
            console.warn(
              `[OpenClawSessionPatch] retry sync failed for ${lobsteraiServerModelId}:`,
              syncResult.error,
            );
            throw error;
          }
        } else {
          throw error;
        }
      }

      if (patch.model !== undefined) {
        const modelOverride =
          patchResult && typeof patchResult.modelOverride === 'string'
            ? patchResult.modelOverride
            : patch.model ?? '';
        getCoworkStore().updateSession(
          sessionId,
          {
            modelOverride,
          },
          { touchUpdatedAt: false },
        );
      }

      const session = getCoworkStore().getSession(sessionId);
      if (!session) {
        throw new Error(`Session ${sessionId} not found`);
      }

      return {
        success: true,
        session,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to patch OpenClaw session',
      };
    }
  });

  registerMemoryIpcHandlers(ipcMain, memoryService, () => {
    const filePath = resolveMemoryFilePath(getMainAgentWorkspacePath(getOpenClawEngineManager().getStateDir()));
    migrateSqliteToMemoryMd(filePath, {
      isMigrationDone: () => getStore().get<string>('openclawMemory.migration.v1.completed') === '1',
      markMigrationDone: () => getStore().set('openclawMemory.migration.v1.completed', '1'),
      getActiveMemoryTexts: () => {
        const texts: string[] = [];
        for (let offset = 0; ; offset += 200) {
          const entries = getCoworkStore().listUserMemories({ status: 'all', includeDeleted: false, limit: 200, offset });
          texts.push(...entries.map(entry => entry.text));
          if (entries.length < 200) break;
        }
        return texts;
      },
    });
  });
  // ── Dreaming content display ──────────────────────────────────────────
  ipcMain.handle('cowork:dreaming:status', async () => {
    try {
      const gwClient = openClawRuntimeAdapter?.getGatewayClient();
      if (!gwClient) {
        return { success: false, error: 'Gateway client not available' };
      }
      const result = await gwClient.request<Record<string, unknown>>(
        'doctor.memory.status',
        {},
        { timeoutMs: 10_000 },
      );
      const dreaming = (result as any)?.dreaming;
      if (!dreaming) {
        return { success: true, data: null };
      }
      return { success: true, data: dreaming };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch dreaming status',
      };
    }
  });
  ipcMain.handle('cowork:dreaming:diary', async () => {
    try {
      const gwClient = openClawRuntimeAdapter?.getGatewayClient();
      if (!gwClient) {
        return { success: false, error: 'Gateway client not available' };
      }
      const result = await gwClient.request<Record<string, unknown>>(
        'doctor.memory.dreamDiary',
        {},
        { timeoutMs: 10_000 },
      );
      return { success: true, data: result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch dream diary',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.BootstrapRead, async (
    _event,
    filename: string,
    options?: { agentId?: string },
  ) => {
    try {
      const workspace = resolveExistingAgentWorkspacePath(options?.agentId);
      const content = readBootstrapFile(workspace, filename);
      return { success: true, content };
    } catch (error) {
      return {
        success: false,
        content: '',
        error: error instanceof Error ? error.message : 'Failed to read bootstrap file',
      };
    }
  });
  ipcMain.handle(CoworkIpcChannel.BootstrapWrite, async (
    _event,
    filename: string,
    content: string,
    options?: { agentId?: string },
  ) => {
    try {
      const workspace = resolveExistingAgentWorkspacePath(options?.agentId);
      writeBootstrapFile(workspace, filename, content);
      syncOpenClawConfig({ reason: 'bootstrap-updated' }).catch(err => {
        console.error('[OpenClaw] config sync after bootstrap-updated failed:', err);
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to write bootstrap file',
      };
    }
  });

  const VALID_EMBEDDING_PROVIDERS = [
    'local',
    'openai',
    'gemini',
    'voyage',
    'mistral',
    'ollama',
  ] as const;

  function normalizeEmbeddingConfig(config: {
    embeddingEnabled?: boolean;
    embeddingProvider?: string;
    embeddingModel?: string;
    embeddingLocalModelPath?: string;
    embeddingVectorWeight?: number;
    embeddingRemoteBaseUrl?: string;
    embeddingRemoteApiKey?: string;
  }) {
    return {
      embeddingEnabled:
        typeof config.embeddingEnabled === 'boolean' ? config.embeddingEnabled : undefined,
      embeddingProvider:
        typeof config.embeddingProvider === 'string' &&
        (VALID_EMBEDDING_PROVIDERS as readonly string[]).includes(config.embeddingProvider)
          ? config.embeddingProvider
          : undefined,
      embeddingModel:
        typeof config.embeddingModel === 'string' ? config.embeddingModel.trim() : undefined,
      embeddingLocalModelPath:
        typeof config.embeddingLocalModelPath === 'string'
          ? config.embeddingLocalModelPath.trim()
          : undefined,
      embeddingVectorWeight:
        typeof config.embeddingVectorWeight === 'number' &&
        Number.isFinite(config.embeddingVectorWeight)
          ? Math.max(0, Math.min(1, config.embeddingVectorWeight))
          : undefined,
      embeddingRemoteBaseUrl:
        typeof config.embeddingRemoteBaseUrl === 'string'
          ? config.embeddingRemoteBaseUrl.trim()
          : undefined,
      embeddingRemoteApiKey:
        typeof config.embeddingRemoteApiKey === 'string'
          ? config.embeddingRemoteApiKey.trim()
          : undefined,
    };
  }

  ipcMain.handle('cowork:config:set', async (_event, config: {
    workingDirectory?: string;
    executionMode?: 'auto' | 'local' | 'sandbox';
    agentEngine?: CoworkAgentEngine;
    memoryEnabled?: boolean;
    memoryImplicitUpdateEnabled?: boolean;
    memoryLlmJudgeEnabled?: boolean;
    memoryGuardLevel?: 'strict' | 'standard' | 'relaxed';
    memoryUserMemoriesMaxItems?: number;
    skipMissedJobs?: boolean;
    openClawHeartbeatEnabled?: boolean;
    embeddingEnabled?: boolean;
    embeddingProvider?: string;
    embeddingModel?: string;
    embeddingLocalModelPath?: string;
    embeddingVectorWeight?: number;
    embeddingRemoteBaseUrl?: string;
    embeddingRemoteApiKey?: string;
  }) => {
    try {
      // 护栏(2026-11-13 杜英含事故):全局工作目录禁止落在程序安装目录内,
      // 否则版本更新时安装器整树替换会把嵌套的工作目录一并卷走。
      if (config.workingDirectory !== undefined && isInsideInstallDirectory(config.workingDirectory)) {
        return { success: false, error: WORK_DIR_INSIDE_INSTALL_DIR_MESSAGE };
      }
      const normalizedExecutionMode =
        config.executionMode && String(config.executionMode) === 'container'
          ? 'local'
          : config.executionMode;
      const normalizedAgentEngine = config.agentEngine === 'openclaw'
        ? 'openclaw'
        : undefined;
      const normalizedMemoryEnabled = typeof config.memoryEnabled === 'boolean'
        ? config.memoryEnabled
        : undefined;
      const normalizedMemoryImplicitUpdateEnabled = typeof config.memoryImplicitUpdateEnabled === 'boolean'
        ? config.memoryImplicitUpdateEnabled
        : undefined;
      const normalizedMemoryLlmJudgeEnabled = typeof config.memoryLlmJudgeEnabled === 'boolean'
        ? config.memoryLlmJudgeEnabled
        : undefined;
      const normalizedMemoryGuardLevel = config.memoryGuardLevel === 'strict'
        || config.memoryGuardLevel === 'standard'
        || config.memoryGuardLevel === 'relaxed'
        ? config.memoryGuardLevel
        : undefined;
      const normalizedMemoryUserMemoriesMaxItems =
        typeof config.memoryUserMemoriesMaxItems === 'number' && Number.isFinite(config.memoryUserMemoriesMaxItems)
          ? Math.max(
            MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
            Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(config.memoryUserMemoriesMaxItems)),
          )
          : undefined;
      const normalizedSkipMissedJobs = typeof config.skipMissedJobs === 'boolean'
        ? config.skipMissedJobs
        : undefined;
      const normalizedOpenClawHeartbeatEnabled = typeof config.openClawHeartbeatEnabled === 'boolean'
        ? config.openClawHeartbeatEnabled
        : undefined;
      const normalizedEmbedding = normalizeEmbeddingConfig(config);
      const normalizedConfig: Parameters<CoworkStore['setConfig']>[0] = {
        ...config,
        executionMode: normalizedExecutionMode,
        agentEngine: normalizedAgentEngine,
        memoryEnabled: normalizedMemoryEnabled,
        memoryImplicitUpdateEnabled: normalizedMemoryImplicitUpdateEnabled,
        memoryLlmJudgeEnabled: normalizedMemoryLlmJudgeEnabled,
        memoryGuardLevel: normalizedMemoryGuardLevel,
        memoryUserMemoriesMaxItems: normalizedMemoryUserMemoriesMaxItems,
        skipMissedJobs: normalizedSkipMissedJobs,
        openClawHeartbeatEnabled: normalizedOpenClawHeartbeatEnabled,
        ...normalizedEmbedding,
      };
      const previousConfig = getCoworkStore().getConfig();
      const previousWorkingDir = previousConfig.workingDirectory;
      getCoworkStore().setConfig(normalizedConfig);
      if (normalizedConfig.workingDirectory !== undefined && normalizedConfig.workingDirectory !== previousWorkingDir) {
        getSkillManager().handleWorkingDirectoryChange();
        // Main agent workspace is decoupled from workingDirectory — no MEMORY.md
        // or IDENTITY.md sync needed here. The workspace is always at
        // {STATE_DIR}/workspace-main/ regardless of the user's working directory.
      }

      const nextConfig = getCoworkStore().getConfig();
      const impactDecision = classifyCoworkConfigChange(previousConfig, nextConfig);
      if (
        normalizedConfig.openClawHeartbeatEnabled !== undefined
        && previousConfig.openClawHeartbeatEnabled !== nextConfig.openClawHeartbeatEnabled
      ) {
        console.log(
          `[Cowork] OpenClaw heartbeat setting changed: enabled=${nextConfig.openClawHeartbeatEnabled}, previous=${previousConfig.openClawHeartbeatEnabled}, impact=${impactDecision.impact}`,
        );
      }
      if (impactDecision.impact !== OpenClawConfigImpact.None) {
        const syncResult = await syncOpenClawConfig({
          reason: 'cowork-config-change',
          restartGatewayIfRunning: impactDecision.impact === OpenClawConfigImpact.Restart,
        });
        if (!syncResult.success && nextConfig.agentEngine === 'openclaw') {
          return {
            success: false,
            code: ENGINE_NOT_READY_CODE,
            error: syncResult.error || 'OpenClaw config sync failed.',
            engineStatus: syncResult.status || getOpenClawEngineManager().getStatus(),
          };
        }
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set config',
      };
    }
  });

  // ==================== Plugin Management IPC Handlers ====================

  registerPluginHandlers({ getCoworkStore, syncOpenClawConfig });

  // ==================== Scheduled Task IPC Handlers (OpenClaw) ====================

  initCronJobServiceManager({
    appDataName: path.basename(app.getPath('userData')),
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
    // dropped-run / 台账 kv 的 SQLite 句柄。惰性求值：发生在运行期，store 那时
    // 早已初始化；万一早于 initStore 的极端竞态，兜成 null 走既有「台账不可用」
    // 告警，不让异常炸穿轮询链。
    getLedgerDb: () => {
      try {
        return getStore().getDatabase();
      } catch {
        return null;
      }
    },
    /**
     * 限流重试额度用尽 → 往该任务的会话里补一条「建议换模型」的提示。
     *
     * 2026-10-19 用户拍板：「先自动重试 3 次，失败再友好提示」，提示要「说清状况 +
     * 建议换模型」。为什么不换模型见 CronJobServiceDeps.onRateLimitRetriesExhausted。
     *
     * 钩子本身同步、按契约不许抛（它在 15s 轮询的尾段被调用）；adapter 那侧自己
     * 找不到会话（IM 播报的任务、本地会话已回收）时静默跳过，这里不必兜。
     */
    onRateLimitRetriesExhausted: ({ jobId }) => {
      openClawRuntimeAdapter.surfaceCronRateLimitRetriesExhausted(jobId);
    },
    /**
     * BUG-004（2026-11-03）：超时失败 → 同模型自动重跑（用户拍板「定时任务超时自动
     * 重试 3 次，还是不行就停止，并记录报错内容」）。**不换模型、不刷目录**：超时与
     * 模型配置无关，换掉用户钉的模型等于替用户改配置；重跑本身就是处置（超时常见
     * 成因是当轮卡死/上游抖动）。
     * 「停止」的语义与限流那条一致：任务不禁用，下一个调度周期照常。
     */
    onRunTimeoutFailure: async ({ jobId, attempt }) => {
      try {
        await getCronJobService().runJob(jobId);
        console.log(
          `[CronJobService] auto-retried job ${jobId} after a timeout failure (attempt ${attempt}).`,
        );
        return true;
      } catch (error) {
        console.warn(`[CronJobService] timeout auto retry failed for job ${jobId}:`, error);
        return false;
      }
    },
    /**
     * 超时重试额度用尽 → 往该任务的会话里补一条结论（adapter 侧找不到会话时静默
     * 跳过，同限流那条的取舍）。同步、不许抛（15s 轮询尾段调用）。
     */
    onTimeoutRetriesExhausted: ({ jobId }) => {
      openClawRuntimeAdapter.surfaceCronTimeoutRetriesExhausted(jobId);
    },
    /**
     * [2026-11-16] Auto 兜底介入（连续失败 3 次 → 从下一轮起自动换模型跑）→
     * 往该任务的会话里补一条中性提示。同步、不许抛（轮询尾段调用；adapter 侧
     * 找不到会话时静默跳过，取舍与超时那条相同）。
     */
    onAutoFallbackEngaged: ({ jobId, errorCount }) => {
      openClawRuntimeAdapter.surfaceCronAutoFallbackEngaged(jobId, errorCount);
    },
    /**
     * [2026-11-24] Auto 兜底恢复受阻（原模型已不在引擎 allowlist，任务留在 Auto
     * 继续跑）→ 往该任务的会话里补一条「请重新选模型」提示。同步、不许抛（同上）。
     */
    onAutoFallbackRestoreBlocked: ({ jobId, originalModel }) => {
      openClawRuntimeAdapter.surfaceCronAutoFallbackModelUnavailable(jobId, originalModel);
    },
    /**
     * [2026-11-24] 恢复前预检：读引擎 openclaw.json 的
     * agents.defaults.modelPolicy.allow（正是秒拒 cron run 的那道闸），判断
     * 原模型是否仍在白名单。保守口径见 openClawModelAllowedByEnginePolicy。
     */
    isModelAllowedByEngine: modelRef => openClawModelAllowedByEnginePolicy(modelRef),
    /**
     * [2026-11-25] 发起前预检拦截（runJob 的所有来路共用：手动运行 / 超时重试 /
     * 空产出补跑）：任务钉的模型确定已不在**服务端模型目录**（口径：以后端
     * modellist 为准，不以 NewAPI 通道行为为准）→ run 不发给引擎，经这里往任务
     * 会话补一条「模型已不可用」提示条。同步、不许抛（service 侧已兜异常）。
     */
    onPinnedModelUnavailableRunBlocked: ({ jobId, model }) => {
      openClawRuntimeAdapter.surfaceCronModelUnavailableBlocked(jobId, model);
    },
    /**
     * [2026-11-16] Auto 兜底也没救回来（6 连败，任务开关已拨到关闭）→ 往会话里
     * 补一条结论。
     * [2026-11-26 用户拍板撤销] 结论播报不再进对话流：它是状态提示、不是报错，
     * 对话里只留当轮真实失败原文；结论由详情页黄条承担。钩子保留但不再接线，
     * 见 openclawRuntimeAdapter 同日期注释。
     */
    /**
     * [2026-11-09] 重启后丢播报对账：应用退出/重启打断的那轮 cron run，失败事件
     * 由引擎 startup repair 在 bootstrap 阶段 emit —— 早于 ws 握手，跨重启必丢。
     * job.state 拉得到（详情页/运行历史有失败行），会话转录推不到。这里把
     * 轮询观察到的该类失败交给 adapter 对账补落条（五层幂等闸，见
     * reconcileUnsurfacedInterruptedCronRun 的注释）。同步、不许抛（与限流那条
     * 同纪律，钩子侧自己已兜异常）。
     */
    onInterruptedRunUnsurfaced: ({ jobId, lastRunAtMs }) => {
      openClawRuntimeAdapter.reconcileUnsurfacedInterruptedCronRun(jobId, lastRunAtMs);
    },
    // 列表的本地快照（2026-09-27）：引擎冷启要 20~30s，这段时间定时任务页只能显示
    // 「服务正在启动...」，而用户对这块的预期是"打开就有"。存一份上次读到的列表，
    // 引擎没就绪时先显示它，gateway client 连上后由轮询刷新覆盖。
    taskSnapshot: {
      // 键沿用历史格式（后缀原本是账号桶，现在恒为 local），免得已有快照读不到。
      load: () => getStore().get<ScheduledTask[]>('scheduled_tasks_snapshot:local') ?? null,
      save: tasks => getStore().set('scheduled_tasks_snapshot:local', tasks),
    },
    // BUG-007：运行历史「模型列」为空时（引擎 entry 缺 model 的重试/恢复轮）从本地
    // 会话消息按时间窗回填，纯显示层补齐。窗口容差在 CronJobService 侧定。
    getSessionModelForRun: ({ sessionId, startedAtMs, finishedAtMs }) =>
      openClawRuntimeAdapter.getCronRunModelFromSessionWindow(sessionId, startedAtMs, finishedAtMs),
    // [2026-11-16] 空产出补跑已接管的主轮 runId：运行历史把「已完成但零产出」
    // 的主轮滤掉，补跑轮是这轮任务的交付行（用户拍板「没返回结果重试的应合并」）。
    getCronEmptyRunSupersededRunIds: () =>
      openClawRuntimeAdapter.getCronEmptyRunSupersededRunIds(),
  });
  initScheduledTaskHelpers({
    getIMGatewayManager: () => ({
      getConfig: () => getIMGatewayManager().getConfig() as unknown as Record<string, unknown>,
    }),
  });
  const scheduledTaskHandlerDeps = {
    getCronJobService,
    getIMGatewayManager: () => ({
      getIMStore: () => ({
        getSessionMapping: (conversationId: string, platform: string) =>
          getIMGatewayManager()
            .getIMStore()
            .getSessionMapping(conversationId, platform as Platform),
        getIMSettings: () => getIMGatewayManager().getIMStore().getIMSettings(),
        listSessionMappings: (platform: string, accountId?: string) =>
          getIMGatewayManager()
            .getIMStore()
            .listSessionMappings(platform as Platform, accountId)
            .map(mapping => ({
              ...mapping,
              lastActiveAt: String(mapping.lastActiveAt),
            })),
        // 渠道消失降级的三条探测（见 handlers 的 isPlatformStillDeliverable）。
        // 不透传 = 降级永远判不了 = 删掉机器人后任务照旧带 announce 靶标，
        // 到点被引擎拒绝（delivery.channel is not configured）。2026-11-03 补。
        countInstancesForPlatform: (platform: Platform) =>
          getIMGatewayManager().getIMStore().countInstancesForPlatform(platform),
        getWeixinConfig: () => getIMGatewayManager().getIMStore().getWeixinConfig(),
        getNeteaseBeeChanConfig: () =>
          getIMGatewayManager().getIMStore().getNeteaseBeeChanConfig(),
        // BUG-008：账号级反查——job 绑的机器人被删后（平台还剩其他实例时
        // 平台级判「可投递」救不了它）降级为普通定时任务。2026-11-03 补。
        hasInstanceForAccountKey: (platform: Platform, accountKey: string) =>
          getIMGatewayManager().getIMStore().hasInstanceForAccountKey(platform, accountKey),
      }),
      primeConversationReplyRoute: (
        platform: string,
        conversationId: string,
        coworkSessionId: string,
      ) =>
        getIMGatewayManager().primeConversationReplyRoute(
          platform as Platform,
          conversationId,
          coworkSessionId,
        ),
    }),
    getOpenClawRuntimeAdapter: () => openClawRuntimeAdapter,
    getCoworkSessionTitle: (sessionId: string) =>
      getCoworkStore().getSession(sessionId, 0)?.title ?? null,
    /**
     * 定时任务改名后回写它名下那些 "[定时] xxx" 会话的标题 —— 判据与保护（只改
     * 自动标题，不覆盖用户手动重命名过的）在 handlers 的
     * syncScheduledTaskSessionTitles 里。
     *
     * `touchUpdatedAt: false`：改名不是一次活动，不该把这个会话顶到列表最前面
     *（与 fork 换绑时给旧会话摘前缀同一口径，见上面 CoworkFork 那段）。
     *
     * 写完还要**自己推一次** `cowork:sessions:changed`：这条写入是主进程发起的，
     * 而渲染侧刷新会话列表只有这一个入口（services/cowork.ts 的 onSessionsChanged
     * → loadSessions），发出它的 openclawRuntimeAdapter.notifySessionsChanged 是私有的、
     * 只由引擎事件驱动。不推的话左侧列表要等下一次任务真跑一轮才拉到新名字 ——
     * 2026-10-21 用户实证：第一次改名看起来"成功"（任务刚跑过，顺带刷了），
     * 第二次就一直挂着上一版名字（用户原话「只成功了一次？」）。
     */
    listScheduledTaskSessions: (taskId: string, agentId: string) =>
      getCoworkStore().listScheduledTaskSessions(taskId, agentId),
    updateCoworkSessionTitle: (sessionId: string, title: string) => {
      getCoworkStore().updateSession(sessionId, { title }, { touchUpdatedAt: false });
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
        }
      }
    },
    // 微信换绑对账：读引擎 state 的 openclaw-weixin 账号索引（见 handlers 的
    // repairWeixinReboundDeliveryAccount——2026-11-09 换绑后 cron 投递全灭的根因）。
    getOpenClawEngineStateDir: () => {
      try {
        return getOpenClawEngineManager().getStateDir();
      } catch {
        return null;
      }
    },
  };
  registerScheduledTaskHandlers(scheduledTaskHandlerDeps);

  registerNimQrLoginHandlers({
    startNimQrLogin,
    pollNimQrLogin,
  });

  registerPermissionIpcHandlers({ ipcMain, isDev });

  // ==================== IM Gateway IPC Handlers ====================

  ipcMain.handle('im:config:get', async () => {
    try {
      const config = getIMGatewayManager().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM config',
      };
    }
  });

  // Debounce + serialization for IM config sync requests.
  // A single Settings Save can include many IM edits; they are coalesced into
  // one OpenClaw config sync and at most one gateway restart.
  // The running/pending flags prevent concurrent sync operations from racing:
  // if a sync is in progress when new changes arrive, they are queued and
  // a follow-up sync runs after the current one completes.
  let imConfigSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let imConfigSyncRunning = false;
  let imConfigSyncPending = false;
  let imConfigSyncRestartGatewayIfRunning = false;
  let lastSyncedImOpenClawConfigFingerprint: ImConfigFingerprintSnapshot | null = null;
  const IM_CONFIG_SYNC_DEBOUNCE_MS = 600;
  type IMConfigSyncOptions = {
    restartGatewayIfRunning?: boolean;
  };
  type IMConfigSetOptions = IMConfigSyncOptions & {
    syncGateway?: boolean;
    markRestartOnSave?: boolean;
  };
  type IMConfigSyncResult = {
    success: boolean;
    error?: string;
    pending?: boolean;
  };
  let imConfigRestartOnNextSettingsSave = false;

  const getCurrentImOpenClawConfigFingerprint = (): ImConfigFingerprintSnapshot => {
    return createImConfigFingerprintSnapshot(getIMGatewayManager().getConfig());
  };

  /**
   * IM 配置指纹比对。`full` 决定要不要同步，`runtime`（剔除渠道显示名）决定
   * 要不要重启：只给机器人改个名字不该把整条 gateway 重启一遍（用户侧要等
   * 十几秒）。forceRestart 由调用方按「渠道开关/凭证」等真实生效动作给出。
   */
  const classifyImFingerprintChange = (
    previous: ImConfigFingerprintSnapshot,
    next: ImConfigFingerprintSnapshot,
    options: { forceRestart?: boolean } = {},
  ) => {
    return classifyImOpenClawConfigChange(previous.full, next.full, {
      forceRestart: options.forceRestart,
      previousRuntimeFingerprint: previous.runtime,
      nextRuntimeFingerprint: next.runtime,
    });
  };

  const ensureLastSyncedImOpenClawConfigFingerprint = (
    fallbackFingerprint?: ImConfigFingerprintSnapshot,
  ) => {
    if (lastSyncedImOpenClawConfigFingerprint === null) {
      lastSyncedImOpenClawConfigFingerprint = fallbackFingerprint ?? getCurrentImOpenClawConfigFingerprint();
    }
    return lastSyncedImOpenClawConfigFingerprint;
  };

  const doImConfigSync = async (): Promise<IMConfigSyncResult> => {
    imConfigSyncRunning = true;
    const restartGatewayIfRunning = imConfigSyncRestartGatewayIfRunning;
    imConfigSyncRestartGatewayIfRunning = false;
    try {
      const syncResult = await syncOpenClawConfig({
        reason: 'im-config-change',
        restartGatewayIfRunning,
      });
      if (!syncResult.success) {
        throw new Error(syncResult.error || 'OpenClaw config sync failed.');
      }
      // 引擎启动中 ⇒ 配置还没写盘（2026-12-01）。此时**不能**推进下面两个锚点：
      // `lastSynced…Fingerprint` 是下一次变更比对的基准，一旦提前推进，这次未落盘的
      // 变更就从 diff 里消失、被永久当成「已同步」；`imConfigRestartOnNextSettingsSave`
      // 同理，留着让下次保存补上那次重启。保存本身是成功的（只是晚几秒生效），
      // 所以照常返回 success。欠下的同步由 `openClawConfigSyncDeferral` 在引擎
      // 离开 starting 后重放；重放走 syncOpenClawConfig 直路、不回到这里，锚点保持
      // 不推进——代价只是下次 IM 变更的 diff 多带上这一段，幂等无害。
      if (syncResult.deferred) {
        console.log('[IM] config sync deferred while the gateway is starting; fingerprint not advanced yet');
        return { success: true };
      }
      lastSyncedImOpenClawConfigFingerprint = getCurrentImOpenClawConfigFingerprint();
      imConfigRestartOnNextSettingsSave = false;
      // After config sync, ensure the runtime adapter's WebSocket client
      // is connected so channel events are received.
      if (openClawRuntimeAdapter) {
        try {
          await openClawRuntimeAdapter.connectGatewayIfNeeded();
        } catch (connectError) {
          console.error('[IM] Failed to connect gateway client after config sync:', connectError);
        }
      }
      return { success: true };
    } catch (error) {
      console.error('[IM] Config sync failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'OpenClaw config sync failed.',
      };
    } finally {
      imConfigSyncRunning = false;
      if (imConfigSyncPending) {
        const restartPendingGatewayIfRunning = imConfigSyncRestartGatewayIfRunning;
        imConfigSyncPending = false;
        scheduleImConfigSync({
          restartGatewayIfRunning: restartPendingGatewayIfRunning,
        });
      }
    }
  };

  const scheduleImConfigSync = (options: IMConfigSyncOptions = {}) => {
    if (options.restartGatewayIfRunning) {
      imConfigSyncRestartGatewayIfRunning = true;
    }
    if (imConfigSyncRunning) {
      // A sync is already in progress; mark pending so it re-runs after completion.
      imConfigSyncPending = true;
      return;
    }
    if (imConfigSyncTimer) clearTimeout(imConfigSyncTimer);
    imConfigSyncTimer = setTimeout(() => {
      imConfigSyncTimer = null;
      void doImConfigSync();
    }, IM_CONFIG_SYNC_DEBOUNCE_MS);
  };

  const runImConfigSyncNow = async (options: IMConfigSyncOptions = {}): Promise<IMConfigSyncResult> => {
    if (options.restartGatewayIfRunning) {
      imConfigSyncRestartGatewayIfRunning = true;
    }
    if (imConfigSyncTimer) {
      clearTimeout(imConfigSyncTimer);
      imConfigSyncTimer = null;
    }
    if (imConfigSyncRunning) {
      imConfigSyncPending = true;
      return { success: true, pending: true };
    }
    return await doImConfigSync();
  };

  const recordImOpenClawConfigMutation = (
    previousFingerprint: ImConfigFingerprintSnapshot,
    nextFingerprint: ImConfigFingerprintSnapshot,
    options: IMConfigSetOptions = {},
  ) => {
    ensureLastSyncedImOpenClawConfigFingerprint(previousFingerprint);
    if (options.markRestartOnSave) {
      imConfigRestartOnNextSettingsSave = true;
    }
    const impactDecision = classifyImFingerprintChange(previousFingerprint, nextFingerprint, {
      forceRestart: options.restartGatewayIfRunning === true,
    });
    if (impactDecision.impact === OpenClawConfigImpact.None) {
      return;
    }

    if (options.syncGateway) {
      scheduleImConfigSync({
        restartGatewayIfRunning:
          options.restartGatewayIfRunning === true
          || impactDecision.impact === OpenClawConfigImpact.Restart,
      });
    }
  };

  const mutateImOpenClawConfig = (
    mutate: () => void,
    options: IMConfigSetOptions = {},
  ) => {
    const previousFingerprint = getCurrentImOpenClawConfigFingerprint();
    mutate();
    const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
    recordImOpenClawConfigMutation(previousFingerprint, nextFingerprint, options);
    // 增删 IM 实例会直接改变定时任务投递靶标能不能解析：删掉最后一个机器人
    // → openclawConfigSync 同步给引擎的渠道配置整个消失 → 引用它的 announce
    // 投递必然失败（nwdiag-8d79c069 实测 `Invalid DingtalkConfig: clientId is
    // required`），而任务到点是引擎自己调度的，客户端不在链路上 —— 配置变更这
    // 一刻是唯一能赶在下一次触发前拦住它的时点。2026-10-19 用户拍板：机器人
    // 被删不能连带把任务搞废，直接降级走普通的定时任务发送。
    //
    // fire-and-forget：不阻塞 IM 配置保存那条链，失败只写日志（下一次配置变更
    // 或启动迁移 migrateScheduledTaskAnnounceJobs 还会补）。
    //
    // 失败重试两次：上面 recordImOpenClawConfigMutation 在 syncGateway 那条路会异步
    // 调度网关同步，重启窗口里 listJobs 这条 RPC 会直接失败。只靠「下一次配置变更」
    // 兜底太晚 —— 用户刚删完机器人，下次到点那一轮仍会撞在死渠道上。8s / 20s 两档
    // 覆盖引擎冷启动（实测 21~24s）。
    const runDeliveryDowngrade = (attempt: number) => {
      void downgradeJobsWithMissingDeliveryChannels(scheduledTaskHandlerDeps).catch((error) => {
        console.warn(`[IM] scheduled task delivery downgrade failed (attempt ${attempt}):`, error);
        if (attempt >= 3) return;
        setTimeout(() => runDeliveryDowngrade(attempt + 1), attempt === 1 ? 8_000 : 20_000);
      });
    };
    runDeliveryDowngrade(1);
  };

  ipcMain.handle('im:config:set', async (_event, config: Partial<IMGatewayConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(() => {
        getIMGatewayManager().setConfig(config, {
          syncGateway: false,
          restartGatewayIfRunning: false,
        });
      }, {
        syncGateway: options?.syncGateway,
        restartGatewayIfRunning: options?.restartGatewayIfRunning,
        markRestartOnSave: options?.markRestartOnSave,
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set IM config',
      };
    }
  });

  // Explicitly apply IM settings to OpenClaw.
  // Called from the global Settings Save button after IM fields have been
  // persisted locally without gateway sync.
  ipcMain.handle('im:config:sync', async () => {
    try {
      const startedAtMs = Date.now();
      const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
      const previousFingerprint = ensureLastSyncedImOpenClawConfigFingerprint(nextFingerprint);
      const impactDecision = classifyImFingerprintChange(previousFingerprint, nextFingerprint, {
        forceRestart: imConfigRestartOnNextSettingsSave,
      });
      // 判据：改名这类「只动了渠道显示名」的保存必须是 impact=sync
      // reason=im.displayOnlyConfig，且 elapsedMs 在百毫秒级；若这里仍是
      // restart，说明展示字段之外还有东西变了（看 reasons）。
      console.log(
        `[IM] config sync impact=${impactDecision.impact}`
        + ` reasons=[${impactDecision.reasons.join(',')}]`,
      );
      if (impactDecision.impact === OpenClawConfigImpact.None) {
        lastSyncedImOpenClawConfigFingerprint = nextFingerprint;
        return { success: true, skipped: true };
      }
      const syncResult = await runImConfigSyncNow({
        restartGatewayIfRunning: impactDecision.impact === OpenClawConfigImpact.Restart,
      });
      console.log(
        `[IM] config sync finished impact=${impactDecision.impact}`
        + ` elapsedMs=${Date.now() - startedAtMs} pending=${!!syncResult.pending}`,
      );
      if (!syncResult.success) {
        return { success: false, error: syncResult.error };
      }
      return { success: true, skipped: false };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to sync IM config',
      };
    }
  });

  ipcMain.handle('im:gateway:start', async (_event, platform: Platform) => {
    try {
      // Persist enabled state
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: true } });
      await manager.startGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start gateway',
      };
    }
  });

  ipcMain.handle('im:gateway:stop', async (_event, platform: Platform) => {
    try {
      // Persist disabled state
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: false } });
      await manager.stopGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop gateway',
      };
    }
  });

  ipcMain.handle(
    'im:gateway:test',
    async (_event, platform: Platform, configOverride?: Partial<IMGatewayConfig>) => {
      try {
        const result = await getIMGatewayManager().testGateway(platform, configOverride);
        return { success: true, result };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to test gateway connectivity',
        };
      }
    },
  );

  // Weixin QR login
  ipcMain.handle('im:weixin:qr-login-start', async () => {
    try {
      const result = await getIMGatewayManager().weixinQrLoginStart();
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to start Weixin QR login',
      };
    }
  });

  ipcMain.handle('im:weixin:qr-login-wait', async (_event, sessionKey?: string) => {
    try {
      const previousFingerprint = getCurrentImOpenClawConfigFingerprint();
      const result = await getIMGatewayManager().weixinQrLoginWait(sessionKey);
      const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
      recordImOpenClawConfigMutation(previousFingerprint, nextFingerprint, {
        syncGateway: false,
        restartGatewayIfRunning: false,
        markRestartOnSave: result.connected === true || result.alreadyConnected === true,
      });
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        connected: false,
        message: error instanceof Error ? error.message : 'Weixin QR login failed',
      };
    }
  });

  // POPO QR login
  ipcMain.handle('im:popo:qr-login-start', async () => {
    try {
      const result = getIMGatewayManager().popoQrLoginStart();
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to start POPO QR login',
      };
    }
  });

  ipcMain.handle('im:popo:qr-login-poll', async (_event, taskToken: string) => {
    try {
      const result = await getIMGatewayManager().popoQrLoginPoll(taskToken);
      return result;
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'POPO QR login poll failed',
      };
    }
  });

  ipcMain.handle('im:popo:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_POPO_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'POPO Bot',
      };
      getIMGatewayManager().getIMStore().setPopoInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add POPO instance',
      };
    }
  });

  ipcMain.handle('im:popo:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deletePopoInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete POPO instance',
      };
    }
  });

  ipcMain.handle('im:popo:instance:config:set', async (_event, instanceId: string, config: Record<string, unknown>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setPopoInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set POPO instance config',
      };
    }
  });

  ipcMain.handle('im:status:get', async () => {
    try {
      const status = await getIMGatewayManager().getStatusWithOpenClawRuntime();
      return { success: true, status };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM status',
      };
    }
  });

  ipcMain.handle('im:getLocalIp', () => {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) {
          return net.address;
        }
      }
    }
    return '127.0.0.1';
  });
  ipcMain.handle('im:openclaw:config-schema', async () => {
    try {
      const result = await getIMGatewayManager().getOpenClawConfigSchema();
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw config schema',
      };
    }
  });

  // Email: Test connection
  ipcMain.handle('email:testConnection', async (event, { instanceId }: { instanceId: string }) => {
    try {
      const imManager = getIMGatewayManager();
      const imStore = imManager.getIMStore();
      const emailConfig = imStore.getEmailConfig();
      const instance = emailConfig.instances.find(i => i.instanceId === instanceId);

      if (!instance) {
        throw new Error('Instance not found');
      }

      if (instance.transport === 'imap') {
        // Test IMAP connection using node-imap

        let Imap: new (config: Record<string, unknown>) => any;
        try {
          Imap = require('imap');
        } catch {
          throw new Error('IMAP module not installed. Please install the imap package.');
        }
        const deriveImapHost = (email: string) => {
          const domain = email.split('@')[1];
          return `imap.${domain}`;
        };

        const connection = new Imap({
          user: instance.email,
          password: instance.password,
          host: instance.imapHost || deriveImapHost(instance.email),
          port: instance.imapPort || 993,
          tls: true,
        });

        await new Promise<void>((resolve, reject) => {
          connection.once('ready', () => {
            connection.end();
            resolve();
          });
          connection.once('error', reject);
          connection.connect();
        });
      } else if (instance.transport === 'ws') {
        // Test WebSocket connection by fetching token
        let fetchIMToken: (
          apiKey: string,
          email: string,
          logger: typeof console,
        ) => Promise<unknown>;
        try {
          ({ fetchIMToken } = require('@clawemail/node-sdk'));
        } catch {
          throw new Error(
            'Email SDK not installed. Please install the @clawemail/node-sdk package.',
          );
        }
        await fetchIMToken(instance.apiKey!, instance.email, console);
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  // ---- Pairing IPC handlers ----

  ipcMain.handle(IMPairingIpc.List, async (_event, platform: string, accountId?: string) => {
    try {
      const result = await listPairingRequests(openClawRuntimeAdapter?.getGatewayClient() ?? null, platform, accountId);
      return { success: true, ...result };
    } catch (error) {
      console.error('[IMPairing] Failed to list requests:', error);
      return {
        success: false,
        requests: [],
        accounts: [],
        allowFrom: [],
        error: t(error instanceof IMPairingError ? error.code : 'imPairingOperationFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  });

  ipcMain.handle(IMPairingIpc.Approve, async (_event, platform: string, code: string, accountId?: string) => {
    try {
      await approvePairingCode(openClawRuntimeAdapter?.getGatewayClient() ?? null, platform, code, accountId);
      return { success: true };
    } catch (error) {
      console.error('[IMPairing] Failed to approve request:', error);
      return {
        success: false,
        error: t(error instanceof IMPairingError ? error.code : 'imPairingOperationFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  });

  ipcMain.handle(IMPairingIpc.Reject, async (_event, platform: string, code: string, accountId?: string) => {
    try {
      await rejectPairingRequest(openClawRuntimeAdapter?.getGatewayClient() ?? null, platform, code, accountId);
      return { success: true };
    } catch (error) {
      console.error('[IMPairing] Failed to dismiss request:', error);
      return {
        success: false,
        error: t(error instanceof IMPairingError ? error.code : 'imPairingOperationFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  });

  // DingTalk Multi-Instance handlers
  ipcMain.handle('im:dingtalk:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_DINGTALK_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'DingTalk Bot',
      };
      getIMGatewayManager().getIMStore().setDingTalkInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add DingTalk instance',
      };
    }
  });

  ipcMain.handle('im:dingtalk:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteDingTalkInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete DingTalk instance',
      };
    }
  });

  ipcMain.handle('im:dingtalk:instance:config:set', async (_event, instanceId: string, config: Partial<DingTalkInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setDingTalkInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set DingTalk instance config',
      };
    }
  });

  // NIM Multi-Instance handlers
  ipcMain.handle('im:nim:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_NIM_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'NIM Bot',
      };
      getIMGatewayManager().getIMStore().setNimInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add NIM instance',
      };
    }
  });

  ipcMain.handle('im:nim:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteNimInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete NIM instance',
      };
    }
  });

  ipcMain.handle('im:nim:instance:config:set', async (_event, instanceId: string, config: Partial<NimInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setNimInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set NIM instance config',
      };
    }
  });

  // QQ Multi-Instance handlers
  ipcMain.handle('im:qq:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_QQ_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'QQ Bot',
      };
      getIMGatewayManager().getIMStore().setQQInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add QQ instance',
      };
    }
  });

  ipcMain.handle('im:qq:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteQQInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete QQ instance',
      };
    }
  });

  ipcMain.handle('im:qq:instance:config:set', async (_event, instanceId: string, config: Partial<QQInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setQQInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set QQ instance config',
      };
    }
  });

  // Feishu Multi-Instance handlers
  ipcMain.handle('im:feishu:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_FEISHU_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Feishu Bot',
      };
      getIMGatewayManager().getIMStore().setFeishuInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Feishu instance',
      };
    }
  });

  ipcMain.handle('im:feishu:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteFeishuInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Feishu instance',
      };
    }
  });

  ipcMain.handle('im:feishu:instance:config:set', async (_event, instanceId: string, config: Partial<FeishuInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setFeishuInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Feishu instance config',
      };
    }
  });

  // Email Multi-Instance handlers
  ipcMain.handle('im:email:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_EMAIL_INSTANCE_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Email',
        email: '',
        agentId: 'main',
      };
      getIMGatewayManager().getIMStore().setEmailInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add email instance',
      };
    }
  });

  // WeCom Multi-Instance handlers
  ipcMain.handle('im:wecom:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_WECOM_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'WeCom Bot',
      };
      getIMGatewayManager().getIMStore().setWecomInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add WeCom instance',
      };
    }
  });

  ipcMain.handle('im:email:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteEmailInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete email instance',
      };
    }
  });

  ipcMain.handle('im:wecom:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteWecomInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete WeCom instance',
      };
    }
  });

  ipcMain.handle('im:email:instance:config:set', async (_event, instanceId: string, config: Partial<EmailMultiInstanceConfig['instances'][number]>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setEmailInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set email instance config',
      };
    }
  });

  ipcMain.handle('im:wecom:instance:config:set', async (_event, instanceId: string, config: Partial<WecomInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setWecomInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set WeCom instance config',
      };
    }
  });

  // Telegram Multi-Instance handlers
  ipcMain.handle('im:telegram:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_TELEGRAM_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Telegram Bot',
      };
      getIMGatewayManager().getIMStore().setTelegramInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Telegram instance',
      };
    }
  });

  ipcMain.handle('im:telegram:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteTelegramInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Telegram instance',
      };
    }
  });

  ipcMain.handle('im:telegram:instance:config:set', async (_event, instanceId: string, config: Partial<TelegramInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setTelegramInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Telegram instance config',
      };
    }
  });

  // Discord Multi-Instance handlers
  ipcMain.handle('im:discord:instance:add', async (_event, name: string) => {
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_DISCORD_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Discord Bot',
      };
      getIMGatewayManager().getIMStore().setDiscordInstanceConfig(instanceId, instance);
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Discord instance',
      };
    }
  });

  ipcMain.handle('im:discord:instance:delete', async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteDiscordInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Discord instance',
      };
    }
  });

  ipcMain.handle('im:discord:instance:config:set', async (_event, instanceId: string, config: Partial<DiscordInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().setDiscordInstanceConfig(instanceId, config),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Discord instance config',
      };
    }
  });

  // Feishu bot install helpers
  ipcMain.handle('feishu:install:qrcode', async (_event, { isLark }: { isLark: boolean }) => {
    try {
      return await getIMGatewayManager().startFeishuInstallQrcode(isLark);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '获取二维码失败');
    }
  });

  ipcMain.handle('feishu:install:poll', async (_event, { deviceCode }: { deviceCode: string }) => {
    try {
      return await getIMGatewayManager().pollFeishuInstall(deviceCode);
    } catch (error) {
      return { done: false, error: error instanceof Error ? error.message : '轮询失败' };
    }
  });

  ipcMain.handle(
    'feishu:install:verify',
    async (_event, { appId, appSecret }: { appId: string; appSecret: string }) => {
      try {
        return await getIMGatewayManager().verifyFeishuCredentials(appId, appSecret);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : '验证失败' };
      }
    },
  );

  // DingTalk bot install helpers
  ipcMain.handle('dingtalk:install:qrcode', async () => {
    try {
      return await getIMGatewayManager().startDingTalkInstallQrcode();
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '获取二维码失败');
    }
  });

  ipcMain.handle(
    'dingtalk:install:poll',
    async (_event, { deviceCode }: { deviceCode: string }) => {
      try {
        return await getIMGatewayManager().pollDingTalkInstall(deviceCode);
      } catch (error) {
        return { done: false, error: error instanceof Error ? error.message : '轮询失败' };
      }
    },
  );

  ipcMain.handle(
    'dingtalk:install:verify',
    async (_event, { clientId, clientSecret }: { clientId: string; clientSecret: string }) => {
      try {
        return await getIMGatewayManager().verifyDingTalkCredentials(clientId, clientSecret);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : '验证失败' };
      }
    },
  );

  // GitHub Copilot device code authentication handlers
  ipcMain.handle('github-copilot:request-device-code', async () => {
    const { requestDeviceCode } = await import('./libs/githubCopilotAuth');
    try {
      const result = await requestDeviceCode();
      return {
        userCode: result.user_code,
        verificationUri: result.verification_uri,
        deviceCode: result.device_code,
        interval: result.interval,
        expiresIn: result.expires_in,
      };
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : 'Failed to request device code');
    }
  });

  ipcMain.handle(
    'github-copilot:poll-for-token',
    async (
      _event,
      {
        deviceCode,
        interval,
        expiresIn,
      }: { deviceCode: string; interval: number; expiresIn: number },
    ) => {
      const { pollForAccessToken, getCopilotToken, getGitHubUser } =
        await import('./libs/githubCopilotAuth');
      try {
        const githubAccessToken = await pollForAccessToken(deviceCode, interval, expiresIn);
        const githubUser = await getGitHubUser(githubAccessToken);
        const {
          token: copilotToken,
          expiresAt,
          baseUrl,
        } = await getCopilotToken(githubAccessToken);
        // Store the GitHub access token for later token refresh
        getStore().set('github_copilot_github_token', githubAccessToken);
        // Register with the token manager for automatic refresh
        setCopilotTokenState({ copilotToken, baseUrl, expiresAt, githubToken: githubAccessToken });
        return { success: true, token: copilotToken, githubUser, baseUrl };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Authentication failed',
        };
      }
    },
  );

  ipcMain.handle('github-copilot:cancel-polling', async () => {
    const { cancelPolling } = await import('./libs/githubCopilotAuth');
    cancelPolling();
  });

  ipcMain.handle('github-copilot:sign-out', async () => {
    getStore().delete('github_copilot_github_token');
    clearCopilotTokenState();
  });

  ipcMain.handle('github-copilot:refresh-token', async () => {
    try {
      const state = await refreshCopilotTokenNow();
      return { success: true, token: state.copilotToken, baseUrl: state.baseUrl };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Token refresh failed',
      };
    }
  });

  // OpenAI ChatGPT (Codex) OAuth handlers — see src/main/libs/openaiCodexAuth.ts.
  // The login flow opens a browser to https://auth.openai.com/oauth/authorize
  // and listens on http://127.0.0.1:1455/auth/callback for the redirect, then
  // writes <CODEX_HOME>/auth.json so the OpenClaw runtime can pick it up.
  ipcMain.handle('openai-codex-oauth:start', async () => {
    const { startOpenAICodexLogin } = await import('./libs/openaiCodexAuth');
    try {
      const tokens = await startOpenAICodexLogin();
      return {
        success: true as const,
        email: tokens.email ?? null,
        accountId: tokens.accountId ?? null,
        expiresAt: tokens.expiresAt,
      };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : 'ChatGPT login failed',
      };
    }
  });

  ipcMain.handle('openai-codex-oauth:cancel', async () => {
    const { cancelOpenAICodexLogin } = await import('./libs/openaiCodexAuth');
    cancelOpenAICodexLogin();
  });

  ipcMain.handle('openai-codex-oauth:logout', async () => {
    const { logoutOpenAICodex } = await import('./libs/openaiCodexAuth');
    logoutOpenAICodex();
  });

  ipcMain.handle('openai-codex-oauth:status', async () => {
    const { readOpenAICodexAuthFile } = await import('./libs/openaiCodexAuth');
    const tokens = readOpenAICodexAuthFile();
    if (!tokens) return { loggedIn: false as const };
    return {
      loggedIn: true as const,
      email: tokens.email ?? null,
      accountId: tokens.accountId ?? null,
      expiresAt: tokens.expiresAt,
    };
  });

  // xAI (Grok) OAuth handlers — see src/main/libs/xaiAuth.ts.
  // Browser PKCE against https://auth.x.ai with a loopback callback on
  // http://127.0.0.1:56121/callback; when that fixed port is taken (e.g. an
  // OpenClaw CLI login), falls back to the device-code flow and streams the
  // user code to the renderer via 'xai-oauth:device-code'. The credential is
  // written into the OpenClaw auth-profiles store, where the runtime's xai
  // plugin injects and auto-refreshes the Bearer token.
  ipcMain.handle('xai-oauth:start', async (event) => {
    const xaiAuth = await import('./libs/xaiAuth');
    try {
      let result;
      try {
        result = await xaiAuth.startXaiOAuthLogin();
      } catch (err) {
        if (!(err instanceof xaiAuth.XaiCallbackPortBusyError)) throw err;
        result = await xaiAuth.startXaiDeviceCodeLogin((info) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('xai-oauth:device-code', info);
          }
        });
      }
      // The xai provider entry is only emitted into openclaw.json once a
      // credential exists — sync now so the change takes effect immediately.
      void syncOpenClawConfig({ reason: 'xai-oauth-login' });
      return {
        success: true as const,
        email: result.email ?? null,
        flow: result.flow,
      };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : 'xAI login failed',
      };
    }
  });

  ipcMain.handle('xai-oauth:cancel', async () => {
    const { cancelXaiLogin } = await import('./libs/xaiAuth');
    cancelXaiLogin();
  });

  ipcMain.handle('xai-oauth:logout', async () => {
    const { logoutXai } = await import('./libs/xaiAuth');
    await logoutXai();
    void syncOpenClawConfig({ reason: 'xai-oauth-logout' });
  });

  ipcMain.handle('xai-oauth:status', async () => {
    const { getXaiOAuthStatus } = await import('./libs/xaiAuth');
    return getXaiOAuthStatus();
  });

  ipcMain.handle('generate-session-title', async (_event, userInput: string | null) => {
    return generateSessionTitle(userInput, t('coworkDefaultSessionTitle'));
  });

  ipcMain.handle('get-recent-cwds', async (_event, limit?: number) => {
    const boundedLimit = limit ? Math.min(Math.max(limit, 1), 20) : 8;
    return getCoworkStore().listRecentCwds(boundedLimit);
  });

  ipcMain.handle('get-api-config', async () => {
    return getCurrentApiConfig();
  });

  ipcMain.handle('check-api-config', async (_event, options?: { probeModel?: boolean }) => {
    const { config, error } = resolveCurrentApiConfig();
    if (config && options?.probeModel) {
      const probe = await probeCoworkModelReadiness();
      if (probe.ok === false) {
        return { hasConfig: false, config: null, error: probe.error };
      }
    }
    return { hasConfig: config !== null, config, error };
  });

  ipcMain.handle(
    'save-api-config',
    async (
      _event,
      config: {
        apiKey: string;
        baseURL: string;
        model: string;
        apiType?: 'anthropic' | 'openai';
      },
    ) => {
      try {
        saveCoworkApiConfig(config);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save API config',
        };
      }
    },
  );

  // Dialog handlers
  ipcMain.handle('dialog:selectDirectory', async event => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
    };
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, path: null };
    }
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle(
    'dialog:selectFile',
    async (
      event,
      options?: { title?: string; filters?: { name: string; extensions: string[] }[] },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const dialogOptions = {
        properties: ['openFile'] as 'openFile'[],
        title: options?.title,
        filters: options?.filters,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, path: null };
      }
      return { success: true, path: result.filePaths[0] };
    },
  );

  ipcMain.handle(
    'dialog:selectFiles',
    async (
      event,
      options?: { title?: string; filters?: { name: string; extensions: string[] }[] },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const dialogOptions = {
        properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
        title: options?.title,
        filters: options?.filters,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, paths: [] };
      }
      return { success: true, paths: result.filePaths };
    },
  );

  ipcMain.handle(
    'dialog:showMessageBox',
    async (
      event,
      options: {
        message: string;
        type?: 'none' | 'info' | 'error' | 'question' | 'warning';
        title?: string;
      },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const { dialog } = await import('electron');
      return dialog.showMessageBox(ownerWindow!, {
        type: options.type || 'warning',
        title: options.title || '',
        message: options.message,
        buttons: ['OK'],
      });
    },
  );

  ipcMain.handle(
    'dialog:saveInlineFile',
    async (
      _event,
      options?: { dataBase64?: string; fileName?: string; mimeType?: string; cwd?: string },
    ) => {
      try {
        const dataBase64 = typeof options?.dataBase64 === 'string' ? options.dataBase64.trim() : '';
        if (!dataBase64) {
          return { success: false, path: null, error: 'Missing file data' };
        }

        const buffer = Buffer.from(dataBase64, 'base64');
        if (!buffer.length) {
          return { success: false, path: null, error: 'Invalid file data' };
        }
        if (buffer.length > MAX_INLINE_ATTACHMENT_BYTES) {
          return {
            success: false,
            path: null,
            error: `File too large (max ${Math.floor(MAX_INLINE_ATTACHMENT_BYTES / (1024 * 1024))}MB)`,
          };
        }

        const dir = resolveInlineAttachmentDir(options?.cwd);
        await fs.promises.mkdir(dir, { recursive: true });
        const coworkTempRoot = findCoworkTempRoot(dir);
        if (coworkTempRoot) {
          ensureCoworkTempGitignore(coworkTempRoot);
        }

        const safeFileName = sanitizeAttachmentFileName(options?.fileName);
        const extension = inferAttachmentExtension(safeFileName, options?.mimeType);
        const baseName = extension ? safeFileName.slice(0, -extension.length) : safeFileName;
        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const finalName = `${baseName || 'attachment'}-${uniqueSuffix}${extension}`;
        const outputPath = path.join(dir, finalName);

        await fs.promises.writeFile(outputPath, buffer);
        return { success: true, path: outputPath };
      } catch (error) {
        return {
          success: false,
          path: null,
          error: error instanceof Error ? error.message : 'Failed to save inline file',
        };
      }
    },
  );

  // Read a local file as a data URL (data:<mime>;base64,...)
  const MAX_READ_AS_DATA_URL_BYTES = 100 * 1024 * 1024;
  const MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.tiff': 'image/tiff',
    '.tif': 'image/tiff',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
  };
  ipcMain.handle(
    'dialog:readFileAsDataUrl',
    async (
      _event,
      filePath?: string,
    ): Promise<{ success: boolean; dataUrl?: string; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }
        if (stat.size > MAX_READ_AS_DATA_URL_BYTES) {
          return {
            success: false,
            error: `File too large (max ${Math.floor(MAX_READ_AS_DATA_URL_BYTES / (1024 * 1024))}MB)`,
          };
        }
        const buffer = await fs.promises.readFile(resolvedPath);
        const ext = path.extname(resolvedPath).toLowerCase();
        const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream';
        const base64 = buffer.toString('base64');
        return { success: true, dataUrl: `data:${mimeType};base64,${base64}` };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    },
  );

  ipcMain.handle(
    DialogIpc.SaveFileCopy,
    async (
      event,
      filePath?: string,
    ): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }
        const ownerWindow = BrowserWindow.fromWebContents(event.sender);
        const saveOptions = {
          defaultPath: path.join(app.getPath('downloads'), path.basename(resolvedPath)),
        };
        const saveResult = ownerWindow
          ? await dialog.showSaveDialog(ownerWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);
        if (saveResult.canceled || !saveResult.filePath) {
          return { success: true, canceled: true };
        }
        await fs.promises.copyFile(resolvedPath, saveResult.filePath);
        return { success: true, canceled: false, path: saveResult.filePath };
      } catch (error) {
        console.warn('[Dialog] failed to save file copy:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save file copy',
        };
      }
    },
  );

  ipcMain.handle(
    DialogIpc.StatFile,
    async (_event, filePath?: string): Promise<{ success: boolean; isFile?: boolean; isDirectory?: boolean; size?: number; mtimeMs?: number; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const stat = await fs.promises.stat(path.resolve(filePath.trim()));
        return {
          success: true,
          isFile: stat.isFile(),
          isDirectory: stat.isDirectory(),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to stat file',
        };
      }
    }
  );

  const MAX_READ_TEXT_FILE_BYTES = 2 * 1024 * 1024;
  ipcMain.handle(
    DialogIpc.ReadTextFile,
    async (_event, filePath?: string): Promise<{ success: boolean; content?: string; size?: number; readBytes?: number; truncated?: boolean; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }

        const truncated = stat.size > MAX_READ_TEXT_FILE_BYTES;
        const handle = await fs.promises.open(resolvedPath, 'r');
        try {
          const bytesToRead = Math.min(stat.size, MAX_READ_TEXT_FILE_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          return {
            success: true,
            content: buffer.subarray(0, bytesRead).toString('utf8'),
            size: stat.size,
            readBytes: bytesRead,
            truncated,
          };
        } finally {
          await handle.close();
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    }
  );

  // 文本产物的重型读取通道：直接把整文件当 utf8 字符串读出来，不经过 data URL
  // 的 base64 编码，也不让 renderer 去逐字节解码（那条链会把主线程占死）。
  // 上限比 ReadTextFile 大 —— 2MB 对生成出来的 markdown / json / 日志远远不够，
  // 但也不能无限：一次 IPC 传太大的字符串同样会拖慢两端，所以留一个明确的天花板
  // 并回报 truncated，让上层知道内容不全。
  const MAX_READ_TEXT_FILE_FULL_BYTES = 64 * 1024 * 1024;
  ipcMain.handle(
    DialogIpc.ReadTextFileFull,
    async (_event, filePath?: string): Promise<{ success: boolean; content?: string; size?: number; readBytes?: number; truncated?: boolean; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const stat = await fs.promises.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }

        const truncated = stat.size > MAX_READ_TEXT_FILE_FULL_BYTES;
        const bytesToRead = Math.min(stat.size, MAX_READ_TEXT_FILE_FULL_BYTES);
        const handle = await fs.promises.open(resolvedPath, 'r');
        try {
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          return {
            success: true,
            content: buffer.subarray(0, bytesRead).toString('utf8'),
            size: stat.size,
            readBytes: bytesRead,
            truncated,
          };
        } finally {
          await handle.close();
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    }
  );

  const libraryThumbnailRenderer = new LibraryThumbnailRenderer({
    developmentServerUrl: isDev ? DEV_SERVER_URL : undefined,
    // The packaged main bundle lives at dist-electron/main/main.js (tsc emits
    // with its src/main/ structure preserved), so __dirname is dist-electron/main
    // and a relative ../dist climb lands in dist-electron/dist — wrong. Resolve
    // from the asar root instead so the path is correct regardless of how deep
    // main.js is nested.
    productionHtmlPath: path.join(app.getAppPath(), 'dist', 'library-thumbnail.html'),
  });
  const libraryThumbnailService = new LibraryThumbnailService({
    createThumbnail: async (filePath, size) => {
      try {
        return await libraryThumbnailRenderer.render(filePath, size);
      } catch (rendererError) {
        const extension = path.extname(filePath).toLowerCase();
        const rendererFailure = getLibraryThumbnailFailureDetails(
          rendererError,
          LibraryThumbnailFailureCode.RendererFailed,
        );
        console.warn('[LibraryThumbnail] Renderer failed; using native fallback', {
          extension,
          failureCode: rendererFailure.code,
          failureStage: rendererFailure.stage,
          sourceSizeBytes: rendererFailure.metrics?.sourceSizeBytes,
          slideCount: rendererFailure.metrics?.slideCount,
          imageCount: rendererFailure.metrics?.imageCount,
          renderDurationMs: rendererFailure.metrics?.renderDurationMs,
        });
        try {
          const image = await nativeImage.createThumbnailFromPath(filePath, size);
          if (image.isEmpty()) {
            throw new LibraryThumbnailError(
              LibraryThumbnailFailureCode.NativeThumbnailEmpty,
              'Thumbnail is empty',
            );
          }
          const rendererConfirmedIntentionalBlank = (
            rendererFailure.metrics?.sourceHasVisualContent === false
            && rendererFailure.metrics?.domHasVisualContent === false
          );
          if (
            process.platform === 'win32'
            && extension === '.pptx'
            && !rendererConfirmedIntentionalBlank
            && isLikelyBlankThumbnailBitmap(image.toBitmap())
          ) {
            throw new LibraryThumbnailError(
              LibraryThumbnailFailureCode.NativeThumbnailBlank,
              'Native PPTX thumbnail is visually blank',
            );
          }
          return image.toPNG();
        } catch (nativeError) {
          const nativeFailure = getLibraryThumbnailFailureDetails(
            nativeError,
            LibraryThumbnailFailureCode.NativeThumbnailFailed,
          );
          console.error('[LibraryThumbnail] Renderer and native fallback failed', {
            extension,
            rendererFailureCode: rendererFailure.code,
            rendererFailureStage: rendererFailure.stage,
            nativeFailureCode: nativeFailure.code,
            nativeFailureStage: nativeFailure.stage,
            sourceSizeBytes: rendererFailure.metrics?.sourceSizeBytes,
            slideCount: rendererFailure.metrics?.slideCount,
          });
          const finalFailure = isLibraryThumbnailFailureRetryable(rendererFailure.code)
            ? nativeFailure
            : rendererFailure;
          throw new LibraryThumbnailError(
            finalFailure.code,
            `Failed to generate thumbnail (renderer: ${rendererFailure.message}; native: ${nativeFailure.message})`,
            rendererFailure.metrics,
          );
        }
      }
    },
    getCacheDirectory: () => path.join(app.getPath('userData'), 'library', 'thumbnails'),
    isBlankBuffer: isBlankPngBuffer,
    // 2026-11-05 由 3 收到 1：每张缩略图要把整个源文件读进主进程、base64 后塞进
    // 隐藏窗口渲染（上限 64MB），3 路并发在大数据量机器上足以把主进程占死
    // （「我的文件」整窗卡死）。串行化后单张转换不变慢，只是排队。
    maxConcurrency: 1,
  });

  ipcMain.handle(
    DialogIpc.GenerateThumbnail,
    async (
      _event,
      request?: LibraryThumbnailGenerateRequest,
    ): Promise<LibraryThumbnailGenerateResponse> => {
      try {
        if (
          !request
          || typeof request.filePath !== 'string'
          || !request.filePath.trim()
          || typeof request.requestId !== 'string'
          || !request.requestId.trim()
        ) {
          return {
            success: false,
            error: 'Invalid thumbnail request',
            failureCode: LibraryThumbnailFailureCode.Unknown,
            retryable: false,
          };
        }
        const dataUrl = await libraryThumbnailService.generate(request.filePath, {
          requestId: request.requestId,
          priority: request.priority,
          // 透传可选尺寸（图库卡片不传，用默认尺寸；cowork 的 PDF 附件自 2026-10-12
          // 起改在渲染进程直接渲图，不再走这里）。
          // 合法性由 service 内的 resolveThumbnailSize 兜底，这里不重复校验。
          size: request.size,
        });
        return { success: true, dataUrl };
      } catch (error) {
        const failure = getLibraryThumbnailFailureDetails(error);
        return {
          success: false,
          error: failure.message,
          failureCode: failure.code,
          failureStage: failure.stage,
          retryable: isLibraryThumbnailFailureRetryable(failure.code),
        };
      }
    },
  );

  ipcMain.handle(
    DialogIpc.CancelThumbnail,
    (_event, requestId?: string): { success: boolean; canceled: boolean } => ({
      success: true,
      canceled: typeof requestId === 'string' && requestId.trim().length > 0
        ? libraryThumbnailService.cancel(requestId)
        : false,
    }),
  );

  const getFileAccessFailureReason = (error: unknown): ShellOpenFailureReasonType => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return ShellOpenFailureReason.NotFound;
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return ShellOpenFailureReason.PermissionDenied;
    }
    return ShellOpenFailureReason.Unknown;
  };

  const resolveExistingShellPath = async (filePath: string): Promise<string> => {
    const normalizedPath = resolveMigratedBrandPath(normalizeWindowsShellPath(filePath), app.getPath('userData'));
    try {
      await fs.promises.stat(normalizedPath);
      return normalizedPath;
    } catch {
      const migratedPath = resolveLegacyOpenClawWorkspacePath(
        normalizedPath,
        getOpenClawEngineManager().getStateDir(),
      );
      if (!migratedPath) return normalizedPath;
      try {
        await fs.promises.stat(migratedPath);
        console.log('[Shell] Resolved legacy OpenClaw workspace path:', normalizedPath, '->', migratedPath);
        return migratedPath;
      } catch {
        return normalizedPath;
      }
    }
  };

  const getFailedShellPathStatus = async (
    operation: string,
    normalizedPath: string,
    fallbackError: string,
  ): Promise<{ success: false; error: string; reason: ShellOpenFailureReasonType }> => {
    try {
      await fs.promises.stat(normalizedPath);
      const status = {
        success: false,
        error: fallbackError,
        reason: ShellOpenFailureReason.OpenFailed,
      } as const;
      console.warn(`[Shell] failed to ${operation} because the system could not open the existing path:`, normalizedPath);
      return status;
    } catch (error) {
      const status = {
        success: false,
        error: fallbackError,
        reason: getFileAccessFailureReason(error),
      } as const;
      console.warn(`[Shell] failed to ${operation} because the path is not accessible:`, normalizedPath, error);
      return status;
    }
  };

  // Shell handlers - 打开文件/文件夹
  ipcMain.handle(ShellIpc.OpenPath, async (_event, filePath: string) => {
    try {
      const normalizedPath = await resolveExistingShellPath(filePath);
      const result = await shell.openPath(normalizedPath);
      if (result) {
        return await getFailedShellPathStatus('open local path', normalizedPath, result);
      }
      return { success: true };
    } catch (error) {
      const normalizedPath = await resolveExistingShellPath(filePath);
      return await getFailedShellPathStatus(
        'open local path',
        normalizedPath,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  });

  ipcMain.handle(ShellIpc.ShowItemInFolder, async (_event, filePath: string) => {
    try {
      const normalizedPath = await resolveExistingShellPath(filePath);
      try {
        await fs.promises.stat(normalizedPath);
      } catch (error) {
        console.warn('[Shell] failed to reveal local path because the path is not accessible:', normalizedPath, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          reason: getFileAccessFailureReason(error),
        };
      }
      shell.showItemInFolder(normalizedPath);
      return { success: true };
    } catch (error) {
      console.warn('[Shell] failed to reveal local path because the system request failed:', filePath, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        reason: ShellOpenFailureReason.Unknown,
      };
    }
  });

  ipcMain.handle(ShellIpc.OpenExternal, async (_event, url: string) => {
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ShellIpc.OpenHtmlInBrowser, async (_event, htmlContent: string) => {
    try {
      const tmpDir = path.join(os.tmpdir(), 'lobsterai-preview');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `preview-${Date.now()}.html`);
      fs.writeFileSync(tmpFile, htmlContent, 'utf-8');
      await shell.openPath(tmpFile);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ShellIpc.GetAppsForFile, async (_event, filePath: string) => {
    try {
      const { getAppsForFile } = await import('./shellApps');
      const apps = await getAppsForFile(filePath);
      return { success: true, apps };
    } catch (error) {
      return {
        success: false,
        apps: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle(ShellIpc.GetBrowserApps, async (_event, input: unknown) => {
    try {
      const options = sanitizeShellGetBrowserAppsInput(input);
      const { getBrowserApps } = await import('./shellApps');
      const apps = await getBrowserApps(options);
      return { success: true, apps };
    } catch (error) {
      return {
        success: false,
        apps: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle(ShellIpc.OpenPathWithApp, async (_event, filePath: string, appPath: string) => {
    const normalizedPath = await resolveExistingShellPath(filePath);
    try {
      const { openFileWithApp } = await import('./shellApps');
      await openFileWithApp(normalizedPath, appPath);
      return { success: true };
    } catch (error) {
      return await getFailedShellPathStatus(
        'open local path with selected app',
        normalizedPath,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  });

  ipcMain.handle(ShellIpc.OpenUrlWithApp, async (_event, url: string, appPath: string) => {
    try {
      const { openUrlWithApp } = await import('./shellApps');
      await openUrlWithApp(url, appPath);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.warn('[Shell] failed to open URL with selected app:', url, appPath, error);
      return {
        success: false,
        error: message,
        reason: ShellOpenFailureReason.OpenFailed,
      };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteText, async (_event, text: string) => {
    try {
      clipboard.writeText(text);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteImageFromFile, async (_event, filePath: string) => {
    try {
      const image = nativeImage.createFromPath(filePath);
      if (image.isEmpty()) {
        return { success: false, error: 'Failed to read image file' };
      }
      clipboard.writeImage(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteImageFromDataUrl, async (_event, dataUrl: string) => {
    try {
      const image = nativeImage.createFromDataURL(dataUrl);
      if (image.isEmpty()) {
        return { success: false, error: 'Failed to read image data' };
      }
      clipboard.writeImage(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  registerAsrIpcHandlers({
    getAuthTokens,
    fetchWithAuth,
  });
  registerMarkdownEditingHandlers(() => mainWindow);
  officeEditing.register(() => mainWindow);
  // 要求台账可信确认通道（§12.3）：仅渲染层用户点击可发起；cwd 经会话归属清单校验。
  ipcMain.handle(RequirementsIpc.ListPendingConfirmations, (_event, cwd: string) => {
    assertCwdAllowed(cwd);
    return listPendingConfirmations(cwd);
  });
  ipcMain.handle(RequirementsIpc.ResolveConfirmation, (_event, request: { cwd: string; taskId: string; relationKey: string; decision: ConfirmationDecision; candidateRevision?: number; fingerprint?: string }) => {
    assertCwdAllowed(request.cwd);
    return resolveConfirmation(request.cwd, request.taskId, request.relationKey, request.decision, request.candidateRevision, request.fingerprint);
  });
  registerImageEditingHandlers(() => mainWindow, imageEditing);

  // 2026-09-14 恢复实时（用户要求「一边说一边转」）：火山 sauc 直连实时会话
  // （免费），渲染端 useCoworkVoiceInput 实时优先、起不来降级 upload 分段转写。
  registerVolcAsrIpcHandlers();

  // 2026-09-14：火山 one-shot 转写兜底——TranscribeAudio 接口报错（欠费/网络）
  // 时，uploadAsrClient 的每次转写就地降级火山直连（免费）；接口充值后主链路
  // 自动恢复，火山失败则回落现有容错（退段/全量重转/toast）。
  registerVolcOneShotAsrIpcHandler();

  registerSiteIpcHandlers({
    fetchWithAuth,
    getServerApiBaseUrl,
  });

  // ---- artifact file watching ----
  const fileWatchers = new Map<
    string,
    { watcher: fs.FSWatcher; debounceTimer: ReturnType<typeof setTimeout> | null }
  >();

  ipcMain.handle('artifact:watchFile', (_event, filePath: string) => {
    if (fileWatchers.has(filePath)) return;
    try {
      const watcher = fs.watch(filePath, eventType => {
        if (eventType !== 'change') return;
        const entry = fileWatchers.get(filePath);
        if (!entry) return;
        if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
        entry.debounceTimer = setTimeout(() => {
          entry.debounceTimer = null;
          const windows = BrowserWindow.getAllWindows();
          windows.forEach(win => {
            if (!win.isDestroyed()) {
              try {
                win.webContents.send('artifact:file:changed', { filePath });
              } catch {
                /* */
              }
            }
          });
        }, 300);
      });
      watcher.on('error', () => {
        fileWatchers.delete(filePath);
        watcher.close();
      });
      fileWatchers.set(filePath, { watcher, debounceTimer: null });
    } catch {
      /* file can't be watched */
    }
  });

  ipcMain.handle('artifact:unwatchFile', (_event, filePath: string) => {
    const entry = fileWatchers.get(filePath);
    if (entry) {
      if (entry.debounceTimer) clearTimeout(entry.debounceTimer);
      entry.watcher.close();
      fileWatchers.delete(filePath);
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.CreateSession, async (_event, filePath: string) => {
    try {
      const result = await createPreviewSession(filePath);
      return { success: true, ...result };
    } catch (error) {
      const previewFailureReason = (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
        ? 'file-not-found'
        : undefined;
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        ...(previewFailureReason ? { reason: previewFailureReason } : {}),
      };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.CreateOfficeSession, async (_event, filePath: string) => {
    try {
      const result = await createOfficePreviewSession(filePath);
      return { success: true, ...result };
    } catch (error) {
      const previewFailureReason = (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
        ? 'file-not-found'
        : undefined;
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        ...(previewFailureReason ? { reason: previewFailureReason } : {}),
      };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.DestroySession, async (_event, sessionId: string) => {
    destroyPreviewSession(sessionId);
    return { success: true };
  });

  ipcMain.handle(ArtifactPreviewIpc.ClearBrowserCookies, async () => {
    try {
      await session.fromPartition(ArtifactBrowserPartition.Default).clearStorageData({
        storages: ['cookies'],
      });
      return { success: true };
    } catch (error) {
      console.error('[ArtifactBrowser] failed to clear browser cookies:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.ClearBrowserCache, async () => {
    try {
      await session.fromPartition(ArtifactBrowserPartition.Default).clearCache();
      return { success: true };
    } catch (error) {
      console.error('[ArtifactBrowser] failed to clear browser cache:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  const browserAnnotationAssetStore = new BrowserAnnotationAssetStore(
    path.join(app.getPath('userData'), 'browser-annotation-assets'),
  );
  ipcMain.handle(
    ArtifactPreviewIpc.SaveBrowserAnnotationAsset,
    (_event, input: SaveBrowserAnnotationAssetInput) => {
      try {
        return { success: true, asset: browserAnnotationAssetStore.save(input) };
      } catch (error) {
        console.error('[BrowserAnnotation] failed to save screenshot asset:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.ReadBrowserAnnotationAsset,
    (_event, input: BrowserAnnotationAssetIdentity) => {
      try {
        return { success: true, ...browserAnnotationAssetStore.read(input) };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.DeleteBrowserAnnotationAsset,
    (_event, input: BrowserAnnotationAssetIdentity) => {
      try {
        browserAnnotationAssetStore.delete(input);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.DeleteBrowserAnnotationBatchAssets,
    (_event, input: Pick<BrowserAnnotationAssetIdentity, 'draftKey' | 'batchId'>) => {
      try {
        browserAnnotationAssetStore.deleteBatch(input);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );

  ipcMain.handle(
    LocalWebServicesIpc.List,
    async (_event, options?: ListLocalWebServicesOptions) => {
      const preferredPorts = sanitizeLocalWebServicePorts(options?.preferredPorts);
      const ports = Array.from(new Set([...preferredPorts, ...LOCAL_WEB_SERVICE_PORTS])).sort(
        (a, b) => a - b,
      );
      const results = await Promise.all(ports.map(port => probeLocalWebService(port)));
      return results.filter((service): service is LocalWebService => service !== null);
    },
  );

  ipcMain.handle(AppUpdateIpc.GetState, async () => {
    return getAppUpdateCoordinator().getState();
  });

  ipcMain.handle(AppUpdateIpc.CheckNow, async (_event, options?: { manual?: boolean }) => {
    // 企业模式下管控更新：拦截手动/自动检查更新，交由企业侧统一管理
    // TODO(负责 appUpdateCoordinator.ts 的同事): 这里只在 IPC 入口层做了拦截，
    // 定时轮询等 coordinator 内部触发的检查场景仍需在 appUpdateCoordinator.ts 中做更彻底的处理。
    const enterprise = getStore().get<{ disableUpdate?: boolean }>('enterprise_config');
    if (enterprise?.disableUpdate) {
      return { success: false, state: getAppUpdateCoordinator().getState(), updateFound: false, error: 'Updates are managed by enterprise' };
    }
    return getAppUpdateCoordinator().checkNow(options);
  });

  ipcMain.handle(AppUpdateIpc.RetryDownload, async () => {
    const state = await getAppUpdateCoordinator().retryDownload();
    return { success: true, state };
  });

  ipcMain.handle(AppUpdateIpc.InstallReady, async () => {
    // 企业模式下管控更新：拦截安装动作
    const enterprise = getStore().get<{ disableUpdate?: boolean }>('enterprise_config');
    if (enterprise?.disableUpdate) {
      return { success: false, state: getAppUpdateCoordinator().getState(), error: 'Updates are managed by enterprise' };
    }
    return getAppUpdateCoordinator().installReadyUpdate();
  });

  ipcMain.handle(AppUpdateIpc.GetCompletedUpdate, async () => {
    return { version: getAppUpdateCoordinator().consumeCompletedUpdateVersion() };
  });

  // Installing quits the app, so the renderer asks before interrupting a
  // running agent turn or scheduled task.
  ipcMain.handle(AppUpdateIpc.GetActiveWorkloads, async (): Promise<AppUpdateActiveWorkloads> => {
    return { hasActiveWorkloads: hasActiveGatewayWorkloads() };
  });

  // Helper: detect if a URL belongs to GitHub Copilot and apply token refresh on 401.
  const isCopilotUrl = (url: string) => url.includes('githubcopilot.com');
  const retryCopilotWithRefreshedToken = async (opts: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }): Promise<{ headers: Record<string, string>; retried: boolean }> => {
    try {
      const state = await refreshCopilotTokenNow();
      const refreshedHeaders = { ...opts.headers, Authorization: `Bearer ${state.copilotToken}` };
      console.log('[CopilotRetry] token refreshed, retrying request');
      return { headers: refreshedHeaders, retried: true };
    } catch (err) {
      console.warn('[CopilotRetry] token refresh failed, not retrying:', err);
      return { headers: opts.headers, retried: false };
    }
  };

  // noAuth 请求共用的非持久隔离 session。
  // 这里必须复用同一个 partition：按请求随机取名字会让 Electron 为每次调用新建一个
  // network context（socket pool / DNS 缓存 / 代理解析各一份），而这些非持久 session
  // 直到 app 退出都不会回收——登录、发码、登出各来几次就会一路累积。
  let noAuthIsolatedSession: ReturnType<typeof session.fromPartition> | null = null;
  const getNoAuthIsolatedSession = () => {
    if (!noAuthIsolatedSession) {
      noAuthIsolatedSession = session.fromPartition('noauth-isolated');
    }
    return noAuthIsolatedSession;
  };

  // API 代理处理程序 - 解决 CORS 问题
  ipcMain.handle(
    ApiIpcChannel.Fetch,
    async (
      _event,
      options: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
        noAuth?: boolean;
        timeoutMs?: number;
      },
    ) => {
      const sanitizedUrl = sanitizeUrlForLog(options.url);
      console.log(
        `[api:fetch] ${options.method} ${sanitizedUrl}, headers: ${serializeForLog(options.headers)}, body: ${serializeApiPayloadForLog(options.url, options.body)}`,
      );

      const doFetch = async (headers: Record<string, string>) => {
        // noAuth 请求：接口不需要携带任何登录态，发之前必须把目标站点在
        // defaultSession 上的 cookie 删干净，否则残留会话 cookie 会让网关把
        // 验证码/登录请求判到旧账号头上（导致「账号停用」等权限类误报）。
        // 注意 clearStorageData({ origin }) 对 domain cookie 可能漏网，这里用
        // cookies API 按域名逐个移除，确保这条链路出去时零登录态。
        if (options.noAuth) {
          try {
            const host = new URL(options.url).hostname.toLowerCase();
            const cookies = await session.defaultSession.cookies.get({});
            let removed = 0;
            for (const cookie of cookies) {
              const domain = (cookie.domain || '').toLowerCase();
              const bareDomain = domain.replace(/^\./, '');
              const isMatch = domain === host
                || bareDomain === host
                || host.endsWith('.' + bareDomain);
              if (!isMatch) continue;
              const cookieUrl = `${cookie.secure ? 'https://' : 'http://'}${bareDomain}${cookie.path || '/'}`;
              try {
                await session.defaultSession.cookies.remove(cookieUrl, cookie.name);
                removed += 1;
              } catch {
                // 单条删除失败不阻断整链路，尽力删
              }
            }
            if (removed > 0) {
              console.log(`[api:fetch] noAuth cleared ${removed} cookie(s) for ${host}`);
            }
          } catch (err) {
            console.warn('[api:fetch] noAuth cookie clear failed:', err);
          }
        }

        // 可选调用方级限时（如验证码发送）；不传则不限时（保留 SSE 等长连接场景）
        const timeoutSignal = (typeof options.timeoutMs === 'number' && options.timeoutMs > 0)
          ? AbortSignal.timeout(options.timeoutMs)
          : undefined;

        // noAuth 请求走非持久隔离 session（不读 defaultSession 任何 cookie/缓存），
        // 从根上保证请求零登录态——即使 defaultSession 里有删不干净的残留，网关也
        // 绝不会把验证码/登录请求判到旧账号头上。该 session 不落盘，但按 partition
        // 名复用（见 getNoAuthIsolatedSession），避免每次请求新建一个永不回收的
        // network context。
        const fetchSession = options.noAuth
          ? getNoAuthIsolatedSession()
          : session.defaultSession;

        const startedAt = Date.now();
        // 分三段打日志：发出 / 收到响应头 / 读完 body。只打一条「-> 200」的话，请求一旦
        // 挂在读 body 上（body 流既不结束也不报错），日志里就只剩「发出」没有「回来」，
        // 与「请求根本没发出去」无法区分。
        console.log(
          `[api:fetch] ${options.method} ${sanitizedUrl} -> sent (noAuth=${options.noAuth === true}, timeoutMs=${options.timeoutMs ?? 'none'})`,
        );

        const response = await fetchSession.fetch(options.url, {
          method: options.method,
          headers: options.noAuth
            ? Object.fromEntries(Object.entries(headers).filter(([name]) => !['authorization', 'proxy-authorization', 'cookie'].includes(name.toLowerCase())))
            : headers,
          body: options.body,
          signal: timeoutSignal,
          ...(options.noAuth ? { credentials: 'omit' as const } : {}),
        });

        const contentType = response.headers.get('content-type') || '';
        let data: string | object;

        console.log(
          `[api:fetch] ${options.method} ${sanitizedUrl} <- headers ${response.status} (${Date.now() - startedAt}ms, contentType=${contentType || 'none'})`,
        );

        const bodyStartedAt = Date.now();
        if (contentType.includes('text/event-stream')) {
          data = await response.text();
        } else if (contentType.includes('application/json')) {
          data = await response.json();
        } else {
          data = await response.text();
        }
        console.log(
          `[api:fetch] ${options.method} ${sanitizedUrl} <- body done (${Date.now() - bodyStartedAt}ms)`,
        );

        return {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          data,
        };
      };

      try {
        const { fetchWithSessionRecovery } = await import('./libs/authenticatedApiRecovery');
        let result = await fetchWithSessionRecovery(options, doFetch, {
          getTokens: getAuthTokens,
          getSessionKey: () => `${authAccountGeneration}:${getCurrentOwnerAccountKey()}`,
          getRendererToken: () => getStore().get<{ userInfo?: { token?: string } }>('user_config')?.userInfo?.token,
          trustedOrigins: [getNextclawAdminBaseUrl(), getAppBackendBaseUrl()].map(url => new URL(url).origin),
          refresh: reason => authSessionManager.refresh(reason),
          expire: () => clearLocalAuthSession({ reason: AuthSessionChangeReason.RefreshRejected, notifyRenderer: true }),
        });
        console.log(
          `[api:fetch] ${options.method} ${sanitizedUrl} -> ${result.status} ${result.statusText}`,
          serializeApiPayloadForLog(options.url, result.data),
        );

        // Auto-retry once for Copilot 401/403
        if (
          !result.ok &&
          (result.status === 401 || result.status === 403) &&
          isCopilotUrl(options.url)
        ) {
          console.log('[api:fetch] Copilot auth error, attempting token refresh and retry');
          const { headers: refreshedHeaders, retried } =
            await retryCopilotWithRefreshedToken(options);
          if (retried) {
            result = await doFetch(refreshedHeaders);
            console.log(`[api:fetch] retry -> ${result.status} ${result.statusText}`);
          }
        }

        return result;
      } catch (error) {
        console.error(
          `[api:fetch] ${options.method} ${sanitizedUrl} -> ERROR:`,
          error instanceof Error ? error.message : error,
        );
        return {
          ok: false,
          status: 0,
          statusText: error instanceof Error ? error.message : 'Network error',
          headers: {},
          data: null,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
  );

  // SSE 流式 API 代理
  ipcMain.handle(
    'api:stream',
    async (
      event,
      options: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
        requestId: string;
      },
    ) => {
      const controller = new AbortController();

      // 存储 controller 以便后续取消
      activeStreamControllers.set(options.requestId, controller);

      try {
        let response = await session.defaultSession.fetch(options.url, {
          method: options.method,
          headers: options.headers,
          body: options.body,
          signal: controller.signal,
        });

        // Auto-retry once for Copilot 401/403
        if (
          !response.ok &&
          (response.status === 401 || response.status === 403) &&
          isCopilotUrl(options.url)
        ) {
          console.log('[api:stream] Copilot auth error, attempting token refresh and retry');
          const { headers: refreshedHeaders, retried } =
            await retryCopilotWithRefreshedToken(options);
          if (retried) {
            response = await session.defaultSession.fetch(options.url, {
              method: options.method,
              headers: refreshedHeaders,
              body: options.body,
              signal: controller.signal,
            });
            console.log(`[api:stream] retry -> ${response.status} ${response.statusText}`);
          }
        }

        if (!response.ok) {
          const errorData = await response.text();
          activeStreamControllers.delete(options.requestId);
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            error: errorData,
          };
        }

        if (!response.body) {
          activeStreamControllers.delete(options.requestId);
          return {
            ok: false,
            status: response.status,
            statusText: 'No response body',
          };
        }

        // 读取流式响应并通过 IPC 发送
        const reader = response.body.getReader();
        const decoder = new TextDecoder();

        const readStream = async () => {
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                event.sender.send(`api:stream:${options.requestId}:done`);
                break;
              }
              const chunk = decoder.decode(value);
              event.sender.send(`api:stream:${options.requestId}:data`, chunk);
            }
          } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') {
              event.sender.send(`api:stream:${options.requestId}:abort`);
            } else {
              event.sender.send(
                `api:stream:${options.requestId}:error`,
                error instanceof Error ? error.message : 'Stream error',
              );
            }
          } finally {
            activeStreamControllers.delete(options.requestId);
          }
        };

        // 异步读取流，立即返回成功状态
        readStream();

        return {
          ok: true,
          status: response.status,
          statusText: response.statusText,
        };
      } catch (error) {
        activeStreamControllers.delete(options.requestId);
        return {
          ok: false,
          status: 0,
          statusText: error instanceof Error ? error.message : 'Network error',
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
  );

  // 取消流式请求
  ipcMain.handle('api:stream:cancel', (_event, requestId: string) => {
    const controller = activeStreamControllers.get(requestId);
    if (controller) {
      controller.abort();
      activeStreamControllers.delete(requestId);
      return true;
    }
    return false;
  });

  // ─── end OAuth ───

  // 企微 SDK 授权弹窗白名单域名
  const WECOM_AUTH_HOSTNAMES = new Set([
    'work.weixin.qq.com',
    'open.work.weixin.qq.com',
    'wwcdn.weixin.qq.com',
  ]);

  const isWecomAuthUrl = (url: string): boolean => {
    try {
      const hostname = new URL(url).hostname;
      return WECOM_AUTH_HOSTNAMES.has(hostname);
    } catch {
      return false;
    }
  };

  const isArtifactSandboxUrl = (url: string): boolean => {
    try {
      const pathname = new URL(url).pathname;
      return (
        pathname.endsWith('/artifact-react-sandbox.html') ||
        pathname.includes('/vendor/react.production.min.js') ||
        pathname.includes('/vendor/react-dom.production.min.js') ||
        pathname.includes('/vendor/babel.min.js')
      );
    } catch {
      return false;
    }
  };

  // 设置 Content Security Policy
  const sanitizeResponseHeaders = (
    headers: Record<string, string[]> | undefined
  ): Record<string, string[]> => {
    if (!headers) return {};
    const result: Record<string, string[]> = {};
    for (const [key, values] of Object.entries(headers)) {
      const safe = values.filter(v => {
        for (let i = 0; i < v.length; i++) {
          if (v.charCodeAt(i) > 255) return false;
        }
        return true;
      });
      if (safe.length > 0) {
        result[key] = safe;
      }
    }
    return result;
  };

  const setContentSecurityPolicy = () => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      // 跳过企微授权页面，让其使用自身的 CSP（否则外部脚本被阻止导致空白页）
      if (isWecomAuthUrl(details.url)) {
        callback({ responseHeaders: sanitizeResponseHeaders(details.responseHeaders) });
        return;
      }

      // 跳过 artifact 沙箱及其 vendor 脚本的 CSP（iframe sandbox="allow-scripts" 隔离）
      if (isArtifactSandboxUrl(details.url)) {
        callback({ responseHeaders: sanitizeResponseHeaders(details.responseHeaders) });
        return;
      }

      // 跳过 HTML 预览服务器的 CSP（本地 HTTP Server 提供文件类 HTML 预览）
      if (isPreviewServerUrl(details.url)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }

      const devPort = process.env.ELECTRON_START_URL?.match(/:(\d+)/)?.[1] || '5180';
      const appDocumentUrl = isDev
        ? DEV_SERVER_URL
        : pathToFileURL(PACKAGED_RENDERER_ENTRY_PATH).href;
      const isMainAppDocument = isMainApplicationDocument({
        applicationUrl: appDocumentUrl,
        requestedUrl: details.url,
        resourceType: details.resourceType,
      });
      // Word shaping compiles a local HarfBuzz WASM module. Limit that capability to the main
      // application document instead of enabling JavaScript eval for every renderer response.
      // The initial theme is carried in the document query string, which must not affect matching.
      const contentSecurityPolicy = buildMainWindowContentSecurityPolicy({
        isDev, devPort, allowWordWasm: isMainAppDocument,
      });

      callback({
        responseHeaders: {
          ...sanitizeResponseHeaders(details.responseHeaders),
          'Content-Security-Policy': contentSecurityPolicy,
        },
      });
    });
  };

  // 创建主窗口
  const createWindow = () => {
    // 退出中不再创建：清理流程已经 hide 掉所有窗口，新建会把界面又弹回来。
    if (isQuitting) return;
    // 如果窗口已经存在，就不再创建新窗口
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }
    mainWindow = null;
    isOpenSessionFromNotificationReady = false;
    hasRenderedFirstFrame = false;
    pendingShowOnFirstFrame = false;

    const initialWindowState = resolveInitialAppWindowState(
      getStore().get(AppWindowStoreKey.State),
      windowStatePersist.getDisplayWorkAreas(),
    );
    const { isMaximized: shouldRestoreMaximized, ...initialWindowBounds } = initialWindowState;

    const migrationWindow = takeBrandMigrationWindow();
    mainWindow = migrationWindow ?? new BrowserWindow({
      ...initialWindowBounds,
      title: PRODUCT_NAME,
      icon: getAppIconPath(),
      ...(isMac
        ? {
            // 'hidden'（非 hiddenInset）才能用 setWindowButtonVisibility
            // 运行时按侧栏折叠状态隐藏/恢复红绿灯
            titleBarStyle: 'hidden' as const,
            trafficLightPosition: { x: 20, y: 26 },
          }
        : isWindows
          ? {
              frame: false,
              titleBarStyle: 'hidden' as const,
            }
          : {
              titleBarStyle: 'hidden' as const,
              titleBarOverlay: getTitleBarOverlayOptions(),
            }),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        // Preload imports many local modules; Electron's sandboxed preload
        // environment can prevent those modules from loading in packaged builds.
        sandbox: false,
        webSecurity: true,
        preload: PRELOAD_PATH,
        // 渲染进程的环境身份由主进程给出，而不是构建期烘焙进 renderer bundle。
        // renderer 自己推断时只有 import.meta.env.DEV（打包后恒 false）可兜底，
        // 于是 test 包会静默落到 prod 域名：拿测试环境 token 打生产接口 → 401 →
        // 强制登出 → 定时任务没有凭证（2026-10-13 现场，main-2026-10-13.log
        // 15:10:39 那条 enterprise/logo 401）。主进程的 APP_PROFILE 有
        // inferPackagedAppProfile() 兜底，这里把同一个值交给 preload。
        additionalArguments: [`--nextwork-app-profile=${APP_PROFILE}`],
        backgroundThrottling: false,
        devTools: isDev,
        spellcheck: false,
        webviewTag: true,
        enableWebSQL: false,
        autoplayPolicy: 'document-user-activation-required',
        disableDialogs: true,
        navigateOnDragDrop: false,
      },
      backgroundColor: getInitialTheme() === 'dark' ? '#0F1117' : '#F8F9FB',
      show: false,
      autoHideMenuBar: true,
      enableLargerThanScreen: false,
    });
    const createdMainWindow = mainWindow;

    // 设置 macOS Dock 图标（开发模式下 Electron 默认图标不是应用 Logo）
    if (isMac && isDev) {
      const iconPath = getNotificationIconPath();
      if (iconPath) {
        app.dock.setIcon(nativeImage.createFromPath(iconPath));
      }
    }

    // 禁用窗口菜单
    mainWindow.setMenu(null);

    // 处理 window.open 请求（企微 SDK 授权弹窗等）
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isWecomAuthUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 950,
            height: 640,
            title: '企业微信授权',
            autoHideMenuBar: true,
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
          },
        };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });

    mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.plugins = false;
      webPreferences.devTools = isDev;
      webPreferences.partition = ArtifactBrowserPartition.Default;
      delete webPreferences.preload;
      webPreferences.preload = BROWSER_ANNOTATION_PRELOAD_PATH;

      params.partition = ArtifactBrowserPartition.Default;
      params.allowpopups = 'false';

      const src = params.src ?? '';
      if (src.startsWith('javascript:')) {
        event.preventDefault();
      }
    });

    // 监听子窗口创建事件（企微授权弹窗安全限制）
    mainWindow.webContents.on('did-create-window', childWindow => {
      // 限制子窗口只能导航到企微域名，防止被劫持到其他站点
      childWindow.webContents.on('will-navigate', (event, navUrl) => {
        if (!isWecomAuthUrl(navUrl)) {
          event.preventDefault();
        }
      });
    });

    // 设置窗口的最小尺寸
    mainWindow.setMinimumSize(MIN_APP_WINDOW_WIDTH, MIN_APP_WINDOW_HEIGHT);
    if (shouldRestoreMaximized) {
      mainWindow.maximize();
    }

    // Packaged builds keep the bounded watchdog for first launches delayed by
    // antivirus scanning. Development uses an explicit-failure retry controller
    // below so an actively loading Vite page is never cancelled by the watchdog.
    const LOAD_WATCHDOG_DELAYS_MS = [30_000, 45_000, 60_000, 90_000];
    let loadRecoveryAttempts = 0;
    let loadWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

    const clearLoadWatchdog = () => {
      if (loadWatchdogTimer) {
        clearTimeout(loadWatchdogTimer);
        loadWatchdogTimer = null;
      }
    };

    const scheduleLoadWatchdog = () => {
      clearLoadWatchdog();
      const delay = LOAD_WATCHDOG_DELAYS_MS[
        Math.min(loadRecoveryAttempts, LOAD_WATCHDOG_DELAYS_MS.length - 1)
      ];
      loadWatchdogTimer = setTimeout(() => {
        loadWatchdogTimer = null;
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (hasRenderedFirstFrame) return;
        if (!mainWindow.webContents.isLoadingMainFrame()) return;
        if (loadRecoveryAttempts >= LOAD_WATCHDOG_DELAYS_MS.length) {
          console.error(
            `[Main] window still not loaded after ${loadRecoveryAttempts} reload attempts, giving up`,
          );
          return;
        }
        loadRecoveryAttempts++;
        console.warn(
          `[Main] window load watchdog: still loading after ${delay}ms, reload attempt ${loadRecoveryAttempts}/${LOAD_WATCHDOG_DELAYS_MS.length}`,
        );
        scheduleReload('load-watchdog');
        scheduleLoadWatchdog();
      }, delay);
    };
    if (!isDev) {
      scheduleLoadWatchdog();
    }

    // 兜底显示:首帧迟迟不来时,宁可让用户看到纯背景色的窗口,也不能看起来
    // "应用没打开"。开机自启保持仅托盘,不弹窗。
    const SHOW_FALLBACK_DELAY_MS = 10_000;
    const showFallbackTimer = setTimeout(() => {
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() || hasRenderedFirstFrame) return;
      if (isAutoLaunched()) return;
      console.warn(
        `[Main] window not ready after ${SHOW_FALLBACK_DELAY_MS}ms, showing it before first paint`,
      );
      pendingShowOnFirstFrame = false;
      mainWindow.show();
    }, SHOW_FALLBACK_DELAY_MS);

    // 兜底：renderer 始终不首帧（卡死/未挂载）时，知识审计的待跑批次也不能无限期
    // 饿着。一次性守卫保证与 window:renderer-first-paint 触发幂等。
    // 该定时器在窗口 closed 时清除（见下方 clearTimeout）：若窗口在首帧前就关闭且不足
    // 10s，恢复会推迟到下一个窗口或下次启动。
    const KNOWLEDGE_AUDIT_RESUME_FALLBACK_DELAY_MS = 10_000;
    const knowledgeAuditResumeFallbackTimer = setTimeout(() => {
      startKnowledgeAuditResume();
    }, KNOWLEDGE_AUDIT_RESUME_FALLBACK_DELAY_MS);

    let hasOpenedDevelopmentTools = false;
    const developmentLoadRecovery: DevelopmentMainWindowLoadRecovery | null = isDev
      ? createDevelopmentMainWindowLoadRecovery({
          isTargetAvailable: () => !isQuitting && !createdMainWindow.isDestroyed(),
          loadDevelopmentUrl: () => createdMainWindow.loadURL(
            withInitialThemeQuery(DEV_SERVER_URL, getInitialTheme()),
          ),
          loadErrorPage: () => createdMainWindow.loadFile(
            path.join(__dirname, '../resources/error.html'),
          ),
        })
      : null;

    // ─── 临时诊断：启动白屏 DOM 探针（2026-09-24）────────────────────────────
    // 用户报"启动白屏"，但白屏那一刻 main 侧日志一片空白，renderer 也没打任何东西，
    // 无法判断当时 DOM 里究竟有什么、renderer 是不是卡死。这里在每次页面加载完成后
    // 每秒抓一次 #root 快照：executeJavaScript 带 900ms 超时，超时即等于 renderer
    // 主线程卡死（这是纯日志做不到的判据）。40 秒后自停。
    // 定位结束后整段删除，连同下面四个 webContents 事件日志。
    const STARTUP_PAINT_PROBE_DURATION_MS = 40_000;
    const STARTUP_PAINT_PROBE_INTERVAL_MS = 1_000;
    const STARTUP_PAINT_PROBE_QUERY = `(() => {
      const root = document.getElementById('root');
      const body = document.body;
      const raw = body && body.innerText ? body.innerText : '';
      const text = raw.replace(/\\s+/g, ' ').trim();
      return JSON.stringify({
        ready: document.readyState,
        vis: document.visibilityState,
        rootKids: root ? root.childElementCount : -1,
        rootHtmlLen: root ? root.innerHTML.length : -1,
        bodyKids: body ? body.childElementCount : -1,
        hasSidebar: !!document.querySelector('aside, nav, [data-sidebar]'),
        hasCoworkFrame: !!document.querySelector('[data-skin-cowork-frame]'),
        textLen: text.length,
        text: text.slice(0, 90),
      });
    })()`;
    let startupPaintProbeTimer: NodeJS.Timeout | null = null;

    const stopStartupPaintProbe = (): void => {
      if (startupPaintProbeTimer !== null) {
        clearInterval(startupPaintProbeTimer);
        startupPaintProbeTimer = null;
      }
    };

    const probeStartupPaintOnce = async (elapsedMs: number): Promise<void> => {
      const target = mainWindow;
      if (!target || target.isDestroyed()) return;
      const startedAt = Date.now();
      let snapshot: string;
      try {
        snapshot = await Promise.race([
          target.webContents.executeJavaScript(STARTUP_PAINT_PROBE_QUERY, true) as Promise<string>,
          new Promise<string>(resolve => setTimeout(() => resolve('__TIMEOUT__'), 900)),
        ]);
      } catch (error) {
        snapshot = `__ERROR__ ${error instanceof Error ? error.message : String(error)}`;
      }
      const cost = Date.now() - startedAt;
      if (snapshot === '__TIMEOUT__') {
        console.warn(`[StartupPaint] +${elapsedMs}ms RENDERER UNRESPONSIVE (no reply within ${cost}ms)`);
        return;
      }
      console.log(`[StartupPaint] +${elapsedMs}ms ${snapshot} (reply ${cost}ms)`);
    };

    const startStartupPaintProbe = (): void => {
      stopStartupPaintProbe();
      const probeStartedAt = Date.now();
      console.log('[StartupPaint] probe started (page loaded)');
      startupPaintProbeTimer = setInterval(() => {
        const elapsedMs = Date.now() - probeStartedAt;
        if (elapsedMs > STARTUP_PAINT_PROBE_DURATION_MS) {
          stopStartupPaintProbe();
          console.log('[StartupPaint] probe finished');
          return;
        }
        void probeStartupPaintOnce(elapsedMs);
      }, STARTUP_PAINT_PROBE_INTERVAL_MS);
    };

    mainWindow.webContents.on('did-start-loading', () => {
      console.log('[StartupPaint] did-start-loading (page load/reload begins)');
    });
    mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.warn(`[StartupPaint] did-fail-load code=${code} desc="${description}" url=${url}`);
    });
    mainWindow.webContents.on('unresponsive', () => {
      console.warn('[StartupPaint] webContents UNRESPONSIVE');
    });
    mainWindow.webContents.on('responsive', () => {
      console.log('[StartupPaint] webContents responsive again');
    });

    const onMainWindowLoaded = () => {
      developmentLoadRecovery?.handleDidFinishLoad();
      clearLoadWatchdog();
      loadRecoveryAttempts = 0;
      startStartupPaintProbe();
      // NOTE: 不在此 markFirstFrameRendered。ready-to-show 之后（或之前）到达的
      // did-finish-load 若 mark 会抢在 renderer 提交对话主界面之前消费
      // pendingShowOnFirstFrame，导致窗口过早显示（空框架）。首次显示仅由
      // renderer 的 window:renderer-first-paint IPC 触发；这里保持
      // hasRenderedFirstFrame=false，第二次实例/任务栏点击等提前唤起会排队等待。
      if (
        shouldOpenDevTools
        && !hasOpenedDevelopmentTools
        && !createdMainWindow.isDestroyed()
      ) {
        hasOpenedDevelopmentTools = true;
        createdMainWindow.webContents.openDevTools();
      }
      windowStatePersist.emitState();
      if (openClawEngineManager && !mainWindow?.isDestroyed()) {
        mainWindow.webContents.send(
          OpenClawEngineIpc.OnProgress,
          openClawEngineManager.getStatus(),
        );
      }
    };
    mainWindow.webContents.on('did-finish-load', onMainWindowLoaded);

    // 处理窗口关闭
    mainWindow.on('close', (e) => {
      windowStatePersist.cleanup();
      windowStatePersist.persist();
      console.log(`[Main] main window close event, isQuitting=${isQuitting}, isDev=${isDev}, platform=${process.platform}, fullscreen=${mainWindow?.isFullScreen() ?? false}, visible=${mainWindow?.isVisible() ?? false}`);

      // In development, close should actually quit so `npm run electron:dev`
      // restarts from a clean process. In production we keep tray behavior.
      if (mainWindow && !isQuitting && !isDev) {
        e.preventDefault();
        hideMainWindowForClose(mainWindow);
      }
    });

    mainWindow.on('focus', () => {
      getDesktopNotificationManager().handleWindowFocused();
    });
    mainWindow.on('show', () => agentBrowserHost?.setWindowVisible(true));
    mainWindow.on('restore', () => agentBrowserHost?.setWindowVisible(true));
    mainWindow.on('hide', () => agentBrowserHost?.setWindowVisible(false));
    mainWindow.on('minimize', () => agentBrowserHost?.setWindowVisible(false));

    // 处理渲染进程崩溃或退出
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      authCallbackRouter.markRendererUnavailable();
      console.error('Window render process gone:', details);
      scheduleReload('webContents-crashed');
    });

// Register failure handling before the first navigation. In development,
    // the controller deduplicates the event and loadURL promise rejection.
    mainWindow.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) return;
if (errorCode === MainWindowLoadErrorCode.Aborted) {
          developmentLoadRecovery?.handleDidFailLoad({
            errorCode,
            errorDescription,
            isMainFrame,
            validatedUrl: validatedURL,
          });
          return;
        }
        if (isDev) {
          developmentLoadRecovery?.handleDidFailLoad({
            errorCode,
            errorDescription,
            isMainFrame,
            validatedUrl: validatedURL,
          });
        } else {
          console.error('Page failed to load:', errorCode, errorDescription);
          if (loadRecoveryAttempts >= LOAD_WATCHDOG_DELAYS_MS.length) return;
          loadRecoveryAttempts++;
          console.warn(
            `[Main] retrying window load after failure (attempt ${loadRecoveryAttempts}/${LOAD_WATCHDOG_DELAYS_MS.length})`,
          );
          setTimeout(() => {
            scheduleReload('did-fail-load');
            scheduleLoadWatchdog();
          }, 3_000);
        }
      },
    );
    mainWindow.once('ready-to-show', () => {
      developmentLoadRecovery?.handleFirstPaint();
      clearLoadWatchdog();
    });
    mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        isOpenSessionFromNotificationReady = false;
      }
      authCallbackRouter.handleNavigationStarted({ isMainFrame, isInPlace });
    });

    if (!migrationWindow && isDev) {
      developmentLoadRecovery?.start();
    } else if (!migrationWindow) {
      // The packaged main bundle lives at dist-electron/main/main.js (tsc emits
      // with its src/main/ structure preserved), so __dirname is dist-electron/main
      // and a relative ../dist climb lands in dist-electron/dist — wrong (the
      // 20260911 white-screen root cause). Resolve from the asar root instead so
      // the path is correct regardless of how deep main.js is nested (same
      // pattern as LibraryThumbnailRenderer's productionHtmlPath).
      void createdMainWindow.loadFile(PACKAGED_RENDERER_ENTRY_PATH).catch(error => {
        console.error('[Main] failed to start loading the packaged renderer:', error);
      });
    }

    // 当窗口关闭时，清除引用
    mainWindow.on('closed', () => {
      stopStartupPaintProbe();
      developmentLoadRecovery?.dispose();
      clearLoadWatchdog();
      clearTimeout(showFallbackTimer);
      clearTimeout(knowledgeAuditResumeFallbackTimer);
      windowStatePersist.cleanup();
      authCallbackRouter.markRendererUnavailable();
      isOpenSessionFromNotificationReady = false;
      agentBrowserHost?.setWindowVisible(false);
      mainWindow = null;
    });

    windowStatePersist.bindWindowEvents(initialWindowBounds, shouldRestoreMaximized);

    // 首次显示改由 renderer 主导：ready-to-show 触发时 #root 尚未挂载 React（只是
    // 空背景首帧），此时 show 会闪现"空框架 + 左上角启动条"。renderer 渲染出对话
    // 主界面后发 window:renderer-first-paint IPC，由对应 IPC 处理器消费
    // 下方 pendingShowOnFirstFrame 排队再显示，打开瞬间即是对话界面数据。
    // 开机自启仍不弹窗，仅托盘。
    const onMainWindowReady = () => {
      // 退出流程里首帧可能刚好赶在 hide 之后到达：再排一次显示会把已经藏掉的
      // 窗口放回来，托盘与 cron 轮询也没必要再起。
      if (isQuitting) return;
      if (!isAutoLaunched()) {
        pendingShowOnFirstFrame = true;
      }
      // Initialize main-process i18n from stored language before creating UI elements.
      const initLang = getStore().get<{ language?: string }>('app_config')?.language;
      setLanguage(initLang === 'en' ? 'en' : 'zh');
      // macOS 的应用菜单是应用级的，窗口上的 setMenu(null) 管不到它：不显式设置就会
      // 挂上 Electron 内置的英文默认菜单（Electron/File/Edit/View/Window）。
      applyMacAppMenu({ productName: PRODUCT_NAME, isDev });
      // 窗口就绪后创建系统托盘
      createTray(() => isQuitting ? null : mainWindow);

      // Start cron polling after the window is ready.
      (async () => {
        try {
          getCronJobService().startPolling();
        } catch (err) {
          console.warn(
            '[Main] CronJobService not available yet, will start polling when OpenClaw is ready:',
            err,
          );
        }

        // One-time migration: move tasks from legacy SQLite tables to OpenClaw gateway.
        migrateScheduledTasksToOpenclaw({
          db: getStore().getDatabase(),
          getKv: key => getStore().get(key),
          setKv: (key, value) => getStore().set(key, value),
          cronJobService: getCronJobService(),
        }).catch(err => {
          console.warn('[Main] Scheduled tasks migration failed:', err);
        });

        // One-time migration: copy legacy run history to OpenClaw cron/runs/ JSONL files.
        migrateScheduledTaskRunsToOpenclaw({
          db: getStore().getDatabase(),
          getKv: key => getStore().get(key),
          setKv: (key, value) => getStore().set(key, value),
          openclawStateDir: getOpenClawEngineManager().getStateDir(),
        }).catch(err => {
          console.warn('[Main] Scheduled task run history migration failed:', err);
        });
      })();
    };
    if (migrationWindow) {
      // The migration renderer has already loaded and shown this same window.
      onMainWindowLoaded();
      onMainWindowReady();
      agentBrowserHost?.setWindowVisible(mainWindow.isVisible());
      setBrandMigrationState({ phase: BrandMigrationPhase.Ready });
    } else mainWindow.once('ready-to-show', onMainWindowReady);
  };

  ensureMainWindowForReason = (reason: string): BrowserWindow | null => {
    if (isQuitting) return null;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    console.log(`[Main] recreating main window after ${reason}`);
    createWindow();
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  };

  let isCleanupFinished = false;
  let isCleanupInProgress = false;

  const escapeDataMigrationHtml = (value: string): string => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  const showDataMigrationRestoreProgressWindow = async (): Promise<void> => {
    if (dataMigrationRestoreWindow && !dataMigrationRestoreWindow.isDestroyed()) {
      dataMigrationRestoreWindow.show();
      dataMigrationRestoreWindow.focus();
      return;
    }

    const dark = nativeTheme.shouldUseDarkColors;
    const windowTitle = t('dataMigrationRestoreProgressTitle');
    const title = escapeDataMigrationHtml(windowTitle);
    const desc = escapeDataMigrationHtml(t('dataMigrationRestoreProgressDesc'));
    const warning = escapeDataMigrationHtml(t('dataMigrationRestoreProgressWarning'));
    const background = dark ? '#111827' : '#f8fafc';
    const surface = dark ? '#1f2937' : '#ffffff';
    const foreground = dark ? '#f9fafb' : '#111827';
    const secondary = dark ? '#d1d5db' : '#4b5563';
    const border = dark ? '#374151' : '#e5e7eb';
    const primary = '#2563eb';
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: ${background};
      color: ${foreground};
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .panel {
      width: min(360px, calc(100vw - 40px));
      border: 1px solid ${border};
      border-radius: 14px;
      background: ${surface};
      padding: 28px 24px;
      text-align: center;
      box-shadow: 0 18px 50px rgba(0, 0, 0, 0.18);
    }
    .spinner {
      width: 42px;
      height: 42px;
      margin: 0 auto 18px;
      border-radius: 999px;
      border: 4px solid rgba(37, 99, 235, 0.18);
      border-top-color: ${primary};
      animation: spin 0.9s linear infinite;
    }
    h1 {
      margin: 0;
      font-size: 17px;
      line-height: 1.4;
      font-weight: 650;
    }
    p {
      margin: 12px 0 0;
      color: ${secondary};
      font-size: 13px;
      line-height: 1.65;
    }
    .warning {
      margin-top: 18px;
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(245, 158, 11, 0.12);
      color: ${dark ? '#fde68a' : '#92400e'};
      text-align: left;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <main class="panel">
    <div class="spinner" aria-hidden="true"></div>
    <h1>${title}</h1>
    <p>${desc}</p>
    <p class="warning">${warning}</p>
  </main>
</body>
</html>`;

    const progressWindow = new BrowserWindow({
      width: 440,
      height: 300,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: windowTitle,
      autoHideMenuBar: true,
      backgroundColor: background,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        partition: `data-migration-restore-${Date.now()}`,
      },
    });
    dataMigrationRestoreWindow = progressWindow;
    progressWindow.setMenu(null);
    progressWindow.on('closed', () => {
      if (dataMigrationRestoreWindow === progressWindow) {
        dataMigrationRestoreWindow = null;
      }
    });

    try {
      await progressWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    } catch (error) {
      console.warn('[DataMigration] failed to load restore progress window:', error);
    }
    if (!progressWindow.isDestroyed()) {
      progressWindow.show();
      progressWindow.focus();
    }
  };

  const releaseRendererWindowsForDataMigrationRestore = async (): Promise<void> => {
    const windows = BrowserWindow.getAllWindows()
      .filter(win => !win.isDestroyed() && win !== dataMigrationRestoreWindow);
    if (windows.length === 0) {
      return;
    }

    console.log(`[DataMigration] closing ${windows.length} renderer window(s) before restore.`);
    await Promise.all(windows.map(win => new Promise<void>(resolve => {
      let resolved = false;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (resolved) return;
        resolved = true;
        if (timeout) clearTimeout(timeout);
        resolve();
      };
      timeout = setTimeout(finish, 3_000);
      win.once('closed', finish);
      try {
        win.destroy();
      } catch (error) {
        console.warn('[DataMigration] failed to destroy renderer window before restore:', error);
        finish();
      }
    })));

    // Give Chromium a short window to release LevelDB handles such as Local Storage on Windows.
    await new Promise(resolve => { setTimeout(resolve, 500); });
  };

  // Read by the quit watchdog to report which cleanup step was in flight when
  // it had to force-exit.
  let currentAppCleanupStep = 'not-started';

  const runAppCleanup = async (
    reason = 'quit',
    options: { requireGatewayStopped?: boolean } = {},
  ): Promise<void> => {
    const cleanupStartedAt = Date.now();
    console.log(`[Main] App cleanup started for ${reason}`);
    // [W1-3 预期中断取证] 必须在任何 await 之前同步写（better-sqlite3 单语句，
    // 毫秒级）：20s watchdog 强杀或 OS 硬杀发生在后面的 await 里，这条写完才算
    // 「这轮清理的杀网关行为」留下了痕迹。渲染/状态机不动，仅取证。
    // fail-open：getStore() 在 store 未初始化（SIGTERM 早退/数据迁移早期窗口）
    // 或库已关闭时会 throw——取证写失败绝不允许中断清理链（否则网关不停，
    // 09-23 孤儿网关事故复发）。
    try {
      recordExpectedInterruption(getStore().getDatabase(), {
        atMs: Date.now(),
        cause: 'app-cleanup',
        trigger: reason,
        gatewaySpawnedAtMs: getOpenClawEngineManager().getGatewaySpawnedAt(),
      });
    } catch (error) {
      console.warn('[Main] expected-interruption ledger write failed (forensics only, cleanup continues):', error);
    }
    serverModelSyncRecovery.dispose();
    getOpenClawEngineManager().removeListener('status', notifyServerModelSyncReady);
    unsubscribeModelSyncRestart();
    currentAppCleanupStep = 'sync-teardown';
    docClassifyService.dispose();
    knowledgeAuditCoordinator?.dispose();
    skillManager?.stopWatching();
    stopMediaPollTimer();
    pendingMediaTasks.clear();
    mediaTasksHandledByStatusPolling.clear();
    mediaStatusPollCounts.clear();
    mediaTaskRequestedFileNames.clear();
    const browserHost = agentBrowserHost;
    agentBrowserHost = null;

    if (browserHost) {
      currentAppCleanupStep = 'agent-browser-storage';
      await browserHost.dispose().catch(error => {
        console.error('[AgentBrowserHost] Failed to flush persistent browser storage on quit:', error);
      });
    }

    // DingTalk scan token now SURVIVES quit + relaunch (2026-09-11 用户拍板):
    // the 30-day refresh window is the single source of truth. Expiry is
    // handled by the existing machinery — isRefreshTokenValid gates injection,
    // the server-side probe clears revoked tokens, and 401s during calls clear
    // too. Do NOT clear the token here: quitting must not log the user out.

    // Stop cron polling before tearing down OpenClaw so shutdown does not race
    // with a late poll that tries to restart or read bundled gateway files.
    try {
      getCronJobService().stopPolling();
    } catch {
      // CronJobService may not have been initialized — safe to ignore.
    }

    // Stop Cowork sessions without blocking shutdown.
    if (coworkEngineRouter) {
      console.log('[Main] Stopping cowork sessions...');
      coworkEngineRouter.stopAllSessions();
    }
    if (openClawRuntimeAdapter) {
      openClawRuntimeAdapter.disconnectGatewayClient();
    }

    // Stop skill services.
    currentAppCleanupStep = 'skill-services';
    const skillServices = getSkillServiceManager();
    await skillServices.stopAll();

    // Stop all IM gateways gracefully.
    if (imGatewayManager) {
      currentAppCleanupStep = 'im-gateways';
      await imGatewayManager.stopAll().catch(err => {
        console.error('[IM Gateway] Error stopping gateways on quit:', err);
      });
    }

    // Stop the gateway before closing the local HTTP proxies below: the
    // gateway is their client, and closing a server first would leave it
    // draining the gateway's keep-alive sockets.
    if (openClawEngineManager) {
      currentAppCleanupStep = 'openclaw-gateway';
      recordGatewayConnectionEvent('intentional-stop', { kind: 'app-quit' });
      await openClawEngineManager.stopGateway().catch(error => {
        console.error('[OpenClaw] Failed to stop gateway on quit:', error);
        // A restore replaces gateway state. Never write over it while an old
        // process still owns it, even if ordinary app exit is best-effort.
        if (options.requireGatewayStopped) throw error;
      });
    }

    currentAppCleanupStep = 'openai-compat-proxy';
    await stopCoworkOpenAICompatProxy().catch(error => {
      console.error('Failed to stop OpenAI compatibility proxy:', error);
    });

    currentAppCleanupStep = 'html-preview-server';
    await stopHtmlPreviewServer().catch(error => {
      console.error('[HtmlPreviewServer] Failed to stop:', error);
    });

    stopOpenClawTokenProxy();

    // Stop the DSH engine. It is spawned with our own executable
    // (process.execPath), so an orphaned instance keeps matching the
    // post-quit installer's `pgrep -f <App.app>` and aborts macOS installs
    // after 120s. It must be stopped here: runAppCleanupAndExit finishes with
    // `app.exit()`, which never emits will-quit, so the manager's
    // kill-on-will-quit hook would never run.
    currentAppCleanupStep = 'dsh-engine';
    try {
      await getDshEngineManager().stop();
    } catch (error) {
      console.error('[DSH] Failed to stop engine on quit:', error);
    }

    currentAppCleanupStep = 'store';
    sqliteBackupManager?.stopPeriodicBackupLoop();

    // 收割安装目录内的遗留子进程(2026-11-16 杜机更新卡死事故的补刀)。
    // 网关/引擎等正常清理在前——这步只兜漏网之鱼:引擎跑任务的 exec/bash
    // 子进程不在任何已知进程名单上,exe 却在安装树内(自带 runtime)。它们
    // 存活一天,旧目录就删不动,stock 卸载器 6×105s 盲等就重演。判据只认
    // 「exe 在安装树内」,绝不按命令行引用杀用户自己的程序(资源管理器/
    // 编辑器);外部占用者由安装器侧前置目录锁闸门弹窗提示。
    // fail-open:任何异常都不允许中断退出清理链。
    currentAppCleanupStep = 'stray-session-processes';
    try {
      const reaped = reapStrayInstallDirectoryProcesses(getInstallDirectory());
      if (reaped.reaped.length > 0) {
        console.log(
          `[Main] Reaped ${reaped.reaped.length} stray install-tree process(es) on quit:`,
          reaped.reaped.map(r => `pid=${r.pid} exe=${r.executablePath ?? 'unknown'}`).join('; '),
        );
      } else {
        console.log('[Main] No stray install-tree processes found on quit');
      }
    } catch (error) {
      console.warn('[Main] Stray process reap failed (non-fatal):', error);
    }

    unsubscribeLibrarySessionChanges?.();
    unsubscribeLibrarySessionChanges = null;
    libraryIndexService?.stop();
    libraryThumbnailRenderer.dispose();

    // Close the SQLite database to flush the WAL and release the file lock.
    try {
      getStore().close();
    } catch {
      // Store may not have been initialized — safe to ignore.
    }

    // Destroyed last so the tray icon keeps reflecting that the process is
    // still alive while cleanup runs; destroying it first made a hung cleanup
    // look like a finished exit while the process lived on invisibly.
    destroyTray();
    currentAppCleanupStep = 'done';
    console.log(`[Main] App cleanup finished for ${reason} in ${Date.now() - cleanupStartedAt}ms`);
  };

  // Hard ceiling for graceful cleanup. Past this the process force-exits and
  // logs the step that was still in flight: a hung await here used to leave an
  // invisible zombie (tray destroyed, no window) that only Task Manager could
  // kill — and that zombie is what the installer later has to hunt down.
  //
  // This is a budget, not a target: the happy path finishes in ~2s. It must
  // cover at least one gateway stop, which is the longest single step by
  // construction — stopOpenClawGatewayProcess waits 6s for SIGTERM before
  // SIGKILL and up to 2s more for the process to reap, so 8s. At the old 10s
  // ceiling, a quit that spent just 2s on the browser / skill-services /
  // IM-gateway steps ahead of it ran out of budget mid-stop, and
  // exitAppProcess(1) left the gateway alive — the exact orphan this watchdog
  // exists to prevent. 20s keeps the escape hatch while letting an ordinary
  // quit finish.
  const APP_CLEANUP_WATCHDOG_MS = 20_000;

  // 2026-11-20 更新卡死专项（Windows「仍在占用安装目录」连环报障的根因补齐）：
  // in-app 更新先拉安装器（Start-Process 不等返回）再走 quitAppWithoutConfirmation。
  // 安装器的 customCheckAppRunning → stopNextWorkProcesses 以 30×500ms kill 循环
  // 清场，但应用侧 if 这边在通用 20s 预算里排队清理（cowork 会话停服、IM 断连、
  // 网关 SIGTERM 6s+reap 2s……），两个进程互相对峙：应用「还没退完」在安装器
  // 眼里就是「仍在占用安装目录」。更新场景的清理完整性本来就不重要——安装器
  // 会把整棵树强杀重来，应用侧唯一要保的是「绝不僵尸化」。所以更新触发的退出
  // 走独立短预算：10s 内清不完直接 force exit，漏网的交给安装器补刀。
  // 判别串出现在 trigger 前缀即可命中（runAppCleanupAndExit 的 trigger 直传）。
  const APP_UPDATE_QUIT_TRIGGER_PREFIX = 'update install';
  const APP_UPDATE_CLEANUP_WATCHDOG_MS = 10_000;

  // While the quit confirmation is open on macOS, the parentless alert runs a
  // nested native loop: app.exit() only stops that modal session and the main
  // loop never quits, leaving a process that ignores every later exit call
  // (process.exit is mapped to app.exit in Electron's main process, so it is
  // no escape either). Cleanup has already run by the time this is called, so
  // killing the process outright is safe; electron-log writes synchronously.
  const exitAppProcess = (code: number) => {
    if (isMac && appQuitConfirmationGate.isPromptOpen()) {
      console.warn(`[Main] quit confirmation prompt still open, killing process instead of app.exit(${code})`);
      process.kill(process.pid, 'SIGKILL');
      return;
    }
    app.exit(code);
  };

  const runAppCleanupAndExit = (trigger: string) => {
    isCleanupInProgress = true;
    isQuitting = true;
    // 先把窗口全部藏掉再清理：清理是异步的（引擎停服、渠道断连都要等），
    // 不先给反馈的话界面会僵硬地挂着，用户以为程序卡死。窗口只是 hide，
    // renderer 还活着，清理流程该走的消息照走。
    hideAppWindowsForQuit();

    // 更新触发的退出走短预算（见 APP_UPDATE_CLEANUP_WATCHDOG_MS 注释）：
    // 应用侧清不完就退，安装器侧的 kill 循环 + 目录锁探测会兜底。
    // trigger 形态：'Windows update install' / 'macOS update install' /
    // 'Windows update installer wizard'（直接调用）或
    // 'before-quit:bypass:Windows update install'（经 gate 透传）——都含
    // 'update install' 串，前缀用 indexOf 覆盖两种形态。
    const isUpdateQuit = trigger.includes(APP_UPDATE_QUIT_TRIGGER_PREFIX);
    const watchdogBudgetMs = isUpdateQuit
      ? APP_UPDATE_CLEANUP_WATCHDOG_MS
      : APP_CLEANUP_WATCHDOG_MS;
    const watchdog = setTimeout(() => {
      console.error(
        `[Main] App cleanup did not finish within ${watchdogBudgetMs}ms (trigger=${trigger}, stuck at step: ${currentAppCleanupStep}), forcing exit`,
      );
      exitAppProcess(1);
    }, watchdogBudgetMs);

    // 把 trigger 传进去：runAppCleanup 的 reason 默认值是 'quit'，之前所有退出
    // 路径（用户确认/bypass/信号/force-exit）在 happy path 上都只打 'quit'，
    // 现场诊断时无法回答「谁退出的」（2026-11-09 诊断包 2e712cff：15:04/15:10
    // 两次静默退出全部候选路径都因缺日志不可归因）。
    void runAppCleanup(trigger)
      .catch(error => {
        console.error(`[Main] Cleanup error (trigger=${trigger}):`, error);
      })
      .finally(() => {
        clearTimeout(watchdog);
        isCleanupFinished = true;
        isCleanupInProgress = false;
        exitAppProcess(0);
      });
  };

  app.on('before-quit', e => {
    if (isCleanupFinished) return;

    e.preventDefault();
    if (isCleanupInProgress) {
      return;
    }

    const verdict = appQuitConfirmationGate.resolveQuitRequest();
    if (verdict === AppQuitRequestVerdict.Ignore) {
      return;
    }
    if (verdict === AppQuitRequestVerdict.Bypass) {
      // bypass = 程序化退出（更新安装/relaunch/OS 关机）先 armBypass 再 app.quit()，
      // quitAppWithoutConfirmation 已经打过它的 reason，这里补 verdict 一行，
      // 让 cleanup 日志（trigger=before-quit:bypass）可直接归因。
      // reason 优先拼进 trigger：更新安装的退出需要被看门狗识别（短预算），
      // 也让 cleanup 日志直接回答「谁触发的退出」而不是统一的 bypass。
      const bypassReason = appQuitConfirmationGate.takeArmedBypassReason();
      console.log('[Main] before-quit: quitting without confirmation (verdict=bypass)');
      runAppCleanupAndExit(bypassReason ? `before-quit:bypass:${bypassReason}` : 'before-quit:bypass');
      return;
    }

    // User-initiated quit (Cmd+Q, app menu, Dock, tray): scheduled tasks and
    // IM replies stop with the app, so ask first.
    // [W1-1 复核修正] 弹窗失败与否只有这条链知道（它持有 catch），用旗标传给
    // 结算段——finishPrompt 只报它知道的来源，两者合成才能给出不撒谎的归因。
    let promptFailed = false;
    void showAppQuitConfirmation()
      .then(
        confirmed => confirmed,
        error => {
          // Honor the quit rather than trap the user in a process that cannot
          // exit because its confirmation prompt is broken.
          console.error('[Main] quit confirmation prompt failed, quitting without it:', error);
          promptFailed = true;
          return true;
        },
      )
      .then(confirmed => {
        const { proceed, source } = appQuitConfirmationGate.finishPrompt(confirmed);
        if (!proceed) {
          console.log('[Main] quit cancelled at the confirmation prompt');
          return;
        }
        if (promptFailed) {
          console.log('[Main] before-quit: confirmation prompt errored, honoring quit');
          runAppCleanupAndExit('before-quit:prompt-error');
          return;
        }
        if (source === 'armed-bypass') {
          // 弹窗开着时程序化退出（更新安装/relaunch）插队：用户可能点了取消，
          // 归因不得记「用户确认」——与几行前的 quitAppWithoutConfirmation reason
          // 日志配对检索。
          console.log('[Main] before-quit: programmatic quit superseded the open confirmation prompt');
          runAppCleanupAndExit('before-quit:bypass-while-prompt');
          return;
        }
        // 弹窗确认是唯一没有程序化 reason 的退出来源——1111 现场两次静默
        // 退出唯一无法排除的候选就是它。打一行确认日志，cleanup 日志的
        // trigger=before-quit:quit-confirmed 即可直接归因。
        console.log('[Main] before-quit: user confirmed quit at the confirmation prompt');
        runAppCleanupAndExit('before-quit:quit-confirmed');
      });
  });

  const handleTerminationSignal = (signal: NodeJS.Signals) => {
    if (isCleanupFinished || isCleanupInProgress) {
      return;
    }
    console.log(`[Main] Received ${signal}, running cleanup before exit...`);
    runAppCleanupAndExit(signal);
  };

  process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
  process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));

  // 初始化应用

  // ─────────────────────────────────────────────────────────────────────────
  // Test 包 laya 全量 bootstrap（2026-11-16 自 model_router 16c2eaf5 移植）：
  // test profile 双击即用——env 全套注入 + 包内烘焙 key，零启动器、零外部密钥。
  //   · key：包内 Resources/laya-test/New_api_key.txt（extraResources 随
  //     test 构建烤入，prod 构建不烤）。缺 key / 非 test profile 时本函数不注入
  //     任何键值——不开半条链（honest-error）。
  //   · dev（profile=dev）与其它环境零影响，实验台环境变量优先级不变
  //     （setDefault 只补缺省，不覆盖显式注入）。
  // ─────────────────────────────────────────────────────────────────────────
  const LAYA_TEST_ENDPOINT = 'https://model-api-test.maas.com.cn/v1/systemone';
  const LAYA_TEST_MODEL = 'xjyh-jev-1.1';
  const LAYA_TEST_KEY_FILE = path.join(process.resourcesPath ?? '', 'laya-test', 'New_api_key.txt');

  const readBundledLayaTestApiKey = (): string => {
    if (!app.isPackaged || !process.resourcesPath) return '';
    try {
      return fs.readFileSync(LAYA_TEST_KEY_FILE, 'utf8').trim();
    } catch {
      return '';
    }
  };

  const applyTestLayaDefaults = (): void => {
    if (APP_PROFILE !== 'test') return;
    const setDefault = (key: string, value: string): void => {
      if (!process.env[key]) process.env[key] = value;
    };
    // 2026-11-17（key认证改动说明.txt）：laya 判档不再依赖包内烤 key，改走本地
    // token proxy + 登录凭证（proxy 收到请求后无条件用自己的登录凭证覆盖
    // Authorization，客户端 key 字段不会外发）。换账号/换环境自动生效，包内
    // 不再有明文 key。
    //   apiKey 必须是「非空占位符」：layaTierChain 在 apiKey 为空时直接返回
    //   not_ready 不发请求——占位符让链路起跑，真实凭证由 proxy 注入。
    //   后端前提：NewAPI 管理后台须给 nextclaw 分组开通 xjyh-jev-1.1 渠道授权，
    //   未开通时上游 503（No available channel）→ laya 腿走既有兜底（ic-model），
    //   不炸判档主链。
    const bundledKey = readBundledLayaTestApiKey();
    const proxyPort = getOpenClawTokenProxyPort();
    if (proxyPort) {
      const proxySystemoneUrl = `http://127.0.0.1:${proxyPort}/v1/systemone`;
      setDefault('COWORK_L2_LAYA_ENDPOINT', proxySystemoneUrl);
      setDefault('COWORK_L2_LAYA_API_KEY', 'proxy-session-token');
      setDefault('NEXTWORK_LAYA_ACTIVE_ENDPOINT', proxySystemoneUrl);
      setDefault('NEXTWORK_LAYA_ACTIVE_API_KEY', 'proxy-session-token');
    } else if (bundledKey) {
      // 兜底：proxy 未就绪时回退直连（仅当包内仍烤了 key——新包不再烤，
      // 此分支自然失效，见 electron-builder-config 的 extraResources 说明）。
      setDefault('COWORK_L2_LAYA_ENDPOINT', LAYA_TEST_ENDPOINT);
      setDefault('COWORK_L2_LAYA_API_KEY', bundledKey);
      setDefault('NEXTWORK_LAYA_ACTIVE_ENDPOINT', LAYA_TEST_ENDPOINT);
      setDefault('NEXTWORK_LAYA_ACTIVE_API_KEY', bundledKey);
    }
    setDefault('COWORK_ROUTING_CHAIN', 'next');
    setDefault('COWORK_L3_MODE', 'strict');
    setDefault('COWORK_L2_CHAIN', 'laya');
    setDefault('COWORK_L2_SHADOW_RACE', '0');
    setDefault('COWORK_L2_LAYA_TIMEOUT_MS', '2000');
    setDefault('COWORK_L2_LAYA_FALLBACK_MODEL', 'ic-model');
    setDefault('COWORK_L2_LAYA_MODEL', LAYA_TEST_MODEL);
    setDefault('NEXTWORK_LAYA_ACTIVE_ENABLED', '1');
    setDefault('NEXTWORK_LAYA_ACTIVE_MODE', 'active');
    setDefault('NEXTWORK_LAYA_ACTIVE_SCOPE', 'all');
    setDefault('NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT', '0');
    setDefault('NEXTWORK_LAYA_ACTIVE_MIN_MARGIN', '0.10');
    setDefault('NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE', '0');
    setDefault('NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS', '900');
    setDefault('NEXTWORK_LAYA_ACTIVE_MODEL', LAYA_TEST_MODEL);
    // 双击图标也写 trace（观测与启动器一致）；缺 key 时 Stage2 gate 仍会后端证伪，
    // 但判档/路由链已可用。
    setDefault('LAYA_NATIVE_TRACE_ENABLED', '1');
    console.log(
      `[LayaTestDefaults] test-profile env applied (auth=${proxyPort ? 'token-proxy' : bundledKey ? 'bundled-key(fallback)' : 'MISSING'},`
      + ' chain=laya no-shadow-race, stage2=full-active, routing=next/strict)',
    );
  };

  const initApp = async () => {
    const profiler = new StartupProfiler();

    profiler.mark('app.whenReady');
    console.log('[Main] initApp: waiting for app.whenReady()');
    await app.whenReady();
    profiler.measure('app.whenReady');
    console.log('[Main] initApp: app is ready');
    // 2026-11-13：test 包的 laya 全量默认要赶在任何一轮对话 / cron / 判档读
    // 环境变量之前注入——放 whenReady 后第一拍。
    applyTestLayaDefaults();

    // 注入意图路由的评分目录（2026-11-09 评分/队列动态化）：intentModelRouting
    // 的维度分/综合分与 coworkAutoFailover 的动态候选链都从这里惰性读取
    // getAllServerModelMetadata()（serverModelMetadataCache 的镜像）。getter 是
    // 惰性的：登录拉取与 ws model-list-update 触发的缓存刷新对下一次读取即时
    // 可见，不需要失效通知。注入要赶在任何一轮对话/定时任务之前 —— 放在
    // app.whenReady 后第一段就是这个原因。
    setModelRoutingCatalogProvider(() => getAllServerModelMetadata());

    // DingTalk scan token survives restarts (2026-09-11): the 30-day refresh
    // window decides aliveness, not app lifetime. Nothing to clear here — see
    // the matching comment in runAppCleanup.

    // Note: Calendar permission is checked on-demand when calendar operations are requested
    // We don't trigger permission dialogs at startup to avoid annoying users

    // Ensure the new branded default working directory exists for new tasks.
    // 与 resolveTaskWorkingDirectory 的回退共用同一个来源，别各写一份。
    const defaultProjectDir = resolveDefaultProjectDirectory();
    if (!fs.existsSync(defaultProjectDir)) {
      fs.mkdirSync(defaultProjectDir, { recursive: true });
      console.log('Created default project directory:', defaultProjectDir);
    }
    console.log('[Main] initApp: default project dir ensured');

    // 注册 localfile:// 自定义协议，用于安全加载本地媒体文件。
    // The migration bootstrap may have registered this before creating its window.
    if (!await protocol.isProtocolHandled(ArtifactPreviewProtocol.LocalFile)) {
      protocol.handle(ArtifactPreviewProtocol.LocalFile, request => createLocalFileProtocolResponse(request, filePath => resolveMigratedBrandPath(filePath, app.getPath('userData'))));
    }
    registerSkinElectronIntegration(getSkinRuntimeController().store);

    // 首帧主题注入优先皮肤外观：在 createWindow 前预读激活皮肤（renderer 皮肤同步
    // 要等初始化后 ~3s 才发生，若首帧只按 config.theme 钉浅色，深色皮肤用户会白→深切换）。
    await preloadActiveSkinAppearance();

    // macOS：新版本启动时补清 Dock 图标缓存。原先的修法写在 appUpdateInstaller 的
    // post-quit helper 里，而 helper 是「即将被替换掉的旧版本」拼接出来的 —— 修复
    // 永远慢一版，而且只挂在应用内自动更新这一条路径上，线上白图标因此反复复现。
    // 详见 libs/macIconCacheReset.ts 的文件头。
    const macIconCacheResetPlan = planMacIconCacheReset();
    scheduleMacIconCacheReset(macIconCacheResetPlan);

    // 版本升级后重置 MCP / 钉钉的「连接态」数据 —— 否则升级后界面照旧显示
    // 「已连接/已优化」，引擎却因为安装目录已被替换、OAuth 令牌已过期而连不上。
    // 详见 libs/mcpUpgradeReset.ts 的文件头。
    //
    // 分两段插在这里的原因：阶段 1 要在 sqlite 打开前删文件，阶段 2 要在下面的
    // `getMcpRuntime()`（MCP 子系统实例化）之前清表 —— 晚了就只是清了个内存副本。
    const mcpUpgradeResetPlan = planMcpUpgradeReset();
    if (mcpUpgradeResetPlan.shouldReset) {
      resetMcpRuntimeFiles(mcpUpgradeResetPlan);
    }

    profiler.mark('initStore');
    console.log('[Main] initApp: starting initStore()');
    store = await initStore();
    profiler.measure('initStore');
    console.log('[Main] initApp: store initialized');

    // 天问知识库「登录态恢复」：必须在 store 赋值之后调度。schedule() 会起一个
    // 250ms 的 settle 定时器，回调第一句就读 kv（auth_tokens / auth_user）；若像
    // 以前那样在模块求值期调用，慢机上定时器会抢在 initStore() 之前触发，抛
    // "Store not initialized" 并落到全局 uncaughtException（2026-11-20 日志 10 次，
    // 全部满足 app.whenReady() 耗时 > 250ms）。
    tianwenAutoConnector.schedule('startup-session-restore');

    // [PrefCarry] 1120：跨 profile 更新的外观偏好携带。现场：dev（深色）→
    // 安装 2.0.0 test 渠道包 → APP_PROFILE 随安装器签名切成 test → userData
    // 换成 NextWorkTest 旧目录 → 主题「被重置」。深色值在旧库里完好，这里
    // 从 handoff 标记指向的旧 profile 库携带 theme/themeId/language/字号到
    // 当前库（只带≠出厂默认的值，防止默认值反向覆盖）。必须早于窗口创建：
    // getInitialTheme 的 ?theme= 首帧注入与窗口底色都读 app_config。
    try {
      const carryoverResult = applyUpdateProfilePrefCarryover({
        currentProfile: APP_PROFILE,
        userDataPath: app.getPath('userData'),
        appDataRoot: path.dirname(app.getPath('userData')),
        siblingAppNames: ALL_APP_NAMES,
        dbFilename: DB_FILENAME,
        readAppConfig: () => store?.get<Record<string, unknown>>('app_config'),
        writeAppConfig: next => { store?.set('app_config', next); },
      });
      if (carryoverResult && carryoverResult.carriedKeys.length > 0) {
        console.log(
          `[Main] initApp: pref carryover applied from profile ${carryoverResult.sourceProfile}: `
          + carryoverResult.carriedKeys.join(', '),
        );
      }
    } catch (prefCarryError) {
      // 携带是纯增益：失败绝不能挡启动。
      console.warn('[Main] initApp: update profile pref carryover failed:', prefCarryError);
    }

    // [2026-11-11] 重进后的「重启打断」报错提速：引擎冷启动前直读 state 库预判。
    // 退出应用打断在跑的 cron run 后，失败状态已持久化在本地引擎 state 库
    // （cron_jobs.state_json），但正式对账要等「引擎冷启动 → ws 握手 → 15s 轮询」
    // —— 用户现场实测重进后错误条 53 秒才出现（弱机 >120s 冷启动会更久）。
    // 这里提前交给 reconcile 五层闸处理（幂等与正式链路同一道闸⑤：谁先落条
    // 谁赢，后到的一方被 hasErrorNotice 拦下，不会双报）。失败静默 —— 正式
    // 对账仍是权威兜底。
    //
    // [2026-11-11 二次提速] 除了「引擎已判失败」，「run 起飞标记残留」也算
    // 打断（20:15 现场：退出时 startup repair 还没跑，lastStatus 仍是上一轮的
    // ok，只有 runningAtMs 残留 —— 首版预读因此整条落空）。
    // 快照留到 resetRunningSessions 之后再对一次：那一刻之前，上一进程留下的
    // `status='running'` 会话会让 reconcile 闸② 早退；重置成 idle 后同一批
    // 快照才落得下条。两次调用幂等（闸④⑤ 兜住），不会双报。
    const startupInterruptedSnapshots = (() => {
      try {
        const snapshots = readInterruptedCronJobsFromEngineState(
          getOpenClawEngineManager().getStateDir(),
        );
        if (snapshots.length === 0) return [];
        // getCoworkEngineRouter() 惰性链顺带完成 adapter + channelSessionSync 装配
        //（reconcile 闸①的 jobId→会话归属要靠它）。链上没有 engine 启动副作用，
        // 只是实例化与事件绑定。
        getCoworkEngineRouter();
        const runtimeAdapter = openClawRuntimeAdapter;
        for (const snapshot of snapshots) {
          if (snapshot.lastRunAtMs === null || !runtimeAdapter) continue;
          console.log(
            '[CronRunStatus] startup preload: interrupted cron job found in the engine state db.',
            `Job ${snapshot.jobId}.`,
            `Reason ${snapshot.reason}.`,
            `Run started ${new Date(snapshot.lastRunAtMs).toISOString()}.`,
          );
          runtimeAdapter.reconcileUnsurfacedInterruptedCronRun(
            snapshot.jobId,
            snapshot.lastRunAtMs,
          );
        }
        return snapshots;
      } catch (error) {
        console.warn('[CronRunStatus] startup preload: interrupted-run reconcile failed:', error);
        return [];
      }
    })();

    registerDistillationHandlers({
      // [2026-11-20] refreshWorkingDirectory（agent 目录热更新刷 IM 会话）已随单向泵
      // 拆除移除：已有 IM 会话 cwd 不再被 agent 默认目录改写（方案 A，见
      // openclawChannelSessionSync 复用路径注释）。
      bindIM: (agentId, bindings) => bindCreatedAgent(getIMGatewayManager, agentId, bindings),
      db: store.getDatabase(),
      transaction: operation => getCoworkStore().runSessionTransaction(operation),
      agents: getAgentManager(),
      skills: getSkillManager(),
      owner: getCurrentOwnerAccountKey,
      workspace: resolveAgentWorkspacePath,
      account: getCurrentOwnerUser,
      defaultModel: resolveDefaultAgentModelRef,
      sync: () => syncOpenClawConfig({ reason: 'agent-profile-published', restartGatewayIfRunning: false }),
    });

    // MCP 重置的阶段 2：清 `mcp_launch_resolutions`（假的 ready + 失效 install_dir）
    // 与引擎侧 `mcp_oauth_stores`（过期的远程 MCP 令牌）。`mcp_servers` 与 `im_config`
    // 刻意保留 —— 用户只需重连，不必重新配置。
    if (mcpUpgradeResetPlan.shouldReset) {
      try {
        resetMcpRuntimeStores(store.getDatabase(), getOpenClawEngineManager().getStateDir());
        // 主清理成功才写回版本标记；dws 那一段（阶段 3）失败不回退标记，
        // 否则每次启动都会重删 mcp-packages/，MCP 会反复重装。
        markMcpUpgradeResetComplete(mcpUpgradeResetPlan);
      } catch (err) {
        console.warn('[Main] MCP upgrade reset failed (will retry next launch):', err);
      }
    }

    const libraryLocalStore = new LibraryLocalStore(
      store.getDatabase(),
    );
    // 入云审计模型裁决/提取的模型解析（开发方案 §3 client_orchestrated：复用
    // NextWork 已配置模型，内容只发给模型服务，不发给天问）：
    // 1) 计费套餐本地 token 代理 + 服务端清单里的文本模型（对齐 classify 的
    //    "路由基础设施不跟 agent 模型漂移"纪律；env KNOWLEDGE_AUDIT_JUDGE_MODEL /
    //    KNOWLEDGE_AUDIT_EXTRACT_MODEL 可覆盖，覆盖值直接交给代理，不校验清单）；
    //    默认首选 `deepseek-v4.1-flash` 的同族模型，清单里没有时按聊天 auto 模式的
    //    实时候选链（fast/default 档在前，其次 strong）自动选一个还在清单里的模型，
    //    避免模型列表变更后整条链路静默降级；
    // 2) 退回用户/企业自配 provider（enabled + apiKey），用其真实配置的模型；
    // 3) 都没有 → null（协调器降级纯规则）。
    const resolveKnowledgeAuditAutoCandidates = (): string[] => {
      const available = getAutoFailoverAvailableModelIds();
      if (!available || available.size === 0) return [];
      // 复用聊天 auto 的候选链：与 resolveCoworkRunModelRef/failover 同一份实时清单过滤，
      // 跳过能力证伪的模型（resolveNextAutoFailoverModel 内部已处理）。
      const candidates = [
        resolveNextAutoFailoverModel({ tier: 'default', triedModels: [], availableModelIds: available }),
        resolveNextAutoFailoverModel({ tier: 'strong', triedModels: [], availableModelIds: available }),
      ];
      return candidates.filter((id): id is string => Boolean(id));
    };
    const getKnowledgeAuditModelConfig = ():
      | { baseUrl: string; apiKey: string; model: string }
      | null => {
      const overrideModel = (
        process.env.KNOWLEDGE_AUDIT_JUDGE_MODEL
        || process.env.KNOWLEDGE_AUDIT_EXTRACT_MODEL
        || ''
      ).trim();
      const proxyPort = getOpenClawTokenProxyPort();
      if (proxyPort) {
        // 服务端清单里挑一个文本模型；硬编码首选不在清单时按聊天 auto 候选链兜底，
        // 避免整条模型链路静默降级为纯规则。
        const model = overrideModel
          || resolveKnowledgeAuditModelId('deepseek-v4.1-flash', resolveKnowledgeAuditAutoCandidates());
        if (model) {
          // token 代理自动注入鉴权，无需 apiKey。
          return { baseUrl: `http://127.0.0.1:${proxyPort}/v1`, apiKey: '', model };
        }
      }
      try {
        type ProviderConfigLike = { enabled?: boolean; apiKey?: string; baseUrl?: string; models?: Array<{ id: string }> };
        const appConfig = getStore().get<{ providers?: Record<string, ProviderConfigLike>; api?: { key?: string; baseUrl?: string }; model?: { defaultModel?: string } }>('app_config');
        for (const provider of Object.values(appConfig?.providers ?? {})) {
          if (provider?.enabled && provider.apiKey && provider.baseUrl) {
            const model = overrideModel
              || provider.models?.[0]?.id
              || appConfig?.model?.defaultModel
              || '';
            if (model) return { baseUrl: provider.baseUrl, apiKey: provider.apiKey, model };
          }
        }
        if (appConfig?.api?.key && appConfig.api.baseUrl) {
          const model = overrideModel || appConfig.model?.defaultModel || '';
          if (model) return { baseUrl: appConfig.api.baseUrl, apiKey: appConfig.api.key, model };
        }
      } catch (error) {
        console.warn('[KnowledgeAudit] Model config resolution failed', error);
      }
      return null;
    };
    // 入云前本地知识审计：store 就绪后创建协调器并恢复重启前的任务
    // （开发方案 §12.2：pending～comparing 从安全步骤重跑）。
    knowledgeAuditStore = new KnowledgeAuditStore(store.getDatabase());
    knowledgeAuditCoordinator = new KnowledgeAuditCoordinator({
      store: knowledgeAuditStore,
      localKnowledge: docClassifyService,
      getOwnerScope: getCurrentOwnerAccountKey,
      getTianwenConfig: () => getTianwenConfig(getStore(), getCurrentOwnerAccountKey()),
      uploadFileToKb,
      // 覆盖重传：新内容上传成功后删除天问端旧版本（失败仅告警，不回滚）。
      deleteFileFromKb: deleteKbDocument,
      // 外部上传收编：按文件名找云端现存旧版并下载算哈希，建立“云端已有旧版”绑定。
      listKbDocuments,
      downloadKbDocument,
      notifyChanged: emitKnowledgeAuditChanged,
      // 模型结构化裁决（§10.4）：复用 NextWork 已配置模型；配置不可用时
      // client 返回 null，协调器自动降级纯规则（§18）。
      modelClient: new KnowledgeAuditModelClient({
        getModelConfig: getKnowledgeAuditModelConfig,
        fetchFn: ((input: string | URL | Request, init?: RequestInit) =>
          net.fetch(input.toString(), init as RequestInit & { signal?: AbortSignal })) as unknown as typeof fetch,
      }),
      // 模型结构化提取（§5.2/§14.2，默认提取器）：同一模型配置；不可用时
      // 提取器自动降级规则，extractionMode 如实标注。
      extractionModelClient: new KnowledgeExtractionModelClient({
        getModelConfig: getKnowledgeAuditModelConfig,
        fetchFn: ((input: string | URL | Request, init?: RequestInit) =>
          net.fetch(input.toString(), init as RequestInit & { signal?: AbortSignal })) as unknown as typeof fetch,
      }),
    });
    // 审计重启恢复改由窗口首帧（或兜底定时器）触发：见 startKnowledgeAuditResume。
    const emitLibraryChanged = (payload: LibraryChangedPayload): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(LibraryIpc.Changed, payload);
      }
    };
    libraryIndexService = new LibraryIndexService({
      store: libraryLocalStore,
      userDataPath: app.getPath('userData'),
      onChanged: emitLibraryChanged,
      getMetadata: key => store?.get(key),
      setMetadata: (key, value) => store?.set(key, value),
      // 自动巡检的落点：应用工作目录 + 各数字员工自己的工作目录。产物只可能落在
      // 这些地方，扫它们既不会漏，也不会把用户自己的文档目录拉进资料库。
      getWorkspaceDirectories: () => [
        getCoworkStore().getConfig().workingDirectory,
        ...getAgentManager().listAgents().map(agent => agent.workingDirectory ?? ''),
      ],
    });
    // 清掉历史遗留的孤儿会话（挂在已删除数字员工上的那些）：它们没有归属、点进去也
    // 打不通模型，引擎只会回 `Session patch failed unexpectedly`（2026-09-21 实测）。
    try {
      getCoworkStore().deleteOrphanAgentSessions();
    } catch (error) {
      console.warn('[Main] orphan session cleanup failed:', error);
    }
    unsubscribeLibrarySessionChanges?.();
    unsubscribeLibrarySessionChanges = getCoworkStore().onSessionProjectionChanges(changes => {
      libraryIndexService?.notifySessionProjectionChanges(changes);
    });
    registerLibraryIpcHandlers({
      localStore: libraryLocalStore,
      indexService: libraryIndexService,
      getShareApiBaseUrl,
      fetchWithAuth,
    });
    libraryIndexService.start();

    // Dev/E2E convenience: boot the dsh engine once the app is ready and the
    // store can answer provider queries, so app-level checks can assert
    // readiness from logs without driving the settings UI.
    if (process.env.LOBSTERAI_DSH_AUTOSTART === '1') {
      ensureDshEngineReady()
        .then(url => console.log(`[DSH] Autostart ready at ${url}`))
        .catch(error => console.error('[DSH] Autostart failed', error));
    }

    initializeKeyfromAttribution(store);
    refreshEndpointsTestMode(store);
    sqliteBackupManager = new SqliteBackupManager(app.getPath('userData'));

    const startSqliteBackupLoop = async (): Promise<void> => {
      if (!sqliteBackupManager) return;
      await sqliteBackupManager.startPeriodicBackupLoop(() => getStore().getDatabase());
    };

    const stopSqliteBackupLoop = (): void => {
      sqliteBackupManager?.stopPeriodicBackupLoop();
    };

    if (getSqliteAutoBackupEnabledFromConfig(getStore().get<AppConfigSettings>('app_config'))) {
      await startSqliteBackupLoop().catch(error => {
        console.error('[SqliteBackup] Failed to start periodic backup loop:', error);
      });
    }

    // Defensive recovery: app may be force-closed during execution and leave
    // stale running flags in DB. Normalize them on startup.
    const resetCount = getCoworkStore().resetRunningSessions();
    console.log('[Main] initApp: resetRunningSessions done, count:', resetCount);
    if (resetCount > 0) {
      console.log(`[Main] Reset ${resetCount} stuck cowork session(s) from running -> idle`);
    }

    // [2026-12-01 诊断包 4eab20b0「任务没产出就完成了？」] 给被应用退出打断、
    // 没出结果的对话轮补一条**可重试**的报错。上面那个 resetRunningSessions 只处理
    // 状态仍是 running 的会话 —— 正常退出时 stopSession 已把状态改成 idle，那种轮
    // 一条标记都没有，界面于是把「不再运行」显示成「已完成 · 4m 27s」。
    // 这里按尾部形状找（user → thinking / tool_use，后面没有正文），与状态无关。
    // 必须排在 resetRunningSessions 之后：它会把命中的会话标成 error，先跑会被
    // 后面的复位覆盖。独立 try —— 补标失败绝不能穿出 initApp（createWindow 永不执行）。
    try {
      const interruptedSessionIds = getCoworkStore().markInterruptedTurns();
      if (interruptedSessionIds.length > 0) {
        console.log(
          '[InterruptedTurn] marked turns cut off by an app quit/restart as interrupted '
          + `(retryable): count=${interruptedSessionIds.length}`,
        );
        for (const interruptedSessionId of interruptedSessionIds) {
          console.log(`[InterruptedTurn] session=${interruptedSessionId}`);
        }
      }
    } catch (error) {
      console.error('[InterruptedTurn] failed to mark interrupted turns (startup continues):', error);
    }

    // [2026-11-11 二次提速] 启动预读的第二趟：上一进程硬杀留下的
    // `status='running'` 会话刚被上面重置成 idle，reconcile 闸②（「会话还在跑，
    // 别抢答」）这才放行。第一趟没落条的那批在这里补上 —— 整条仍是「引擎冷启动
    // 之前」，比等 gateway ready 后的 15s 轮询早几十秒。两趟幂等（闸④⑤），
    // 第一趟已落条的会被 hasErrorNotice 拦下。
    // [2026-11-17 补兜底] 第一趟 IIFE 自带 try/catch（reconcile 失败返回 []），
    // 这趟当年漏了同款——reconcile 内部任何异常（现场：router 无监听者时
    // ERR_UNHANDLED_ERROR）会一路穿出 initApp，createWindow 永不执行、进程
    // code 0 退出。对齐第一趟的承诺：单条失败记 warn，其余条目继续，绝不
    // 中断启动。（router 层已治本 emitErrorSafe，这里是纵深防御。）
    if (startupInterruptedSnapshots.length > 0) {
      const runtimeAdapter = openClawRuntimeAdapter;
      for (const snapshot of startupInterruptedSnapshots) {
        if (snapshot.lastRunAtMs === null || !runtimeAdapter) continue;
        try {
          runtimeAdapter.reconcileUnsurfacedInterruptedCronRun(
            snapshot.jobId,
            snapshot.lastRunAtMs,
          );
        } catch (error) {
          console.warn(
            '[CronRunStatus] startup second-pass reconcile failed for one snapshot (others continue):',
            `Job ${snapshot.jobId}.`,
            error,
          );
        }
      }
    }
    // Inject store getter into claudeSettings
    setStoreGetter(() => store);
    // Inject auth getters for lobsterai-server provider routing
    // The getter proactively triggers a background token refresh when the
    // accessToken is within 5 minutes of expiry, so that the SDK always
    // gets a fresh token without blocking.

    setAuthTokensGetter(() => {
      const tokens = getAuthTokens();
      if (!tokens) return null;
      // Check if accessToken is close to expiry and trigger background refresh
      try {
        const payload = JSON.parse(
          Buffer.from(tokens.accessToken.split('.')[1], 'base64').toString(),
        );
        const expiresAt = payload.exp * 1000;
        if (expiresAt - Date.now() < 5 * 60 * 1000) {
          void authSessionManager.refresh(AuthRefreshReason.Proactive); // fire-and-forget
        }
      } catch {
        /* unable to parse JWT, return token as-is */
      }
      return tokens;
    });
    setServerBaseUrlGetter(() => getServerApiBaseUrl());

    // Initialize Copilot token manager and restore token state if available
    initCopilotTokenManager(getStore);
    const storedGithubToken = getStore().get('github_copilot_github_token') as string | undefined;
    if (storedGithubToken) {
      import('./libs/githubCopilotAuth')
        .then(({ getCopilotToken }) =>
          getCopilotToken(storedGithubToken).then(({ token, expiresAt, baseUrl }) => {
            setCopilotTokenState({
              copilotToken: token,
              baseUrl,
              expiresAt,
              githubToken: storedGithubToken,
            });
            console.log('[Main] restored Copilot token state from stored GitHub token');
          }),
        )
        .catch(err => {
          console.warn('[Main] failed to restore Copilot token on startup:', err);
        });
    }

    registerProxyTokenRefresher(ProviderName.LobsteraiServer, async rejectedToken => {
      const latestAccessToken = getAuthTokens()?.accessToken;
      if (latestAccessToken && rejectedToken && latestAccessToken !== rejectedToken) {
        return {
          outcome: AuthRefreshOutcome.Success,
          accessToken: latestAccessToken,
        };
      }
      return authSessionManager.refresh(AuthRefreshReason.CompatProxy);
    });

    registerProxyTokenRefresher(ProviderName.Copilot, async () => {
      try {
        const { refreshCopilotTokenNow } = await import('./libs/copilotTokenManager');
        const refreshed = await refreshCopilotTokenNow();
        return {
          outcome: AuthRefreshOutcome.Success,
          accessToken: refreshed.copilotToken,
        };
      } catch (err) {
        console.warn('[Auth] Copilot proxy token refresh failed:', err);
        return { outcome: AuthRefreshOutcome.TransientFailure };
      }
    });

    // Start the lightweight token proxy before OpenClaw config sync so that
    // lobsterai-server provider can use the proxy URL in its config.
    profiler.mark('openClawTokenProxy');
    try {
      await startOpenClawTokenProxy({
        getAuthTokens,
        refreshToken: reason => authSessionManager.refresh(reason),
        getServerBaseUrl: getServerApiBaseUrl,
        getNewapiConfig: () => {
          try {
            const newapiConfig = getStore().get<{ apiKey: string; apiUrl: string }>('newapi_config');
            if (newapiConfig?.apiKey && newapiConfig?.apiUrl) {
              return {
                apiKey: newapiConfig.apiKey,
                apiUrl: newapiConfig.apiUrl,
              };
            }
            return null;
          } catch (error) {
            console.error('[Main] Failed to get NewAPI config:', error);
            return null;
          }
        },
        getClientVersion: () => app.getVersion(),
        getServerModels: () => getAllServerModelMetadata().map(model => ({ modelId: model.modelId })),
        // 上游 4xx 时把原样发出的请求体落到 app 日志目录（随诊断包 logs/app/ 出门）。
        // 2026-11-09/10 kimi-k2.5 thinking_budget 注入之争：客户端从不落完整请求体，
        // 「我们发出去的 body 里有没有某字段」拿不出原文。只能靠事后再复现一遍——
        // 每次都是重新拼的 body，说服力打折。从现在起 4xx 的原文自动留档。
        getRequestDumpDir: () => path.dirname(getLogFilePath()),
        onUnexpectedClose: () => {
          if (isQuitting) return;
          console.warn('[OpenClawTokenProxy] recovering after an unexpected stop.');
          void ensureOpenClawTokenProxyConfigApplied().then((recovered) => {
            if (!recovered) {
              console.error('[OpenClawTokenProxy] automatic recovery after an unexpected stop failed.');
            }
          });
        },
      });
      console.log('[Main] OpenClaw token proxy started');
      // 2026-11-18（算法 P0 定位，test 包实测）：applyTestLayaDefaults 早于 proxy
      // 启动执行（initApp 第一拍），getOpenClawTokenProxyPort() 此刻为 null；
      // 而新包不再烤 key（bundledKey 为空）——两个分支都不进，laya 的
      // endpoint/apiKey 从未注入，resolveL2ChainMode() 三要素不全回退 race。
      // 现场形态：判档腿全是 ic-model/ic-model-bk 重试（每轮多 ~500ms），
      // 台账 l2Chain=null，proxy 日志零条 /v1/systemone。
      // 修复：proxy 就绪后补一次（setDefault 只在 env 未设置时写入，幂等；
      // 老包若烤了 key，第一拍已注入直连，这里不会覆盖）。
      applyTestLayaDefaults();
      // Upstream warmup — see prewarmTokenProxyUpstream above. Gated by the
      // tier-routing flags (direct channel + engine sessions.patch channel)
      // so default runs are untouched.
      if (
        process.env.COWORK_DIRECT_CLASSIFY === '1'
        || process.env.COWORK_DIRECT_ROUTE_TIER === '1'
        || isEngineRouteTierEnabled()
      ) {
        const prewarmPort = getOpenClawTokenProxyPort();
        if (prewarmPort) prewarmTokenProxyUpstream(prewarmPort);
      }
    } catch (err) {
      console.warn('[Main] OpenClaw token proxy failed to start (non-fatal):', err);
    }
    profiler.measure('openClawTokenProxy');

    // Enterprise config sync — must run before openclawConfigSync
    profiler.mark('enterpriseConfigSync');
    // so enterprise data is in SQLite when the config is generated.
    const enterpriseConfigPath = resolveEnterpriseConfigPath();
    if (enterpriseConfigPath) {
      try {
        const imStoreInstance = getIMGatewayManager().getIMStore();
        const mcpStoreInstance = getMcpRuntime().getStore();
        syncEnterpriseConfig(
          enterpriseConfigPath,
          store,
          imStoreInstance,
          server => {
            const existing = mcpStoreInstance.listServers().find(s => s.name === server.name);
            if (existing) {
              mcpStoreInstance.updateServer(existing.id, {
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            } else {
              mcpStoreInstance.createServer({
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            }
          },
          () => {
            // Clear all MCP servers (for overwrite mode)
            for (const s of mcpStoreInstance.listServers()) {
              mcpStoreInstance.deleteServer(s.id);
            }
          },
          config => {
            const cs = getCoworkStore();
            cs.setConfig(config);
          },
          () => {
            const cs = getCoworkStore();
            return cs.getConfig().workingDirectory;
          },
          agent => {
            const cs = getCoworkStore();
            const existing = cs.getAgent(agent.id);
            const updates = {
              name: agent.name,
              description: agent.description,
              systemPrompt: agent.systemPrompt,
              identity: agent.identity,
              model: agent.model,
              icon: agent.icon,
              skillIds: agent.skillIds,
              enabled: agent.enabled,
            };
            if (existing) {
              cs.updateAgent(agent.id, updates);
            } else {
              cs.createAgent({
                id: agent.id,
                name: agent.name,
                description: agent.description,
                systemPrompt: agent.systemPrompt,
                identity: agent.identity,
                model: agent.model,
                icon: agent.icon,
                skillIds: agent.skillIds,
                source: 'custom',
              });
              cs.updateAgent(agent.id, { enabled: agent.enabled });
            }
          },
        );
      } catch (error) {
        console.error('[Enterprise] config sync failed:', error);
      }
    } else {
      // No enterprise config package found — clear any previously stored config
      // so the app exits enterprise mode after the package is removed.
      const hadEnterprise = store.get('enterprise_config');
      if (hadEnterprise) {
        store.delete('enterprise_config');
        // Reset executionMode to default so sandbox mode reverts to "off".
        const cs = getCoworkStore();
        cs.setConfig({ executionMode: 'local' });
        console.log(
          '[Enterprise] config package removed, cleared enterprise mode and reset executionMode',
        );
      }
    }
    profiler.measure('enterpriseConfigSync');

    bindCoworkRuntimeForwarder();
    bindOpenClawStatusForwarder();

    // Start proxy BEFORE config sync so proxy-dependent providers (e.g. copilot)
    // get the correct baseURL on the first write, avoiding a mid-startup config
    // overwrite that triggers unnecessary gateway hot-reload.
    profiler.mark('applyProxyPreference');
    const appConfig = getStore().get<AppConfigSettings>('app_config');
    await applyProxyPreference(getUseSystemProxyFromConfig(appConfig));
    profiler.measure('applyProxyPreference');

    profiler.mark('coworkOpenAICompatProxy');
    // Persisted auth token: it reaches the engine as LOBSTER_PROXY_TOKEN and
    // is substituted into the resolved config's apiKey — a random-per-boot
    // value flips the engine's migration checkpoint hash every restart.
    await startCoworkOpenAICompatProxy({
      authToken: getOrCreateStableLoopbackSecret(
        path.join(getOpenClawEngineManager().getStateDir(), 'cowork-proxy-token'),
      ),
    }).catch(error => {
      console.error('Failed to start OpenAI compatibility proxy:', error);
    });
    profiler.measure('coworkOpenAICompatProxy');

    // Kick the MCP server-description resolve off before the config sync below
    // awaits the very same call. The first resolve pays for locating the MCP
    // SDK and building every enabled server's descriptor; the cached re-read
    // afterwards is ~46ms. Starting it here lets it overlap the quota/model
    // warmup and the agent migrations instead of blocking the startup path.
    // refreshResolvedServersCache() de-dupes in-flight callers, so the sync
    // still triggers exactly one resolve.
    void getMcpRuntime().refreshResolvedServersCache().catch(() => {
      // Non-fatal: the config sync retries this and reports its own error.
    });

    // ── Step 1: Show window ASAP ──────────────────────────────────────
    // CSP 必须在任何页面加载前生效。createWindow 再往前挪到预热之前：下面那句
    // `await runStartupCacheWarmup` 打的是平台 modellist，该端点在启动窗口期
    // 偶发长时间不返回（2026-09-27 实测超时率 ~20%），串在窗口创建前会让窗口
    // 整整晚一个超时周期才出现（当天三次启动分别晚 15.2s / 15.4s / 15.4s）。
    // 窗口先出，预热那次抓取的结果由 renderer 的 auth:getModels 复用同一个
    // in-flight 请求拿到，不会对同一端点连打两遍。
    setContentSecurityPolicy();
    registerVoiceInputPermissionHandler({
      session: session.defaultSession,
      getMainWindow: () => mainWindow,
      isDev,
      startUrl: process.env.ELECTRON_START_URL,
    });

    profiler.mark('createWindow');
    console.log('[Main] initApp: creating window');
    createWindow();
    profiler.measure('createWindow');
    console.log('[Main] initApp: window created');

    // ── Pre-warm model caches so provider resolution and config sync
    // see real server data instead of empty defaults ──
    // 2026-11-04：quota 预热腿已删（/api/user/quota 后端无此路由，旧 baseUrl 还会被
    // newapi_config 劫持成 New-API 域名 401 刷屏）。subscriptionStatus /
    // mediaGenerationEntitled 状态门改由登录后 auth:getQuota（getAppBackendBaseUrl）
    // 供数，启动窗口沿用 cachedSubscriptionStatus 既有默认值。
    if (getAuthTokens()) {
      profiler.mark('startupCacheWarmup');
      await runStartupCacheWarmup({
        // 走与 renderer auth:getModels 同一个共享入口（loadServerModelCatalog）：
        // TTL 内 + in-flight 复用让启动时对同一端点只抓一遍；抓不到时回上次成功的
        // 清单，而不是像以前那样把"成功的那一半"写进 serverModelMetadataCache
        // （文本超时会只剩图像模型，缓存被写残）。
        // 绝不沿用 getServerApiBaseUrl()/api/models/available —— 该 baseUrl 被
        // newapi_config 覆盖成 model-api-test.maas.com.cn，/api/models/available
        // 返回非信封体（code=undefined）→ cache 空启动同步只写 1 模型 → 硬重启。
        fetchServerModels: async () => {
          const tokens = getAuthTokens();
          const departmentId = getAuthUserDepartmentId();
          if (!tokens || !departmentId) return [];
          const catalog = await loadServerModelCatalog({ accessToken: tokens.accessToken, departmentId });
          if (!catalog) return [];
          return [
            ...mapPlatformModelRowsToMetadata('文本生成', catalog.rows.text),
            ...mapPlatformModelRowsToMetadata('图像生成', catalog.rows.image),
          ];
        },
      });
      profiler.measure('startupCacheWarmup');
    }

    // Agent model migration — runs after cache warmup so resolveMatchedProvider
    // can match lobsterai-server models without falling back.
    //
    // ⚠️ 这里**不再回填空的 agent model**（2026-10-26 之四，原先调的是
    // `backfillEmptyAgentModels(defaultAgentModelRef)`）：`agents.model` 现在的语义是
    // 「这个员工最后一次的档位」，**空 = 跟随 auto**（见 agentManager.createAgent 与
    // renderer 的 persistAgentModelChoice）。回填会让用户每次拨到 auto、重启一轮就变回
    // 手选某个具体模型 —— 那条口径当场作废。要看"哪些员工是 auto"，看 model 是否为空。
    const defaultAgentModelRef = resolveDefaultAgentModelRef();
    const qualifiedAgentModels = migrateAgentModelRefs({
      defaultModelRef: defaultAgentModelRef,
      availableProviders: buildAvailableOpenClawProviders(),
      agents: getAgentManager().listAgents(),
      updateAgent: (id, patch) => getCoworkStore().updateAgent(id, patch),
    });
    if (qualifiedAgentModels > 0) {
      console.log(
        `[Main] migrated agent model bindings: qualified=${qualifiedAgentModels}`,
      );
    }

    // One-time migration: move main agent workspace files from the user's
    // working directory to the fixed {STATE_DIR}/workspace-main/ path.
    try {
      const engineManager = getOpenClawEngineManager();
      migrateMainAgentWorkspace(
        engineManager.getStateDir(),
        getCoworkStore().getConfig().workingDirectory,
        getStore(),
      );
    } catch (err) {
      console.warn('[OpenClaw] main agent workspace migration failed (non-fatal):', err);
    }

    // The engine-home adoption only rewrites paths inside the ENGINE's own
    // database, so the app's three working-directory columns kept naming the
    // pre-8.1 home after an upgrade and every session without a user-picked
    // directory (cron, IM, channel) went on writing there. Runs after the
    // one-time workspace file move above, which still needs the old value to
    // find the files it copies. See the module for the full 2026-10-09 story.
    try {
      const normalized = migrateLegacyWorkingDirectories({
        db: getStore().getDatabase(),
        stateDir: getOpenClawEngineManager().getStateDir(),
      });
      if (normalized.config > 0 || normalized.agents > 0 || normalized.sessions > 0) {
        console.log(
          '[Main] normalized legacy OpenClaw working directories:',
          `config=${normalized.config}, agents=${normalized.agents}, sessions=${normalized.sessions}`,
        );
      }
    } catch (err) {
      console.warn('[Main] legacy working-directory path migration failed (non-fatal):', err);
    }

    // 主 agent 不持有 per-agent 工作目录：清掉 11-19 之前首页「记住上次选择」留下的
    // 存量值（测试机现场：主 agent 存着 D:\app，会话内兜底读到它 ⇒ 新建对话落到
    // D:\app）。必须排在上面那次迁移之后——它可能刚改写过同一行的值。
    try {
      const cleared = clearMainAgentWorkingDirectory({ db: getStore().getDatabase() });
      if (cleared.cleared > 0) {
        console.log('[Main] cleared the main agent working directory left by the legacy home screen:', cleared.cleared);
      }
    } catch (err) {
      console.warn('[Main] main agent working-directory cleanup failed (non-fatal):', err);
    }

    // 引擎启动与技能物化并行（不再串行）。
    //
    // 这两块原来是一前一后：技能物化（约 7s：31 个技能的目录指纹比较 + 37 条
    // CLI 可用性探测，两者都是串行）跑完才轮到 ensureRunning → syncOpenClawConfig
    // → startGateway，于是引擎冷启被整体推后，而引擎自己还要 20s（spawn→ready）
    // 加 3.3s 建 client，用户看到的就是「启动后 35s 定时任务才可用」（2026-09-27
    // 实测 19:45:11.401 启动 → 19:45:46.938 gateway client ready）。
    //
    // 为什么可以先起引擎：
    // - 配置里的技能清单确实由物化决定（getSkillsList → listSkills() →
    //   listSkillDirs(SKILLs) 是扫目录），但引擎侧用的清单不是启动时快照：
    //   gateway 每次 skills RPC（server-methods/skills.ts）与每轮 sandbox 上下文
    //   （agents/sandbox/context.ts）都重新 loadWorkspaceSkills 扫目录，且目录
    //   watcher 通过 getSkillsSnapshotVersion 让缓存失效（config-reload-plan.ts
    //   里 `{ prefix: "skills", kind: "none" }` 也印证清单来源不是配置）。
    // - 物化（约 7s）短于引擎冷启（约 20s），并行跑完时引擎还在 bootstrap：首次
    //   读技能必然晚于目录补齐，所以并行不会让引擎吃进缺项清单。
    // - ensureRunning 内部那次 syncOpenClawConfig 约 0.5s，与后面 startup sync 相隔
    //   整个物化时长，不会并发写配置文件。
    void ensureOpenClawRunningForCowork()
      .then(() => {
        // MCP 重置的阶段 3：清 dws（钉钉 B 轨）登录态。令牌在系统 keychain/DPAPI，
        // 只能靠 `dws auth logout` 撤销；该调用会 spawn 外部进程（15s 超时上限）且在
        // Windows 上闪控制台窗口，所以刻意放在 gateway ready 之后、且不 await ——
        // 完全离开冷启动关键路径。
        if (mcpUpgradeResetPlan.shouldReset) {
          scheduleDingtalkDwsLogout();
        }
        // Start cron polling once the gateway is confirmed running.
        try {
          getCronJobService().startPolling();
        } catch (err) {
          console.warn('[Main] CronJobService not available after OpenClaw startup:', err);
        }
        void migrateScheduledTaskAnnounceJobs(scheduledTaskHandlerDeps).catch(err => {
          console.warn('[Main] Scheduled task IM announce job migration failed:', err);
        });
        // 修掉 sessionTarget 与 payload.kind 不匹配的存量任务：0924 那条写反的
        // isolated→main 归一化留下的 agentTurn + main（引擎拒收整个任务，用户改什么
        // 都保存失败），以及 0925 实验留下的 session:cron:<jobId>（形态合法、每跑必
        // 在引擎 admission 阶段失败）。判据见 scheduledTask/sessionTargetPolicy.ts。
        void migrateScheduledTaskSessionTargets(scheduledTaskHandlerDeps).catch(err => {
          console.warn('[Main] Scheduled task session target migration failed:', err);
        });
        // IM bots (dingtalk/feishu/...) connect only AFTER the engine gateway
        // is confirmed running — never contend with engine startup.
        void getIMGatewayManager()
          .startAllEnabled()
          .catch(error => {
            console.error('[IM] Failed to start enabled gateways after engine ready:', error);
          });
      })
      .catch(error => {
        console.error('[OpenClaw] Failed to auto-start gateway on app startup:', error);
      });

    profiler.mark('skillManager');
    const manager = getSkillManager();
    try {
      manager.migrateToCanonicalDirectoryLayout();
      await manager.syncBundledSkillsToUserData();
      await manager.syncOpenClawBundledSkillsToUserData(getOpenClawEngineManager().getRuntimeRoot());
      manager.syncSkillCatalogFromLocalSkills();
      // 11-12 技能静态加密 W2(终检 §13.4/§4.5):标记加密但磁盘仍是明文的技能
      // 原地加密兜底——覆盖存量首次标记迁移与模型 write 破坏密文后的自愈
      //(bundled 环指纹失配已自愈,这里兜 marketplace/导入技能);加密前主钥必在。
      const migration = manager.migrateMarkedEncryptedSkills();
      if (migration.sealed.length > 0 || migration.failed.length > 0) {
        console.log('[Main] initApp: encrypted skill migration done: sealed=%j failed=%j',
          migration.sealed, migration.failed);
      }
      console.log('[Main] initApp: canonical skill materialization done');
    } catch (error) {
      console.error('[Main] initApp: canonical skill materialization failed:', error);
    }

    profiler.mark('syncOpenClawConfig');
    const startupSync = await syncOpenClawConfig({
      reason: 'startup',
      restartGatewayIfRunning: false,
    });
    if (!startupSync.success) {
      console.error('[OpenClaw] Startup config sync failed:', startupSync.error);
    }
    profiler.measure('syncOpenClawConfig');


    // ── Step 2-4: Remaining skill bootstrap (non-blocking) ───────────
    console.log('[Main] initApp: finishing skill bootstrap');

    // When skills change (install/enable/disable/delete), re-sync AGENTS.md
    // so OpenClaw's IM channel agents pick up the latest skill list.
    manager.onSkillsChanged(() => {
      syncOpenClawConfig({ reason: 'skills-changed' })
        .then(() => refreshSkillCatalogFromGateway('skills-changed'))
        .catch(error => {
          console.warn('[Main] Failed to sync OpenClaw config after skills change:', error);
        });
    });

    // Parallelise independent skill sub-tasks (Step 4).
    await Promise.all([
      // Group A: recovery and watcher setup after canonical materialization.
      (async () => {

        try {
          manager.recoverInterruptedUpgrades();
          console.log('[Main] initApp: recoverInterruptedUpgrades done');
        } catch (error) {
          console.error('[Main] initApp: recoverInterruptedUpgrades failed:', error);
        }

        try {
          manager.startWatching();
          console.log('[Main] initApp: startWatching done');
        } catch (error) {
          console.error('[Main] initApp: startWatching failed:', error);
        }
      })(),

      // Group B: python runtime (independent, async)
      (async () => {
        profiler.mark('pythonRuntime');
        try {
          const runtimeResult = await ensurePythonRuntimeReady();
          if (!runtimeResult.success) {
            console.error('[Main] initApp: ensurePythonRuntimeReady failed:', runtimeResult.error);
          } else {
            console.log('[Main] initApp: ensurePythonRuntimeReady done');
          }
        } catch (error) {
          console.error('[Main] initApp: ensurePythonRuntimeReady threw:', error);
        }
        profiler.measure('pythonRuntime');
      })(),
    ]);

    // Skill services (web-search bridge) — fire-and-forget (Step 2).
    // No IPC handler or downstream init depends on this completing.
    try {
      const skillServices = getSkillServiceManager();
      console.log('[Main] initApp: getSkillServiceManager done');
      const t0 = performance.now();
      void skillServices
        .startAll()
        .then(() => {
          console.log(
            `[Main] initApp: skill services started (background, ${(performance.now() - t0).toFixed(0)}ms)`,
          );
        })
        .catch(error => {
          console.error('[Main] initApp: skill services failed:', error);
        });
    } catch (error) {
      console.error('[Main] initApp: skill services init failed:', error);
    }
    profiler.measure('skillManager');

    console.log(profiler.summary());

    // Windows/Linux cold start: parse deep link from process.argv.
    // The router buffers it because the renderer is not ready yet after createWindow().
    const coldStartDeepLink = getSupportedDeepLink(process.argv);
    if (coldStartDeepLink) {
      handleDeepLink(coldStartDeepLink);
    }

    // Reconnect OpenClaw gateway WS after system wake from sleep/suspend
    powerMonitor.on('resume', () => {
      if (openClawRuntimeAdapter) {
        openClawRuntimeAdapter.onSystemResume();
      }
    });

// macOS posts this for logout, restart, and shutdown right before it asks
    // the app to terminate. The OS already decided the quit, so do not hold
    // the logout at the confirmation prompt. Windows session end never reaches
    // `before-quit`, and on Linux a listener would add a logind inhibitor.
    if (isMac) {
      powerMonitor.on('shutdown', () => {
        console.log('[Main] OS logout/shutdown announced, skipping quit confirmation');
        appQuitConfirmationGate.armBypass();
      });
    }

    if (!getStore().get('konikoni_auto_launch_migrated')) {
      try {
        migrateAutoLaunchBranding();
        getStore().set('konikoni_auto_launch_migrated', true);
      } catch (error) {
        console.warn('[AutoLaunch] Brand migration will retry on next startup', error);
      }
    }

    // 首次启动不写开机自启动，默认关闭：静默添加开机启动项属于安全软件（360 等）
    // 判定的风险行为，只能由用户在设置里主动开启。本地标记按系统登录项的实际状态
    // 回写（改名迁移后登录项可能仍然存在），不在这里改动系统登录项。
    if (!getStore().get('auto_launch_initialized')) {
      getStore().set('auto_launch_initialized', true);
      try {
        getStore().set('auto_launch_enabled', getAutoLaunchStatus().enabled);
      } catch (error) {
        getStore().set('auto_launch_enabled', false);
        console.error('[AutoLaunch] failed to read auto-launch state on first launch:', error);
      }
    }
    // Restore prevent-sleep setting
    const preventSleepEnabled = getStore().get<boolean>('prevent_sleep_enabled');
    if (preventSleepEnabled) {
      try {
        setPreventSleepBlockerEnabled(true);
      } catch (err) {
        console.error('[Main] Failed to start prevent-sleep blocker:', err);
      }
    }

    let lastLanguage = getStore().get<AppConfigSettings>('app_config')?.language;
    let lastUseSystemProxy = getUseSystemProxyFromConfig(
      getStore().get<AppConfigSettings>('app_config'),
    );
    let lastSqliteAutoBackupEnabled = getSqliteAutoBackupEnabledFromConfig(
      getStore().get<AppConfigSettings>('app_config'),
    );
    getStore().onDidChange<AppConfigSettings>('app_config', (newConfig, oldConfig) => {
      updateTitleBarOverlay();
      // 仅在语言变更时刷新托盘菜单与应用菜单文本
      const currentLanguage = newConfig?.language;
      if (currentLanguage !== lastLanguage) {
        lastLanguage = currentLanguage;
        setLanguage(currentLanguage === 'en' ? 'en' : 'zh');
        updateTrayMenu(() => isQuitting ? null : mainWindow);
        applyMacAppMenu({ productName: PRODUCT_NAME, isDev });
      }

      const previousUseSystemProxy = oldConfig
        ? getUseSystemProxyFromConfig(oldConfig)
        : lastUseSystemProxy;
      const currentUseSystemProxy = getUseSystemProxyFromConfig(newConfig);
      if (currentUseSystemProxy !== previousUseSystemProxy) {
        console.log(
          `${gwDiagTs()} proxy setting changed: ${previousUseSystemProxy} -> ${currentUseSystemProxy}, will restart gateway if running`,
        );
        void applyProxyPreference(currentUseSystemProxy).then(() => {
          if (getOpenClawEngineManager().getStatus().phase === 'running') {
            void syncOpenClawConfig({
              reason: 'system-proxy-changed',
              restartGatewayIfRunning: true,
            }).then((result) => {
              if (!result.success) {
                console.error('[OpenClaw] Failed to sync config after system proxy change:', result.error);
              }
            });
          }
        });
      }
      lastUseSystemProxy = currentUseSystemProxy;

      const previousSqliteAutoBackupEnabled = oldConfig
        ? getSqliteAutoBackupEnabledFromConfig(oldConfig)
        : lastSqliteAutoBackupEnabled;
      const currentSqliteAutoBackupEnabled = getSqliteAutoBackupEnabledFromConfig(newConfig);
      if (currentSqliteAutoBackupEnabled !== previousSqliteAutoBackupEnabled) {
        if (currentSqliteAutoBackupEnabled) {
          void startSqliteBackupLoop().catch(error => {
            console.error('[SqliteBackup] Failed to enable periodic backup loop:', error);
          });
        } else {
          stopSqliteBackupLoop();
        }
      }
      lastSqliteAutoBackupEnabled = currentSqliteAutoBackupEnabled;
    });

    // 在 macOS 上，当点击 dock 图标时显示已有窗口或重新创建
    app.on('activate', () => {
      if (isQuitting || isDataMigrationRestoreInProgress) {
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isVisible()) mainWindow.show();
        if (!mainWindow.isFocused()) mainWindow.focus();
        return;
      }
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  };

  // 启动应用
  initApp().then(() => {
    macLegacyRetirement.onStartupComplete();
  }).catch(error => {
    console.error('[Main] Application initialization failed', error);
    setBrandMigrationState({ phase: BrandMigrationPhase.Failed });
  });

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (isDataMigrationRestoreInProgress) {
      return;
    }
    if (process.platform !== 'darwin') {
      // Only reachable in development (production closes hide to the tray),
      // and the window is already gone, so there is nothing to cancel back to.
      quitAppWithoutConfirmation('window-all-closed');
    }
  });
}
