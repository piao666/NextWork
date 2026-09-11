import { randomUUID } from "node:crypto";
import { withSessionPlacementForcedTerminalSettlement, } from "../../agents/session-placement-admission.js";
import { SESSION_WORK_ADMISSION_DRAIN_TIMEOUT_MS } from "../../sessions/session-lifecycle-admission.js";
import { projectWorkerSessionTurnClaim } from "./placement-record.js";
import { ActiveTurnClaimError } from "./placement-turn-claims.js";
import { projectWorkspaceResultConflict, WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE, WORKSPACE_CONFLICT_TRANSCRIPT_TYPE, } from "./workspace-conflicts.js";
const PREVIOUS_RESULT_RECONCILING_MESSAGE = "The previous cloud turn's workspace result is still reconciling; it retries automatically — try again shortly.";
export async function rejectPendingWorkerResult(params) {
    try {
        await params.placements.waitForTurnClaimRelease(params.sessionId, {
            timeoutMs: SESSION_WORK_ADMISSION_DRAIN_TIMEOUT_MS,
            ...(params.signal ? { signal: params.signal } : {}),
        });
    }
    catch (error) {
        if (params.signal?.aborted) {
            throw error;
        }
        throw new Error(PREVIOUS_RESULT_RECONCILING_MESSAGE, { cause: error });
    }
    throw new Error(PREVIOUS_RESULT_RECONCILING_MESSAGE);
}
const CURRENT_WORKER_BUILD_REMEDIATION = "redispatch the session so its worker can bootstrap the current build before retrying.";
function withCurrentWorkerBuildRemediation(reason) {
    return reason.endsWith(CURRENT_WORKER_BUILD_REMEDIATION)
        ? reason
        : `${reason}; ${CURRENT_WORKER_BUILD_REMEDIATION}`;
}
function required(value, field) {
    const normalized = value?.trim();
    if (!normalized) {
        throw new Error(`Worker turn ${field} is required`);
    }
    return normalized;
}
export function latestDurableWorkspaceConflict(entries) {
    for (const entry of entries.toReversed()) {
        if (entry.type !== "custom_message") {
            continue;
        }
        if (entry.customType === WORKSPACE_CONFLICT_CLEARED_TRANSCRIPT_TYPE) {
            return undefined;
        }
        if (entry.customType !== WORKSPACE_CONFLICT_TRANSCRIPT_TYPE) {
            continue;
        }
        const details = entry.details;
        if (!Array.isArray(details?.paths) ||
            details.paths.length === 0 ||
            !details.paths.every((entryPath) => typeof entryPath === "string" && entryPath.length > 0) ||
            typeof details.stagedResultRef !== "string" ||
            (details.totalCount !== undefined &&
                (!Number.isSafeInteger(details.totalCount) ||
                    details.totalCount < details.paths.length)) ||
            !/^refs\/openclaw\/worker-results\/[A-Za-z0-9-]+$/u.test(details.stagedResultRef)) {
            return undefined;
        }
        return projectWorkspaceResultConflict(details.paths, details.stagedResultRef, details.totalCount);
    }
    return undefined;
}
export async function waitForTurnOperation(params) {
    const timeout = AbortSignal.timeout(params.timeoutMs);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
    const abortError = () => signal.reason instanceof Error
        ? signal.reason
        : new Error("Cloud worker operation aborted", { cause: signal.reason });
    if (signal.aborted) {
        throw abortError();
    }
    return await new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener("abort", onAbort, { once: true });
        params.operation.then(resolve, reject).finally(() => {
            signal.removeEventListener("abort", onAbort);
        });
    });
}
function resolvePlacementIdentityField(supplied, persisted, field) {
    const resolved = supplied === undefined && persisted ? persisted : required(supplied, field);
    if (persisted && resolved !== persisted) {
        throw new Error(`Worker turn ${field} does not match its placement`);
    }
    return resolved;
}
export function resolvePlacementIdentity(claim, placement) {
    return {
        sessionId: claim.sessionId,
        agentId: resolvePlacementIdentityField(claim.agentId, placement?.agentId, "agent id"),
        sessionKey: resolvePlacementIdentityField(claim.sessionKey, placement?.sessionKey, "session key"),
    };
}
export function requireActivePlacement(placement) {
    const failureDetail = placement.state === "failed"
        ? `: ${withCurrentWorkerBuildRemediation(placement.recoveryError)}`
        : "";
    if (placement.state !== "active" ||
        !placement.remoteWorkspaceDir ||
        !placement.workerBundleHash) {
        throw new Error(`Worker turn rejected in placement ${placement.state}${failureDetail}`);
    }
    return placement;
}
export async function releaseClaimIfOwned(placements, turnClaim) {
    if (placements.validateTurnClaim(turnClaim)) {
        if (turnClaim.owner.kind === "worker") {
            await placements.closeWorkerTurnToolState(turnClaim);
        }
        placements.releaseTurn(turnClaim);
    }
}
export async function executeLocalTurn(params) {
    const current = params.placements.get(params.claim.sessionId);
    const turnClaim = params.placements.claimTurn({
        ...resolvePlacementIdentity(params.claim, current),
        claimId: randomUUID(),
        runId: params.claim.runId,
        owner: { kind: "local" },
    });
    // Forced terminalization and ordinary completion share this exact-claim closure.
    // Replacement fencing makes a late finally harmless after recovery settles it.
    const settle = () => releaseClaimIfOwned(params.placements, turnClaim);
    try {
        return await withSessionPlacementForcedTerminalSettlement(settle, params.runLocal);
    }
    finally {
        await settle();
    }
}
export async function claimWorkerTurn(params) {
    const claim = () => params.placements.claimTurn({
        ...params.identity,
        claimId: randomUUID(),
        runId: params.runId,
        owner: {
            kind: "worker",
            environmentId: params.placement.environmentId,
            ownerEpoch: params.placement.activeOwnerEpoch,
        },
    });
    try {
        return { placement: params.placement, turnClaim: claim() };
    }
    catch (error) {
        if (!(error instanceof ActiveTurnClaimError)) {
            throw error;
        }
        const activePlacement = params.placements.get(params.identity.sessionId);
        const activeClaim = activePlacement?.turnClaim;
        if (activeClaim?.runId === params.runId) {
            throw error;
        }
        const resultIsReconciling = params.placements
            .listPendingWorkspaceResults()
            .some((pending) => activeClaim?.owner === "worker" &&
            pending.sessionId === params.identity.sessionId &&
            pending.claimId === activeClaim.claimId &&
            pending.runId === activeClaim.runId);
        const cancelledClaim = activePlacement && projectWorkerSessionTurnClaim(activePlacement);
        if (!resultIsReconciling &&
            !(cancelledClaim && params.isCancellationRequested(cancelledClaim))) {
            const refreshed = params.placements.get(params.identity.sessionId);
            if (refreshed?.state !== "active" ||
                refreshed.environmentId !== params.placement.environmentId ||
                refreshed.activeOwnerEpoch !== params.placement.activeOwnerEpoch ||
                refreshed.generation !== params.placement.generation ||
                refreshed.turnClaim) {
                throw error;
            }
            return { placement: refreshed, turnClaim: claim() };
        }
    }
    try {
        await params.placements.waitForTurnClaimRelease(params.identity.sessionId, {
            timeoutMs: SESSION_WORK_ADMISSION_DRAIN_TIMEOUT_MS,
            ...(params.signal ? { signal: params.signal } : {}),
        });
    }
    catch (error) {
        if (params.signal?.aborted) {
            throw error;
        }
        throw new Error(PREVIOUS_RESULT_RECONCILING_MESSAGE, { cause: error });
    }
    const refreshed = params.placements.get(params.identity.sessionId);
    if (refreshed?.state !== "active" ||
        refreshed.environmentId !== params.placement.environmentId ||
        refreshed.activeOwnerEpoch !== params.placement.activeOwnerEpoch ||
        refreshed.generation !== params.placement.generation) {
        throw new Error(PREVIOUS_RESULT_RECONCILING_MESSAGE);
    }
    try {
        return { placement: refreshed, turnClaim: claim() };
    }
    catch (error) {
        if (error instanceof ActiveTurnClaimError) {
            throw new Error(PREVIOUS_RESULT_RECONCILING_MESSAGE, { cause: error });
        }
        throw error;
    }
}
