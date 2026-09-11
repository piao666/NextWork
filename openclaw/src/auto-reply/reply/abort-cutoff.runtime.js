/** Runtime persistence helper for clearing abort-cutoff state from sessions. */
import { patchSessionEntryCore } from "../../config/sessions/session-accessor.js";
import { applyAbortCutoffToSessionEntry, hasAbortCutoff } from "./abort-cutoff.js";
/** Clears abort cutoff state in memory and persisted session storage. */
export async function clearAbortCutoffInSessionRuntime(params) {
    const { sessionEntry, sessionStore, sessionKey, storePath } = params;
    if (!sessionEntry || !sessionStore || !sessionKey || !hasAbortCutoff(sessionEntry)) {
        return false;
    }
    applyAbortCutoffToSessionEntry(sessionEntry, undefined);
    const updatedAt = Date.now();
    sessionEntry.updatedAt = updatedAt;
    sessionStore[sessionKey] = sessionEntry;
    if (storePath) {
        await patchSessionEntryCore({ storePath, sessionKey }, () => ({
            abortCutoffMessageSid: undefined,
            abortCutoffTimestamp: undefined,
            updatedAt,
        }), { fallbackEntry: sessionEntry });
    }
    return true;
}
