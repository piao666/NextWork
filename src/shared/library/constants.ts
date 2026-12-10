import { getArtifactTypeByExtension, SHARED_ARTIFACT_EXTENSIONS } from '../artifacts/extensionTypes';

export const LibraryItemKind = {
  LocalArtifact: 'local_artifact',
  SharedFile: 'shared_file',
  DeployedSite: 'deployed_site',
} as const;
export type LibraryItemKind = typeof LibraryItemKind[keyof typeof LibraryItemKind];

export const LibrarySourceFilter = {
  Local: 'local',
  Cloud: 'cloud',
  /** 天问知识库（能力四）。 */
  Knowledge: 'knowledge',
} as const;
export type LibrarySourceFilter = typeof LibrarySourceFilter[keyof typeof LibrarySourceFilter];

export const LibraryNavigationEvent = {
  OpenCloud: 'lobsterai:library-open-cloud',
} as const;

export type LibraryNavigationEvent =
  (typeof LibraryNavigationEvent)[keyof typeof LibraryNavigationEvent];

export const LibraryCloudKind = {
  All: 'all',
  SharedFile: LibraryItemKind.SharedFile,
  DeployedSite: LibraryItemKind.DeployedSite,
} as const;
export type LibraryCloudKind = typeof LibraryCloudKind[keyof typeof LibraryCloudKind];

export const LibrarySharedStatusFilter = {
  All: 'all',
  Live: 'live',
  Disabled: 'disabled',
} as const;
export type LibrarySharedStatusFilter =
  typeof LibrarySharedStatusFilter[keyof typeof LibrarySharedStatusFilter];

export const LibraryCloudAvailabilityFilter = {
  All: 'all',
  Available: 'available',
  Unavailable: 'unavailable',
} as const;
export type LibraryCloudAvailabilityFilter =
  typeof LibraryCloudAvailabilityFilter[keyof typeof LibraryCloudAvailabilityFilter];

export const LibraryCloudUnavailableReason = {
  ShareNotLive: 'share_not_live',
  SiteNotOnline: 'site_not_online',
  FreeAccessExpired: 'free_access_expired',
  EntitlementGraceExpired: 'entitlement_grace_expired',
} as const;
export type LibraryCloudUnavailableReason =
  typeof LibraryCloudUnavailableReason[keyof typeof LibraryCloudUnavailableReason];

export const LibraryCategory = {
  All: 'all',
  Web: 'web',
  Slides: 'slides',
  Document: 'document',
  Spreadsheet: 'spreadsheet',
  Image: 'image',
  Media: 'media',
  Site: 'site',
  Other: 'other',
} as const;
export type LibraryCategory = typeof LibraryCategory[keyof typeof LibraryCategory];

export const LibraryRelationKind = {
  Created: 'created',
  Modified: 'modified',
  Referenced: 'referenced',
} as const;
export type LibraryRelationKind = typeof LibraryRelationKind[keyof typeof LibraryRelationKind];

export const LibraryAvailability = {
  Available: 'available',
  Missing: 'missing',
  PermissionDenied: 'permission_denied',
} as const;
export type LibraryAvailability = typeof LibraryAvailability[keyof typeof LibraryAvailability];

export const LibraryOrigin = {
  Conversation: 'conversation',
  Manual: 'manual',
  Share: 'share',
  Backfill: 'backfill',
} as const;
export type LibraryOrigin = typeof LibraryOrigin[keyof typeof LibraryOrigin];

export const LibrarySort = {
  RecentlyUpdated: 'recently_updated',
} as const;
export type LibrarySort = typeof LibrarySort[keyof typeof LibrarySort];

export const LibraryLocalSort = {
  RecentTask: 'recent_task',
} as const;
export type LibraryLocalSort = typeof LibraryLocalSort[keyof typeof LibraryLocalSort];

export const LibraryLocalProtocol = { Version: 2 } as const;

export const LibraryGridProtocol = { Version: 1 } as const;

export const LibraryGridCursorKind = {
  TaskGroups: 'task_groups',
  TaskItems: 'task_items',
} as const;

export const LibraryGridLimits = {
  PreviewCount: 3,
  DefaultTaskPageSize: 8,
  MaxTaskPageSize: 32,
  ItemPageSize: 24,
  MaxItemPageSize: 100,
} as const;

export const LibraryViewMode = {
  Grid: 'grid',
  List: 'list',
} as const;
export type LibraryViewMode = typeof LibraryViewMode[keyof typeof LibraryViewMode];

export const LibraryArtifactType = {
  Html: 'html',
  Svg: 'svg',
  Image: 'image',
  Video: 'video',
  Audio: 'audio',
  Mermaid: 'mermaid',
  Code: 'code',
  Markdown: 'markdown',
  Text: 'text',
  Document: 'document',
} as const;
export type LibraryArtifactType = typeof LibraryArtifactType[keyof typeof LibraryArtifactType];

export const LibraryIndexPhase = {
  Idle: 'idle',
  Backfill: 'backfill',
  Repair: 'repair',
} as const;
export type LibraryIndexPhase = typeof LibraryIndexPhase[keyof typeof LibraryIndexPhase];

export const LibraryErrorCode = {
  InvalidInput: 'invalid_input',
  InvalidCursor: 'invalid_cursor',
  ProtocolMismatch: 'protocol_mismatch',
  InvalidLocalData: 'invalid_local_data',
  NotFound: 'not_found',
  NotAvailable: 'not_available',
  PermissionDenied: 'permission_denied',
  NotAuthenticated: 'not_authenticated',
  CloudUnavailable: 'cloud_unavailable',
  Internal: 'internal_error',
} as const;
export type LibraryErrorCode = typeof LibraryErrorCode[keyof typeof LibraryErrorCode];

export const LibraryChangeReason = {
  Recorded: 'recorded',
  FileChanged: 'file_changed',
  Favorite: 'favorite',
  Repair: 'repair',
  SessionDeleted: 'session_deleted',
  SessionProjectionChanged: 'session_projection_changed',
} as const;
export type LibraryChangeReason =
  typeof LibraryChangeReason[keyof typeof LibraryChangeReason];

export const LibraryIpc = {
  ListLocal: 'library:listLocal',
  ListLocalTaskGroups: 'library:listLocalTaskGroups',
  ListLocalTaskItems: 'library:listLocalTaskItems',
  ListCloud: 'library:listCloud',
  GetLocalItems: 'library:getLocalItems',
  GetLocalDetail: 'library:getLocalDetail',
  GetSessionArtifactFiles: 'library:getSessionArtifactFiles',
  RecordCandidates: 'library:recordCandidates',
  AddLocalFiles: 'library:addLocalFiles',
  SyncWorkspaceFiles: 'library:syncWorkspaceFiles',
  SetFavorite: 'library:setFavorite',
  OpenLocal: 'library:openLocal',
  RevealLocal: 'library:revealLocal',
  RepairIndex: 'library:repairIndex',
  GetIndexStatus: 'library:getIndexStatus',
  GetBackfillState: 'library:getBackfillState',
  SetBackfillState: 'library:setBackfillState',
  Changed: 'library:changed',
} as const;
export type LibraryIpc = typeof LibraryIpc[keyof typeof LibraryIpc];

export const LibraryLimits = {
  DefaultPageSize: 24,
  MaxPageSize: 100,
  MaxTargetItemIds: 100,
  MaxIdentifierLength: 200,
  MaxLocalCursorLength: 4_096,
  MaxKeywordLength: 100,
  MaxCandidateBatchSize: 100,
  MaxCandidateStringLength: 4096,
  MaxCandidateBatchStringLength: 200_000,
  MaxFavoriteCloudPages: 5,
  MaxFilteredCloudPages: 10,
  WatchDirectoryLimit: 512,
  WatchDebounceMs: 300,
  ReconcileBatchSize: 100,
  ReconcileIntervalMs: 60_000,
  RecentVerificationWindowMs: 10 * 60_000,
  MissingRetentionMs: 7 * 24 * 60 * 60_000,
  // 自动巡检工作目录时的遍历护栏：目录可能很大（用户把工作目录设到磁盘根或
  // home），没有上限会长时间占住主进程。
  SyncDirectoryMaxFiles: 5_000,
  SyncDirectoryMaxDepth: 12,
  // 巡检节流窗口：每次打开「我的文件」都会触发，切页签会反复命中。
  SyncWorkspaceIntervalMs: 60_000,
} as const;

/**
 * 无会话归属产物的伪分组标识。手动添加 / 从磁盘导入的产物的 origin 是
 * `manual`、没有 `library_artifact_sessions` 关系，但必须能在「本地产物」
 * 列表里显示——否则重装或删数据后，留在工作目录里的产物永远回不来。
 * 列表按会话分组，所以给这类产物合成一个稳定的伪会话（见
 * libraryLocalStore 的哨兵 latestSession 与 libraryLocalTaskQuery 的
 * UNION 分支）。必须满足 `isLibraryIdentifier`：非空且不超过
 * LibraryLimits.MaxIdentifierLength。
 */
export const LibraryLocalFilesSessionId = 'library-local-files';

/**
 * 索引策略版本：产物识别规则一变就必须 +1。渲染层发现版本不一致会清掉回填游标
 * 并从头发起全量重扫（libraryBackfill），这是把历史漏索引补回来的唯一通道。
 * v3：引擎 home 改名 openclaw → openclaw-8.1 后 workspace 路径豁免失效，重扫一次
 *     让被漏掉的引擎工作区文件重新进索引；同时把入库判据改为与对话产物检测器
 *     共用扩展名表，历史上被漏掉的 .json/.yml/.yaml 等交付文件一并补回。
 * v4：引擎工作区（state/workspace-*）与技能安装目录（SKILLs）里的应用资产不再
 *     入索引——nextppt 风格参考图曾随会话 read 结果入库，mtime=技能安装日，把
 *     当天任务组拖进旧日期桶（2026-11-09 环保 PPT 报障）。存量清理走主进程
 *     LibraryIndexService 启动时的一次性 purge，不依赖本重扫。
 * v5：音频（.mp3/.wav/.m4a/.aac/.ogg/.flac）纳入可入库扩展名，历史上留在
 *     工作目录里的音频文件靠这次全量重扫补进「我的文件」。
 */
export const LIBRARY_INDEX_POLICY_VERSION = 5;

export const LibraryFavoriteScope = {
  LocalDevice: 'device',
  CloudPrefix: 'cloud:',
} as const;

const WEB_EXTENSIONS = new Set(['.html', '.htm']);
const SLIDE_EXTENSIONS = new Set(['.pptx', '.ppt', '.pptm', '.ppsx']);
const DOCUMENT_EXTENSIONS = new Set([
  '.docx', '.doc', '.docm', '.dot', '.pdf', '.md', '.txt', '.log',
]);
const SPREADSHEET_EXTENSIONS = new Set([
  '.xls', '.xlsx', '.xlsm', '.xlsb', '.csv', '.tsv',
]);
const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.svg',
]);
const MEDIA_EXTENSIONS = new Set([
  '.mp4', '.webm', '.mov',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac',
]);

/**
 * 可预览 / 可入库的扩展名与对话产物检测器共用同一张表（见
 * shared/artifacts/extensionTypes）。这里不再单独维护清单：入库判据必须
 * 覆盖渲染层能识别成产物的全部扩展名，否则本地产物会静默漏文件。
 */
export const LIBRARY_PREVIEWABLE_EXTENSIONS: ReadonlySet<string> = SHARED_ARTIFACT_EXTENSIONS;

export const getLibraryCategoryForExtension = (extension: string): LibraryCategory => {
  const normalized = extension.trim().toLowerCase();
  if (WEB_EXTENSIONS.has(normalized)) return LibraryCategory.Web;
  if (SLIDE_EXTENSIONS.has(normalized)) return LibraryCategory.Slides;
  if (DOCUMENT_EXTENSIONS.has(normalized)) return LibraryCategory.Document;
  if (SPREADSHEET_EXTENSIONS.has(normalized)) return LibraryCategory.Spreadsheet;
  if (IMAGE_EXTENSIONS.has(normalized)) return LibraryCategory.Image;
  if (MEDIA_EXTENSIONS.has(normalized)) return LibraryCategory.Media;
  return LibraryCategory.Other;
};

export const getLibraryArtifactTypeForExtension = (
  extension: string,
): LibraryArtifactType | null => getArtifactTypeByExtension(extension);

export const isLibraryItemKind = (value: unknown): value is LibraryItemKind => (
  typeof value === 'string' && Object.values(LibraryItemKind).includes(value as LibraryItemKind)
);

export const isLibraryCategory = (value: unknown): value is LibraryCategory => (
  typeof value === 'string' && Object.values(LibraryCategory).includes(value as LibraryCategory)
);

export const isLibrarySharedStatusFilter = (
  value: unknown,
): value is LibrarySharedStatusFilter => (
  typeof value === 'string'
  && Object.values(LibrarySharedStatusFilter).includes(value as LibrarySharedStatusFilter)
);

export const isLibraryCloudAvailabilityFilter = (
  value: unknown,
): value is LibraryCloudAvailabilityFilter => (
  typeof value === 'string'
  && Object.values(LibraryCloudAvailabilityFilter).includes(
    value as LibraryCloudAvailabilityFilter,
  )
);

export const isLibraryRelationKind = (value: unknown): value is LibraryRelationKind => (
  typeof value === 'string'
  && Object.values(LibraryRelationKind).includes(value as LibraryRelationKind)
);

export const isLibraryArtifactType = (value: unknown): value is LibraryArtifactType => (
  typeof value === 'string'
  && Object.values(LibraryArtifactType).includes(value as LibraryArtifactType)
);

export const isLibraryAvailability = (value: unknown): value is LibraryAvailability => (
  typeof value === 'string'
  && Object.values(LibraryAvailability).includes(value as LibraryAvailability)
);
