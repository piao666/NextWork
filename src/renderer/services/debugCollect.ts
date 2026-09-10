/**
 * One-click debug pack support.
 *
 * The "调试" button next to the folder selector on the chat input relies on
 * this module for two jobs:
 *  1. A ring buffer of renderer errors (window.onerror / unhandledrejection /
 *     console.error/warn) captured from startup, so that when a user clicks the
 *     button AFTER an error happened, the failing stack is still in the report.
 *  2. buildDebugReport() — packs the current context (selected working
 *     directory, session/agent, version, recent errors) for the main process
 *     to zip together with the app + engine logs.
 */

export interface RendererErrorEntry {
  ts: string;
  type: 'window-error' | 'unhandled-rejection' | 'logged';
  message: string;
  stack?: string;
  source?: string;
}

const MAX_ENTRIES = 50;
const errorBuffer: RendererErrorEntry[] = [];
let captureInitialized = false;

/** Boot-time hook called from main.tsx. Idempotent. */
export function initRendererErrorCapture(): void {
  if (captureInitialized) return;
  captureInitialized = true;

  const push = (entry: RendererErrorEntry): void => {
    errorBuffer.push(entry);
    if (errorBuffer.length > MAX_ENTRIES) {
      errorBuffer.shift();
    }
    // Forward into the main-process log so the pack's cowork.log also sees it.
    try {
      window.electron.log.fromRenderer?.(
        entry.type === 'window-error' ? 'error' : 'warn',
        'DebugCollect',
        entry.message,
      );
    } catch {
      // Log forwarding must never break capturing.
    }
  };

  window.addEventListener('error', (event) => {
    push({
      ts: new Date().toISOString(),
      type: 'window-error',
      message: event.message || 'Unknown window error',
      stack: event.error instanceof Error ? event.error.stack : undefined,
      source: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    push({
      ts: new Date().toISOString(),
      type: 'unhandled-rejection',
      message: reason instanceof Error ? reason.message : String(reason ?? 'Unknown rejection'),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  // Some flows only log errors via console.error/warn without ever throwing.
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = (...args: unknown[]) => {
    originalError(...args);
    push({
      ts: new Date().toISOString(),
      type: 'logged',
      message: args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : safeStringify(a))).join(' '),
      stack: args.find((a): a is Error => a instanceof Error)?.stack,
    });
  };
  console.warn = (...args: unknown[]) => {
    originalWarn(...args);
    push({
      ts: new Date().toISOString(),
      type: 'logged',
      message: args.map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : safeStringify(a))).join(' '),
      stack: args.find((a): a is Error => a instanceof Error)?.stack,
    });
  };
}

const safeStringify = (value: unknown): string => {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

export function getRendererErrorEntries(): RendererErrorEntry[] {
  return [...errorBuffer];
}

export interface DebugReportContext {
  /** The selected working directory — the prime suspect when "select project" fails. */
  workingDirectory?: string;
  sessionId?: string | null;
  agentId?: string | null;
  /** where the button was clicked: home_context | conversation_context */
  source?: string;
}

export interface DebugReport {
  capturedAt: string;
  appVersion: string;
  platform: string;
  userAgent: string;
  language: string;
  screenSize: string;
  context: DebugReportContext;
  rendererErrors: RendererErrorEntry[];
}

export async function buildDebugReport(context: DebugReportContext): Promise<DebugReport> {
  let appVersion = '';
  try {
    appVersion = await window.electron.appInfo.getVersion();
  } catch {
    // version is best-effort
  }
  return {
    capturedAt: new Date().toISOString(),
    appVersion,
    platform: navigator.platform ?? '',
    userAgent: navigator.userAgent,
    language: navigator.language,
    screenSize: `${window.screen.width}x${window.screen.height}`,
    context,
    rendererErrors: getRendererErrorEntries(),
  };
}