/**
 * 本地知识库的文档自动分类 — 共享常量、类型与 IPC 通道定义。
 *
 * 主进程（src/main/libs/docClassify、src/main/ipcHandlers/docClassify）和
 * 渲染进程（src/renderer/components/library/localKnowledge）共用。
 *
 * 流程：文档先复制进本地知识库，「一键整理」按内容生成两层目录（一级类目 → 事），
 * 之后加进来的新文档逐篇归到已有的事或新建；拿不准的放「待整理」。
 */

// ---------------------------------------------------------------------------
// IPC 通道
// ---------------------------------------------------------------------------

export const DocClassifyIpc = {
  /** 读取本地知识库的全部状态（文档、目录树、进行中的任务）。 */
  GetState: 'docClassify:getState',
  /** 弹系统选择框，把选中的文件复制进本地知识库。 */
  AddFiles: 'docClassify:addFiles',
  /** 把资料库「本地产物」里的文件复制进本地知识库。 */
  ImportFromLibrary: 'docClassify:importFromLibrary',
  /** 对本地知识库里的全部文档重新整理目录。 */
  OrganizeAll: 'docClassify:organizeAll',
  /** 把还没归位的新文档逐篇归到已有目录或新建。 */
  PlacePending: 'docClassify:placePending',
  /** 把一篇文档挪到指定的事目录（采纳建议或手动调整）。 */
  MoveDocument: 'docClassify:moveDocument',
  /** 从知识库移除一篇文档（只删副本，用户电脑上的原文件不动；记下移除标记，自动收录不再拉回）。 */
  RemoveDocument: 'docClassify:removeDocument',
  /** 用系统默认程序打开文档副本。 */
  OpenDocument: 'docClassify:openDocument',
  /** 在访达 / 资源管理器里显示文档副本。 */
  RevealDocument: 'docClassify:revealDocument',
  /** 给一件事（二级目录）改名。 */
  RenameEvent: 'docClassify:renameEvent',
  /** 给一级类目改名。 */
  RenameCategory: 'docClassify:renameCategory',
  /** 取消正在跑的整理或归位。 */
  CancelJob: 'docClassify:cancelJob',
  /** 改本地知识库设置（自动收录本地产物、自动归位）。 */
  SetSettings: 'docClassify:setSettings',
  /** 读取模型配置状态（不回传地址和密钥）。 */
  GetModelConfigStatus: 'docClassify:getModelConfigStatus',
  /** 主进程推送：状态变了（任务进度、整理完成）。 */
  Changed: 'docClassify:changed',
} as const;
export type DocClassifyIpc = typeof DocClassifyIpc[keyof typeof DocClassifyIpc];

// ---------------------------------------------------------------------------
// 判别值
// ---------------------------------------------------------------------------

/** 一篇文档在目录里的状态。 */
export const LocalKbDocStatus = {
  /** 刚加进来，还没整理或归位。 */
  New: 'new',
  /** 已在目录里（一键整理或自动归位放进去的）。 */
  Placed: 'placed',
  /** 模型拿不准，等用户确认；suggestion 里有模型的建议。 */
  Pending: 'pending',
  /** 用户手动放进去的。 */
  Manual: 'manual',
} as const;
export type LocalKbDocStatus = typeof LocalKbDocStatus[keyof typeof LocalKbDocStatus];

export const LocalKbJobKind = {
  Organize: 'organize',
  Place: 'place',
} as const;
export type LocalKbJobKind = typeof LocalKbJobKind[keyof typeof LocalKbJobKind];

export const LocalKbJobStatus = {
  Running: 'running',
  Done: 'done',
  Failed: 'failed',
  Cancelled: 'cancelled',
} as const;
export type LocalKbJobStatus = typeof LocalKbJobStatus[keyof typeof LocalKbJobStatus];

/** 一键整理和归位过程中的步骤，渲染层按这个显示进度文案。 */
export const LocalKbJobStep = {
  ReadText: 'readText',
  Embed: 'embed',
  Refine: 'refine',
  Subdivide: 'subdivide',
  TopLevel: 'topLevel',
  Types: 'types',
  Place: 'place',
} as const;
export type LocalKbJobStep = typeof LocalKbJobStep[keyof typeof LocalKbJobStep];

/** 逐篇归位的处理方式，和算法模块的 PlaceAction 一一对应。 */
export const LocalKbPlaceAction = {
  AutoPlace: 'autoPlace',
  AutoCreate: 'autoCreate',
  NeedsReview: 'needsReview',
} as const;
export type LocalKbPlaceAction = typeof LocalKbPlaceAction[keyof typeof LocalKbPlaceAction];

/**
 * 文档是谁产生的。自动收录时按资料库本地产物表的 origin 判断：manual 是用户在「我的文件」手动加的，
 * 其余（对话里识别到的产物）算 agent 产生；「添加文档」加进来的算用户的。
 */
export const LocalKbDocOrigin = {
  User: 'user',
  Agent: 'agent',
} as const;
export type LocalKbDocOrigin = typeof LocalKbDocOrigin[keyof typeof LocalKbDocOrigin];

/** 目录树里「新建的事」放进的类目名占位；渲染层用 i18n 显示。 */
export const LOCAL_KB_NEW_CATEGORY_ID = '__new__';

// ---------------------------------------------------------------------------
// 数据类型
// ---------------------------------------------------------------------------

export interface LocalKbPlaceSuggestion {
  action: LocalKbPlaceAction;
  /** 模型选的已有事目录 id；建议新建时为 null。 */
  eventId: string | null;
  /** 模型选的目录名，或建议新建的目录名。 */
  eventName: string;
  reason: string;
  similarity: number | null;
}

export interface LocalKbDocument {
  id: string;
  /** 显示用文件名（带扩展名）；本地知识库内唯一。 */
  name: string;
  ext: string;
  /** 本地知识库里副本的绝对路径。 */
  filePath: string;
  /** 来源文件的绝对路径（复制前）。 */
  sourcePath: string;
  /** 修改时间（毫秒）。 */
  mtimeMs: number;
  /** Document date used for ordering and placement: the date in a DingTalk export header when present, else mtimeMs. */
  dateMs: number;
  sizeBytes: number;
  /** SHA-1 of the file content, used to skip a file already added under another name or path. */
  contentHash?: string;
  /** When the document entered the knowledge base (ms); the list shows and sorts on this. */
  addedAt: number;
  /** Who produced the document; missing on documents added before this field existed (treated as the user's). */
  origin?: LocalKbDocOrigin;
  status: LocalKbDocStatus;
  /** 所在事目录 id；没归位时为 null。 */
  eventId: string | null;
  /** 类型标签，例如「方案」「会议纪要」；没打标签时为空字符串。 */
  type: string;
  /** 模型给的理由（归位或类型）。 */
  reason: string;
  suggestion: LocalKbPlaceSuggestion | null;
}

export interface LocalKbEvent {
  id: string;
  name: string;
  desc: string;
  /** 所属一级类目 id。 */
  categoryId: string;
  /** 一篇的事不单独建目录，文档直接显示在类目下。 */
  direct: boolean;
}

export interface LocalKbCategory {
  id: string;
  name: string;
}

export interface LocalKbJob {
  kind: LocalKbJobKind;
  status: LocalKbJobStatus;
  step: LocalKbJobStep | null;
  /** 当前步骤的补充说明，例如「第 3/12 篇」。 */
  detail: string;
  /** Overall progress of the current step when it is countable (documents, batches or groups). */
  progress: { done: number; total: number } | null;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
}

export interface LocalKbSettings {
  /** Copy new available local artifacts (本地产物) into the local knowledge base automatically. */
  autoSync: boolean;
  /** After an organize has run, place newly added documents automatically. */
  autoPlace: boolean;
}

export interface LocalKbState {
  documents: LocalKbDocument[];
  categories: LocalKbCategory[];
  events: LocalKbEvent[];
  /** 最近一次一键整理的时间；没整理过为 null。 */
  organizedAt: number | null;
  job: LocalKbJob | null;
  settings: LocalKbSettings;
}

/** 模型配置来源：开发环境变量、kv 里的手动配置、本机 token 代理、登录时下发的网关直连。 */
export const LocalKbModelSource = {
  Env: 'env',
  Override: 'override',
  /** 本机 token 代理：与聊天、冲突检测同一条链路（代理注入鉴权）。 */
  Proxy: 'proxy',
  NewApi: 'newapi',
} as const;
export type LocalKbModelSource = typeof LocalKbModelSource[keyof typeof LocalKbModelSource];

export interface LocalKbModelConfigStatus {
  configured: boolean;
  source: LocalKbModelSource | null;
  chatModel: string;
  embedModel: string;
}

export interface LocalKbAddResult {
  added: number;
  /** 因内容重复或尊重用户删除而跳过的文件数。 */
  skipped: number;
  /** 被用户删除且内容未变的 Agent 来源路径；属于 skipped，不是复制失败。无此类跳过时省略。 */
  skippedRemovedPaths?: string[];
  /** 不支持的格式或读不了的文件名。 */
  failed: string[];
}

export interface DocClassifyResult<T = undefined> {
  success: boolean;
  data?: T;
  error?: string;
}
