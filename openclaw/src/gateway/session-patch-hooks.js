import { hasInternalHookListeners, triggerInternalHook, } from "../hooks/internal-hooks.js";
// Session patch hooks are fire-and-forget internal hooks. The context is cloned
// so hook listeners cannot mutate the live session entry or patch object.
/** Triggers internal session patch hooks when listeners are registered. */
export function triggerSessionPatchHook(params) {
    if (!hasInternalHookListeners("session", "patch")) {
        return;
    }
    const hookContext = structuredClone({
        sessionEntry: params.sessionEntry,
        patch: params.patch,
        cfg: params.cfg,
    });
    const hookEvent = {
        type: "session",
        action: "patch",
        sessionKey: params.sessionKey,
        context: hookContext,
        timestamp: new Date(),
        messages: [],
    };
    void triggerInternalHook(hookEvent);
}
