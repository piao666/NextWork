/** One-run rollback for agent-selected session models. */
import { appendTranscriptMessage, loadSessionEntry, patchSessionEntryCore, } from "../config/sessions/session-accessor.js";
import { createAgentPatchedSessionModelFallback, } from "../config/sessions/session-model-fallback.js";
import { resolveFailoverReasonFromError } from "./failover-error.js";
import { resolveSessionModelRef } from "./session-model-ref.js";
// Revert only when the chosen model is definitively unusable. Transient
// provider states (rate_limit/overloaded/timeout/server_error) hit working
// models too; reverting on them would undo a valid choice.
const REVERT_REASONS = new Set([
    "auth",
    "auth_permanent",
    "billing",
    "model_not_found",
]);
async function reconcileAgentPatchedSessionModel(params) {
    const reason = params.outcome.success
        ? undefined
        : (params.outcome.reason ?? resolveFailoverReasonFromError(params.outcome.error));
    if (!params.outcome.success && (!reason || !REVERT_REASONS.has(reason))) {
        return "kept";
    }
    let note;
    let sessionId;
    let result = "none";
    await patchSessionEntryCore({
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        storePath: params.storePath,
    }, (entry) => {
        const marker = entry.modelFallback;
        if (marker?.source !== "agent-patch") {
            return null;
        }
        if (params.expectedMarkerTs !== undefined && marker.ts !== params.expectedMarkerTs) {
            if (params.outcome.success &&
                params.validatedFallback &&
                marker.ts > params.expectedMarkerTs &&
                params.expectedMarkerTs > (marker.lastValidatedPatchTs ?? -1)) {
                result = "promoted";
                return {
                    modelFallback: {
                        ...params.validatedFallback,
                        ts: marker.ts,
                        lastValidatedPatchTs: params.expectedMarkerTs,
                    },
                };
            }
            return null;
        }
        sessionId = entry.sessionId;
        if (params.outcome.success) {
            result = "cleared";
            return { modelFallback: undefined };
        }
        const failed = resolveSessionModelRef(params.cfg, entry, params.agentId);
        result = "reverted";
        note = `System note: model ${failed.provider}/${failed.model} failed; reverted to ${marker.prevProvider}/${marker.prevModel}.`;
        return {
            model: marker.prevModel,
            modelProvider: marker.prevProvider,
            modelOverride: marker.prevModelOverride,
            providerOverride: marker.prevProviderOverride,
            modelOverrideSource: marker.prevModelOverrideSource,
            modelOverrideRouteResolution: marker.prevModelOverrideRouteResolution,
            modelOverrideFallbackOriginProvider: marker.prevModelOverrideFallbackOriginProvider,
            modelOverrideFallbackOriginModel: marker.prevModelOverrideFallbackOriginModel,
            authProfileOverride: marker.prevAuthProfileOverride,
            authProfileOverrideSource: marker.prevAuthProfileOverrideSource,
            authProfileOverrideCompactionCount: marker.prevAuthProfileOverrideCompactionCount,
            contextWindow: marker.prevContextWindow,
            thinkingLevel: marker.prevThinkingLevel,
            modelFallback: undefined,
            liveModelSwitchPending: undefined,
        };
    });
    if (note && sessionId) {
        try {
            const timestamp = params.now ?? Date.now();
            await appendTranscriptMessage({
                agentId: params.agentId,
                sessionId,
                sessionKey: params.sessionKey,
                storePath: params.storePath,
            }, {
                config: params.cfg,
                message: {
                    role: "custom",
                    customType: "openclaw.system-note",
                    content: note,
                    display: true,
                    timestamp,
                },
                ...(params.now === undefined ? {} : { now: params.now }),
            });
        }
        catch {
            // Rollback is authoritative; transcript note is best effort.
        }
    }
    return result;
}
export function createAgentPatchedSessionModelRunGuard(params) {
    let markerTs;
    let validatedFallback;
    if (params.sessionKey) {
        try {
            const entry = loadSessionEntry({
                agentId: params.agentId,
                sessionKey: params.sessionKey,
                storePath: params.storePath,
            });
            const marker = entry?.modelFallback;
            markerTs = marker?.source === "agent-patch" ? marker.ts : undefined;
            if (entry && markerTs !== undefined) {
                const current = resolveSessionModelRef(params.cfg, entry, params.agentId);
                validatedFallback = createAgentPatchedSessionModelFallback({
                    model: current.model,
                    provider: current.provider,
                    entry,
                    ts: markerTs,
                });
            }
        }
        catch {
            markerTs = undefined;
        }
    }
    let failure = {};
    let reconciled = false;
    const captureFailure = (error, reason) => {
        const classifiedReason = reason
            ? reason
            : resolveFailoverReasonFromError(error);
        const revertReason = classifiedReason && REVERT_REASONS.has(classifiedReason) ? classifiedReason : undefined;
        failure = { error, ...(revertReason ? { reason: revertReason } : {}) };
        return revertReason !== undefined;
    };
    const captureFallbackFailure = (attempts) => {
        const attempt = attempts[0];
        return attempt ? captureFailure(new Error(attempt.error), attempt.reason) : undefined;
    };
    const reconcile = async (success) => {
        if (reconciled || !params.sessionKey || markerTs === undefined) {
            return;
        }
        reconciled = true;
        try {
            await reconcileAgentPatchedSessionModel({
                cfg: params.cfg,
                ...(params.agentId ? { agentId: params.agentId } : {}),
                sessionKey: params.sessionKey,
                ...(params.storePath ? { storePath: params.storePath } : {}),
                expectedMarkerTs: markerTs,
                ...(validatedFallback ? { validatedFallback } : {}),
                outcome: success ? { success: true } : { success: false, ...failure },
            });
        }
        catch (error) {
            params.onError?.(error);
        }
    };
    return {
        captureFailure,
        captureFallbackFailure,
        async fail(error, reason) {
            captureFailure(error, reason);
            await reconcile(false);
        },
        async finish(success) {
            await reconcile(success);
        },
    };
}
