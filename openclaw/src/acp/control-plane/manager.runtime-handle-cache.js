/** Process-local ACP runtime handle cache with lifecycle cleanup and reuse checks. */
import { resolveRuntimeHandleIdentifiersFromIdentity, resolveSessionIdentityFromMeta, } from "@openclaw/acp-core/runtime/session-identity";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { logVerbose } from "../../globals.js";
import { normalizeActorKey } from "./manager.utils.js";
import { normalizeText } from "./runtime-options.js";
/** Process-local cache of live ACP runtime handles keyed by canonical session actor. */
export class ManagerRuntimeHandleCache {
    runtimeCache = new Map();
    get(sessionKey) {
        return this.runtimeCache.get(normalizeActorKey(sessionKey)) ?? null;
    }
    set(sessionKey, state) {
        this.runtimeCache.set(normalizeActorKey(sessionKey), state);
    }
    clear(sessionKey) {
        this.runtimeCache.delete(normalizeActorKey(sessionKey));
    }
    /** Returns cache counters used by ACP manager observability snapshots. */
    getObservabilitySnapshot() {
        return {
            activeSessions: this.runtimeCache.size,
            idleTtlMs: 0,
            evictedTotal: 0,
        };
    }
    /** Closes and removes one cached runtime handle when present. */
    async close(params) {
        const cached = this.get(params.sessionKey);
        if (!cached) {
            return;
        }
        try {
            await cached.runtime.close({
                handle: cached.handle,
                reason: params.reason,
            });
        }
        catch (error) {
            logVerbose(`acp-manager: cached runtime close failed for ${params.sessionKey}: ${String(error)}`);
        }
        finally {
            this.clear(params.sessionKey);
        }
    }
    /** Drains every cached handle behind its session actor before process shutdown. */
    async closeAll(params) {
        await Promise.all([...this.runtimeCache.keys()].map((actorKey) => params.actorQueue.run(actorKey, async () => {
            await this.close({ sessionKey: actorKey, reason: params.reason });
        })));
    }
    /** Clears a cached handle only when the caller still owns the same runtime identifiers. */
    clearIfHandleMatches(params) {
        const cached = this.get(params.sessionKey);
        if (!cached || !this.runtimeHandlesMatch(cached.handle, params.handle)) {
            return;
        }
        this.clear(params.sessionKey);
    }
    /** Checks whether a cached runtime handle is still healthy enough to reuse. */
    async isReusable(params) {
        if (!params.runtime.getStatus) {
            return true;
        }
        try {
            const status = await params.runtime.getStatus({
                handle: params.handle,
            });
            if (isRuntimeStatusUnavailable(status)) {
                logVerbose(`acp-manager: evicting cached runtime handle for ${params.sessionKey} after unhealthy status probe: ${status.summary ?? "status unavailable"}`);
                return false;
            }
            return true;
        }
        catch (error) {
            logVerbose(`acp-manager: evicting cached runtime handle for ${params.sessionKey} after status probe failed: ${String(error)}`);
            return false;
        }
    }
    handleMatchesMeta(params) {
        const identity = resolveSessionIdentityFromMeta(params.meta);
        const expectedHandleIds = resolveRuntimeHandleIdentifiersFromIdentity(identity);
        if ((params.handle.backendSessionId ?? "") !== (expectedHandleIds.backendSessionId ?? "")) {
            return false;
        }
        if ((params.handle.agentSessionId ?? "") !== (expectedHandleIds.agentSessionId ?? "")) {
            return false;
        }
        const expectedAcpxRecordId = identity?.acpxRecordId ?? "";
        const actualAcpxRecordId = normalizeText(params.handle.acpxRecordId) ?? "";
        return actualAcpxRecordId === expectedAcpxRecordId;
    }
    runtimeHandlesMatch(a, b) {
        return (a.sessionKey === b.sessionKey &&
            a.backend === b.backend &&
            a.runtimeSessionName === b.runtimeSessionName &&
            (a.cwd ?? "") === (b.cwd ?? "") &&
            (a.acpxRecordId ?? "") === (b.acpxRecordId ?? "") &&
            (a.backendSessionId ?? "") === (b.backendSessionId ?? "") &&
            (a.agentSessionId ?? "") === (b.agentSessionId ?? ""));
    }
}
function isRuntimeStatusUnavailable(status) {
    if (!status) {
        return false;
    }
    const detailsStatus = normalizeLowercaseStringOrEmpty(status.details?.status);
    if (detailsStatus === "dead" || detailsStatus === "no-session") {
        return true;
    }
    const summaryMatch = status.summary?.match(/\bstatus=([^\s]+)/i);
    const summaryStatus = normalizeLowercaseStringOrEmpty(summaryMatch?.[1]);
    return summaryStatus === "dead" || summaryStatus === "no-session";
}
