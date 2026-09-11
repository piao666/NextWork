import { createSessionManagerRuntimeRegistry } from "../agent-hooks/session-manager-runtime-registry.js";
const sinkBySessionManager = createSessionManagerRuntimeRegistry();
/** Records one auxiliary model completion at the session that owns the request. */
export function recordSessionModelUsage(sessionManager, usage) {
    sinkBySessionManager.get(sessionManager)?.(usage);
}
/** Sets the active accounting owner for auxiliary model usage. */
export function setSessionModelUsageSink(sessionManager, sink) {
    sinkBySessionManager.set(sessionManager, sink);
}
