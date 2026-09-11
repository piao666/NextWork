// Session entry reset freshness resolves the same lifecycle rule used by reply setup.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveAgentIdFromSessionKey } from "../../routing/session-key.js";
import { getCliSessionBinding } from "./cli-session-binding.js";
import { resolveSessionLifecycleTimestamps } from "./lifecycle.js";
import { resolveSessionStorePathCore as resolveSessionStorePath } from "./paths.js";
import { evaluateSessionFreshness, resolveSessionResetPolicy, } from "./reset.js";
import { loadSessionEntryReadOnly } from "./session-accessor.js";
export function hasProviderOwnedSession(entry) {
    const provider = normalizeOptionalString(entry?.providerOverride ?? entry?.modelProvider);
    return Boolean(provider && getCliSessionBinding(entry, provider));
}
/** Resolves one session entry's reset freshness using the runtime lifecycle rules. */
export function resolveSessionEntryResetFreshness(params) {
    const agentId = params.agentId ?? resolveAgentIdFromSessionKey(params.sessionKey, params.defaultAgentId);
    const sessionCfg = params.sessionCfg;
    const storePath = params.storePath ??
        resolveSessionStorePath(sessionCfg?.store, {
            agentId,
            env: params.env,
        });
    const entry = loadSessionEntryReadOnly({
        ...params,
        agentId,
        storePath,
    });
    const resetType = params.resetType;
    const resetPolicy = resolveSessionResetPolicy({
        sessionCfg,
        resetType,
        resetOverride: params.resetOverride,
    });
    const lifecycleTimestamps = resolveSessionLifecycleTimestamps({
        entry,
        agentId,
        sessionKey: params.sessionKey,
        storePath,
    });
    const base = {
        lifecycleTimestamps,
        resetPolicy,
        resetType,
    };
    if (!entry) {
        return {
            state: "missing",
            entry: undefined,
            freshness: undefined,
            ...base,
        };
    }
    const freshness = resetPolicy.configured !== true && hasProviderOwnedSession(entry)
        ? { fresh: true }
        : evaluateSessionFreshness({
            updatedAt: entry.updatedAt,
            sessionStartedAt: lifecycleTimestamps.sessionStartedAt,
            lastInteractionAt: lifecycleTimestamps.lastInteractionAt,
            now: params.now ?? Date.now(),
            policy: resetPolicy,
        });
    return {
        state: freshness.fresh ? "fresh" : "stale",
        entry,
        freshness,
        ...base,
    };
}
