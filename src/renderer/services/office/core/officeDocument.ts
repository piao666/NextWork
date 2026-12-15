import {
  type OfficeFileApi, OfficeFileError, type OfficeFileSnapshot, type OfficeOpenResult, type OfficePackageInfo, type OfficeWriteRequest,
} from '../../../../shared/office/core/officeFile';

/**
 * Revisions, recovery drafts, saving and external-change arbitration for one open Office file,
 * independent of the React view and of the format.
 */

export const OfficeSaveState = {
  Loading: 'loading', Saved: 'saved', Pending: 'pending', Saving: 'saving',
  Conflict: 'conflict', Error: 'error',
} as const;
export type OfficeSaveState = typeof OfficeSaveState[keyof typeof OfficeSaveState];

export interface OfficeDocumentState<TReason extends string = string> {
  ready: boolean;
  status: OfficeSaveState;
  errorCode?: OfficeFileError;
  /** Why the editor refused to export, e.g. an edit the file format writer cannot represent. */
  issue?: string;
  draftSafe: boolean;
  restored: boolean;
  needsResolution: boolean;
  originalCopyPath?: string;
  readOnlyReasons: TReason[];
  /** Preserved, unmanaged content (e.g. tracked changes); shown as a notice without locking. */
  advisoryReasons: TReason[];
  /** Another program, such as Excel or WPS, holds the file open; edits wait here until it closes it. */
  inUse: boolean;
}

export interface OfficeEditorPort {
  load: (bytes: Uint8Array) => Promise<void>;
  save: () => Promise<Uint8Array>;
  setReadOnly: (readOnly: boolean) => void;
}

/** Thrown by an editor port's save() for a change the format writer refuses to write. */
export class OfficeExportRefusal extends Error {
  constructor(readonly issue: string, message: string) {
    super(message);
  }
}

export interface OfficeDocumentOptions {
  autosaveDelayMs: number;
  logTag: string;
  /**
   * The format's editing gate: a larger package opens as a read-only preview instead of the
   * live editor. The format's session passes its own limit, since each engine freezes at a
   * different size (see OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT).
   */
  editSafeMaxBytes: number;
}

/** The file a document belongs to; its bytes live in the editor, not here. */
export interface OfficeDocumentFile {
  sessionId: string;
  filePath: string;
}

/**
 * A snapshot's admission facts without its bytes. A document outlives many reloads, and keeping
 * each snapshot would pin every version of the file in memory.
 */
function packageInfoOf<TInfo extends OfficePackageInfo>(snapshot: OfficeFileSnapshot<TInfo>): TInfo {
  const { bytes: _bytes, filePath: _filePath, version: _version, inUse: _inUse, ...rest } = snapshot as OfficeFileSnapshot<TInfo> & Partial<OfficeOpenResult<TInfo>>;
  const { sessionId: _sessionId, recovery: _recovery, ...info } = rest;
  return info as unknown as TInfo;
}

export class OfficeDocument<TInfo extends OfficePackageInfo> {
  private state: OfficeDocumentState<TInfo['readOnly'][number]>;
  /** Admission facts for the bytes currently shown. */
  packageInfo: TInfo;
  private listeners = new Set<() => void>();
  private revision: number;
  private savedRevision: number;
  private durableRevision: number;
  private baseVersion: string;
  private timer?: ReturnType<typeof setTimeout>;
  private saving?: Promise<void>;
  private refreshing?: Promise<void>;
  private refreshRequested = false;
  private loading = false;
  private resolving = false;
  private relocating = false;
  private disposed = false;
  readonly file: OfficeDocumentFile;
  /** What was opened, until the editor has shown it. */
  private opened?: OfficeOpenResult<TInfo>;

  constructor(
    file: OfficeOpenResult<TInfo>,
    private readonly api: OfficeFileApi<TInfo>,
    private readonly editor: OfficeEditorPort,
    private readonly options: OfficeDocumentOptions,
    private readonly onStateChange: () => void = () => undefined,
  ) {
    this.file = { sessionId: file.sessionId, filePath: file.filePath };
    this.opened = file;
    this.revision = file.recovery?.revision ?? 0;
    this.savedRevision = file.recovery ? this.revision - 1 : this.revision;
    this.durableRevision = this.revision;
    this.baseVersion = file.recovery?.baseVersion ?? file.version;
    this.packageInfo = packageInfoOf(file);
    this.state = {
      ready: false, status: OfficeSaveState.Loading, draftSafe: true, restored: false,
      needsResolution: Boolean(file.recovery), readOnlyReasons: file.readOnly, advisoryReasons: file.advisory ?? [],
      inUse: Boolean(file.inUse),
    };
  }

  get locked(): boolean { return this.packageInfo.readOnly.length > 0; }
  get dirty(): boolean { return this.revision !== this.savedRevision; }
  get unsafe(): boolean { return this.revision > this.durableRevision; }
  get busy(): boolean { return this.loading || this.resolving || this.relocating || Boolean(this.saving || this.refreshing); }
  /** Monotonic counter of edits; agents use it to detect intervening user edits. */
  get currentRevision(): number { return this.revision; }

  getSnapshot = (): OfficeDocumentState<TInfo['readOnly'][number]> => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(update: Partial<OfficeDocumentState<TInfo['readOnly'][number]>>): void {
    this.state = { ...this.state, ...update, draftSafe: !this.unsafe };
    this.listeners.forEach(listener => listener());
    this.onStateChange();
  }

  async initialize(): Promise<void> {
    const opened = this.opened;
    if (!opened) return;
    this.loading = true;
    // 2026-11-23 埋点：定位大 docx 在编辑器链的冻结点（诊断包 2eb16678）。
    const bytes = opened.recovery?.bytes ?? opened.bytes;
    const initT0 = performance.now();
    console.debug(`[OfficeDocDiag] ${this.options.logTag} initialize start bytes=${bytes.byteLength} recovery=${Boolean(opened.recovery)}`);
    // 编辑器大文档闸（2026-11-26，方案 §8.4 B 档：按格式分档，阈值由各自的
    // editor session 传入）。Word 引擎同步解析整个包、全量排版，没有懒加载
    // 路径，>2MB 拒开编辑；Sheet/Slides 虚拟滚动、按页构建，8MB（2026-11-27 实测回写）。
    // 超限拒开编辑（TooLarge）：落回只读预览并显示一行轻提示，不弹卡不等点击，要编辑走
    // 系统 Word/WPS。预览链自己的懒加载阈值在 OFFICE_DOC_RENDER_SAFE_MAX_BYTES。
    const limit = this.options.editSafeMaxBytes;
    if (bytes.byteLength > limit) {
      console.error(`[OfficeDocDiag] ${this.options.logTag} initialize gate-blocked bytes=${bytes.byteLength} limit=${limit}`);
      this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.TooLarge });
      this.opened = undefined;
      this.loading = false;
      return;
    }
    try {
      await this.editor.load(bytes);
      this.editor.setReadOnly(this.locked);
      const restored = Boolean(opened.recovery);
      // Recovery is shown for an explicit choice. Opening a file must never overwrite it.
      this.publish({ ready: true, restored, status: restored ? OfficeSaveState.Conflict : OfficeSaveState.Saved,
        readOnlyReasons: this.packageInfo.readOnly, advisoryReasons: this.packageInfo.advisory ?? [] });
      console.debug(`[OfficeDocDiag] ${this.options.logTag} initialize end elapsedMs=${Math.round(performance.now() - initT0)}`);
    } catch (error) {
      console.error(`[OfficeDocDiag] ${this.options.logTag} initialize failed elapsedMs=${Math.round(performance.now() - initT0)}`, error);
      // 核验方修改（2026-11-26）：load 抛出的带码错误（如 SlidesPackageTooLargeError，
      // 展开大小/对象数第二道闸）必须按原码发布，否则 TooLarge 被吞成 Unsupported，
      // UI 走「格式不支持」文案而不是「较大，只读预览」轻提示。只认 OfficeFileError
      // 值域内的 code，其余错误维持 Unsupported 兜底。
      const code = (error as { code?: unknown } | null)?.code;
      const knownCode = typeof code === 'string' && (Object.values(OfficeFileError) as string[]).includes(code)
        ? code as OfficeFileError
        : OfficeFileError.Unsupported;
      this.publish({ status: OfficeSaveState.Error, errorCode: knownCode });
    } finally {
      this.opened = undefined;
      this.loading = false;
    }
  }

  changed = (): void => {
    if (this.loading || this.disposed) return;
    this.revision++;
    this.publish({
      status: this.state.needsResolution ? OfficeSaveState.Conflict : OfficeSaveState.Pending,
      errorCode: undefined,
      issue: undefined,
    });
    this.schedule();
  };

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, this.options.autosaveDelayMs);
  }

  private async capture(): Promise<OfficeWriteRequest | undefined> {
    const revision = this.revision;
    const bytes = await this.editor.save();
    // Never label a later export as an earlier revision, nor mark edits arriving during the
    // export as saved.
    if (revision !== this.revision) return undefined;
    return { sessionId: this.file.sessionId, bytes, baseVersion: this.baseVersion, revision };
  }

  flush = (): Promise<void> => {
    clearTimeout(this.timer);
    if (this.saving) return this.saving;
    if (!this.state.ready || !this.dirty || this.loading || this.resolving || this.disposed) return Promise.resolve();
    this.saving = this.saveLoop().finally(() => {
      this.saving = undefined;
      this.onStateChange();
    });
    return this.saving;
  };

  private async saveLoop(): Promise<void> {
    try {
      while (this.dirty) {
        const checkpoint = await this.capture();
        if (!checkpoint) { this.schedule(); return; }
        const draft = await this.api.checkpoint(checkpoint);
        if (!draft.success) {
          this.publish({ status: OfficeSaveState.Error, errorCode: draft.code });
          return;
        }
        this.durableRevision = checkpoint.revision;
        this.publish({});
        if (this.state.needsResolution) {
          this.publish({ status: OfficeSaveState.Conflict, errorCode: undefined });
          if (this.unsafe) continue;
          return;
        }
        this.publish({ status: OfficeSaveState.Saving });
        // The checkpoint above already persisted these exact bytes as the recovery draft.
        const result = await this.api.save({ ...checkpoint, draftWritten: true });
        if (!result.success) {
          if (result.code === OfficeFileError.InUse) {
            // Not a failure: the edits wait in the recovery copy until a refresh finds the file free.
            this.publish({ status: OfficeSaveState.Pending, errorCode: undefined, inUse: true });
          } else {
            const conflicted = result.code === OfficeFileError.Conflict;
            this.publish({ status: conflicted ? OfficeSaveState.Conflict : OfficeSaveState.Error, errorCode: result.code,
              needsResolution: conflicted || this.state.needsResolution });
          }
          // A newer edit still needs a recovery checkpoint even when this save conflicts.
          if (this.unsafe) this.schedule();
          return;
        }
        this.baseVersion = result.value.version;
        this.savedRevision = checkpoint.revision;
        this.publish({ status: this.dirty ? OfficeSaveState.Pending : OfficeSaveState.Saved, errorCode: undefined, inUse: false,
          restored: false, originalCopyPath: result.value.originalCopyPath ?? this.state.originalCopyPath });
      }
    } catch (error) {
      if (error instanceof OfficeExportRefusal) {
        console.warn(`${this.options.logTag} Export refused:`, error.message);
        this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.Unsupported, issue: error.issue });
        return;
      }
      console.error(`${this.options.logTag} Could not save document:`, error);
      this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.Io });
    }
  }

  refresh = (): Promise<void> => {
    if (this.disposed) return Promise.resolve();
    this.refreshRequested = true;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      do {
        this.refreshRequested = false;
        await this.refreshFromDisk();
      } while (this.refreshRequested && !this.disposed);
    })().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  };

  private async refreshFromDisk(): Promise<void> {
    if (!this.state.ready || this.loading || this.resolving || this.disposed) return;
    await this.saving;
    // Most refreshes follow our own saves or window focus and find nothing new; only a real
    // reload locks the editor and releases it again.
    let reloading = false;
    try {
      const baseVersion = this.baseVersion;
      const result = await this.api.read(this.file.sessionId);
      // A slow read may arrive after a newer save receipt. It cannot roll the visible model
      // back to the snapshot preceding that save.
      if (baseVersion !== this.baseVersion) return;
      if (!result.success) {
        // A program that does not even share reading leaves the shown content as it is.
        this.publish(result.code === OfficeFileError.InUse ? { inUse: true } : { status: OfficeSaveState.Error, errorCode: result.code });
        return;
      }
      const inUse = Boolean(result.value.inUse);
      const released = this.state.inUse && !inUse;
      if (inUse !== this.state.inUse) this.publish({ inUse });
      if (result.value.version === this.baseVersion) {
        if (!this.dirty && !this.state.needsResolution && this.state.status === OfficeSaveState.Error) {
          this.publish({ status: OfficeSaveState.Saved, errorCode: undefined, issue: undefined });
        }
        // Unchanged after the program holding it closed it, as its lock file going away reports,
        // or as found on returning to this window: the edits that waited can be written now.
        if (released && this.dirty) void this.flush();
        return;
      }
      if (this.dirty) {
        this.publish({ status: OfficeSaveState.Conflict, needsResolution: true });
        void this.flush();
        return;
      }
      this.loading = true;
      reloading = true;
      this.editor.setReadOnly(true);
      const previousPackageInfo = this.packageInfo;
      const previousBytes = await this.editor.save();
      this.packageInfo = packageInfoOf(result.value);
      try {
        await this.editor.load(result.value.bytes);
      } catch (error) {
        // Loads are not atomic: the Word engine clears its live model before parsing completes.
        // Restore the last visible model so a failed external reload cannot leave a blank editor.
        this.packageInfo = previousPackageInfo;
        try {
          await this.editor.load(previousBytes);
        } catch (rollbackError) {
          console.error(`${this.options.logTag} Could not restore document after refresh failed:`, rollbackError);
        }
        throw error;
      }
      this.baseVersion = result.value.version;
      this.publish({ status: OfficeSaveState.Saved, errorCode: undefined, issue: undefined,
        readOnlyReasons: this.packageInfo.readOnly, advisoryReasons: this.packageInfo.advisory ?? [] });
    } catch (error) {
      console.warn(`${this.options.logTag} Could not refresh document:`, error);
      this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.Io });
    } finally {
      this.loading = false;
      if (reloading) this.editor.setReadOnly(this.locked);
    }
  }

  /** Explicitly approved by the user after showing the conflict/recovery choices. */
  async resolveConflict(keepMine: boolean): Promise<void> {
    if (this.resolving || this.loading || !this.state.ready) return;
    this.resolving = true;
    clearTimeout(this.timer);
    this.editor.setReadOnly(true);
    try {
      await this.saving;
      await this.refreshing;
      const current = await this.api.read(this.file.sessionId);
      if (!current.success) {
        this.publish({ status: OfficeSaveState.Conflict, errorCode: current.code, inUse: current.code === OfficeFileError.InUse || this.state.inUse });
        return;
      }
      if (!keepMine) {
        this.loading = true;
        this.packageInfo = packageInfoOf(current.value);
        await this.editor.load(current.value.bytes);
        this.revision++;
        this.savedRevision = this.revision;
        this.durableRevision = this.revision;
        const discarded = await this.api.discardDraft(this.file.sessionId);
        if (!discarded.success) {
          this.publish({ status: OfficeSaveState.Error, errorCode: discarded.code });
          return;
        }
      }
      this.baseVersion = current.value.version;
      this.publish({ status: keepMine ? OfficeSaveState.Pending : OfficeSaveState.Saved, restored: false, needsResolution: false,
        errorCode: undefined, issue: undefined, readOnlyReasons: this.packageInfo.readOnly,
        advisoryReasons: this.packageInfo.advisory ?? [], inUse: Boolean(current.value.inUse) });
    } catch (error) {
      console.error(`${this.options.logTag} Could not resolve document conflict:`, error);
      this.publish({ status: OfficeSaveState.Conflict, errorCode: OfficeFileError.Io });
    } finally {
      this.loading = false;
      this.resolving = false;
      this.editor.setReadOnly(this.locked);
    }
    if (keepMine) await this.flush();
  }

  async relocate(filePath: string): Promise<boolean> {
    if (this.relocating || this.loading || this.resolving || !this.state.ready || this.state.errorCode !== OfficeFileError.Missing) return false;
    this.relocating = true;
    clearTimeout(this.timer);
    try {
      await this.saving;
      await this.refreshing;
      const result = await this.api.relocate({ sessionId: this.file.sessionId, filePath, baseVersion: this.baseVersion });
      if (!result.success) {
        this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.Missing });
        return false;
      }
      this.file.filePath = result.value.filePath;
      this.baseVersion = result.value.version;
      this.publish({ status: this.dirty ? OfficeSaveState.Pending : OfficeSaveState.Saved,
        errorCode: undefined, issue: undefined, inUse: false });
    } catch (error) {
      console.error(`${this.options.logTag} Could not relocate document:`, error);
      this.publish({ status: OfficeSaveState.Error, errorCode: OfficeFileError.Io });
      return false;
    } finally {
      this.relocating = false;
    }
    if (this.dirty) await this.flush();
    return true;
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.disposed = true;
  }
}
