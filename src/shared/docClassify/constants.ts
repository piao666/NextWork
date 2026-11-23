/**
 * 本地知识库的文档自动分类 — 共享常量、类型与 IPC 通道定义。
 *
 * 主进程（src/main/libs/docClassify、src/main/ipcHandlers/docClassify）和
 * 渲染进程（src/renderer/components/library/localKnowledge）共用。
 *
 * 流程：文档只**记录路径**进本地知识库（不复制文件），「一键整理」按内容生成两层目录
 * （一级类目 → 事），之后加进来的新文档逐篇归到已有的事或新建；拿不准的放「待整理」。
 */

// ---------------------------------------------------------------------------
// IPC 通道
// ---------------------------------------------------------------------------

export const DocClassifyIpc = {
  /** 读取本地知识库的全部状态（文档、目录树、进行中的任务）。 */
  GetState: 'docClassify:getState',
  /** 弹系统选择框，把选中的文件记录进本地知识库（不复制文件）。 */
  AddFiles: 'docClassify:addFiles',
  /** 首次建立目录，之后在现有目录上整理。 */
  Organize: 'docClassify:organize',
  /** 对本地知识库里的全部文档重新整理目录。 */
  OrganizeAll: 'docClassify:organizeAll',
  /** 撤回最近一次在现有目录上的整理，目录回到整理前。 */
  UndoOrganize: 'docClassify:undoOrganize',
  /** 接受拆分建议；不传事 id 就接受全部。 */
  AcceptSplits: 'docClassify:acceptSplits',
  /** 忽略一条拆分建议，这个文件夹之后不再提示，直到里面的文档变了。 */
  IgnoreSplit: 'docClassify:ignoreSplit',
  /** 把还没归位的新文档逐篇归到已有目录或新建。 */
  PlacePending: 'docClassify:placePending',
  /** 把一篇文档挪到指定的事目录（采纳建议或手动调整）。 */
  MoveDocument: 'docClassify:moveDocument',
  /** 从知识库移除一篇文档（只删记录，用户电脑上的源文件不动）。 */
  RemoveDocument: 'docClassify:removeDocument',
  /** 用系统默认程序打开源文件。 */
  OpenDocument: 'docClassify:openDocument',
  /** 在访达 / 资源管理器里显示源文件。 */
  RevealDocument: 'docClassify:revealDocument',
  /** 给一件事（二级目录）改名。 */
  RenameEvent: 'docClassify:renameEvent',
  /** 给一级类目改名。 */
  RenameCategory: 'docClassify:renameCategory',
  /** 取消正在跑的整理或归位。 */
  CancelJob: 'docClassify:cancelJob',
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
  Rebuild: 'rebuild',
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
  Split: 'split',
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
 * 文档是谁产生的。「添加文档」加进来的算用户的；对话里识别到的产物算 agent 产生。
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
  /** 显示用文件名（带扩展名）。 */
  name: string;
  ext: string;
  /** 源文件的规范化绝对路径 —— 本地知识库不存副本，这就是文档的唯一真身。 */
  filePath: string;
  /** 修改时间（毫秒）。 */
  mtimeMs: number;
  /** Document date used for ordering and placement: the date in a DingTalk export header when present, else mtimeMs. */
  dateMs: number;
  sizeBytes: number;
  /** SHA-1 of the file content, used to recognise the same content and to spot a changed source. */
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

/** 拆分建议里的一件事；keepOriginal 的那份留在原文件夹，沿用原来的名称和说明。 */
export interface LocalKbSplitPart {
  name: string;
  desc: string;
  documentIds: string[];
  keepOriginal: boolean;
}

/** 一个超过 25 篇的文件夹怎么拆：每篇文档恰好落在一份里。 */
export interface LocalKbSplitSuggestion {
  eventId: string;
  parts: LocalKbSplitPart[];
}

export interface LocalKbOrganizeSummary {
  placed: number;
  created: number;
  /** 跑完后待用户确认的拆分建议条数（含之前留下的）。 */
  suggestions: number;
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
  /**
   * 本次任务里因**源文件不可用**（被删、被移走、盘未挂载）而跳过的篇数。
   * 源文件生命周期由用户掌握，知识库不主动扫描，只在任务读取时发现并如实上报。
   */
  missingSourceCount: number;
  organizeSummary?: LocalKbOrganizeSummary;
}

export interface LocalKbState {
  documents: LocalKbDocument[];
  categories: LocalKbCategory[];
  events: LocalKbEvent[];
  /** 最近一次一键整理的时间；没整理过为 null。 */
  organizedAt: number | null;
  job: LocalKbJob | null;
  /** 最近一次整理之后目录还没被改过，可以撤回。 */
  canUndoOrganize: boolean;
  /** 等用户接受或忽略的拆分建议。 */
  splitSuggestions: LocalKbSplitSuggestion[];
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
  /** 已经记录过的路径（按规范化路径判重）跳过的文件数。 */
  skipped: number;
  /** 不支持的格式或读不了的文件名。 */
  failed: string[];
}

export interface DocClassifyResult<T = undefined> {
  success: boolean;
  data?: T;
  error?: string;
}
