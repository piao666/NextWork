import { executeSqliteQuerySync, getNodeSqliteKysely } from "../../infra/kysely-sync.js";
import { isCurrentPlacementTurnClaim, placementTurnOwner, resolvePlacementTurnEnvironment, } from "./placement-record.js";
import { getRequired } from "./placement-row-codec.js";
import { clearWorkerWorkspaceReconciliation } from "./placement-workspace-journal.js";
const query = (db) => getNodeSqliteKysely(db);
export function isCurrentWorkerWorkspacePendingResultOwner(placement, pending) {
    if ((placement?.state !== "active" && placement?.state !== "draining") ||
        placement.sessionId !== pending.sessionId ||
        placement.environmentId !== pending.environmentId ||
        placement.activeOwnerEpoch !== pending.ownerEpoch) {
        return false;
    }
    if (placement.turnClaim) {
        // Reclaim claims after drain; worker turns claim before it. The exact live
        // claim owns either generation shape without weakening claimless recovery.
        return isCurrentPlacementTurnClaim(placement, {
            sessionId: pending.sessionId,
            claimId: pending.claimId,
            runId: pending.runId,
            placementGeneration: pending.placementGeneration,
            owner: placementTurnOwner(placement),
        });
    }
    return (placement.generation ===
        (placement.state === "active" ? pending.placementGeneration : pending.placementGeneration + 1));
}
function matchesWorkspaceResultClaim(placement, row, claim) {
    const recoveryOwner = placement.state === "active" || placement.state === "draining"
        ? placementTurnOwner(placement)
        : undefined;
    const recoveryGenerationMatches = placement.state === "active"
        ? placement.generation === claim.placementGeneration
        : placement.state === "draining" && placement.generation === claim.placementGeneration + 1;
    return (row.session_id === claim.sessionId &&
        row.environment_id === placement.environmentId &&
        row.owner_epoch === placement.activeOwnerEpoch &&
        row.placement_generation === claim.placementGeneration &&
        row.claim_id === claim.claimId &&
        row.run_id === claim.runId &&
        (isCurrentPlacementTurnClaim(placement, claim) ||
            // Restart revokes local authority; only the exact durable result may finish.
            (recoveryGenerationMatches &&
                placement.turnClaim === null &&
                recoveryOwner?.kind === "local" &&
                claim.owner.kind === "local" &&
                claim.owner.environmentId === recoveryOwner.environmentId &&
                claim.owner.ownerEpoch === recoveryOwner.ownerEpoch)));
}
export function hasCurrentWorkspaceResultClaim(db, claim) {
    const placement = getRequired(db, claim.sessionId);
    const row = executeSqliteQuerySync(db, query(db)
        .selectFrom("worker_workspace_pending_results")
        .selectAll()
        .where("session_id", "=", claim.sessionId)).rows[0];
    return Boolean(row && matchesWorkspaceResultClaim(placement, row, claim));
}
export function clearWorkerWorkspacePendingResult(db, sessionId) {
    executeSqliteQuerySync(db, query(db).deleteFrom("worker_workspace_pending_results").where("session_id", "=", sessionId));
}
export function hasWorkerWorkspacePendingResult(db, sessionId) {
    return Boolean(executeSqliteQuerySync(db, query(db)
        .selectFrom("worker_workspace_pending_results")
        .select("session_id")
        .where("session_id", "=", sessionId)).rows[0]);
}
export function hasAcceptedWorkerWorkspacePendingResult(db, sessionId) {
    return Boolean(executeSqliteQuerySync(db, query(db)
        .selectFrom("worker_workspace_pending_results")
        .select("session_id")
        .where("session_id", "=", sessionId)
        .where("workspace_accepted_at_ms", "is not", null)).rows[0]);
}
export function insertWorkerWorkspacePendingResult(db, claim, nowMs, gatewayInstanceId) {
    const placement = getRequired(db, claim.sessionId);
    const environment = resolvePlacementTurnEnvironment(placement, claim);
    if (!environment) {
        throw new Error(`Cannot retain stale worker workspace result for ${claim.sessionId}`);
    }
    const { environmentId, ownerEpoch } = environment;
    const result = executeSqliteQuerySync(db, query(db)
        .insertInto("worker_workspace_pending_results")
        .values({
        session_id: claim.sessionId,
        environment_id: environmentId,
        owner_epoch: ownerEpoch,
        placement_generation: claim.placementGeneration,
        claim_id: claim.claimId,
        run_id: claim.runId,
        gateway_instance_id: gatewayInstanceId,
        recovery_requested_at_ms: null,
        workspace_accepted_at_ms: null,
        staged_result_ref: null,
        created_at_ms: nowMs,
    })
        .onConflict((conflict) => conflict.column("session_id").doNothing()));
    if (result.numAffectedRows === 1n) {
        return;
    }
    const existing = executeSqliteQuerySync(db, query(db)
        .selectFrom("worker_workspace_pending_results")
        .selectAll()
        .where("session_id", "=", claim.sessionId)).rows[0];
    if (!existing ||
        existing.environment_id !== environmentId ||
        existing.owner_epoch !== ownerEpoch ||
        existing.placement_generation !== claim.placementGeneration ||
        existing.claim_id !== claim.claimId ||
        existing.run_id !== claim.runId) {
        throw new Error(`Worker workspace result is already pending for ${claim.sessionId}`);
    }
}
function markWorkerWorkspacePendingResultAccepted(db, claim, nowMs) {
    const placement = getRequired(db, claim.sessionId);
    const environment = resolvePlacementTurnEnvironment(placement, claim);
    if (!environment && !hasCurrentWorkspaceResultClaim(db, claim)) {
        throw new Error(`Cannot accept stale worker workspace result for ${claim.sessionId}`);
    }
    const environmentId = environment?.environmentId ?? placement.environmentId;
    const ownerEpoch = environment?.ownerEpoch ?? placement.activeOwnerEpoch;
    const result = executeSqliteQuerySync(db, query(db)
        .updateTable("worker_workspace_pending_results")
        .set({ workspace_accepted_at_ms: nowMs })
        .where("session_id", "=", claim.sessionId)
        .where("environment_id", "=", environmentId)
        .where("owner_epoch", "=", ownerEpoch)
        .where("placement_generation", "=", claim.placementGeneration)
        .where("claim_id", "=", claim.claimId)
        .where("run_id", "=", claim.runId));
    if (result.numAffectedRows !== 1n) {
        throw new Error(`Cannot accept stale worker workspace result for ${claim.sessionId}`);
    }
}
export function createPlacementWorkspaceResultOps(runtime) {
    const { instanceId, now, read, write } = runtime;
    const assertPendingClaim = (db, claim) => {
        const placement = getRequired(db, claim.sessionId);
        const row = executeSqliteQuerySync(db, query(db)
            .selectFrom("worker_workspace_pending_results")
            .selectAll()
            .where("session_id", "=", claim.sessionId)).rows[0];
        if (!row || !matchesWorkspaceResultClaim(placement, row, claim)) {
            throw new Error(`Cannot update stale worker workspace result for ${claim.sessionId}`);
        }
        return row;
    };
    return {
        workspaceResultInstanceId() {
            return instanceId;
        },
        validateWorkspaceResultClaim(claim) {
            return hasCurrentWorkspaceResultClaim(read(), claim);
        },
        listPendingWorkspaceResults() {
            const db = read();
            return executeSqliteQuerySync(db, query(db)
                .selectFrom("worker_workspace_pending_results")
                .select([
                "session_id",
                "environment_id",
                "owner_epoch",
                "placement_generation",
                "claim_id",
                "run_id",
                "gateway_instance_id",
                "recovery_requested_at_ms",
                "workspace_accepted_at_ms",
                "staged_result_ref",
            ])
                .orderBy("session_id")).rows.map((row) => ({
                sessionId: row.session_id,
                environmentId: row.environment_id,
                ownerEpoch: row.owner_epoch,
                placementGeneration: row.placement_generation,
                claimId: row.claim_id,
                runId: row.run_id,
                gatewayInstanceId: row.gateway_instance_id,
                recoveryRequestedAtMs: row.recovery_requested_at_ms,
                workspaceAcceptedAtMs: row.workspace_accepted_at_ms,
                stagedResultRef: row.staged_result_ref,
            }));
        },
        markWorkspaceResultPending(claim) {
            write((db) => {
                insertWorkerWorkspacePendingResult(db, claim, now(), instanceId);
            });
        },
        recordStagedWorkspaceResult(claim, stagedResultRef) {
            if (!/^refs\/openclaw\/worker-results\/[A-Za-z0-9-]+$/u.test(stagedResultRef)) {
                throw new Error("Worker workspace staged result reference is invalid");
            }
            write((db) => {
                const pending = assertPendingClaim(db, claim);
                if (pending.workspace_accepted_at_ms !== null) {
                    throw new Error(`Cannot restage accepted worker workspace result for ${claim.sessionId}`);
                }
                if (pending.staged_result_ref && pending.staged_result_ref !== stagedResultRef) {
                    throw new Error(`Worker workspace result ref changed for ${claim.sessionId}`);
                }
                const result = executeSqliteQuerySync(db, query(db)
                    .updateTable("worker_workspace_pending_results")
                    .set({ staged_result_ref: stagedResultRef })
                    .where("session_id", "=", claim.sessionId)
                    .where("claim_id", "=", claim.claimId)
                    .where("run_id", "=", claim.runId));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Cannot stage stale worker workspace result for ${claim.sessionId}`);
                }
            });
        },
        acceptWorkspaceResult(claim) {
            write((db) => {
                assertPendingClaim(db, claim);
                markWorkerWorkspacePendingResultAccepted(db, claim, now());
                // Keep the applied journal as the crash-safe marker until this fence is
                // accepted. Recovery then inspects reality instead of replaying a result.
                clearWorkerWorkspaceReconciliation(db, claim.sessionId);
            });
        },
        handoffWorkspaceResultRecovery(claim) {
            write((db) => {
                const pending = assertPendingClaim(db, claim);
                if (pending.gateway_instance_id !== instanceId) {
                    throw new Error(`Worker workspace result belongs to another gateway for ${claim.sessionId}`);
                }
                const result = executeSqliteQuerySync(db, query(db)
                    .updateTable("worker_workspace_pending_results")
                    .set({ recovery_requested_at_ms: now() })
                    .where("session_id", "=", claim.sessionId)
                    .where("gateway_instance_id", "=", instanceId));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Worker workspace result changed for ${claim.sessionId}`);
                }
            });
        },
        abandonWorkspaceResult(pending) {
            write((db) => {
                const result = executeSqliteQuerySync(db, query(db)
                    .deleteFrom("worker_workspace_pending_results")
                    .where("session_id", "=", pending.sessionId)
                    .where("environment_id", "=", pending.environmentId)
                    .where("owner_epoch", "=", pending.ownerEpoch)
                    .where("placement_generation", "=", pending.placementGeneration)
                    .where("claim_id", "=", pending.claimId)
                    .where("run_id", "=", pending.runId));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Worker workspace result changed for ${pending.sessionId}`);
                }
            });
        },
    };
}
