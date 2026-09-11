import { emitSessionTranscriptUpdate } from "../../sessions/transcript-events.js";
import { resolveSqliteTranscriptScope } from "./session-accessor.sqlite-scope.js";
// Outward notifications happen only after the owning SQLite mutation commits.
export function emitArchivedTranscriptUpdates(archivedTranscripts) {
    for (const archived of archivedTranscripts) {
        emitSessionTranscriptUpdate({ sessionFile: archived.archivedPath });
    }
}
export async function publishTranscriptUpdate(scope, update = {}) {
    const resolved = resolveSqliteTranscriptScope(scope);
    emitSessionTranscriptUpdate({
        ...update,
        agentId: resolved.agentId,
        sessionKey: resolved.sessionKey,
        sessionId: resolved.sessionId,
        target: {
            agentId: resolved.agentId,
            sessionId: resolved.sessionId,
            sessionKey: resolved.sessionKey,
            storePath: resolved.path,
        },
    });
}
