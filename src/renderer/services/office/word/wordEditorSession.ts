import '@docx-editor.dev/core/styles/editor.css';

import type { AutomationHost } from '@docx-editor.dev/core/automation';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import { commandForSlot, createBrowserAutomationHost, createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { createT, deepMerge, en, type LocaleStrings, type TranslationKey, zhCN } from '@docx-editor.dev/i18n';

import type { OfficeOpenResult } from '../../../../shared/office/core/officeFile';
import { OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT } from '../../../../shared/office/core/officeFile';
import { WORD_PACKAGE_LIMITS, type WordPackageInfo } from '../../../../shared/office/word/wordFile';
import { i18nService } from '../../i18n';
import { createOfficeEditorRegistry } from '../core/officeEditorRegistry';
import { OfficeEditorSession, type OfficeSessionContext } from '../core/officeEditorSession';
import { WordCompositionTracker } from './wordComposition';
import { isWordEditorReadyForEditing } from './wordEditingReadiness';
import { createWordFontResolver, prepareWordLayout, type WordFontReportEntry } from './wordFonts';
import { prepareWordImage, WordImageError } from './wordImages';
import { insertPictureAtCaret, insertTableAtCaret, type MissedPicture, missedPicture, selectMissedPicture } from './wordInsertion';
import { WORD_EDITOR_MODULES, wordReviewAvailable } from './wordReviewCapability';

const EDITOR_MODE = { Edit: 'edit', View: 'view' } as const;
/** How `getEditingMode()` names the viewing mode set through `EDITOR_MODE.View`. */
const ENGINE_VIEWING_MODE = 'viewing';
const ZOOM_MODE = { Fit: 'fit', Fixed: 'fixed' } as const;
const CARET_SELECTOR = '.docx-editor-one-surface__caret';
const SCROLL_CONTAINER_SELECTOR = '.docx-editor__scroll-container';
const CSS_PX_PER_POINT = 96 / 72;
/** Word's default body size (11 pt) when the selection reports none. */
const DEFAULT_FONT_HALF_POINTS = 22;
/** An autosave waits this long at most for an IME composition to finish. */
const COMPOSITION_SAVE_WAIT_MS = 10_000;
/** Caret moves this soon after a key press or input event count as typing, not clicking. */
const TYPING_WINDOW_MS = 1_000;
/** Room kept below the caret while typing: a fifth of the viewport, within these bounds. */
const CARET_ROOM = { ratio: 0.2, min: 48, max: 160 } as const;
const AUTOSAVE_DELAY_MS = 700;
/** The Word bridge, with the installed-font calls next to the shared file channels. */
const wordBridge = () => window.electron.artifact.office.word;
const HistorySlot = { Undo: 'history.undo', Redo: 'history.redo' } as const;

/** One edit made of several engine undo steps (an agent call, a table at the caret), undone and redone together. */
interface EditStepGroup {
  steps: number;
  /** Document revision while this group is at the top of its stack. */
  revision: number;
}

/**
 * One open document. Its host element moves between the visible view and the parking area:
 * core attach/detach remounts from bytes and loses undo, so it is NOT used on React unmount.
 */
export class WordEditorSession extends OfficeEditorSession<WordPackageInfo> {
  editor?: DocxEditorInstance;
  /** Which document fonts are installed, substituted or missing on this machine. */
  private fontReport: WordFontReportEntry[] = [];
  private groupedUndo: EditStepGroup[] = [];
  private groupedRedo: EditStepGroup[] = [];
  private readOnly = false;
  /** Automation host reused across calls so revision handles stay valid between read/edit/resolve. */
  private automationHost?: AutomationHost;
  private automationEditor?: DocxEditorInstance;
  /** Revision handles produced by this session's tracked edits; others are never resolved by the agent. */
  private ownedRevisionIds = new Set<string>();
  /** Last full/partial word_read identity for the same revision; cleared on edits. */
  private lastWordRead?: { key: string; revision: number };
  /** Package size as last opened or saved, plus pictures inserted since. */
  private packageBytes = 0;
  private insertingImage = false;
  /** A picture a click landed on without the engine selecting it; selected once the click is over. */
  private missedPicture?: MissedPicture;
  private readonly composition: WordCompositionTracker;
  private lastInputAt = -Infinity;
  private stopLocale?: () => void;
  private stopChange?: () => void;
  private stopSnapshot?: () => void;
  private stopError?: () => void;
  private listeners = new Set<() => void>();

  constructor(file: OfficeOpenResult<WordPackageInfo>, context: OfficeSessionContext<WordPackageInfo>) {
    super(file, context, {
      hostClassName: 'docx-editor lobster-word-surface',
      autosaveDelayMs: AUTOSAVE_DELAY_MS,
      logTag: '[WordDocument]',
      editSafeMaxBytes: OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT.word,
    });
    this.host.addEventListener('keydown', this.noteInput, true);
    this.host.addEventListener('beforeinput', this.noteInput, true);
    this.host.addEventListener('pointerup', this.afterPointerUp, true);
    this.composition = new WordCompositionTracker(this.host, () => {
      const halfPoints = this.editor?.getSelectionFormatting()?.fontSizeHalfPoints ?? DEFAULT_FONT_HALF_POINTS;
      return (halfPoints / 2) * CSS_PX_PER_POINT * (this.editor?.getZoom() ?? 1);
    });
  }

  private noteInput = (): void => { this.lastInputAt = performance.now(); };

  /**
   * The engine scrolls only until the caret is 24px inside the viewport, so typing at the bottom
   * edge shows nothing of what follows. Keep some room below a caret that is on screen.
   */
  private keepCaretRoom(): void {
    if (!this.mounted || performance.now() - this.lastInputAt > TYPING_WINDOW_MS) return;
    const caret = this.host.querySelector(CARET_SELECTOR);
    const scroller = this.host.closest<HTMLElement>(SCROLL_CONTAINER_SELECTOR);
    if (!caret || !scroller) return;
    const view = scroller.getBoundingClientRect();
    const rect = caret.getBoundingClientRect();
    if (rect.top < view.top || rect.bottom > view.bottom) return;
    const room = Math.min(CARET_ROOM.max, Math.max(CARET_ROOM.min, view.height * CARET_ROOM.ratio));
    const shortfall = rect.bottom + room - view.bottom;
    if (shortfall > 0) scroller.scrollTop += shortfall;
  }

  /** The engine reads the caret back from the browser's selection until a click is over. */
  private afterPointerUp = (): void => {
    if (this.missedPicture) setTimeout(this.selectMissedPicture, 0);
  };

  private selectMissedPicture = (): void => {
    const picture = this.missedPicture;
    this.missedPicture = undefined;
    if (picture && this.editor) selectMissedPicture(this.editor, picture);
  };

  getEditorSnapshot = (): EditorSnapshot | undefined => this.editor?.snapshot();
  getFontReport = (): WordFontReportEntry[] => this.fontReport;
  subscribeEditor = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private notify = (): void => { this.listeners.forEach(listener => listener()); };

  async load(bytes: Uint8Array): Promise<void> {
    // 2026-11-23 埋点：10MB docx 在编辑器链把渲染进程冻死（诊断包 2eb16678）。
    // start/end 分行打，卡死时最后一条 start 即卡点。
    console.debug(`[OfficeDocDiag] word-editor load start bytes=${bytes.byteLength}`);
    const t0 = performance.now();
    this.disposeAutomationHost();
    this.ownedRevisionIds.clear();
    this.lastWordRead = undefined;
    const wasmStage = { end: () => console.debug(`[OfficeDocDiag] word-editor prepare-wasm end elapsedMs=${Math.round(performance.now() - t0)}`) };
    await prepareWordLayout();
    wasmStage.end();
    if (!this.editor) {
      this.editor = createDocxEditor({
        container: this.host, mode: EDITOR_MODE.View, zoomMode: 'auto',
        // This build registers no optional modules, so tracked edits are unavailable.
        modules: WORD_EDITOR_MODULES,
        // Resolved per load from the families the parsed document names; see wordFonts.ts.
        fonts: createWordFontResolver({
          api: wordBridge(),
          declarations: () => this.document.packageInfo.fonts,
          onReport: report => { this.fontReport = report; this.notify(); },
        }),
        onFontError: error => { console.warn('[WordEditor] Font rejected:', error.code, error.request?.family); },
      });
      const syncLocale = () => {
        const locale = i18nService.getLanguage() === 'zh' ? 'zh-CN' : 'en';
        this.editor?.setLocale(locale);
        const translate = createT(locale === 'zh-CN' ? deepMerge(en, zhCN) as LocaleStrings : en, locale);
        this.editor?.setTranslate((key, params) => translate(key as TranslationKey, params));
      };
      syncLocale();
      this.stopLocale = i18nService.subscribe(syncLocale);
      this.stopChange = this.editor.on('change', () => { this.document.changed(); this.notify(); });
      // Emitted after the engine has painted and scrolled to the caret; 'change' fires before that.
      this.stopSnapshot = this.editor.on('selectionChange', () => {
        this.notify();
        this.keepCaretRoom();
        this.composition.caretMoved();
        this.missedPicture = this.editor && missedPicture(this.editor);
      });
      this.stopError = this.editor.on('error', error => { console.warn('[WordEditor] Editor rejected an operation:', error); });
    }
    this.editor.setMode(EDITOR_MODE.View);
    console.debug(`[OfficeDocDiag] word-editor engine-load start bytes=${bytes.byteLength}`);
    const loadT0 = performance.now();
    this.editor.load(bytes);
    console.debug(`[OfficeDocDiag] word-editor engine-load submitted elapsedMs=${Math.round(performance.now() - loadT0)}`);
    this.packageBytes = bytes.byteLength;
    // Opening and font admission both run asynchronously, including for embedded fonts.
    const deadline = Date.now() + 30000;
    let pollCount = 0;
    while (true) {
      const state = this.editor.snapshot();
      if (pollCount === 0 || pollCount % 50 === 0) {
        console.debug(`[OfficeDocDiag] word-editor opening poll#${pollCount} elapsedMs=${Math.round(performance.now() - loadT0)} isLoading=${state.isLoading} isOpening=${state.isOpening}`);
      }
      pollCount++;
      if (state.parseError) throw new Error(state.parseError);
      const measurement = this.editor.fontMeasurement();
      if (!state.isLoading && !state.isOpening && !measurement.resolving) {
        // Review or protected content is shown as it is, without an editing check.
        if (this.document.locked) break;
        // snapshot.editable includes the current viewing mode, not just file capability.
        this.editor.setMode(EDITOR_MODE.Edit);
        const editSnapshot = this.editor.snapshot();
        const editMeasurement = this.editor.fontMeasurement();
        console.debug(`[OfficeDocDiag] word-editor edit-ready editable=${editSnapshot.editable} measurer=${editMeasurement.measurer} resolving=${editMeasurement.resolving} mode=${this.editor.getEditingMode()}`);
        if (!isWordEditorReadyForEditing(editSnapshot, editMeasurement)) {
          this.editor.setMode(EDITOR_MODE.View);
          throw new Error('Document cannot be edited');
        }
        if (editMeasurement.measurer === 'fixed') {
          console.warn('[WordEditor] Editing with fallback font measurement; line and page breaks may differ.');
        }
        break;
      }
      if (Date.now() > deadline) throw new Error('Word editor opening timed out');
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    this.editor.setMode(this.readOnly || this.document.locked ? EDITOR_MODE.View : EDITOR_MODE.Edit);
    console.debug(`[OfficeDocDiag] word-editor load end elapsedMs=${Math.round(performance.now() - t0)} polls=${pollCount}`);
    this.notify();
  }

  async save(): Promise<Uint8Array> {
    // Exporting flushes the engine's pending input and paint; like the engine's own refresh
    // capture, wait for an IME composition to finish first.
    await this.composition.settled(COMPOSITION_SAVE_WAIT_MS);
    if (!this.editor) throw new Error('Word editor is not ready');
    const bytes = new Uint8Array(await this.editor.save());
    this.packageBytes = bytes.byteLength;
    return bytes;
  }

  /** Word's table grid: a table of this size at the caret, undone in one step. */
  insertTable(rows: number, cols: number): boolean {
    if (!this.editor) return false;
    const steps = insertTableAtCaret(this.editor, rows, cols);
    if (steps) this.recordEditSteps(steps);
    this.editor.focus();
    return steps > 0;
  }

  /** Inserts a picture at the caret at its natural size; the engine scales it down to fit. */
  async insertImage(bytes: Uint8Array): Promise<WordImageError | null> {
    if (this.insertingImage) return null;
    this.insertingImage = true;
    try {
      const prepared = await prepareWordImage(bytes);
      if (!prepared.ok) return prepared.error;
      const { image } = prepared;
      // Saving refuses a package the editor could not open again.
      if (this.packageBytes + image.bytes.byteLength > WORD_PACKAGE_LIMITS.maxFileBytes) return WordImageError.TooLarge;
      const editor = this.editor;
      if (!editor) return WordImageError.Rejected;
      // Focusing reads the caret back from the browser's selection, so it goes before the caret moves.
      editor.focus();
      const result = await insertPictureAtCaret(editor, image);
      if (!result.ok) {
        console.warn('[WordEditor] Picture insertion refused:', result.reason);
        return WordImageError.Rejected;
      }
      this.packageBytes += image.bytes.byteLength;
      return null;
    } finally {
      this.insertingImage = false;
    }
  }

  /** Run one agent call against the live document through the engine's automation protocol. */
  withAutomation<T>(operation: (host: AutomationHost) => T): T {
    if (!this.editor) throw new Error('Word editor is not ready');
    if (!this.automationHost || this.automationEditor !== this.editor) {
      this.disposeAutomationHost();
      this.automationHost = createBrowserAutomationHost(this.editor);
      this.automationEditor = this.editor;
    }
    return operation(this.automationHost);
  }

  /** Whether the modules registered with the live editor provide review capability. */
  supportsTrackedChanges(): boolean {
    return wordReviewAvailable();
  }

  ownsRevision(id: string): boolean {
    return this.ownedRevisionIds.has(id);
  }

  ownedRevisions(): ReadonlySet<string> {
    return new Set(this.ownedRevisionIds);
  }

  isDuplicateWordRead(key: string, revision: number): boolean {
    return this.lastWordRead?.key === key && this.lastWordRead.revision === revision;
  }

  markWordRead(key: string, revision: number): void {
    this.lastWordRead = { key, revision };
  }

  clearWordReadCache(): void {
    this.lastWordRead = undefined;
  }

  addOwnedRevisions(ids: readonly string[]): void {
    for (const id of ids) this.ownedRevisionIds.add(id);
  }

  /** Keep only owned handles that still exist after a resolve or other document change. */
  retainOwnedRevisions(currentIds: readonly string[]): void {
    const current = new Set(currentIds);
    for (const id of [...this.ownedRevisionIds]) if (!current.has(id)) this.ownedRevisionIds.delete(id);
  }

  private disposeAutomationHost(): void {
    this.automationHost?.dispose();
    this.automationHost = undefined;
    this.automationEditor = undefined;
  }

  private revision(): number {
    return this.editor?.getDocumentHandle().revision ?? -1;
  }

  /** Remember that the last edit took several engine steps, so one undo reverts it. */
  recordEditSteps(steps: number): void {
    this.groupedRedo = [];
    if (steps > 1) this.groupedUndo.push({ steps, revision: this.revision() });
  }

  private replay(slot: typeof HistorySlot[keyof typeof HistorySlot], steps: number): void {
    const command = commandForSlot(slot);
    for (let step = 0; command && step < steps; step++) {
      if (!this.editor?.can(command).ok || !this.editor.exec(command).ok) break;
    }
  }

  /**
   * Undo, treating a multi-step edit as one step while nothing else was edited after it.
   * Returns false when the caller should run the engine's own single-step undo.
   */
  undo(): boolean {
    const group = this.groupedUndo[this.groupedUndo.length - 1];
    if (!group || group.revision !== this.revision()) {
      this.groupedUndo = [];
      this.groupedRedo = [];
      return false;
    }
    this.groupedUndo.pop();
    this.replay(HistorySlot.Undo, group.steps);
    this.groupedRedo.push({ steps: group.steps, revision: this.revision() });
    return true;
  }

  redo(): boolean {
    const group = this.groupedRedo[this.groupedRedo.length - 1];
    if (!group || group.revision !== this.revision()) {
      this.groupedRedo = [];
      return false;
    }
    this.groupedRedo.pop();
    this.replay(HistorySlot.Redo, group.steps);
    this.groupedUndo.push({ steps: group.steps, revision: this.revision() });
    return true;
  }

  /** The reader's current selection, so an agent can act on "this paragraph". */
  selectionSummary(): { text: string; paragraphs: string[] } | undefined {
    const editor = this.editor;
    if (!editor) return undefined;
    const text = editor.query({ type: 'selectedText' });
    const range = editor.query({ type: 'selection' });
    const paragraphs = range ? [range.from, range.to].flatMap(end => ('paraId' in end ? [end.paraId.toUpperCase()] : [])) : [];
    if (!text && !paragraphs.length) return undefined;
    return { text, paragraphs: [...new Set(paragraphs)] };
  }

  /** Bring a paragraph the agent changed into view. */
  reveal(paragraphId: string): void {
    try {
      this.editor?.scrollToAnchor({ paraId: paragraphId });
    } catch (error) {
      console.debug('[WordEditor] Could not scroll to the edited paragraph:', error);
    }
  }

  setReadOnly(readOnly: boolean): void {
    this.readOnly = readOnly;
    // Re-applying the current mode is not free: the engine rebuilds its editing state and emits a
    // selection change each time, and callers reach here after every autosave.
    if (!this.editor || (this.editor.getEditingMode() === ENGINE_VIEWING_MODE) === readOnly) return;
    this.editor.setMode(readOnly ? EDITOR_MODE.View : EDITOR_MODE.Edit);
  }

  protected override shown(): () => void {
    const frame = requestAnimationFrame(() => {
      const mode = this.editor?.getZoomMode();
      // Moving the live plane changes its scroll viewport. Rebind core's fit
      // observer without reopening bytes or replacing the undo history.
      if (mode?.type === ZOOM_MODE.Fit) {
        this.editor?.setZoomMode({ type: ZOOM_MODE.Fixed });
        this.editor?.setZoomMode(mode);
      }
      this.editor?.relayout();
      this.composition.caretMoved();
    });
    return () => { cancelAnimationFrame(frame); };
  }

  protected disposeEditor(): void {
    this.disposeAutomationHost();
    this.composition.dispose();
    this.stopChange?.();
    this.stopSnapshot?.();
    this.stopLocale?.();
    this.stopError?.();
    this.editor?.destroy();
  }
}

const registry = createOfficeEditorRegistry<WordPackageInfo, WordEditorSession>({
  bridge: wordBridge,
  create: (file, context) => new WordEditorSession(file, context),
  maxCachedSessions: 4,
  logTag: '[WordEditor]',
  hot: import.meta.hot,
  hotKey: 'wordEditorRegistry',
});

export const acquireWordEditor = registry.acquire;
/** Persist pending edits before another subsystem reads the file from disk. */
export const flushOpenWordEditor = registry.flush;
/** Route refreshes through the live session instead of replacing its Redux artifact bytes. */
export const refreshOpenWordEditor = registry.refresh;
