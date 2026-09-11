import { sameWorkerSessionTurnClaim, } from "../worker-environments/placement-record.js";
function cancelMatchingApprovals(params) {
    let cancelled = 0;
    for (const pending of params.manager.listPendingRecords()) {
        if (!params.matches(pending)) {
            continue;
        }
        const result = params.manager.forceDenyDetailed(pending.id, "run-aborted", { kind: "system", id: null }, "cancelled");
        if (result.outcome === "denied" && result.liveRecord) {
            cancelled += 1;
            params.publish(result.record, result.liveRecord);
        }
    }
    return cancelled;
}
export function cancelAgentRuntimeBoundApprovals(params) {
    return cancelMatchingApprovals({
        manager: params.manager,
        publish: params.publish,
        matches: (pending) => {
            const bound = pending.agentRuntimeDelegatedAuthority;
            return (bound?.claimId === params.authority.claimId &&
                bound.lifecycleGeneration === params.authority.lifecycleGeneration &&
                bound.operationalRunInstance.instanceId ===
                    params.authority.operationalRunInstance.instanceId &&
                bound.operationalRunInstance.runId === params.authority.operationalRunInstance.runId);
        },
    });
}
/** Settles approvals whose authoritative worker turn claim has been fenced. */
export function cancelWorkerTurnClaimBoundApprovals(params) {
    return cancelMatchingApprovals({
        manager: params.manager,
        publish: params.publish,
        matches: (pending) => {
            const authority = pending.agentRuntimeDelegatedAuthority;
            return (authority?.kind === "worker" &&
                params.claim.owner.kind === "worker" &&
                sameWorkerSessionTurnClaim(authority.turnClaim, params.claim));
        },
    });
}
/** Preserves legacy run-id abort cleanup only for records without delegated authority. */
export function cancelUnboundRunApprovals(params) {
    return cancelMatchingApprovals({
        manager: params.manager,
        publish: params.publish,
        matches: (pending) => !pending.agentRuntimeDelegatedAuthority && pending.request.runId === params.runId,
    });
}
