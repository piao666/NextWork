// Resolves persisted per-session model choices across child and parent sessions.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeStoredOverrideModel, resolvePersistedOverrideModelRef, } from "../agents/model-selection-persisted.js";
import { resolveSessionParentSessionKey } from "../channels/plugins/session-conversation.js";
import { hasSessionActiveAutoModelFallback, resolveSessionModelOverrideRouteResolution, } from "../config/sessions/model-override-provenance.js";
function resolveStoredOverrideFromEntry(params) {
    const normalized = normalizeStoredOverrideModel({
        providerOverride: params.entry?.providerOverride,
        modelOverride: params.entry?.modelOverride,
    });
    const ref = resolvePersistedOverrideModelRef({
        defaultProvider: params.defaultProvider,
        overrideProvider: normalized.providerOverride,
        overrideModel: normalized.modelOverride,
    });
    return ref
        ? {
            ...ref,
            source: params.source,
            routeResolution: resolveSessionModelOverrideRouteResolution(params.entry),
        }
        : null;
}
/** Resolves only the current session's persisted model override. */
export function resolveDirectStoredModelOverride(params) {
    return resolveStoredOverrideFromEntry({
        entry: params.sessionEntry,
        defaultProvider: params.defaultProvider,
        source: "session",
    });
}
function resolveParentSessionKeyCandidate(params) {
    const explicit = normalizeOptionalString(params.parentSessionKey);
    if (explicit && explicit !== params.sessionKey) {
        return explicit;
    }
    const derived = resolveSessionParentSessionKey(params.sessionKey);
    if (derived && derived !== params.sessionKey) {
        return derived;
    }
    return null;
}
/** Resolves the persisted model override visible to the current session. */
export function resolveStoredModelOverride(params) {
    const direct = resolveDirectStoredModelOverride({
        sessionEntry: params.sessionEntry,
        defaultProvider: params.defaultProvider,
    });
    if (direct) {
        return direct;
    }
    const parentKey = resolveParentSessionKeyCandidate({
        sessionKey: params.sessionKey,
        parentSessionKey: params.parentSessionKey,
    });
    if (!parentKey) {
        return null;
    }
    const parentEntry = params.loadSessionEntry?.(parentKey) ?? params.sessionStore?.[parentKey];
    if (hasSessionActiveAutoModelFallback(parentEntry)) {
        return null;
    }
    return resolveStoredOverrideFromEntry({
        entry: parentEntry,
        defaultProvider: params.defaultProvider,
        source: "parent",
    });
}
