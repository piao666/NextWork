import { resolveAgentWorkspaceDir, resolveSessionAgentId } from "../agents/agent-scope.js";
import { parseSqliteSessionFileMarker } from "../config/sessions/legacy-sqlite-marker.js";
import { resolveSessionStorePathCore } from "../config/sessions/paths.js";
import { logVerbose } from "../globals.js";
import { runWithGatewayIndependentRootWorkContinuation } from "../process/gateway-work-admission.js";
import { createInternalHookEvent, hasInternalHookListeners, triggerInternalHook, } from "./internal-hooks.js";
export function isSessionAutoResetReason(reason) {
    return reason === "daily" || reason === "idle";
}
export function hasSessionAutoResetListeners() {
    return hasInternalHookListeners("session", "auto-reset");
}
export function emitSessionAutoResetHook(params) {
    if (!isSessionAutoResetReason(params.reason) || !hasSessionAutoResetListeners()) {
        return;
    }
    const marker = parseSqliteSessionFileMarker(params.sessionFile);
    const agentId = params.agentId ??
        marker?.agentId ??
        resolveSessionAgentId({
            sessionKey: params.sessionKey,
            config: params.cfg,
        });
    const event = createInternalHookEvent("session", "auto-reset", params.sessionKey, {
        cfg: params.cfg,
        agentId,
        workspaceDir: params.workspaceDir ?? resolveAgentWorkspaceDir(params.cfg, agentId),
        storePath: params.storePath ??
            marker?.storePath ??
            resolveSessionStorePathCore(params.cfg.session?.store, { agentId }),
        sessionEntry: {
            sessionId: params.sessionId,
            sessionFile: params.sessionFile,
        },
        reason: params.reason,
        transcriptArchived: params.transcriptArchived,
        nextSessionId: params.nextSessionId,
        nextSessionKey: params.nextSessionKey,
        previousSessionMemory: params.previousSessionMemory,
    });
    void runWithGatewayIndependentRootWorkContinuation(() => triggerInternalHook(event)).catch((error) => {
        logVerbose(`session:auto-reset hook failed: ${String(error)}`);
    });
}
