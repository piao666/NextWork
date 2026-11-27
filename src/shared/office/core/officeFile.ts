/**
 * File and agent contracts shared by LobsterAI's in-place Office editors. Each format adds its
 * package facts (read-only reasons and the like) through `OfficePackageInfo`.
 */

export const OfficeFileError = {
  InvalidFile: 'invalid-file',
  TooLarge: 'too-large',
  Unsupported: 'unsupported',
  Conflict: 'conflict',
  Forbidden: 'forbidden',
  /** The file opened by the editor no longer exists at its original path. */
  Missing: 'missing',
  /** Another program holds the file open and Windows refuses to write it, as with Excel or WPS. */
  InUse: 'in-use',
  Io: 'io',
} as const;
export type OfficeFileError = typeof OfficeFileError[keyof typeof OfficeFileError];

export type OfficeResult<T> = { success: true; value: T } | { success: false; code: OfficeFileError };

/**
 * 预览链（docx-preview）的懒加载阈值（2026-11-23，方案 A 拍板）。
 *
 * 预览有懒加载路径（docxLazyRender：分块渲染 + 滚动防抖），超阈值只是
 * 换渲染方式、不冻结，所以阈值取宽：8MB 以内整渲，以上走懒加载。
 */
export const OFFICE_DOC_RENDER_SAFE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * 编辑器链的拒开阈值，按格式分档（2026-11-26，方案 §8.4 B 档；原 2026-11-23
 * 「方案 A」的 2MB 单档决议只适用于 Word）。
 *
 * 三格式的引擎架构不同，冻结点因此不同：
 * - Word（@docx-editor.dev）：「解析整个包 → 全量排版」的同步架构，没有懒加载
 *   路径；实测 10MB/29,805 段把渲染进程冻结到会话都切不动（诊断包 2eb16678），
 *   2MB 档也会卡数秒。故保持 2MB。
 * - Sheet（@univerjs）与 Slides（自研按页构建）：虚拟滚动 / 按页构建，只有可见
 *   部分参与排版，没有同步全量排版的痛点；8MB 是**暂定档**，尚无实测冻结点
 *   支撑，待出冻结数据后回写。
 *
 * 超过阈值拒开编辑（TooLarge）：落回只读预览并显示一行轻提示，不弹卡不等点击。
 * 预览链自己的 8MB 懒加载阈值在 OFFICE_DOC_RENDER_SAFE_MAX_BYTES；Word 的两条
 * 阈值有意不同（预览可懒加载，编辑器不能）。
 */
export const OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT = {
  word: 2 * 1024 * 1024,
  /** 暂定档：Sheet 无实测冻结点。 */
  sheet: 8 * 1024 * 1024,
  /** 暂定档：Slides 无实测冻结点。 */
  slides: 8 * 1024 * 1024,
} as const satisfies Record<'word' | 'sheet' | 'slides', number>;

/**
 * Word 的编辑拒开阈值。保留这个导出是为了兼容既有引用；新代码应按格式取
 * `OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT`，由各自的 editor session 传入。
 */
export const OFFICE_DOC_EDIT_SAFE_MAX_BYTES = OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT.word;

/** What package admission learned; any read-only reason keeps the document in viewing mode. */
export interface OfficePackageInfo<TReason extends string = string> {
  readOnly: TReason[];
}

export type OfficeFileSnapshot<TInfo extends OfficePackageInfo> = TInfo & {
  filePath: string;
  bytes: Uint8Array;
  /** SHA-256 of the bytes on disk. */
  version: string;
  /** Another program, such as Excel or WPS, holds the file open, so saving waits (Windows). */
  inUse?: boolean;
};

export interface OfficeCheckpoint {
  bytes: Uint8Array;
  baseVersion: string;
  revision: number;
}

export type OfficeOpenResult<TInfo extends OfficePackageInfo> = OfficeFileSnapshot<TInfo> & {
  sessionId: string;
  recovery?: OfficeCheckpoint;
};

export interface OfficeWriteRequest extends OfficeCheckpoint {
  sessionId: string;
  /**
   * The caller states that this exact bytes were already durably checkpointed by a
   * `checkpoint()` call in this same session, so `save()` need not write the recovery draft
   * again before replacing the file. Autosave always checkpoints first and would otherwise
   * write the same bytes twice per turn. Omitted by a standalone save, which then writes the
   * draft itself, exactly as before.
   */
  draftWritten?: boolean;
}

export interface OfficeSaveReceipt {
  version: string;
  originalCopyPath?: string;
}

export interface OfficeRelocateRequest {
  sessionId: string;
  filePath: string;
  /** The selected file must still be the disk version this editing session started from. */
  baseVersion: string;
}

export interface OfficeRelocateReceipt {
  filePath: string;
  version: string;
}

/** File access is scoped to an opaque handle owned by the main window's renderer. */
export interface OfficeFileApi<TInfo extends OfficePackageInfo> {
  open: (filePath: string) => Promise<OfficeResult<OfficeOpenResult<TInfo>>>;
  read: (sessionId: string) => Promise<OfficeResult<OfficeFileSnapshot<TInfo>>>;
  checkpoint: (request: OfficeWriteRequest) => Promise<OfficeResult<null>>;
  save: (request: OfficeWriteRequest) => Promise<OfficeResult<OfficeSaveReceipt>>;
  relocate: (request: OfficeRelocateRequest) => Promise<OfficeResult<OfficeRelocateReceipt>>;
  discardDraft: (sessionId: string) => Promise<OfficeResult<null>>;
  release: (sessionId: string) => Promise<void>;
}

export interface OfficeAgentRequest {
  requestId: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface OfficeAgentToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export interface OfficeAgentResponse {
  requestId: string;
  /** 最终结果。回执消息（ack:true）不带它，故为可选；主进程只在有 result 时结算。 */
  result?: OfficeAgentToolResult;
  /**
   * 收到请求的回执（2026-11-27）。渲染端一拿到请求就立刻回一条 `{ ack: true }`（无 result），
   * 主进程据此把「没有任何编辑器接管」与「已接管、正在处理」区分开：
   * 前者在 ACK_TIMEOUT_MS 内快速失败并给出可执行的指引，后者才等满 timeoutMs。
   *
   * 背景实测：excel_read 连调 5 次全部等满 60s 超时（[SheetAgent] Tool ... timed out），
   * 模型白烧 5 分钟后改道自写 PowerShell 拆 OOXML zip。原实现只有一个超时，
   * 无法区分「没人接」和「在算」，错误文案还误导成「文件可能太大或仍在打开，请重试」。
   * 旧渲染端不发 ack 时主进程按老行为等满超时，保持向后兼容。
   */
  ack?: boolean;
}

/** Everything the renderer reaches of one format: its files, exit protection and agent calls. */
export interface OfficeFileBridge<TInfo extends OfficePackageInfo> extends OfficeFileApi<TInfo> {
  setHasUnsafeEdits: (unsafe: boolean) => void;
  onChanged: (listener: (sessionId: string) => void) => () => void;
  onAgentRequest: (listener: (request: OfficeAgentRequest) => void) => () => void;
  respondAgent: (response: OfficeAgentResponse) => void;
}

/** IPC channel names of one format's file bridge. */
export interface OfficeFileChannels {
  Open: string;
  Read: string;
  Checkpoint: string;
  Save: string;
  Relocate: string;
  DiscardDraft: string;
  Release: string;
  Changed: string;
  SetUnsafeEdits: string;
  AgentRequest: string;
  AgentRespond: string;
}

/**
 * The file bridge channels of the editor with the given id, `artifact:<id>:<action>`. They are
 * part of the preload contract, so an editor's id never changes once it ships.
 */
export function officeFileChannels<TId extends string>(id: TId) {
  return {
    Open: `artifact:${id}:open`,
    Read: `artifact:${id}:read`,
    Checkpoint: `artifact:${id}:checkpoint`,
    Save: `artifact:${id}:save`,
    Relocate: `artifact:${id}:relocate`,
    DiscardDraft: `artifact:${id}:discard-draft`,
    Release: `artifact:${id}:release`,
    Changed: `artifact:${id}:changed`,
    SetUnsafeEdits: `artifact:${id}:set-unsafe-edits`,
    AgentRequest: `artifact:${id}:agent-request`,
    AgentRespond: `artifact:${id}:agent-respond`,
  } as const satisfies OfficeFileChannels;
}

/** Limits enforced on packages before any part is parsed. */
export interface OfficePackageLimits {
  maxFileBytes: number;
  maxExpandedBytes: number;
  maxPartBytes: number;
  maxParts: number;
}
