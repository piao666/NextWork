import fs from 'fs';
import path from 'path';

/**
 * Read-only diagnostics for the OpenClaw gateway connection lifecycle.
 *
 * Purpose: capture every gateway reconnect/disconnect trigger (WS close,
 * tick-watchdog, system resume, process exit/crash, intentional config-sync
 * stop, chat.send turn failure) with full surrounding state, so the *real*
 * cause of the occasional in-use reconnects can be identified from data
 * instead of speculation.
 *
 * Hard rules (do NOT violate):
 * - Never alters control flow. Callers must behave identically whether or
 *   not these functions run.
 * - Every entry point is wrapped in try/catch and swallows all errors — a
 *   logging failure can never break the gateway/turn path.
 * - Writes one JSON line per event to a dedicated file under the engine's
 *   logsDir, alongside (but separate from) the gateway process stdout log.
 */

const DIAGNOSTICS_LOG_FILE_NAME = 'gateway-connection-diagnostics.log';
const MAX_DIAGNOSTICS_LOG_BYTES = 5 * 1024 * 1024; // 5 MB → rotate

let configuredLogsDir: string | null = null;

export function getGatewayConnectionDiagnosticsLogPath(logsDir: string): string {
  return path.join(logsDir, DIAGNOSTICS_LOG_FILE_NAME);
}

/**
 * Set the directory the diagnostic log is written to. Idempotent; safe to call
 * repeatedly from multiple construction sites. Must run before events are
 * recorded — unconfigured state is a silent no-op.
 */
export function configureGatewayConnectionDiagnostics(logsDir: string): void {
  try {
    configuredLogsDir = logsDir;
    fs.mkdirSync(logsDir, { recursive: true });
  } catch {
    // best-effort; never throw
  }
}

/**
 * Append a single structured diagnostic event. JSONL: one JSON object per line.
 * The `type` string identifies the trigger point; the payload carries whatever
 * state the caller computed. Never throws.
 */
export function recordGatewayConnectionEvent(
  type: string,
  payload: Record<string, unknown> = {},
): void {
  try {
    const dir = configuredLogsDir;
    if (!dir) return; // not configured yet — silent no-op
    const logPath = getGatewayConnectionDiagnosticsLogPath(dir);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // directory may already exist; ignore
    }
    // Rotate by size: rename current → .old, start fresh. Keeps the tail
    // bounded so an incidental runaway never fills the disk.
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > MAX_DIAGNOSTICS_LOG_BYTES) {
        const oldPath = `${logPath}.old`;
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // previous .old may not exist
        }
        fs.renameSync(logPath, oldPath);
      }
    } catch {
      // log file may not exist yet — fine, just append below
    }
    const line = `${JSON.stringify({ ts: new Date().toISOString(), type, ...payload })}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // diagnostics must never break the caller — swallow unconditionally
  }
}
