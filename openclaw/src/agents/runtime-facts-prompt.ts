/**
 * Current-turn runtime facts rendered below the system prompt cache boundary.
 * Guidance for these facts stays in the stable system prompt; only the per-turn
 * snapshot travels in the hidden runtime-context carrier, so a background process
 * starting or finishing between turns no longer rewrites the cached system prefix.
 */
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import {
  type ActiveProcessSessionReference,
  listActiveProcessSessionReferences,
} from "./bash-process-references.js";
import { sanitizeForPromptLiteral } from "./sanitize-for-prompt.js";

const MAX_ACTIVE_PROCESS_CWD_CHARS = 256;

export const ACTIVE_EXEC_SESSIONS_HEADER = "Active exec sessions:";

/** Renders one reconnectable background process line for the runtime-context carrier. */
export function formatActiveProcessSessionReferenceLine(
  session: ActiveProcessSessionReference,
): string {
  const pid = typeof session.pid === "number" ? ` pid=${session.pid}` : "";
  const cwd = session.cwd
    ? ` cwd=${truncateUtf16Safe(sanitizeForPromptLiteral(session.cwd), MAX_ACTIVE_PROCESS_CWD_CHARS)}`
    : "";
  return `- ${session.sessionId} ${session.status}${pid}${cwd} :: ${sanitizeForPromptLiteral(session.name)}`;
}

/**
 * Builds the active background process snapshot for the current turn, or `undefined`
 * when nothing is running so idle turns add no carrier bytes.
 */
export function buildActiveProcessSessionRuntimeFacts(params: {
  scopeKey?: string;
  now?: number;
}): string | undefined {
  const sessions = listActiveProcessSessionReferences({
    scopeKey: params.scopeKey,
    ...(params.now !== undefined ? { now: params.now } : {}),
  });
  if (sessions.length === 0) {
    return undefined;
  }
  return [
    ACTIVE_EXEC_SESSIONS_HEADER,
    ...sessions.map(formatActiveProcessSessionReferenceLine),
  ].join("\n");
}
