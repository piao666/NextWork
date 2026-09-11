import { resolveSessionTranscriptRuntimeTarget } from "../../config/sessions/session-accessor.js";
/**
 * Resolves the runtime transcript target for read/probe operations without
 * linking missing file-backed metadata into the session store.
 */
export async function resolveRuntimeTranscriptReadTarget(scope) {
    return await resolveSessionTranscriptRuntimeTarget(scope);
}
