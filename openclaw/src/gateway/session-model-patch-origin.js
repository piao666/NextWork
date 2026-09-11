import { AsyncLocalStorage } from "node:async_hooks";
import { resolveSessionModelRef } from "../agents/session-model-ref.js";
import { createAgentPatchedSessionModelFallback } from "../config/sessions/session-model-fallback.js";
const agentSessionModelPatch = new AsyncLocalStorage();
export function withAgentSessionModelPatchOrigin(run) {
    return agentSessionModelPatch.run(true, run);
}
export function isAgentSessionModelPatchOrigin() {
    return agentSessionModelPatch.getStore() === true;
}
export function snapshotAgentModelFallback(cfg, entry, agentId, now) {
    const prior = resolveSessionModelRef(cfg, entry, agentId);
    return createAgentPatchedSessionModelFallback({
        model: prior.model,
        provider: prior.provider,
        entry,
        ts: now,
    });
}
