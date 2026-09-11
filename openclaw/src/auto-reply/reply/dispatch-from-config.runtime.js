/** Runtime-only dispatch dependencies shared by config-driven reply delivery. */
/** Runtime-only dispatch dependencies shared by config-driven reply delivery. */
import { loadSessionEntryReadOnly } from "../../config/sessions/session-accessor.js";
export { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
export { createInternalHookEvent, triggerInternalHook } from "../../hooks/internal-hooks.js";
export function loadSessionStoreEntry(params) {
    return loadSessionEntryReadOnly(params);
}
