import { createSessionManagerRuntimeRegistry } from "./session-manager-runtime-registry.js";
const registry = createSessionManagerRuntimeRegistry();
export const setCompactionSafeguardRuntime = registry.set;
export const getCompactionSafeguardRuntime = registry.get;
/** Records cancellation atomically; intentional declines carry no provider error. */
export function setCompactionSafeguardCancellation(sessionManager, reason, error) {
    const current = getCompactionSafeguardRuntime(sessionManager);
    const trimmed = reason?.trim();
    if (!current && !trimmed) {
        return;
    }
    const next = { ...current };
    if (trimmed) {
        next.cancellation = { reason: trimmed, ...(error !== undefined ? { error } : {}) };
    }
    else {
        delete next.cancellation;
    }
    setCompactionSafeguardRuntime(sessionManager, Object.keys(next).length > 0 ? next : null);
}
/** Consumes this attempt's cancellation without clearing session configuration. */
export function consumeCompactionSafeguardCancellation(sessionManager) {
    const cancellation = getCompactionSafeguardRuntime(sessionManager)?.cancellation;
    if (cancellation) {
        setCompactionSafeguardCancellation(sessionManager, undefined);
    }
    return cancellation ?? null;
}
