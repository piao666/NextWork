import { resolveWorkerSessionTarget } from "./session-target.js";
export function isValidLiveSessionBinding(binding) {
    return (binding.environmentId.length > 0 &&
        binding.sessionId.length > 0 &&
        Number.isSafeInteger(binding.runEpoch) &&
        binding.runEpoch >= 0);
}
function resolveLiveEventTarget(config, sessionId) {
    const target = resolveWorkerSessionTarget(config, sessionId);
    if (!target) {
        return undefined;
    }
    return {
        ...(target.agentId ? { agentId: target.agentId } : {}),
        sessionId: target.sessionId,
        sessionKey: target.sessionKey,
        storePath: target.storePath,
    };
}
function prepareBoundLiveSession(config, binding) {
    if (!isValidLiveSessionBinding(binding)) {
        return undefined;
    }
    const target = resolveLiveEventTarget(config, binding.sessionId);
    return target ? { ...binding, target } : undefined;
}
export function prepareBoundLiveSessionSafely(config, binding) {
    try {
        return prepareBoundLiveSession(config, binding);
    }
    catch {
        return undefined;
    }
}
export function matchesSessionIdentityMutation(binding, prepared, mutation) {
    const targets = "current" in mutation ? [mutation.previous, mutation.current] : [mutation.previous];
    return targets.some((target) => target.sessionId === binding.sessionId ||
        (prepared ? target.sessionKeys.includes(prepared.target.sessionKey) : false));
}
