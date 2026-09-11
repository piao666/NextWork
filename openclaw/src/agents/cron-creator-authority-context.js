import { AsyncLocalStorage } from "node:async_hooks";
import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { createCronCreatorAuthorityRunScope, mintCronCreatorAuthorityGrant, revokeCronCreatorAuthorityRunScope, } from "../gateway/cron-creator-authority-grant.js";
export function createCronCreatorAuthorityCapability(runId, callerOrigin = { kind: "unknown" }) {
    const normalizedRunId = runId.trim();
    return normalizedRunId
        ? createCronCreatorAuthorityRunScope(normalizedRunId, callerOrigin)
        : undefined;
}
const activeCronCreatorAuthority = new AsyncLocalStorage();
const activeCronCreatorAuthorityResolver = new AsyncLocalStorage();
export function shouldAdmitFreshChannelOwnerCronAuthority(params) {
    return (params.senderIsOwner &&
        Boolean(params.messageProvider) &&
        Boolean(normalizeOptionalString(params.senderId)) &&
        !params.isHeartbeat &&
        !params.isRoomEvent &&
        params.inputProvenance === undefined &&
        params.spawnedBy === undefined &&
        params.suppressNextUserMessagePersistence !== true);
}
/** Owns one explicitly transported creator-authority capability until run settlement. */
export function runWithCronCreatorAuthorityCapability(scope, run, signal) {
    const revoke = () => revokeCronCreatorAuthorityRunScope(scope);
    signal?.addEventListener("abort", revoke, { once: true });
    if (signal?.aborted) {
        revoke();
    }
    try {
        const result = activeCronCreatorAuthority.run(scope, run);
        if (isPromiseLike(result)) {
            return Promise.resolve(result).finally(() => {
                signal?.removeEventListener("abort", revoke);
                revoke();
            });
        }
        signal?.removeEventListener("abort", revoke);
        revoke();
        return result;
    }
    catch (error) {
        signal?.removeEventListener("abort", revoke);
        revoke();
        throw error;
    }
}
/** Combines an admitted capability with a late exact-thread tool-surface resolver. */
function bindCronCreatorAuthorityResolver(params) {
    const normalizedRunId = params.runId?.trim();
    const authority = params.capability;
    if (!normalizedRunId || authority?.active !== true || authority.runId !== normalizedRunId) {
        return undefined;
    }
    return async (options) => {
        // Tool callbacks can run after construction; retain the exact scope object
        // and let its owner revoke it when the admitted run settles.
        const operationSignal = options?.signal;
        authority.signal.throwIfAborted();
        operationSignal?.throwIfAborted();
        const signal = operationSignal
            ? AbortSignal.any([authority.signal, operationSignal])
            : authority.signal;
        const snapshot = await params.resolve({ signal });
        authority.signal.throwIfAborted();
        operationSignal?.throwIfAborted();
        if (!authority.active) {
            authority.signal.throwIfAborted();
        }
        return Object.freeze({
            tools: snapshot.tools,
            provenance: snapshot.provenance,
            grant: mintCronCreatorAuthorityGrant(authority, operationSignal, snapshot.runtimeAuthority),
        });
    };
}
/** Installs an explicitly transported capability only for synchronous tool construction. */
export function runWithCronCreatorAuthorityCapabilityResolver(params) {
    const normalizedRunId = params.runId?.trim();
    const authority = params.capability;
    if (!normalizedRunId || authority?.active !== true || authority.runId !== normalizedRunId) {
        return params.run();
    }
    return activeCronCreatorAuthority.run(authority, () => activeCronCreatorAuthorityResolver.run({ runId: normalizedRunId, resolve: params.resolve }, params.run));
}
/** Carries a bundled-Codex resolver through synchronous core tool construction. */
export function runWithCronCreatorAuthorityResolver(params) {
    return activeCronCreatorAuthorityResolver.run({ runId: params.runId.trim(), resolve: params.resolve }, params.run);
}
/** Binds the resolver to the exact active run and revokes retained callbacks at settlement. */
export function bindActiveCronCreatorAuthorityResolver(runId) {
    const authority = activeCronCreatorAuthority.getStore();
    const resolver = activeCronCreatorAuthorityResolver.getStore();
    const normalizedRunId = runId?.trim();
    if (!normalizedRunId || resolver?.runId !== normalizedRunId) {
        return undefined;
    }
    return bindCronCreatorAuthorityResolver({
        capability: authority,
        runId: normalizedRunId,
        resolve: resolver.resolve,
    });
}
/** Retains the exact admitted owner turn only while its run scope remains live. */
export function bindActiveOperatorTurnAuthority(runId) {
    const authority = activeCronCreatorAuthority.getStore();
    const normalizedRunId = runId?.trim();
    if (!normalizedRunId ||
        authority?.active !== true ||
        authority.runId !== normalizedRunId ||
        authority.callerOrigin.kind === "unknown") {
        return undefined;
    }
    return {
        source: authority.callerOrigin.kind === "local" ? "local" : "channel-owner",
        assertActive: () => {
            authority.signal.throwIfAborted();
            if (!authority.active || authority.runId !== normalizedRunId) {
                authority.signal.throwIfAborted();
                throw new Error("operator turn authority is no longer active");
            }
        },
    };
}
