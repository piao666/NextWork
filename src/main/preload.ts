import { contextBridge, ipcRenderer, webUtils } from 'electron';

import { IpcChannel as ScheduledTaskIpc } from '../scheduledTask/constants';
import { AgentIpcChannel, AgentLegacyIdentityCleanupStatus } from '../shared/agent/constants';
import { type DistillationInput, DistillationIpc, type InitialProfile, type ProfileSaveInput } from '../shared/agentDistillation/contracts';
import type { MaterialInspectionInput } from '../shared/agentDistillation/materialPreflight';
import { ApiIpcChannel } from '../shared/api/constants';
import { AppIpcChannel } from '../shared/app/constants';
import { AppSettingsIpc } from '../shared/appSettings/constants';
import { AppUpdateIpc } from '../shared/appUpdate/constants';
import { ArtifactPreviewIpc } from '../shared/artifactPreview/constants';
import {
  MarkdownFileIpc, type RelocateMarkdownFileRequest, type SaveMarkdownFileRequest,
} from '../shared/artifactPreview/markdownEditing';
import {
  AsrIpcChannel,
  type AsrTranscribeAudioRequest,
  type VolcAsrCancelRequest,
  type VolcAsrErrorEvent,
  type VolcAsrFinishRequest,
  type VolcAsrSendAudioRequest,
  type VolcAsrTextEvent,
} from '../shared/asr/constants';
import {
  AuthIpcChannel,
  type AuthLifecycleEvent,
  type AuthLogoutOptions,
  type AuthSessionChangedEvent,
} from '../shared/auth/constants';
import { BrandMigrationIpc, type BrandMigrationState } from '../shared/branding/migration';
import {
  type BrowserCredentialAvailabilityResponse,
  type BrowserCredentialDeleteRequest,
  BrowserCredentialIpc,
  type BrowserCredentialListResponse,
  type BrowserCredentialMutationResponse,
  type BrowserCredentialSaveRequest,
} from '../shared/browserCredentials/constants';
import {
  type AgentBrowserCredentialSavePromptRequest,
  type AgentBrowserHostMenuRequest,
  type AgentBrowserHostMenuResponse,
  type AgentBrowserHostNavigateRequest,
  type AgentBrowserHostPageRequest,
  type AgentBrowserHostRequest,
  type AgentBrowserHostResponse,
  type AgentBrowserHostSetViewRequest,
  type AgentBrowserHostStateEvent,
  type AgentBrowserHostZoomRequest,
  BrowserIpc,
  type BrowserRuntimeProfile,
} from '../shared/browserWebAccess/constants';
import { CanvasIpc } from '../shared/canvas/constants';
import { ClipboardIpc } from '../shared/clipboard/constants';
import {
  CommandDispatcherIpcChannel,
  type ForceExitDialogEvent,
  type KickOfflineEvent,
} from '../shared/commandDispatcher/constants';
import type { CoworkBrowserAnnotationMessageBatch } from '../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortRequest,
  CoworkBtwAbortResponse,
  CoworkBtwEntry,
  CoworkBtwSubmitRequest,
  CoworkBtwSubmitResponse,
} from '../shared/cowork/btw';
import {
  type CoworkActivityEvent,
  CoworkIpcChannel,
  type CoworkSessionsChangedPayload,
} from '../shared/cowork/constants';
import type { CoworkSearchMessageCursor } from '../shared/cowork/search';
import type { CoworkSkillPlacement } from '../shared/cowork/skillPlacement';
import { DataMigrationIpc } from '../shared/dataMigration/constants';
import { DingtalkDiagnosticsIpcChannel } from '../shared/diagnostics/constants';
import { DialogIpc } from '../shared/dialog/constants';
import { DocClassifyIpc, type LocalKbState } from '../shared/docClassify/constants';
import { DshIpcChannel } from '../shared/dshEngine/constants';
import {
  EnterpriseAccountIpcChannel,
  type EnterpriseQuotaRequestType,
} from '../shared/enterpriseAccount/constants';
import {
  type HtmlShareAccessMode,
  type HtmlShareAnalyticsInput,
  type HtmlShareConfigurableStatus,
  HtmlShareIpc,
  type HtmlShareSourceType,
  type HtmlShareStatus,
} from '../shared/htmlShare/constants';
import { IMPairingIpc } from '../shared/im/pairing';
import type {
  KitReference,
  KitSkillMetadata,
  ResolvedKitCapabilities,
} from '../shared/kit/constants';
import { type KnowledgeAuditChangedEvent, KnowledgeAuditIpc, type KnowledgeAuditResolveRequest } from '../shared/knowledgeAudit/constants';
import { LibraryIpc } from '../shared/library/constants';
import type {
  LibraryArtifactCandidate,
  LibraryBackfillState,
  LibraryChangedPayload,
  LibraryCloudListOptions,
  LibraryFavoriteInput,
  LibraryGetLocalItemsInput,
  LibraryLocalListOptions,
  LibraryLocalTaskGroupsOptions,
  LibraryLocalTaskItemsOptions,
} from '../shared/library/types';
import {
  type ListLocalWebServicesOptions,
  type LocalWebService,
  LocalWebServicesIpc,
} from '../shared/localWebServices/constants';
import { McpIpcChannel } from '../shared/mcp/constants';
import { ConfirmationDecision, RequirementsIpc } from '../shared/office/requirements/constants';
import { OpenClawEngineIpc } from '../shared/openclawEngine/constants';
import { PermissionIpcChannel } from '../shared/permissions/constants';
import type { Platform } from '../shared/platform';
import {
  type ShareDeploymentAnalyzeProjectInput,
  type ShareDeploymentCreateNodeInput,
  type ShareDeploymentDetectCandidatesInput,
  type ShareDeploymentDownloadPersistenceInput,
  type ShareDeploymentGetByLocalServiceInput,
  ShareDeploymentIpc,
  type ShareDeploymentSelectPersistencePathInput,
} from '../shared/shareDeployment/constants';
import { type ShellGetBrowserAppsInput, ShellIpc } from '../shared/shell/constants';
import {
  type SiteAnalyticsOptions,
  type SiteDeploymentQuotaOptions,
  SiteIpc,
  type SiteListOptions,
  type SiteQuotaReservationInput,
  type SiteUpdateAccessModeInput,
  type SiteUpdateAccessStatusInput,
  type SiteUpdateTitleInput,
} from '../shared/site/constants';
import {
  type SkillHistoryScanFinishedPayload,
  SkillWorkshopIpcChannel,
  type SkillWorkshopSettings,
} from '../shared/skills/workshop';
import { SkinIpc } from '../shared/skin/constants';
import type {
  SkinApplyResponse,
  SkinBindThemeResponse,
  SkinDeactivateResponse,
  SkinDeleteResponse,
  SkinGetActiveResponse,
  SkinListResponse,
} from '../shared/skin/types';
import { TianwenIpc } from '../shared/tianwen/constants';
import { createImageEditingBridge } from './imageEditingPreload';
import { NimQrLoginIpc } from './ipcHandlers/nimQrLogin';
import { createOfficeBridges } from './office/officePreloadBridges';
import { OpenClawSessionIpc } from './openclawSession/constants';
import { OpenClawSessionPolicyIpc } from './openclawSessionPolicy/constants';

// 主进程通过 webPreferences.additionalArguments 注入的环境身份。渲染进程页面
// 上下文里没有 process（nodeIntegration=false），构建期烘焙的那份
// NEXTWORK_APP_PROFILE 一旦为空就会让 test 包落到 prod 域名，所以这里把主进程
// 已经解析好的值原样交给 renderer（见 main.ts 的 additionalArguments）。
const readInjectedAppProfile = (): string => {
  const prefix = '--nextwork-app-profile=';
  const matched = process.argv.find((arg) => arg.startsWith(prefix));
  return matched ? matched.slice(prefix.length) : '';
};

// 暴露安全的 API 到渲染进程
contextBridge.exposeInMainWorld('konikoniMigration', {
  getState: () => ipcRenderer.invoke(BrandMigrationIpc.GetState),
  onChanged: (callback: (state: BrandMigrationState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: BrandMigrationState) => callback(state);
    ipcRenderer.on(BrandMigrationIpc.Changed, handler);
    return () => ipcRenderer.removeListener(BrandMigrationIpc.Changed, handler);
  },
  exit: () => ipcRenderer.send(BrandMigrationIpc.Exit),
});

contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  arch: process.arch,
  appProfile: readInjectedAppProfile(),
  store: {
    get: (key: string) => ipcRenderer.invoke('store:get', key),
    set: (key: string, value: any) => ipcRenderer.invoke('store:set', key, value),
    remove: (key: string) => ipcRenderer.invoke('store:remove', key),
  },
  skills: {
    list: () => ipcRenderer.invoke('skills:list'),
    setEnabled: (options: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke('skills:setEnabled', options),
    delete: (id: string) => ipcRenderer.invoke('skills:delete', id),
    // marketplaceId：从技能市场安装时带上的市场条目 id，主进程会把它记进 skills_state
    // 作为「市场 id → 落地技能 key」的绑定（见 skillManager 的 SkillMarketplaceOrigin）。
    // 11-12：marketMeta 为市场密文包元数据（服务端加密字段；installDir 是
    // AAD 三方契约输入）。旧市场记录不传 → 明文包流程零变化。
    download: (
      source: string,
      marketplaceId?: string,
      marketMeta?: { encrypted?: boolean; keyId?: string; installDir?: string },
    ) =>
      ipcRenderer.invoke('skills:download', source, marketplaceId, marketMeta),
    upgrade: (skillId: string, downloadUrl: string, marketplaceId?: string) =>
      ipcRenderer.invoke('skills:upgrade', skillId, downloadUrl, marketplaceId),
    confirmInstall: (pendingId: string, action: string) =>
      ipcRenderer.invoke('skills:confirmInstall', pendingId, action),
    // 11-12 §4.5:重置技能解密密钥——新主钥;bundled 技能立即重物化,marketplace 技能
    // 留锁定态引导重装(锁定态 UI 消费 rematerialized/locked 清单)。
    resetEncryptedKey: (): Promise<{
      success: boolean;
      rematerialized?: string[];
      locked?: string[];
      error?: string;
    }> => ipcRenderer.invoke('skills:resetEncryptedKey'),
    getRoot: () => ipcRenderer.invoke('skills:getRoot'),
    getBundledSource: (skillId: string) => ipcRenderer.invoke('skills:getBundledSource', skillId),
    autoRoutingPrompt: () => ipcRenderer.invoke('skills:autoRoutingPrompt'),
    getConfig: (skillId: string) => ipcRenderer.invoke('skills:getConfig', skillId),
    setConfig: (skillId: string, config: Record<string, string>) =>
      ipcRenderer.invoke('skills:setConfig', skillId, config),
    getEmailAccountsConfig: (skillId: string) =>
      ipcRenderer.invoke('skills:getEmailAccountsConfig', skillId),
    setEmailAccountsConfig: (skillId: string, config: unknown) =>
      ipcRenderer.invoke('skills:setEmailAccountsConfig', skillId, config),
    testEmailAccountConnectivity: (skillId: string, account: unknown) =>
      ipcRenderer.invoke('skills:testEmailAccountConnectivity', skillId, account),
    testEmailConnectivity: (skillId: string, config: Record<string, string>) =>
      ipcRenderer.invoke('skills:testEmailConnectivity', skillId, config),
    fetchMarketplace: () => ipcRenderer.invoke('skills:fetchMarketplace'),
    refreshPluginSkillIds: () => ipcRenderer.invoke('skills:refreshPluginSkillIds'),
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('skills:changed', handler);
      return () => ipcRenderer.removeListener('skills:changed', handler);
    },
  },
  skillWorkshop: {
    list: (options?: { agentId?: string }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.List, options),
    inspect: (options: { agentId?: string; proposalId: string }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.Inspect, options),
    apply: (options: { agentId?: string; proposalId: string; expectedRevisionHash: string }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.Apply, options),
    reject: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash: string;
      reason?: string;
    }) => ipcRenderer.invoke(SkillWorkshopIpcChannel.Reject, options),
    rollback: (options: {
      agentId?: string;
      proposalId: string;
      expectedRevisionHash: string;
    }) => ipcRenderer.invoke(SkillWorkshopIpcChannel.Rollback, options),
    mergeMarket: (options: {
      agentId?: string;
      skillKey: string;
      marketContent: string;
    }) => ipcRenderer.invoke(SkillWorkshopIpcChannel.MergeMarket, options),
    evaluate: (options: { agentId?: string; proposalId: string; expectedRevisionHash?: string }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.Evaluate, options),
    requestRevision: (options: {
      agentId?: string;
      coworkSessionId: string;
      proposalId: string;
      expectedRevisionHash: string;
      instructions: string;
      idempotencyKey: string;
    }) => ipcRenderer.invoke(SkillWorkshopIpcChannel.RequestRevision, options),
    historyStatus: (options?: { agentId?: string }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.HistoryStatus, options),
    historyScan: (options?: { agentId?: string; direction?: 'older' | 'newer' }) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.HistoryScan, options),
    /**
     * 【2026-10-31】引擎 cron 自动扫描完成事件（主→渲染单向推送）。
     * 渲染层用它把「引擎自己扫出了新提案」接到工坊列表刷新上，见 shared/skills/workshop.ts
     * 里 HistoryScanFinished 通道的注释。
     * 【2026-12-04】载荷带上本次扫描的增量（审阅会话数 / 提案数 / 扫描工作区数），
     * 空转扫描三个数都是 0，渲染层据此跳过刷新。返回退订函数，与其他 on* 一致。
     */
    onHistoryScanFinished: (callback: (data: SkillHistoryScanFinishedPayload) => void) => {
      const handler = (_event: unknown, data: SkillHistoryScanFinishedPayload) => callback(data);
      ipcRenderer.on(SkillWorkshopIpcChannel.HistoryScanFinished, handler);
      return () => ipcRenderer.removeListener(SkillWorkshopIpcChannel.HistoryScanFinished, handler);
    },
    getSettings: () => ipcRenderer.invoke(SkillWorkshopIpcChannel.GetSettings),
    setSettings: (patch: Partial<SkillWorkshopSettings>) =>
      ipcRenderer.invoke(SkillWorkshopIpcChannel.SetSettings, patch),
  },
  mcp: {
    list: () => ipcRenderer.invoke(McpIpcChannel.List),
    create: (data: any) => ipcRenderer.invoke(McpIpcChannel.Create, data),
    update: (id: string, data: any) => ipcRenderer.invoke(McpIpcChannel.Update, id, data),
    delete: (id: string) => ipcRenderer.invoke(McpIpcChannel.Delete, id),
    deleteByRegistryId: (registryId: string) =>
      ipcRenderer.invoke(McpIpcChannel.DeleteByRegistryId, registryId),
    setEnabled: (options: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke(McpIpcChannel.SetEnabled, options),
    setEnabledByRegistryId: (options: { registryId: string; enabled: boolean }) =>
      ipcRenderer.invoke(McpIpcChannel.SetEnabledByRegistryId, options),
    retryLaunchResolution: (id: string) => ipcRenderer.invoke(McpIpcChannel.RetryLaunchResolution, id),
    fetchMarketplace: () => ipcRenderer.invoke(McpIpcChannel.FetchMarketplace),
    connectQichacha: () => ipcRenderer.invoke(McpIpcChannel.ConnectQichacha),
    installDingtalk: () => ipcRenderer.invoke(McpIpcChannel.InstallDingtalk),
    connectDingtalk: () => ipcRenderer.invoke(McpIpcChannel.ConnectDingtalk),
    connectDingtalkCli: () => ipcRenderer.invoke(McpIpcChannel.DingtalkConnectCli),
    dingtalkAuthStatus: () => ipcRenderer.invoke(McpIpcChannel.DingtalkAuthStatus),
    dingtalkDiagnostics: () => ipcRenderer.invoke(DingtalkDiagnosticsIpcChannel.Run),
    resetDingtalkAuth: () => ipcRenderer.invoke(McpIpcChannel.ResetDingtalkAuth),
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(McpIpcChannel.Changed, handler);
      return () => ipcRenderer.removeListener(McpIpcChannel.Changed, handler);
    },
  },
  // —— 天问知识库 ——
  tianwen: {
    getConfig: () => ipcRenderer.invoke(TianwenIpc.GetConfig),
    connect: (baseUrl?: string) => ipcRenderer.invoke(TianwenIpc.Connect, baseUrl),
    configure: (config: any) => ipcRenderer.invoke(TianwenIpc.Configure, config),
    completeBinding: (config: any) => ipcRenderer.invoke(TianwenIpc.CompleteBinding, config),
    clearConfig: () => ipcRenderer.invoke(TianwenIpc.ClearConfig),
    checkAuthConfig: (baseUrl?: string) => ipcRenderer.invoke(TianwenIpc.CheckAuthConfig, baseUrl),
    sendSmsCode: (phone: string) => ipcRenderer.invoke(TianwenIpc.SendSmsCode, phone),
    phoneLogin: (phone: string, code: string) => ipcRenderer.invoke(TianwenIpc.PhoneLogin, phone, code),
    phoneLoginConfirm: (preLoginToken: string, deptId: number, phone: string) =>
      ipcRenderer.invoke(TianwenIpc.PhoneLoginConfirm, preLoginToken, deptId, phone),
    getTenants: (jwt: string) => ipcRenderer.invoke(TianwenIpc.GetTenants, jwt),
    switchTenant: (jwt: string, tenantId: number | string) =>
      ipcRenderer.invoke(TianwenIpc.SwitchTenant, jwt, tenantId),
    resetApiKey: (jwt: string, tenantId: string | number) =>
      ipcRenderer.invoke(TianwenIpc.ResetApiKey, jwt, tenantId),
    getBindStatus: () => ipcRenderer.invoke(TianwenIpc.GetBindStatus),
    listKnowledgeBases: () => ipcRenderer.invoke(TianwenIpc.ListKnowledgeBases),
    createKnowledgeBase: (name: string) => ipcRenderer.invoke(TianwenIpc.CreateKnowledgeBase, name),
    // uploadFile 已移除：天问上传改由 knowledgeAudit.uploadSelected 统一接管
    // （入云前本地审计，开发方案 §16.1）。
    selectKbUploadFiles: () => ipcRenderer.invoke(TianwenIpc.SelectKbUploadFiles),
    selectKbUploadFolder: () => ipcRenderer.invoke(TianwenIpc.SelectKbUploadFolder),
    search: (request: any) => ipcRenderer.invoke(TianwenIpc.Search, request),
    buildDocumentLink: (documentId: string) => ipcRenderer.invoke(TianwenIpc.BuildDocumentLink, documentId),
    // —— 知识库浏览（能力四）——
    getKbDetail: (kbId: string) => ipcRenderer.invoke(TianwenIpc.GetKbDetail, kbId),
    listKbDocuments: (request: any) => ipcRenderer.invoke(TianwenIpc.ListKbDocuments, request),
    getKbDocument: (documentId: string) => ipcRenderer.invoke(TianwenIpc.GetKbDocument, documentId),
    listKbDocumentChunks: (documentId: string, page?: number, pageSize?: number) =>
      ipcRenderer.invoke(TianwenIpc.ListKbDocumentChunks, documentId, page, pageSize),
    listKbTags: (kbId: string) => ipcRenderer.invoke(TianwenIpc.ListKbTags, kbId),
    downloadKbDocument: (documentId: string, fileName?: string) =>
      ipcRenderer.invoke(TianwenIpc.DownloadKbDocument, documentId, fileName),
    previewKbDocument: (documentId: string) =>
      ipcRenderer.invoke(TianwenIpc.PreviewKbDocument, documentId),
    deleteKbDocument: (documentId: string) =>
      ipcRenderer.invoke(TianwenIpc.DeleteKbDocument, documentId),
    getKbWikiIndex: (kbId: string, options?: { types?: string[]; limit?: number; cursor?: string }) =>
      ipcRenderer.invoke(TianwenIpc.GetKbWikiIndex, kbId, options),
    listKbWikiPages: (request: any) => ipcRenderer.invoke(TianwenIpc.GetKbWikiPageList, request),
    getKbWikiPage: (kbId: string, slug: string) =>
      ipcRenderer.invoke(TianwenIpc.GetKbWikiPage, kbId, slug),
    searchKbWiki: (kbId: string, query: string) =>
      ipcRenderer.invoke(TianwenIpc.SearchKbWiki, kbId, query),
    getKbWikiStats: (kbId: string) => ipcRenderer.invoke(TianwenIpc.GetKbWikiStats, kbId),
    getKbWikiLog: (request: any) => ipcRenderer.invoke(TianwenIpc.GetKbWikiLog, request),
    getKbWikiGraph: (request: any) => ipcRenderer.invoke(TianwenIpc.GetKbWikiGraph, request),
  },
  // 本地知识库文档分类
  docClassify: {
    getState: () => ipcRenderer.invoke(DocClassifyIpc.GetState),
    getModelConfigStatus: () => ipcRenderer.invoke(DocClassifyIpc.GetModelConfigStatus),
    addFiles: () => ipcRenderer.invoke(DocClassifyIpc.AddFiles),
    organize: () => ipcRenderer.invoke(DocClassifyIpc.Organize),
    organizeAll: () => ipcRenderer.invoke(DocClassifyIpc.OrganizeAll),
    undoOrganize: () => ipcRenderer.invoke(DocClassifyIpc.UndoOrganize),
    placePending: () => ipcRenderer.invoke(DocClassifyIpc.PlacePending),
    moveDocument: (docId: string, eventId: string | null, newEventName?: string) =>
      ipcRenderer.invoke(DocClassifyIpc.MoveDocument, docId, eventId, newEventName),
    removeDocument: (docId: string) => ipcRenderer.invoke(DocClassifyIpc.RemoveDocument, docId),
    openDocument: (docId: string) => ipcRenderer.invoke(DocClassifyIpc.OpenDocument, docId),
    revealDocument: (docId: string) => ipcRenderer.invoke(DocClassifyIpc.RevealDocument, docId),
    renameEvent: (eventId: string, name: string) => ipcRenderer.invoke(DocClassifyIpc.RenameEvent, eventId, name),
    renameCategory: (categoryId: string, name: string) =>
      ipcRenderer.invoke(DocClassifyIpc.RenameCategory, categoryId, name),
    cancelJob: () => ipcRenderer.invoke(DocClassifyIpc.CancelJob),
    onChanged: (callback: (state: LocalKbState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: LocalKbState) => {
        callback(state);
      };
      ipcRenderer.on(DocClassifyIpc.Changed, handler);
      return () => ipcRenderer.removeListener(DocClassifyIpc.Changed, handler);
    },
  },
  // —— 入云前本地知识审计 ——
  knowledgeAudit: {
    submit: (filePath: string) => ipcRenderer.invoke(KnowledgeAuditIpc.Submit, filePath),
    submitBatch: (request: { filePaths: string[]; sourceType: string }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.SubmitBatch, request),
    list: (filter: { batchId?: string }) => ipcRenderer.invoke(KnowledgeAuditIpc.List, filter),
    get: (jobId: string) => ipcRenderer.invoke(KnowledgeAuditIpc.Get, jobId),
    resolve: (request: KnowledgeAuditResolveRequest) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.Resolve, request),
    selectUploads: (request: { batchId: string; selections: Array<{ jobId: string; selected: boolean }> }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.SelectUploads, request),
    uploadSelected: (request: { batchId: string; fileIds: string[] }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.UploadSelected, request),
    reuploadStale: (request: { filePaths: string[] }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.ReuploadStale, request),
    resetCloudBinding: (request: { tianwenDocumentId: string }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.ResetCloudBinding, request),
    addToLocal: (request: { batchId: string; fileIds: string[] }) =>
      ipcRenderer.invoke(KnowledgeAuditIpc.AddToLocal, request),
    retry: (jobId: string) => ipcRenderer.invoke(KnowledgeAuditIpc.Retry, jobId),
    cancel: (jobId: string) => ipcRenderer.invoke(KnowledgeAuditIpc.Cancel, jobId),
    deleteJob: (jobId: string) => ipcRenderer.invoke(KnowledgeAuditIpc.DeleteJob, jobId),
    onChanged: (callback: (payload: KnowledgeAuditChangedEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: KnowledgeAuditChangedEvent) => {
        callback(payload);
      };
      ipcRenderer.on(KnowledgeAuditIpc.Changed, handler);
      return () => ipcRenderer.removeListener(KnowledgeAuditIpc.Changed, handler);
    },
  },
  kits: {
    fetchStore: () => ipcRenderer.invoke('kits:fetchStore'),
    install: (params: {
      kitId: string;
      bundleUrl: string;
      version: string;
      skillListIds: string[];
      skillList?: KitSkillMetadata[];
      mcpServers?: unknown[] | null;
      connectors?: unknown[] | null;
    }) =>
      ipcRenderer.invoke('kits:install', params),
    uninstall: (kitId: string) => ipcRenderer.invoke('kits:uninstall', kitId),
    listInstalled: () => ipcRenderer.invoke('kits:listInstalled'),
  },
  skin: {
    getActive: (): Promise<SkinGetActiveResponse> => ipcRenderer.invoke(SkinIpc.GetActive),
    list: (): Promise<SkinListResponse> => ipcRenderer.invoke(SkinIpc.List),
    apply: (skinId: string, boundThemeId?: string): Promise<SkinApplyResponse> =>
      ipcRenderer.invoke(SkinIpc.Apply, skinId, boundThemeId),
    bindTheme: (skinId: string, themeId: string): Promise<SkinBindThemeResponse> =>
      ipcRenderer.invoke(SkinIpc.BindTheme, skinId, themeId),
    deactivate: (): Promise<SkinDeactivateResponse> => ipcRenderer.invoke(SkinIpc.Deactivate),
    delete: (skinId: string): Promise<SkinDeleteResponse> => ipcRenderer.invoke(SkinIpc.Delete, skinId),
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(SkinIpc.Changed, handler);
      return () => ipcRenderer.removeListener(SkinIpc.Changed, handler);
    },
  },
  permissions: {
    checkCalendar: () => ipcRenderer.invoke(PermissionIpcChannel.CheckCalendar),
    requestCalendar: () => ipcRenderer.invoke(PermissionIpcChannel.RequestCalendar),
  },
  enterprise: {
    getConfig: () => ipcRenderer.invoke('enterprise:getConfig'),
  },
  enterpriseAccount: {
    getContext: () => ipcRenderer.invoke(EnterpriseAccountIpcChannel.GetContext),
    getIdentities: () => ipcRenderer.invoke(EnterpriseAccountIpcChannel.GetIdentities),
    requestQuotaIncrease: (enterpriseId: number, requestType: EnterpriseQuotaRequestType) => (
      ipcRenderer.invoke(EnterpriseAccountIpcChannel.RequestQuotaIncrease, enterpriseId, requestType)
    ),
    onContextInvalidated: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(EnterpriseAccountIpcChannel.ContextInvalidated, handler);
      return () => ipcRenderer.removeListener(EnterpriseAccountIpcChannel.ContextInvalidated, handler);
    },
  },
  api: {
    // 普通 API 请求（非流式）
    fetch: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      noAuth?: boolean;
      timeoutMs?: number;
    }) => ipcRenderer.invoke(ApiIpcChannel.Fetch, options),

    // 流式 API 请求
    stream: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      requestId: string;
    }) => ipcRenderer.invoke('api:stream', options),

    // 取消流式请求
    cancelStream: (requestId: string) => ipcRenderer.invoke('api:stream:cancel', requestId),

    // 监听流式数据
    onStreamData: (requestId: string, callback: (chunk: string) => void) => {
      const handler = (_event: any, chunk: string) => callback(chunk);
      ipcRenderer.on(`api:stream:${requestId}:data`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:data`, handler);
    },

    // 监听流式完成
    onStreamDone: (requestId: string, callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(`api:stream:${requestId}:done`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:done`, handler);
    },

    // 监听流式错误
    onStreamError: (requestId: string, callback: (error: string) => void) => {
      const handler = (_event: any, error: string) => callback(error);
      ipcRenderer.on(`api:stream:${requestId}:error`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:error`, handler);
    },

    // 监听流式取消
    onStreamAbort: (requestId: string, callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(`api:stream:${requestId}:abort`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:abort`, handler);
    },
  },
  ipcRenderer: {
    send: (channel: string, ...args: any[]) => {
      ipcRenderer.send(channel, ...args);
    },
    on: (channel: string, func: (...args: any[]) => void) => {
      const handler = (_event: any, ...args: any[]) => func(...args);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },
  window: {
    minimize: () => ipcRenderer.send('window-minimize'),
    toggleMaximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    showSystemMenu: (position: { x: number; y: number }) =>
      ipcRenderer.send('window:showSystemMenu', position),
    onStateChanged: (
      callback: (state: {
        isMaximized: boolean;
        isFullscreen: boolean;
        isFocused: boolean;
      }) => void,
    ) => {
      const handler = (
        _event: any,
        state: { isMaximized: boolean; isFullscreen: boolean; isFocused: boolean },
      ) => callback(state);
      ipcRenderer.on('window:state-changed', handler);
      return () => ipcRenderer.removeListener('window:state-changed', handler);
    },
  },
  getApiConfig: () => ipcRenderer.invoke('get-api-config'),
  checkApiConfig: (options?: { probeModel?: boolean }) =>
    ipcRenderer.invoke('check-api-config', options),
  saveApiConfig: (config: {
    apiKey: string;
    baseURL: string;
    model: string;
    apiType?: 'anthropic' | 'openai';
  }) => ipcRenderer.invoke('save-api-config', config),
  generateSessionTitle: (userInput: string | null) =>
    ipcRenderer.invoke('generate-session-title', userInput),
  getRecentCwds: (limit?: number) => ipcRenderer.invoke('get-recent-cwds', limit),
  dsh: {
    getState: () => ipcRenderer.invoke(DshIpcChannel.GetState),
    getConfig: () => ipcRenderer.invoke(DshIpcChannel.GetConfig),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke(DshIpcChannel.SetEnabled, enabled),
    openWorkbench: () => ipcRenderer.invoke(DshIpcChannel.OpenWorkbench),
    stop: () => ipcRenderer.invoke(DshIpcChannel.Stop),
  },
  // ⚠️ 补回（2026-10-28，同 2792d8a0f 那次误删）。main 侧 handler 在
  // main.ts 的 `ipcMain.handle('app:readDocument', …)`，renderer 调用点是登录页的
  // DocumentModal（用户协议 / 隐私政策弹窗）。缺了它点「查看协议」只会落到
  // `Cannot read properties of undefined` 分支，弹窗里显示「加载文档失败」。
  readDocument: (documentName: string) => ipcRenderer.invoke('app:readDocument', documentName),
  // ⚠️ 补回（2026-10-28，同上）。main 侧 handler 在 main.ts 的
  // `ipcMain.handle('employee-protocol:getPendingOpen')`，renderer 用
  // `electronApi?.employeeProtocol` 做了存在性判断（App.tsx 的 effect 首行就 return），
  // 所以缺了它**整条「从外部协议唤起员工」的链路静默失效** —— 连 warn 都没有。
  employeeProtocol: {
    getPendingOpen: () => ipcRenderer.invoke('employee-protocol:getPendingOpen'),
    onOpen: (callback: (request: { employeeId: number; employeeName: string }) => void) => {
      const handler = (_event: any, request: { employeeId: number; employeeName: string }) => callback(request);
      ipcRenderer.on('employee-protocol:open', handler);
      return () => ipcRenderer.removeListener('employee-protocol:open', handler);
    },
  },
  openclaw: {
    engine: {
      getStatus: () => ipcRenderer.invoke(OpenClawEngineIpc.GetStatus),
      install: () => ipcRenderer.invoke(OpenClawEngineIpc.Install),
      retryInstall: () => ipcRenderer.invoke(OpenClawEngineIpc.RetryInstall),
      restartGateway: () => ipcRenderer.invoke(OpenClawEngineIpc.RestartGateway),
      repairGatewayState: () => ipcRenderer.invoke(OpenClawEngineIpc.RepairGatewayState),
      onProgress: (callback: (status: any) => void) => {
        const handler = (_event: any, status: any) => callback(status);
        ipcRenderer.on(OpenClawEngineIpc.OnProgress, handler);
        return () => ipcRenderer.removeListener(OpenClawEngineIpc.OnProgress, handler);
      },
    },
    sessionPolicy: {
      get: () => ipcRenderer.invoke(OpenClawSessionPolicyIpc.Get),
      set: (config: { keepAlive: '1d' | '7d' | '30d' | '365d' }) =>
        ipcRenderer.invoke(OpenClawSessionPolicyIpc.Set, config),
    },
    session: {
      patch: (options: {
        sessionId: string;
        patch: {
          model?: string | null;
          thinkingLevel?: string | null;
          reasoningLevel?: string | null;
          elevatedLevel?: string | null;
          responseUsage?: 'off' | 'tokens' | 'full' | null;
          sendPolicy?: 'allow' | 'deny' | null;
        };
      }) => ipcRenderer.invoke(OpenClawSessionIpc.Patch, options),
    },
    browser: {
      getStatus: (options?: { profile?: BrowserRuntimeProfile }) => ipcRenderer.invoke(BrowserIpc.GetStatus, options),
      listProfiles: () => ipcRenderer.invoke(BrowserIpc.ListProfiles),
      test: (options?: { profile?: BrowserRuntimeProfile }) => ipcRenderer.invoke(BrowserIpc.Test, options),
      resetProfile: (options?: { profile?: BrowserRuntimeProfile }) => ipcRenderer.invoke(BrowserIpc.ResetProfile, options),
      getHostState: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.GetHostState, request),
      setHostView: (request: AgentBrowserHostSetViewRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.SetHostView, request),
      navigateHost: (request: AgentBrowserHostNavigateRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.NavigateHost, request),
      goBackHost: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.GoBackHost, request),
      goForwardHost: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.GoForwardHost, request),
      reloadHost: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.ReloadHost, request),
      stopHost: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.StopHost, request),
      createHostPage: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.CreateHostPage, request),
      selectHostPage: (request: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.SelectHostPage, request),
      closeHostPage: (request: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.CloseHostPage, request),
      showHostMenu: (request: AgentBrowserHostMenuRequest): Promise<AgentBrowserHostMenuResponse> =>
        ipcRenderer.invoke(BrowserIpc.ShowHostMenu, request),
      captureHostScreenshot: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.CaptureHostScreenshot, request),
      setHostZoom: (request: AgentBrowserHostZoomRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.SetHostZoom, request),
      clearHostCookies: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.ClearHostCookies, request),
      clearHostCache: (request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.ClearHostCache, request),
      dismissCredentialLoginStatus: (
        request?: AgentBrowserHostRequest,
      ): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.DismissCredentialLoginStatus, request),
      resolveCredentialSavePrompt: (
        request: AgentBrowserCredentialSavePromptRequest,
      ): Promise<AgentBrowserHostResponse> =>
        ipcRenderer.invoke(BrowserIpc.ResolveCredentialSavePrompt, request),
      onHostState: (callback: (event: AgentBrowserHostStateEvent) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, hostEvent: AgentBrowserHostStateEvent) =>
          callback(hostEvent);
        ipcRenderer.on(BrowserIpc.HostState, handler);
        return () => ipcRenderer.removeListener(BrowserIpc.HostState, handler);
      },
      credentials: {
        getAvailability: (): Promise<BrowserCredentialAvailabilityResponse> =>
          ipcRenderer.invoke(BrowserCredentialIpc.GetAvailability),
        list: (): Promise<BrowserCredentialListResponse> =>
          ipcRenderer.invoke(BrowserCredentialIpc.List),
        save: (request: BrowserCredentialSaveRequest): Promise<BrowserCredentialMutationResponse> =>
          ipcRenderer.invoke(BrowserCredentialIpc.Save, request),
        delete: (request: BrowserCredentialDeleteRequest): Promise<BrowserCredentialMutationResponse> =>
          ipcRenderer.invoke(BrowserCredentialIpc.Delete, request),
      },
    },
    dataMigration: {
      backup: () => ipcRenderer.invoke(DataMigrationIpc.Backup),
      restore: () => ipcRenderer.invoke(DataMigrationIpc.Restore),
      getLastRestoreResult: () => ipcRenderer.invoke(DataMigrationIpc.GetLastRestoreResult),
    },
  },
  agents: {
    distillation: {
      inspectFiles: (input: MaterialInspectionInput) => ipcRenderer.invoke(DistillationIpc.InspectFiles, input),
      cancelInspection: (requestId: string) => ipcRenderer.invoke(DistillationIpc.CancelInspection, requestId),
      start: (input: DistillationInput) => ipcRenderer.invoke(DistillationIpc.Start, input),
      list: () => ipcRenderer.invoke(DistillationIpc.List),
      retry: (id: string) => ipcRenderer.invoke(DistillationIpc.Retry, id),
      cancel: (id: string) => ipcRenderer.invoke(DistillationIpc.Cancel, id),
      readProfile: (id: string) => ipcRenderer.invoke(DistillationIpc.ProfileRead, id),
      saveProfile: (input: ProfileSaveInput) => ipcRenderer.invoke(DistillationIpc.ProfileSave, input),
    },
    list: async () => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.List);
      return result?.success ? result.agents : [];
    },
    get: async (id: string) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Get, id);
      return result?.success ? result.agent : null;
    },
    create: async (request: {
      id?: string;
      name: string;
      initialRole?: string;
      initialProfile?: InitialProfile;
      imBindings?: string[];
      description?: string;
      systemPrompt?: string;
      identity?: string;
      model?: string;
      thinkingLevel?: string;
      workingDirectory?: string;
      icon?: string;
      skillIds?: string[];
      subagentAllowAgentIds?: string[];
      source?: string;
      presetId?: string;
    }) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Create, request);
      return result?.success ? result.agent : null;
    },
    update: async (
      id: string,
      updates: {
        name?: string;
        description?: string;
        systemPrompt?: string;
        identity?: string;
        model?: string;
        thinkingLevel?: string;
        workingDirectory?: string;
        icon?: string;
        skillIds?: string[];
        subagentAllowAgentIds?: string[];
        enabled?: boolean;
        pinned?: boolean;
        sortOrder?: number | null;
      },
    ) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Update, id, updates);
      return result?.success ? result.agent : null;
    },
    reorder: async (agentIds: string[]) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Reorder, agentIds);
      return result?.success ? result.agents : null;
    },
    cleanupLegacyIdentityBlock: async (id: string) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.CleanupLegacyIdentityBlock, id);
      return result?.result ?? {
        status: AgentLegacyIdentityCleanupStatus.Failed,
        error: result?.error || 'Failed to clean legacy identity block',
      };
    },
    delete: async (id: string) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Delete, id);
      return result?.success ? result.deleted : false;
    },
    // ⚠️ 补回（2026-10-28）。`markAsUsed` 曾在 2792d8a0f（2026-09-16「钉钉服务端探活」，
    // 一个 message 讲钉钉、diff 却删了 60 行 preload 桥的合并 commit）里被连带删掉，
    // 而 main 侧 handler（ipcHandlers/agents/handlers.ts 的 AgentIpcChannel.MarkAsUsed）
    // 与 renderer 调用点（services/agent.ts 的 markAgentAsUsed）一直都在 —— 断的只有这一层。
    // 症状是客户机日志里那条 `Failed to mark agent as used: TypeError: _b.markAsUsed is
    // not a function`（调用方用 `window.electron?.agents?.markAsUsed(...)` 兜了空值，所以
    // 不崩，只 warn，数字员工的「最近使用」排序在重启后归零）。
    // 同一个洞在 b4ebb660a 补回过一次 markReadAtEntry，但只补了那一个。
    markAsUsed: async (id: string) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.MarkAsUsed, id);
      return result?.success ?? false;
    },
    markReadAtEntry: async (id: string, entry: 'sidebar' | 'agentsView') => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.MarkReadAtEntry, id, entry);
      return result?.success ?? false;
    },
    presets: async () => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.Presets);
      return result?.success ? result.presets : [];
    },
    presetTemplates: async () => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.PresetTemplates);
      return result?.success ? result.presets : [];
    },
    addPreset: async (presetId: string) => {
      const result = await ipcRenderer.invoke(AgentIpcChannel.AddPreset, presetId);
      return result?.success ? result.agent : null;
    },
  },
  cowork: {
    // Session management
    startSession: (options: {
      prompt: string;
      cwd?: string;
      systemPrompt?: string;
      title?: string;
      activeSkillIds?: string[];
      skillPlacements?: CoworkSkillPlacement[];
      runtimeSkillIds?: string[];
      allowAutomaticSkillRouting?: boolean;
      kitIds?: string[];
      kitReferences?: KitReference[];
      resolvedKitCapabilities?: ResolvedKitCapabilities;
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      agentId?: string;
      modelOverride?: string;
      thinkingLevel?: string;
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string }; mediaReferences?: Array<{ token: string; mediaType: string; index: number; fileId: string; fileName: string; mimeType: string; localPath?: string; remoteUrl?: string; dataUrl?: string; role?: string }>;
      /** 手选模型模式：主进程据此禁掉档位路由与 auto failover。 */
      manualModelSelection?: boolean;
    }) => ipcRenderer.invoke('cowork:session:start', options),
    continueSession: (options: {
      sessionId: string;
      prompt: string;
      systemPrompt?: string;
      activeSkillIds?: string[];
      skillPlacements?: CoworkSkillPlacement[];
      runtimeSkillIds?: string[];
      allowAutomaticSkillRouting?: boolean;
      kitIds?: string[];
      kitReferences?: KitReference[];
      resolvedKitCapabilities?: ResolvedKitCapabilities;
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      mediaSelection?: { mode: string; modelId?: string; modelName?: string; imageModelId?: string; videoModelId?: string };
      mediaReferences?: Array<{
        token: string;
        mediaType: string;
        index: number;
        fileId: string;
        fileName: string;
        mimeType: string;
        localPath?: string;
        remoteUrl?: string;
        dataUrl?: string; role?: string;
      }>;
      /** 见 cowork.startSession 的 manualModelSelection。 */
      manualModelSelection?: boolean;
    }) => ipcRenderer.invoke('cowork:session:continue', options),
    submitBtw: (options: CoworkBtwSubmitRequest): Promise<CoworkBtwSubmitResponse> =>
      ipcRenderer.invoke(CoworkIpcChannel.SubmitBtw, options),
    abortBtw: (options: CoworkBtwAbortRequest): Promise<CoworkBtwAbortResponse> =>
      ipcRenderer.invoke(CoworkIpcChannel.AbortBtw, options),
    submitSteer: (options: { sessionId: string; text: string; clientSteerId: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.SubmitSteer, options),
    runGoalCommand: (options: { sessionId: string; command: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.GoalCommand, options),
    stopSession: (sessionId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.StopSession, sessionId),
    deleteSession: (sessionId: string) => ipcRenderer.invoke(CoworkIpcChannel.DeleteSession, sessionId),
    deleteSessions: (sessionIds: string[]) =>
      ipcRenderer.invoke(CoworkIpcChannel.DeleteSessions, sessionIds),
    setSessionPinned: (options: { sessionId: string; pinned: boolean }) =>
      ipcRenderer.invoke('cowork:session:pin', options),
    renameSession: (options: { sessionId: string; title: string }) =>
      ipcRenderer.invoke('cowork:session:rename', options),
    // ⚠️ 补回（2026-10-28，同 2792d8a0f 那次误删）。main 侧 handler 在 main.ts 的
    // `ipcMain.handle(CoworkIpcChannel.UpdateSessionCwd, …)`，renderer 调用点是
    // services/cowork.ts 的 updateSessionCwd（会话详情里改工作目录）。那边同样写了
    // `if (!cowork?.updateSessionCwd) return false;` ⇒ 缺了它**改工作目录静默失败**、
    // 界面无任何提示，只有 caller 拿到一个 false。
    updateSessionCwd: (options: { sessionId: string; cwd: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.UpdateSessionCwd, options),
    // 会话工作目录只读校验（恢复弹窗数据腿，详见 main.ts 该 handler 的注释）。
    verifyWorkingDirectory: (sessionId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.VerifySessionWorkingDirectory, sessionId),
    // 主 agent 新建对话将用的默认工作目录：上次工作目录还在就是它，被删了则是默认 project 目录。
    resolveNewSessionWorkingDirectory: () =>
      ipcRenderer.invoke(CoworkIpcChannel.ResolveNewSessionWorkingDirectory),
    forkSession: (options: {
      sessionId: string;
      forkedFromMessageId?: string | null;
      title?: string;
      handoff?: boolean;
      /** 换绑定时任务的会话归属（超限卡片「新建对话」那条路），见 ForkSession handler。 */
      rebindScheduledTask?: boolean;
    }) => ipcRenderer.invoke(CoworkIpcChannel.ForkSession, options),
    getSession: (sessionId: string) => ipcRenderer.invoke('cowork:session:get', sessionId),
    markSessionViewed: (sessionId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.MarkSessionViewed, sessionId),
    setActiveSession: (sessionId: string | null) =>
      ipcRenderer.invoke(CoworkIpcChannel.SetActiveSession, sessionId),
    seedNewUserWelcomeTask: (options: { title: string; content: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.SeedNewUserWelcomeTask, options),
    notifyOpenSessionFromNotificationReady: () =>
      ipcRenderer.invoke(CoworkIpcChannel.OpenSessionFromNotificationReady),
    remoteManaged: (sessionId: string) =>
      ipcRenderer.invoke('cowork:session:remoteManaged', sessionId),
    listSessions: (options?: { limit?: number; offset?: number; agentId?: string; searchQuery?: string; includeSubagentChildren?: boolean }) =>
      ipcRenderer.invoke('cowork:session:list', options),
    getSessionMessages: (options: { sessionId: string; limit?: number; offset?: number }) =>
      ipcRenderer.invoke('cowork:session:getMessages', options),
    // Direct-channel persistence: engine still booting, so the turn streams through
    // the token proxy. Persist the session/messages anyway so the conversation shows
    // up in the sidebar immediately instead of only after the engine handoff.
    createDirectSession: (options: {
      prompt: string;
      cwd?: string;
      systemPrompt?: string;
      title?: string;
      agentId?: string;
      modelOverride?: string;
      /** 带显式 title 的非对话用途（进化工坊修订会话）允许空 prompt，见主进程同名注释 */
      allowEmptyPrompt?: boolean;
    }) => ipcRenderer.invoke('cowork:session:createDirect', options) as Promise<{
      success: boolean;
      session?: unknown;
      error?: string;
    }>,
    appendDirectReply: (options: { sessionId: string; content: string; error?: string }) =>
      ipcRenderer.invoke('cowork:session:appendDirectReply', options) as Promise<{ ok: boolean }>,
    /**
     * 首次直连总开关（引擎启动窗口期的模型直连）。
     * 0915 领导评审：这条通道的能力与任务判定口径都和引擎路径不一致（无工具/
     * 技能/工作目录，任务程度判定用的是业务模型而非意图分类器），默认关闭 ——
     * 首次加载改为与新建对话相同的排队等待。代码保留备查，暂不删除；
     * 需要做对照实验时设 COWORK_DIRECT_TIER1=1 后重启。
     */
    directTier1Enabled: process.env.COWORK_DIRECT_TIER1 === '1',
    getSessionSearchMessages: (options: {
      sessionId: string;
      limit?: number;
      offset?: number;
      cursor?: CoworkSearchMessageCursor;
      knownTotal?: number;
    }) =>
      ipcRenderer.invoke(CoworkIpcChannel.GetSessionSearchMessages, options),
    getSessionMessageRailIndex: (sessionId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.GetSessionMessageRailIndex, sessionId),
    getContextUsage: (sessionId: string) =>
      ipcRenderer.invoke('cowork:session:contextUsage', sessionId),
    compactContext: (sessionId: string) =>
      ipcRenderer.invoke('cowork:session:compactContext', sessionId),
    exportResultImage: (options: {
      rect: { x: number; y: number; width: number; height: number };
      defaultFileName?: string;
    }) => ipcRenderer.invoke('cowork:session:exportResultImage', options),
    captureImageChunk: (options: {
      rect: { x: number; y: number; width: number; height: number };
    }) => ipcRenderer.invoke('cowork:session:captureImageChunk', options),
    saveResultImage: (options: { pngBase64: string; defaultFileName?: string }) =>
      ipcRenderer.invoke('cowork:session:saveResultImage', options),
    exportSessionText: (options: {
      content: string;
      defaultFileName?: string;
      fileExtension?: string;
    }) => ipcRenderer.invoke('cowork:session:exportText', options),
    exportSessionDiagnostics: (options: { sessionId: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.ExportSessionDiagnostics, options),

    // Subagent tracking
    getSubTaskHistory: (options: {
      parentSessionId: string;
      agentId: string;
      sessionKey?: string;
    }) => ipcRenderer.invoke(CoworkIpcChannel.SubTaskHistory, options),
    listSubagentSessions: (parentSessionId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.SubagentList, { parentSessionId }),
    listSubagentSessionsByAgent: (options: { agentId: string; limit?: number; offset?: number }) =>
      ipcRenderer.invoke(CoworkIpcChannel.SubagentListByAgent, options),
    listRunningSubagentParentSessionIds: () =>
      ipcRenderer.invoke(CoworkIpcChannel.SubagentRunningParents),
    deleteSubagentSession: (options: { parentSessionId: string; runId: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.SubagentDelete, options),
    // ⚠️ 补回（2026-10-28，同 2792d8a0f 那次误删）。main 侧 handler 在 main.ts 的
    // `ipcMain.handle(CoworkIpcChannel.ArchiveWorkspaceArtifact, …)`，renderer 调用点
    // 在 CoworkSessionDetail 的会话收尾归档。那边有 `if (…archiveWorkspaceArtifact)`
    // 的存在性判断 ⇒ 缺了它**归档动作静默跳过**，产物不落到会话 cwd。
    archiveWorkspaceArtifact: (options: { sessionId: string; sourcePath: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.ArchiveWorkspaceArtifact, options),

    // Media task management
    cancelMediaTask: (taskId: string) =>
      ipcRenderer.invoke(CoworkIpcChannel.CancelMediaTask, taskId),

    // Permission handling
    respondToPermission: (options: { requestId: string; result: any }) =>
      ipcRenderer.invoke('cowork:permission:respond', options),

    // Configuration
    getConfig: () => ipcRenderer.invoke('cowork:config:get'),
    setConfig: (config: {
      workingDirectory?: string;
      executionMode?: 'auto' | 'local' | 'sandbox';
      agentEngine?: 'openclaw';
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
    }) => ipcRenderer.invoke('cowork:config:set', config),

    // Session temp storage (.cowork-temp) maintenance
    getTempStorageUsage: () => ipcRenderer.invoke(CoworkIpcChannel.TempStorageUsage),
    cleanTempStorage: (options?: { cwds?: string[] }) =>
      ipcRenderer.invoke(CoworkIpcChannel.TempStorageClean, options),
    listMemoryEntries: (input: {
      query?: string;
      status?: 'created' | 'stale' | 'deleted' | 'all';
      includeDeleted?: boolean;
      limit?: number;
      offset?: number;
    }) => ipcRenderer.invoke(CoworkIpcChannel.MemoryListEntries, input),
    createMemoryEntry: (input: { text: string; confidence?: number; isExplicit?: boolean }) =>
      ipcRenderer.invoke(CoworkIpcChannel.MemoryCreateEntry, input),
    updateMemoryEntry: (input: {
      revision: string;
      entryRef: number;
      id: string;
      text?: string;
      confidence?: number;
      status?: 'created' | 'stale' | 'deleted';
      isExplicit?: boolean;
    }) => ipcRenderer.invoke(CoworkIpcChannel.MemoryUpdateEntry, input),
    deleteMemoryEntry: (input: { id: string; revision: string; entryRef: number }) =>
      ipcRenderer.invoke(CoworkIpcChannel.MemoryDeleteEntry, input),
    getMemoryStats: () => ipcRenderer.invoke(CoworkIpcChannel.MemoryGetStats),
    readMemoryFileRaw: () => ipcRenderer.invoke(CoworkIpcChannel.MemoryReadRaw),
    writeMemoryFileRaw: (input: { content: string; revision: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.MemoryWriteRaw, input),
    getDreamingStatus: () => ipcRenderer.invoke('cowork:dreaming:status'),
    getDreamDiary: () => ipcRenderer.invoke('cowork:dreaming:diary'),
    readBootstrapFile: (filename: string, options?: { agentId?: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.BootstrapRead, filename, options),
    writeBootstrapFile: (filename: string, content: string, options?: { agentId?: string }) =>
      ipcRenderer.invoke(CoworkIpcChannel.BootstrapWrite, filename, content, options),
    // Stream event listeners
    onStreamActivity: (callback: (data: CoworkActivityEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: CoworkActivityEvent) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.StreamActivity, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.StreamActivity, handler);
    },
    onStreamMessage: (callback: (data: { sessionId: string; message: any; beforeMessageId?: string }) => void) => {
      const handler = (_event: any, data: { sessionId: string; message: any; beforeMessageId?: string }) => callback(data);
      ipcRenderer.on('cowork:stream:message', handler);
      return () => ipcRenderer.removeListener('cowork:stream:message', handler);
    },
    fetchCanvasDocumentHtml: (url: string) =>
      ipcRenderer.invoke(CanvasIpc.FetchDocumentHtml, url),
    hostCanvasDocument: (html: string) =>
      ipcRenderer.invoke(CanvasIpc.HostDocument, html),
    releaseCanvasDocument: (sessionId: string) =>
      ipcRenderer.invoke(CanvasIpc.ReleaseDocument, sessionId),
    onStreamMessageUpdate: (
      callback: (data: {
        sessionId: string;
        messageId: string;
        content: string;
        metadata?: Record<string, unknown>;
      }) => void,
    ) => {
      const handler = (
        _event: any,
        data: {
          sessionId: string;
          messageId: string;
          content: string;
          metadata?: Record<string, unknown>;
        },
      ) => callback(data);
      ipcRenderer.on('cowork:stream:messageUpdate', handler);
      return () => ipcRenderer.removeListener('cowork:stream:messageUpdate', handler);
    },
    onMediaStatusPollUpdate: (callback: (data: { sessionId: string; toolCallId: string; details: Record<string, unknown> }) => void) => {
      const handler = (_event: any, data: { sessionId: string; toolCallId: string; details: Record<string, unknown> }) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.MediaStatusPollUpdate, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.MediaStatusPollUpdate, handler);
    },
    onStreamSessionStatus: (callback: (data: { sessionId: string; status: string }) => void) => {
      const handler = (_event: any, data: { sessionId: string; status: string }) => callback(data);
      ipcRenderer.on('cowork:stream:sessionStatus', handler);
      return () => ipcRenderer.removeListener('cowork:stream:sessionStatus', handler);
    },
    onStreamContextUsage: (callback: (data: { sessionId: string; usage: any }) => void) => {
      const handler = (_event: any, data: { sessionId: string; usage: any }) => callback(data);
      ipcRenderer.on('cowork:stream:contextUsage', handler);
      return () => ipcRenderer.removeListener('cowork:stream:contextUsage', handler);
    },
    onStreamGoal: (callback: (data: { sessionId: string; goal: any }) => void) => {
      const handler = (_event: any, data: { sessionId: string; goal: any }) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.StreamGoal, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.StreamGoal, handler);
    },
    onStreamBtwResult: (
      callback: (data: { sessionId: string; result: CoworkBtwEntry }) => void,
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        data: { sessionId: string; result: CoworkBtwEntry },
      ) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.StreamBtwResult, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.StreamBtwResult, handler);
    },
    onStreamContextMaintenance: (
      callback: (data: { sessionId: string; active: boolean }) => void,
    ) => {
      const handler = (_event: any, data: { sessionId: string; active: boolean }) => callback(data);
      ipcRenderer.on('cowork:stream:contextMaintenance', handler);
      return () => ipcRenderer.removeListener('cowork:stream:contextMaintenance', handler);
    },
    onStreamPermission: (callback: (data: { sessionId: string; request: any }) => void) => {
      const handler = (_event: any, data: { sessionId: string; request: any }) => callback(data);
      ipcRenderer.on('cowork:stream:permission', handler);
      return () => ipcRenderer.removeListener('cowork:stream:permission', handler);
    },
    onStreamPermissionDismiss: (callback: (data: { requestId: string }) => void) => {
      const handler = (_event: any, data: { requestId: string }) => callback(data);
      ipcRenderer.on('cowork:stream:permissionDismiss', handler);
      return () => ipcRenderer.removeListener('cowork:stream:permissionDismiss', handler);
    },
    onStreamComplete: (
      callback: (data: { sessionId: string; claudeSessionId: string | null }) => void,
    ) => {
      const handler = (_event: any, data: { sessionId: string; claudeSessionId: string | null }) =>
        callback(data);
      ipcRenderer.on('cowork:stream:complete', handler);
      return () => ipcRenderer.removeListener('cowork:stream:complete', handler);
    },
    onStreamError: (
      callback: (data: { sessionId: string; error: string; persisted?: boolean }) => void,
    ) => {
      const handler = (
        _event: any,
        data: { sessionId: string; error: string; persisted?: boolean },
      ) => callback(data);
      ipcRenderer.on('cowork:stream:error', handler);
      return () => ipcRenderer.removeListener('cowork:stream:error', handler);
    },
    onSessionsChanged: (callback: (data?: CoworkSessionsChangedPayload) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data?: CoworkSessionsChangedPayload) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.SessionsChanged, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.SessionsChanged, handler);
    },
    onSessionModelOverrideChanged: (
      callback: (data: { sessionId: string; modelOverride: string }) => void,
    ) => {
      const handler = (_event: any, data: { sessionId: string; modelOverride: string }) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.SessionModelOverrideChanged, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.SessionModelOverrideChanged, handler);
    },
    onOpenSessionFromNotification: (callback: (data: { sessionId: string }) => void) => {
      const handler = (_event: any, data: { sessionId: string }) => callback(data);
      ipcRenderer.on(CoworkIpcChannel.OpenSessionFromNotification, handler);
      return () => ipcRenderer.removeListener(CoworkIpcChannel.OpenSessionFromNotification, handler);
    },
    // Direct channel: stream the model through the token proxy while the
    // engine is still booting. Renderer chooses direct vs engine per turn.
    direct: {
      start: (options: {
        sessionId: string;
        prompt: string;
        systemPrompt?: string;
        modelOverride?: string;
        agentId?: string;
        historyUserMessages?: string[];
        conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
        /** 手选模型模式：直连侧跳过档位分类，不许偷偷升档。 */
        manualModelSelection?: boolean;
      }) => ipcRenderer.invoke(CoworkIpcChannel.DirectStart, options) as Promise<{
        ok: boolean;
        error?: string;
        sessionId?: string;
        classification?: { category: string; complexity: string } | null;
        clarifyReply?: string;
        engineHandoff?: boolean;
        handoffPrompt?: string;
      }>,
      stop: (options: { sessionId: string; handoff?: boolean }) =>
        ipcRenderer.invoke(CoworkIpcChannel.DirectStop, options),
      status: () => ipcRenderer.invoke(CoworkIpcChannel.DirectStatus),
      onStreamChunk: (callback: (data: {
        sessionId: string;
        delta: string;
        reasoning?: string;
        done?: boolean;
        error?: string;
      }) => void) => {
        const handler = (_event: any, data: {
          sessionId: string;
          delta: string;
          reasoning?: string;
          done?: boolean;
          error?: string;
        }) => callback(data);
        ipcRenderer.on(CoworkIpcChannel.StreamDirectChunk, handler);
        return () => ipcRenderer.removeListener(CoworkIpcChannel.StreamDirectChunk, handler);
      },
      onStreamState: (callback: (data: {
        sessionId: string;
        state: string;
        handoff?: boolean;
      }) => void) => {
        const handler = (_event: any, data: {
          sessionId: string;
          state: string;
          handoff?: boolean;
        }) => callback(data);
        ipcRenderer.on(CoworkIpcChannel.StreamDirectState, handler);
        return () => ipcRenderer.removeListener(CoworkIpcChannel.StreamDirectState, handler);
      },
      onHandoffReady: (callback: (data: { sessionId: string; phase: string }) => void) => {
        const handler = (_event: any, data: { sessionId: string; phase: string }) => callback(data);
        ipcRenderer.on(CoworkIpcChannel.DirectHandoffReady, handler);
        return () => ipcRenderer.removeListener(CoworkIpcChannel.DirectHandoffReady, handler);
      },
    },
  },
  dialog: {
    selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory'),
    selectFile: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => ipcRenderer.invoke('dialog:selectFile', options),
    selectFiles: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => ipcRenderer.invoke('dialog:selectFiles', options),
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
    saveInlineFile: (options: {
      dataBase64: string;
      fileName?: string;
      mimeType?: string;
      cwd?: string;
    }) => ipcRenderer.invoke('dialog:saveInlineFile', options),
    readFileAsDataUrl: (filePath: string) =>
      ipcRenderer.invoke('dialog:readFileAsDataUrl', filePath),
    statFile: (filePath: string) =>
      ipcRenderer.invoke(DialogIpc.StatFile, filePath),
    readTextFile: (filePath: string) =>
      ipcRenderer.invoke(DialogIpc.ReadTextFile, filePath),
    // 文本产物预览用：整文件当 utf8 读回，避免在 renderer 主线程上做 base64
    // 逐字节解码（20MB 文件 ≈ 两千万次 JS 调用，会把界面卡死）。
    readTextFileFull: (filePath: string) =>
      ipcRenderer.invoke(DialogIpc.ReadTextFileFull, filePath),
    saveFileCopy: (filePath: string) =>
      ipcRenderer.invoke(DialogIpc.SaveFileCopy, filePath),
    generateThumbnail: (request: import('../shared/library/thumbnail').LibraryThumbnailGenerateRequest) =>
      ipcRenderer.invoke(DialogIpc.GenerateThumbnail, request),
    cancelThumbnail: (requestId: string) =>
      ipcRenderer.invoke(DialogIpc.CancelThumbnail, requestId),
    showMessageBox: (options: {
      message: string;
      type?: 'none' | 'info' | 'error' | 'question' | 'warning';
      title?: string;
    }) => ipcRenderer.invoke('dialog:showMessageBox', options),
  },
  shell: {
    openPath: (filePath: string) => ipcRenderer.invoke(ShellIpc.OpenPath, filePath),
    showItemInFolder: (filePath: string) => ipcRenderer.invoke(ShellIpc.ShowItemInFolder, filePath),
    openExternal: (url: string) => ipcRenderer.invoke(ShellIpc.OpenExternal, url),
    openHtmlInBrowser: (htmlContent: string) =>
      ipcRenderer.invoke(ShellIpc.OpenHtmlInBrowser, htmlContent),
    getAppsForFile: (filePath: string) => ipcRenderer.invoke(ShellIpc.GetAppsForFile, filePath),
    getBrowserApps: (options?: ShellGetBrowserAppsInput) =>
      ipcRenderer.invoke(ShellIpc.GetBrowserApps, options),
    openPathWithApp: (filePath: string, appPath: string) =>
      ipcRenderer.invoke(ShellIpc.OpenPathWithApp, filePath, appPath),
    openUrlWithApp: (url: string, appPath: string) =>
      ipcRenderer.invoke(ShellIpc.OpenUrlWithApp, url, appPath),
  },
  clipboard: {
    writeText: (text: string) =>
      ipcRenderer.invoke(ClipboardIpc.WriteText, text),
    writeImageFromFile: (filePath: string) =>
      ipcRenderer.invoke(ClipboardIpc.WriteImageFromFile, filePath),
    writeImageFromDataUrl: (dataUrl: string) =>
      ipcRenderer.invoke(ClipboardIpc.WriteImageFromDataUrl, dataUrl),
  },
  htmlShare: {
    createFromHtmlFile: (options: {
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => ipcRenderer.invoke(HtmlShareIpc.CreateFromHtmlFile, options),
    updateFromHtmlFile: (options: {
      shareId: string;
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      currentStatus?: HtmlShareStatus;
      accessMode?: HtmlShareAccessMode;
    }) => ipcRenderer.invoke(HtmlShareIpc.UpdateFromHtmlFile, options),
    getByHtmlFile: (options: { filePath: string }) =>
      ipcRenderer.invoke(HtmlShareIpc.GetByHtmlFile, options),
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
    }) => ipcRenderer.invoke(HtmlShareIpc.CreateFromArtifactFile, options),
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
    }) => ipcRenderer.invoke(HtmlShareIpc.UpdateFromArtifactFile, options),
    getByArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      sessionId?: string;
      artifactId?: string;
      filePath?: string;
    }) => ipcRenderer.invoke(HtmlShareIpc.GetByArtifactFile, options),
    createFromGeneratedVideo: (options: {
      taskId: string;
      outputIndex: number;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => ipcRenderer.invoke(HtmlShareIpc.CreateFromGeneratedVideo, options),
    getGeneratedVideoSource: (options: { taskId: string; outputIndex: number }) =>
      ipcRenderer.invoke(HtmlShareIpc.GetGeneratedVideoSource, options),
    resolveLegacyGeneratedVideoSource: (options: { resultUrl: string }) =>
      ipcRenderer.invoke(HtmlShareIpc.ResolveLegacyGeneratedVideoSource, options),
    getBySource: (options: {
      sourceType: HtmlShareSourceType;
      clientSourceKey: string;
    }) => ipcRenderer.invoke(HtmlShareIpc.GetBySource, options),
    updateStatus: (options: { shareId: string; status: HtmlShareConfigurableStatus }) =>
      ipcRenderer.invoke(HtmlShareIpc.UpdateStatus, options),
    updateAccessMode: (options: { shareId: string; accessMode: HtmlShareAccessMode }) =>
      ipcRenderer.invoke(HtmlShareIpc.UpdateAccessMode, options),
    disable: (shareId: string) => ipcRenderer.invoke(HtmlShareIpc.Disable, shareId),
    deletePermanently: (shareId: string) =>
      ipcRenderer.invoke(HtmlShareIpc.DeletePermanently, shareId),
    get: (shareId: string) => ipcRenderer.invoke(HtmlShareIpc.Get, shareId),
    getQuota: () => ipcRenderer.invoke(HtmlShareIpc.GetQuota),
    getTrialPolicy: () => ipcRenderer.invoke(HtmlShareIpc.GetTrialPolicy),
    getAnalytics: (options: HtmlShareAnalyticsInput) =>
      ipcRenderer.invoke(HtmlShareIpc.GetAnalytics, options),
  },
  shareDeployment: {
    detectProjectCandidates: (options: ShareDeploymentDetectCandidatesInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.DetectProjectCandidates, options),
    analyzeProjectDirectory: (options: ShareDeploymentAnalyzeProjectInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.AnalyzeProjectDirectory, options),
    selectPersistencePath: (options: ShareDeploymentSelectPersistencePathInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.SelectPersistencePath, options),
    createNodeDeployment: (options: ShareDeploymentCreateNodeInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.CreateNodeDeployment, options),
    get: (deploymentId: string) => ipcRenderer.invoke(ShareDeploymentIpc.Get, deploymentId),
    getByLocalService: (options: ShareDeploymentGetByLocalServiceInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.GetByLocalService, options),
    getPersistence: (deploymentId: string) =>
      ipcRenderer.invoke(ShareDeploymentIpc.GetPersistence, deploymentId),
    downloadPersistenceArchive: (options: ShareDeploymentDownloadPersistenceInput) =>
      ipcRenderer.invoke(ShareDeploymentIpc.DownloadPersistenceArchive, options),
  },
  sites: {
    list: (options: SiteListOptions = {}) => ipcRenderer.invoke(SiteIpc.List, options),
    get: (shareId: string) => ipcRenderer.invoke(SiteIpc.Get, shareId),
    updateTitle: (input: SiteUpdateTitleInput) => ipcRenderer.invoke(SiteIpc.UpdateTitle, input),
    updateAccessMode: (input: SiteUpdateAccessModeInput) =>
      ipcRenderer.invoke(SiteIpc.UpdateAccessMode, input),
    updateAccessStatus: (input: SiteUpdateAccessStatusInput) =>
      ipcRenderer.invoke(SiteIpc.UpdateAccessStatus, input),
    delete: (shareId: string) => ipcRenderer.invoke(SiteIpc.Delete, shareId),
    getAnalytics: (shareId: string, options: SiteAnalyticsOptions = {}) =>
      ipcRenderer.invoke(SiteIpc.GetAnalytics, shareId, options),
    getDeploymentQuota: (options: SiteDeploymentQuotaOptions = {}) =>
      ipcRenderer.invoke(SiteIpc.GetDeploymentQuota, options),
    createQuotaReservation: (input: SiteQuotaReservationInput) =>
      ipcRenderer.invoke(SiteIpc.CreateQuotaReservation, input),
    releaseQuotaReservation: (reservationId: string) =>
      ipcRenderer.invoke(SiteIpc.ReleaseQuotaReservation, reservationId),
  },
  library: {
    listLocal: (options: LibraryLocalListOptions = {}) =>
      ipcRenderer.invoke(LibraryIpc.ListLocal, options),
    listLocalTaskGroups: (options: LibraryLocalTaskGroupsOptions = {}) =>
      ipcRenderer.invoke(LibraryIpc.ListLocalTaskGroups, options),
    listLocalTaskItems: (options: LibraryLocalTaskItemsOptions) =>
      ipcRenderer.invoke(LibraryIpc.ListLocalTaskItems, options),
    listCloud: (options: LibraryCloudListOptions = {}) =>
      ipcRenderer.invoke(LibraryIpc.ListCloud, options),
    getLocalItems: (input: LibraryGetLocalItemsInput) =>
      ipcRenderer.invoke(LibraryIpc.GetLocalItems, input),
    getLocalDetail: (itemId: string) =>
      ipcRenderer.invoke(LibraryIpc.GetLocalDetail, itemId),
    getSessionArtifactFiles: (sessionId: string) =>
      ipcRenderer.invoke(LibraryIpc.GetSessionArtifactFiles, sessionId),
    recordCandidates: (candidates: LibraryArtifactCandidate[]) =>
      ipcRenderer.invoke(LibraryIpc.RecordCandidates, candidates),
    addLocalFiles: (filePaths: string[]) =>
      ipcRenderer.invoke(LibraryIpc.AddLocalFiles, filePaths),
    syncWorkspaceFiles: () => ipcRenderer.invoke(LibraryIpc.SyncWorkspaceFiles),
    setFavorite: (input: LibraryFavoriteInput) =>
      ipcRenderer.invoke(LibraryIpc.SetFavorite, input),
    openLocal: (itemId: string) => ipcRenderer.invoke(LibraryIpc.OpenLocal, itemId),
    revealLocal: (itemId: string) => ipcRenderer.invoke(LibraryIpc.RevealLocal, itemId),
    repairIndex: () => ipcRenderer.invoke(LibraryIpc.RepairIndex),
    getIndexStatus: () => ipcRenderer.invoke(LibraryIpc.GetIndexStatus),
    getBackfillState: () => ipcRenderer.invoke(LibraryIpc.GetBackfillState),
    setBackfillState: (state: LibraryBackfillState) =>
      ipcRenderer.invoke(LibraryIpc.SetBackfillState, state),
    onChanged: (callback: (payload: LibraryChangedPayload) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: LibraryChangedPayload) => {
        callback(payload);
      };
      ipcRenderer.on(LibraryIpc.Changed, handler);
      return () => ipcRenderer.removeListener(LibraryIpc.Changed, handler);
    },
  },
  asr: {
    transcribeAudio: (options: AsrTranscribeAudioRequest) =>
      ipcRenderer.invoke(AsrIpcChannel.TranscribeAudio, options),
    // 火山 one-shot 兜底转写：TranscribeAudio 报错（欠费/网络）时代替之，
    // 由 uploadAsrClient 的 transcribeWav 段级降级调用。
    volcOneShotTranscribe: (options: AsrTranscribeAudioRequest) =>
      ipcRenderer.invoke(AsrIpcChannel.VolcOneShotTranscribe, options),
    volcRealtime: {
      start: () => ipcRenderer.invoke(AsrIpcChannel.VolcRealtimeStart),
      sendAudio: (options: VolcAsrSendAudioRequest) =>
        ipcRenderer.invoke(AsrIpcChannel.VolcRealtimeSendAudio, options),
      finish: (options: VolcAsrFinishRequest) =>
        ipcRenderer.invoke(AsrIpcChannel.VolcRealtimeFinish, options),
      cancel: (options: VolcAsrCancelRequest) =>
        ipcRenderer.invoke(AsrIpcChannel.VolcRealtimeCancel, options),
      onText: (callback: (data: VolcAsrTextEvent) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: VolcAsrTextEvent) => {
          callback(data);
        };
        ipcRenderer.on(AsrIpcChannel.VolcRealtimeTextEvent, handler);
        return () => {
          ipcRenderer.removeListener(AsrIpcChannel.VolcRealtimeTextEvent, handler);
        };
      },
      onError: (callback: (data: VolcAsrErrorEvent) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, data: VolcAsrErrorEvent) => {
          callback(data);
        };
        ipcRenderer.on(AsrIpcChannel.VolcRealtimeErrorEvent, handler);
        return () => {
          ipcRenderer.removeListener(AsrIpcChannel.VolcRealtimeErrorEvent, handler);
        };
      },
    },
  },
  officeRequirements: {
    listPendingConfirmations: (cwd: string) => ipcRenderer.invoke(RequirementsIpc.ListPendingConfirmations, cwd),
    resolveConfirmation: (request: { cwd: string; taskId: string; relationKey: string; decision: ConfirmationDecision; candidateRevision?: number; fingerprint?: string }) =>
      ipcRenderer.invoke(RequirementsIpc.ResolveConfirmation, request),
  },
  artifact: {
    office: createOfficeBridges(ipcRenderer),
    markdown: {
      read: (filePath: string) => ipcRenderer.invoke(MarkdownFileIpc.Read, filePath),
      save: (request: SaveMarkdownFileRequest) => ipcRenderer.invoke(MarkdownFileIpc.Save, request),
      relocate: (request: RelocateMarkdownFileRequest) => ipcRenderer.invoke(MarkdownFileIpc.Relocate, request),
      setHasUnsafeEdits: (hasUnsafeEdits: boolean) => ipcRenderer.send(MarkdownFileIpc.SetUnsafeEdits, hasUnsafeEdits),
    },
    imageEditing: createImageEditingBridge(ipcRenderer),
    watchFile: (filePath: string) => ipcRenderer.invoke('artifact:watchFile', filePath),
    unwatchFile: (filePath: string) => ipcRenderer.invoke('artifact:unwatchFile', filePath),
    onFileChanged: (callback: (data: { filePath: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { filePath: string }) =>
        callback(data);
      ipcRenderer.on('artifact:file:changed', handler);
      return () => {
        ipcRenderer.removeListener('artifact:file:changed', handler);
      };
    },
    createPreviewSession: (filePath: string) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.CreateSession, filePath),
    createOfficePreviewSession: (filePath: string) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.CreateOfficeSession, filePath),
    destroyPreviewSession: (sessionId: string) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.DestroySession, sessionId),
    clearBrowserCookies: async () => {
      try {
        return await ipcRenderer.invoke(ArtifactPreviewIpc.ClearBrowserCookies);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    clearBrowserCache: async () => {
      try {
        return await ipcRenderer.invoke(ArtifactPreviewIpc.ClearBrowserCache);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    saveBrowserAnnotationAsset: (input: unknown) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.SaveBrowserAnnotationAsset, input),
    readBrowserAnnotationAsset: (input: unknown) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.ReadBrowserAnnotationAsset, input),
    deleteBrowserAnnotationAsset: (input: unknown) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.DeleteBrowserAnnotationAsset, input),
    deleteBrowserAnnotationBatchAssets: (input: unknown) =>
      ipcRenderer.invoke(ArtifactPreviewIpc.DeleteBrowserAnnotationBatchAssets, input),
    listLocalWebServices: (options?: ListLocalWebServicesOptions) =>
      ipcRenderer.invoke(LocalWebServicesIpc.List, options) as Promise<LocalWebService[]>,
  },
  autoLaunch: {
    get: () => ipcRenderer.invoke(AppSettingsIpc.GetAutoLaunch),
    set: (enabled: boolean) => ipcRenderer.invoke(AppSettingsIpc.SetAutoLaunch, enabled),
  },
  preventSleep: {
    get: () => ipcRenderer.invoke(AppSettingsIpc.GetPreventSleep),
    set: (enabled: boolean) => ipcRenderer.invoke(AppSettingsIpc.SetPreventSleep, enabled),
  },
  appInfo: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    getSystemLocale: () => ipcRenderer.invoke('app:getSystemLocale'),
    /** 程序安装目录(2026-11-13 工作目录护栏:渲染侧选目录时即时拦截用)。 */
    getInstallDirectory: () => ipcRenderer.invoke('app:getInstallDirectory'),
    getKeyfromAttribution: () => ipcRenderer.invoke(AppIpcChannel.GetKeyfromAttribution),
    relaunch: () => ipcRenderer.invoke('app:relaunch'),
    openSystemNotificationSettings: () =>
      ipcRenderer.invoke(AppIpcChannel.OpenSystemNotificationSettings),
  },
  // 2026-11-04：activity 命名空间（签到 / StartupCredit 活动体系）已删除——
  // 活动后端不存在，整链（IPC / shared/activity / renderer UI）一并摘除。
  appUpdate: {
    getState: () => ipcRenderer.invoke(AppUpdateIpc.GetState),
    checkNow: (options?: { manual?: boolean; userId?: string | null }) =>
      ipcRenderer.invoke(AppUpdateIpc.CheckNow, options),
    retryDownload: () => ipcRenderer.invoke(AppUpdateIpc.RetryDownload),
    installReady: () => ipcRenderer.invoke(AppUpdateIpc.InstallReady),
    getCompletedUpdate: () => ipcRenderer.invoke(AppUpdateIpc.GetCompletedUpdate),
    getActiveWorkloads: () => ipcRenderer.invoke(AppUpdateIpc.GetActiveWorkloads),
    onStateChanged: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on(AppUpdateIpc.StateChanged, handler);
      return () => ipcRenderer.removeListener(AppUpdateIpc.StateChanged, handler);
    },
  },
  plugins: {
    list: () => ipcRenderer.invoke('plugins:list'),
    detect: () => ipcRenderer.invoke('plugins:detect'),
    sync: () => ipcRenderer.invoke('plugins:sync'),
    install: (params: {
      source: 'npm' | 'clawhub' | 'git' | 'local';
      spec: string;
      registry?: string;
      version?: string;
    }) => ipcRenderer.invoke('plugins:install', params),
    uninstall: (pluginId: string) => ipcRenderer.invoke('plugins:uninstall', pluginId),
    setEnabled: (pluginId: string, enabled: boolean) =>
      ipcRenderer.invoke('plugins:set-enabled', pluginId, enabled),
    getConfigSchema: (pluginId: string) =>
      ipcRenderer.invoke('plugins:get-config-schema', pluginId),
    saveConfig: (pluginId: string, config: Record<string, unknown>) =>
      ipcRenderer.invoke('plugins:save-config', pluginId, config),
    batchSave: (changes: {
      toggles?: Array<{ pluginId: string; enabled: boolean }>;
      configs?: Array<{ pluginId: string; config: Record<string, unknown> }>;
    }) => ipcRenderer.invoke('plugins:batch-save', changes),
    checkUpdates: (pluginIds?: string[]) => ipcRenderer.invoke('plugins:check-updates', pluginIds),
    update: (pluginId: string) => ipcRenderer.invoke('plugins:update', pluginId),
    onInstallLog: (callback: (line: string) => void) => {
      const handler = (_event: any, line: string) => callback(line);
      ipcRenderer.on('plugins:install-log', handler);
      return () => ipcRenderer.removeListener('plugins:install-log', handler);
    },
  },
  log: {
    getPath: () => ipcRenderer.invoke('log:getPath'),
    openFolder: () => ipcRenderer.invoke('log:openFolder'),
    exportZip: () => ipcRenderer.invoke('log:exportZip'),
    fromRenderer: (level: string, tag: string, message: string) =>
      ipcRenderer.send('log:fromRenderer', level, tag, message),
  },
  im: {
    // Configuration
    getConfig: () => ipcRenderer.invoke('im:config:get'),
    setConfig: (
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:config:set', config, options),
    syncConfig: () => ipcRenderer.invoke('im:config:sync'),

    // Gateway control
    startGateway: (platform: Platform) => ipcRenderer.invoke('im:gateway:start', platform),
    stopGateway: (platform: Platform) => ipcRenderer.invoke('im:gateway:stop', platform),
    testGateway: (platform: Platform, configOverride?: any) =>
      ipcRenderer.invoke('im:gateway:test', platform, configOverride),

    // Status
    getStatus: () => ipcRenderer.invoke('im:status:get'),
    getLocalIp: () => ipcRenderer.invoke('im:getLocalIp') as Promise<string>,
    // OpenClaw config schema
    getOpenClawConfigSchema: () => ipcRenderer.invoke('im:openclaw:config-schema'),

    // Weixin QR login
    weixinQrLoginStart: () => ipcRenderer.invoke('im:weixin:qr-login-start'),
    weixinQrLoginWait: (sessionKey?: string) =>
      ipcRenderer.invoke('im:weixin:qr-login-wait', sessionKey),

    // POPO QR login
    popoQrLoginStart: () => ipcRenderer.invoke('im:popo:qr-login-start'),
    popoQrLoginPoll: (taskToken: string) => ipcRenderer.invoke('im:popo:qr-login-poll', taskToken),

    // POPO Multi-Instance
    addPopoInstance: (name: string) => ipcRenderer.invoke('im:popo:instance:add', name),
    deletePopoInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:popo:instance:delete', instanceId),
    setPopoInstanceConfig: (
      instanceId: string,
      config: Record<string, unknown>,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:popo:instance:config:set', instanceId, config, options),

    // Pairing
    listPairingRequests: (platform: string, accountId?: string) => ipcRenderer.invoke(IMPairingIpc.List, platform, accountId),
    approvePairingCode: (platform: string, code: string, accountId?: string) =>
      ipcRenderer.invoke(IMPairingIpc.Approve, platform, code, accountId),
    rejectPairingRequest: (platform: string, code: string, accountId?: string) =>
      ipcRenderer.invoke(IMPairingIpc.Reject, platform, code, accountId),

    // DingTalk Multi-Instance
    addDingTalkInstance: (name: string) => ipcRenderer.invoke('im:dingtalk:instance:add', name),
    deleteDingTalkInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:dingtalk:instance:delete', instanceId),
    setDingTalkInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:dingtalk:instance:config:set', instanceId, config, options),

    // NIM Multi-Instance
    addNimInstance: (name: string) => ipcRenderer.invoke('im:nim:instance:add', name),
    deleteNimInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:nim:instance:delete', instanceId),
    setNimInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) =>
      ipcRenderer.invoke('im:nim:instance:config:set', instanceId, config, options),
    nimQrLoginStart: () => ipcRenderer.invoke(NimQrLoginIpc.Start),
    nimQrLoginPoll: (uuid: string) => ipcRenderer.invoke(NimQrLoginIpc.Poll, uuid),

    // QQ Multi-Instance
    addQQInstance: (name: string) => ipcRenderer.invoke('im:qq:instance:add', name),
    deleteQQInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:qq:instance:delete', instanceId),
    setQQInstanceConfig: (instanceId: string, config: any, options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean }) =>
      ipcRenderer.invoke('im:qq:instance:config:set', instanceId, config, options),

    // Feishu Multi-Instance
    addFeishuInstance: (name: string) => ipcRenderer.invoke('im:feishu:instance:add', name),
    deleteFeishuInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:feishu:instance:delete', instanceId),
    setFeishuInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:feishu:instance:config:set', instanceId, config, options),

    // Email Multi-Instance
    addEmailInstance: (name: string) => ipcRenderer.invoke('im:email:instance:add', name),
    deleteEmailInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:email:instance:delete', instanceId),
    setEmailInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:email:instance:config:set', instanceId, config, options),

    // WeCom Multi-Instance
    addWecomInstance: (name: string) => ipcRenderer.invoke('im:wecom:instance:add', name),
    deleteWecomInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:wecom:instance:delete', instanceId),
    setWecomInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:wecom:instance:config:set', instanceId, config, options),

    // Telegram Multi-Instance
    addTelegramInstance: (name: string) => ipcRenderer.invoke('im:telegram:instance:add', name),
    deleteTelegramInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:telegram:instance:delete', instanceId),
    setTelegramInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:telegram:instance:config:set', instanceId, config, options),

    // Discord Multi-Instance
    addDiscordInstance: (name: string) => ipcRenderer.invoke('im:discord:instance:add', name),
    deleteDiscordInstance: (instanceId: string) =>
      ipcRenderer.invoke('im:discord:instance:delete', instanceId),
    setDiscordInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => ipcRenderer.invoke('im:discord:instance:config:set', instanceId, config, options),

    // Event listeners
    onStatusChange: (callback: (status: any) => void) => {
      const handler = (_event: any, status: any) => callback(status);
      ipcRenderer.on('im:status:change', handler);
      return () => ipcRenderer.removeListener('im:status:change', handler);
    },
    onMessageReceived: (callback: (message: any) => void) => {
      const handler = (_event: any, message: any) => callback(message);
      ipcRenderer.on('im:message:received', handler);
      return () => ipcRenderer.removeListener('im:message:received', handler);
    },
  },
  scheduledTasks: {
    // Task CRUD
    list: () => ipcRenderer.invoke(ScheduledTaskIpc.List),
    get: (id: string) => ipcRenderer.invoke(ScheduledTaskIpc.Get, id),
    create: (input: any) => ipcRenderer.invoke(ScheduledTaskIpc.Create, input),
    update: (id: string, input: any) => ipcRenderer.invoke(ScheduledTaskIpc.Update, id, input),
    delete: (id: string) => ipcRenderer.invoke(ScheduledTaskIpc.Delete, id),
    toggle: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(ScheduledTaskIpc.Toggle, id, enabled),

    // Execution
    runManually: (id: string) => ipcRenderer.invoke(ScheduledTaskIpc.RunManually, id),
    stop: (id: string) => ipcRenderer.invoke(ScheduledTaskIpc.Stop, id),

    // Run history
    listRuns: (taskId: string, limit?: number, offset?: number, filter?: any) =>
      ipcRenderer.invoke(ScheduledTaskIpc.ListRuns, taskId, limit, offset, filter),
    countRuns: (taskId: string) => ipcRenderer.invoke(ScheduledTaskIpc.CountRuns, taskId),
    listAllRuns: (limit?: number, offset?: number, filter?: any) =>
      ipcRenderer.invoke(ScheduledTaskIpc.ListAllRuns, limit, offset, filter),
    resolveSession: (input: string | { sessionId?: string | null; sessionKey?: string | null }) =>
      ipcRenderer.invoke(ScheduledTaskIpc.ResolveSession, input),

    // Delivery channels
    listChannels: () => ipcRenderer.invoke(ScheduledTaskIpc.ListChannels),
    listChannelConversations: (channel: string, accountId?: string, filterAccountId?: string) =>
      ipcRenderer.invoke(
        ScheduledTaskIpc.ListChannelConversations,
        channel,
        accountId,
        filterAccountId,
      ),

    // Stream event listeners
    onStatusUpdate: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on(ScheduledTaskIpc.StatusUpdate, handler);
      return () => ipcRenderer.removeListener(ScheduledTaskIpc.StatusUpdate, handler);
    },
    onRunUpdate: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on(ScheduledTaskIpc.RunUpdate, handler);
      return () => ipcRenderer.removeListener(ScheduledTaskIpc.RunUpdate, handler);
    },
    onRefresh: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(ScheduledTaskIpc.Refresh, handler);
      return () => ipcRenderer.removeListener(ScheduledTaskIpc.Refresh, handler);
    },
  },
  networkStatus: {
    send: (status: 'online' | 'offline') => ipcRenderer.send('network:status-change', status),
  },
  auth: {
    login: (loginUrl?: string) => ipcRenderer.invoke(AuthIpcChannel.Login, { loginUrl }),
    exchange: (code: string) => ipcRenderer.invoke(AuthIpcChannel.Exchange, { code }),
    getUser: () => ipcRenderer.invoke(AuthIpcChannel.GetUser),
    getQuota: () => ipcRenderer.invoke(AuthIpcChannel.GetQuota),
    logout: (options?: AuthLogoutOptions) => ipcRenderer.invoke(AuthIpcChannel.Logout, options),
    refreshToken: () => ipcRenderer.invoke(AuthIpcChannel.RefreshToken),
    getAccessToken: () => ipcRenderer.invoke(AuthIpcChannel.GetAccessToken),
    // force=true 跳过主进程的清单 TTL 缓存，强制重新抓取（显式刷新场景用）。
    getModels: (options?: { force?: boolean }) =>
      ipcRenderer.invoke(AuthIpcChannel.GetModels, options),
    getPricingCatalog: () => ipcRenderer.invoke(AuthIpcChannel.GetPricingCatalog),
    getPendingCallback: () => ipcRenderer.invoke(AuthIpcChannel.GetPendingCallback),
    onCallback: (callback: (data: { code: string }) => void) => {
      const handler = (_event: any, data: { code: string }) => callback(data);
      ipcRenderer.on(AuthIpcChannel.Callback, handler);
      return () => ipcRenderer.removeListener(AuthIpcChannel.Callback, handler);
    },
    onQuotaChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(AuthIpcChannel.QuotaChanged, handler);
      return () => ipcRenderer.removeListener(AuthIpcChannel.QuotaChanged, handler);
    },
    onSessionChanged: (callback: (event: AuthSessionChangedEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: AuthSessionChangedEvent) => callback(data);
      ipcRenderer.on(AuthIpcChannel.SessionChanged, handler);
      return () => ipcRenderer.removeListener(AuthIpcChannel.SessionChanged, handler);
    },
    onLifecycleEvent: (callback: (event: AuthLifecycleEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: AuthLifecycleEvent) => callback(data);
      ipcRenderer.on(AuthIpcChannel.LifecycleEvent, handler);
      return () => ipcRenderer.removeListener(AuthIpcChannel.LifecycleEvent, handler);
    },
  },
  commandDispatcher: {
    handleCommand: (payload: unknown) =>
      ipcRenderer.invoke(CommandDispatcherIpcChannel.HandleCommand, payload) as Promise<{
        status: string;
        exitCode?: number;
        costMs?: number;
      }>,
    confirmForceExit: (commandId: string) =>
      ipcRenderer.invoke(CommandDispatcherIpcChannel.ConfirmForceExit, commandId) as Promise<{
        success: boolean;
      }>,
    onForceExitDialog: (callback: (event: ForceExitDialogEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: ForceExitDialogEvent) =>
        callback(data);
      ipcRenderer.on(CommandDispatcherIpcChannel.ForceExitDialog, handler);
      // Subscribing means the renderer is mounted: acknowledge so the main
      // process replays commands that fired during cold start. The listener
      // above is registered synchronously, so the replay cannot race it.
      void ipcRenderer.invoke(CommandDispatcherIpcChannel.AckRendererReady);
      return () =>
        ipcRenderer.removeListener(CommandDispatcherIpcChannel.ForceExitDialog, handler);
    },
    onKickOffline: (callback: (event: KickOfflineEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: KickOfflineEvent) => callback(data);
      ipcRenderer.on(CommandDispatcherIpcChannel.KickOffline, handler);
      void ipcRenderer.invoke(CommandDispatcherIpcChannel.AckRendererReady);
      return () => ipcRenderer.removeListener(CommandDispatcherIpcChannel.KickOffline, handler);
    },
  },
  media: {
    getModels: (type: 'image' | 'video') =>
      ipcRenderer.invoke(CoworkIpcChannel.GetMediaModels, type) as Promise<{ success: boolean; models?: unknown[]; error?: string }>,
    getTaskStatus: (taskId: number, type: 'image' | 'video') =>
      ipcRenderer.invoke('media:getTaskStatus', taskId, type) as Promise<{ success: boolean; task?: unknown; error?: string }>,
  },
  feishu: {
    install: {
      qrcode: (isLark: boolean) =>
        ipcRenderer.invoke('feishu:install:qrcode', { isLark }) as Promise<{
          url: string;
          deviceCode: string;
          interval: number;
          expireIn: number;
        }>,
      poll: (deviceCode: string) =>
        ipcRenderer.invoke('feishu:install:poll', { deviceCode }) as Promise<{
          done: boolean;
          appId?: string;
          appSecret?: string;
          domain?: string;
          error?: string;
        }>,
      verify: (appId: string, appSecret: string) =>
        ipcRenderer.invoke('feishu:install:verify', { appId, appSecret }) as Promise<{
          success: boolean;
          error?: string;
        }>,
    },
  },
  dingtalk: {
    install: {
      qrcode: () =>
        ipcRenderer.invoke('dingtalk:install:qrcode') as Promise<{
          url: string;
          deviceCode: string;
          interval: number;
          expireIn: number;
        }>,
      poll: (deviceCode: string) =>
        ipcRenderer.invoke('dingtalk:install:poll', { deviceCode }) as Promise<{
          done: boolean;
          clientId?: string;
          clientSecret?: string;
          error?: string;
        }>,
      verify: (clientId: string, clientSecret: string) =>
        ipcRenderer.invoke('dingtalk:install:verify', { clientId, clientSecret }) as Promise<{
          success: boolean;
          error?: string;
        }>,
    },
  },
  githubCopilot: {
    requestDeviceCode: () =>
      ipcRenderer.invoke('github-copilot:request-device-code') as Promise<{
        userCode: string;
        verificationUri: string;
        deviceCode: string;
        interval: number;
        expiresIn: number;
      }>,
    pollForToken: (deviceCode: string, interval: number, expiresIn: number) =>
      ipcRenderer.invoke('github-copilot:poll-for-token', {
        deviceCode,
        interval,
        expiresIn,
      }) as Promise<{
        success: boolean;
        token?: string;
        githubUser?: string;
        baseUrl?: string;
        error?: string;
      }>,
    cancelPolling: () => ipcRenderer.invoke('github-copilot:cancel-polling') as Promise<void>,
    signOut: () => ipcRenderer.invoke('github-copilot:sign-out') as Promise<void>,
    refreshToken: () =>
      ipcRenderer.invoke('github-copilot:refresh-token') as Promise<{
        success: boolean;
        token?: string;
        baseUrl?: string;
        error?: string;
      }>,
    onTokenUpdated: (callback: (data: { token: string; baseUrl: string }) => void) => {
      const handler = (_event: unknown, data: { token: string; baseUrl: string }) => callback(data);
      ipcRenderer.on('github-copilot:token-updated', handler);
      return () => ipcRenderer.removeListener('github-copilot:token-updated', handler);
    },
  },
  openaiCodexOAuth: {
    start: () =>
      ipcRenderer.invoke('openai-codex-oauth:start') as Promise<
        | { success: true; email: string | null; accountId: string | null; expiresAt: number }
        | { success: false; error: string }
      >,
    cancel: () => ipcRenderer.invoke('openai-codex-oauth:cancel') as Promise<void>,
    logout: () => ipcRenderer.invoke('openai-codex-oauth:logout') as Promise<void>,
    status: () =>
      ipcRenderer.invoke('openai-codex-oauth:status') as Promise<
        | { loggedIn: true; email: string | null; accountId: string | null; expiresAt: number }
        | { loggedIn: false }
      >,
  },
  xaiOAuth: {
    start: () =>
      ipcRenderer.invoke('xai-oauth:start') as Promise<
        | { success: true; email: string | null; flow: 'browser' | 'device-code' }
        | { success: false; error: string }
      >,
    cancel: () => ipcRenderer.invoke('xai-oauth:cancel') as Promise<void>,
    logout: () => ipcRenderer.invoke('xai-oauth:logout') as Promise<void>,
    status: () =>
      ipcRenderer.invoke('xai-oauth:status') as Promise<{
        loggedIn: boolean;
        email?: string;
        displayName?: string;
        expiresAt?: number;
      }>,
    onDeviceCode: (
      callback: (info: {
        userCode: string;
        verificationUri: string;
        verificationUriComplete?: string;
        expiresInMs: number;
      }) => void,
    ) => {
      const handler = (
        _event: unknown,
        info: {
          userCode: string;
          verificationUri: string;
          verificationUriComplete?: string;
          expiresInMs: number;
        },
      ) => callback(info);
      ipcRenderer.on('xai-oauth:device-code', handler);
      return () => ipcRenderer.removeListener('xai-oauth:device-code', handler);
    },
  },
});
