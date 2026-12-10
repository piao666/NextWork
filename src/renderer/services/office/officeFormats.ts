import type { OfficeEditorId, OfficeEditorSpec } from '../../../shared/office/core/officeEditor';
import type { OfficeAgentRequest, OfficeAgentToolResult } from '../../../shared/office/core/officeFile';
import { type OfficeBridges, officeEditorForPath, SHEET_EDITOR, SLIDES_EDITOR, WORD_EDITOR } from '../../../shared/office/editors';

/** One editor's renderer side. Its engine loads on first use, so app startup does not pay for it. */
export interface RendererOfficeFormat {
  spec: OfficeEditorSpec;
  agentLogTag: string;
  loadAgent: () => Promise<(request: OfficeAgentRequest) => Promise<OfficeAgentToolResult>>;
  /** Persists the live editor state; resolves false when the file is not open. */
  loadFlush: () => Promise<(filePath: string) => Promise<boolean>>;
  /** Reloads an open file from disk through its live editor; resolves false when it is not open. */
  loadRefresh: () => Promise<(filePath: string) => Promise<boolean>>;
}

/** The renderer side of every editor in OFFICE_EDITORS. */
export const RENDERER_OFFICE_FORMATS: readonly RendererOfficeFormat[] = [
  {
    spec: WORD_EDITOR,
    agentLogTag: '[WordAgent]',
    loadAgent: () => import('./word/wordAgent').then(module => module.handleWordAgentRequest),
    loadFlush: () => import('./word/wordEditorSession').then(module => module.flushOpenWordEditor),
    loadRefresh: () => import('./word/wordEditorSession').then(module => module.refreshOpenWordEditor),
  },
  {
    spec: SHEET_EDITOR,
    agentLogTag: '[SheetAgent]',
    loadAgent: () => import('./sheet/sheetAgent').then(module => module.handleSheetAgentRequest),
    loadFlush: () => import('./sheet/sheetEditorSession').then(module => module.flushOpenSheetEditor),
    loadRefresh: () => import('./sheet/sheetEditorSession').then(module => module.refreshOpenSheetEditor),
  },
  {
    spec: SLIDES_EDITOR,
    agentLogTag: '[SlidesAgent]',
    loadAgent: () => import('./slides/slidesAgent').then(module => module.handleSlidesAgentRequest),
    loadFlush: () => import('./slides/slidesEditorSession').then(module => module.flushOpenSlidesEditor),
    loadRefresh: () => import('./slides/slidesEditorSession').then(module => module.refreshOpenSlidesEditor),
  },
];

/** An editor's preload bridge; missing where the page runs outside the desktop app. */
export function officeBridge<TId extends OfficeEditorId>(id: TId): OfficeBridges[TId] | undefined {
  return window.electron?.artifact?.office?.[id];
}

/** The format of a file that has a live editor in this window, by extension. */
export function officeFormatForPath(filePath: string): RendererOfficeFormat | undefined {
  const editor = officeEditorForPath(filePath);
  return editor && officeBridge(editor.id) ? RENDERER_OFFICE_FORMATS.find(format => format.spec.id === editor.id) : undefined;
}

/** Answers agent tool calls from the main process with the live editors. */
export function installOfficeAgentBridges(): () => void {
  const stops = RENDERER_OFFICE_FORMATS.map(format => {
    const bridge = officeBridge(format.spec.id);
    if (!bridge?.onAgentRequest) return () => undefined;
    return bridge.onAgentRequest(request => {
      // 立刻回执「本编辑器已接管」（2026-11-27）。必须在 loadAgent() 之前发：
      // 引擎是动态 import，首次加载可能数秒，主进程若收不到回执会在 3s 后
      // 判「没人接管」而快速失败。有了回执，主进程才安心等满工具超时。
      try {
        bridge.respondAgent({ requestId: request.requestId, ack: true });
      } catch (error) {
        console.warn(`${format.agentLogTag} Could not acknowledge the tool call:`, error);
      }
      void format.loadAgent()
        .then(handle => handle(request))
        .catch((error: unknown): OfficeAgentToolResult => {
          console.error(`${format.agentLogTag} Tool call failed:`, error);
          const message = error instanceof Error ? error.message : String(error);
          return { content: [{ type: 'text', text: `The KoniKoni ${format.spec.editorName} editor failed: ${message}` }], isError: true };
        })
        .then(result => bridge.respondAgent({ requestId: request.requestId, result }));
    });
  });
  return () => { for (const stop of stops) stop(); };
}

/** Persists pending edits before another subsystem reads an Office file from disk. */
export async function flushOpenOfficeEditor(filePath: string): Promise<boolean> {
  const format = officeFormatForPath(filePath);
  if (!format) return false;
  const flush = await format.loadFlush();
  return flush(filePath);
}

/** Routes a panel refresh through the file's live editor; false when no editor has it open. */
export async function refreshOpenOfficeEditor(filePath: string): Promise<boolean> {
  const format = officeFormatForPath(filePath);
  if (!format) return false;
  const refresh = await format.loadRefresh();
  return refresh(filePath);
}
