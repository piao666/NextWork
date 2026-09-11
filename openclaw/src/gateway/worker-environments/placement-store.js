import { randomUUID } from "node:crypto";
import { executeSqliteQuerySync } from "../../infra/kysely-sync.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../../state/openclaw-state-db.js";
import { drainWorkerSessionPlacement } from "./placement-drain.js";
import { createPlacementMoveOps } from "./placement-move-intent.js";
import { createPlacementPendingFailureOps } from "./placement-pending-failure.js";
import { isCurrentPlacementTurnClaim, nextGeneration, normalizeEpoch, normalizeWorkerPlacementExecutionMode, normalizeIdentity, placementTurnOwner, projectWorkerSessionTurnClaim, required, resolvePlacementTurnEnvironment, } from "./placement-record.js";
import { ensureLocal, find, fromRow, getRequired, query, transitionValues, } from "./placement-row-codec.js";
import { assertNoRunningWorkerSessionToolOperations, clearWorkerTurnToolState, } from "./placement-session-tool-operations.js";
import { canTransitionWorkerSessionPlacement, } from "./placement-state.js";
import { attachWorkerTurnExecutionIdentityStore } from "./placement-turn-claim-events.js";
import { createPlacementTurnClaimOps, registerWorkerTurnClaimClosedHandler, signalWorkerTurnClaimClosed, } from "./placement-turn-claims.js";
import { createPlacementWorkspaceJournalOps } from "./placement-workspace-journal.js";
import { createPlacementWorkspaceResultOps, hasCurrentWorkspaceResultClaim, hasWorkerWorkspacePendingResult, } from "./placement-workspace-result.js";
import { boundedWorkerError } from "./worker-error.js";
import { projectWorkspaceResultConflict } from "./workspace-conflicts.js";
const RETIRABLE_PLACEMENT_STATES = ["local", "requested", "reclaimed", "failed"];
function exactConflictPath(value) {
    if (typeof value !== "string" || value.length === 0) {
        throw new Error("Worker placement conflict path is required");
    }
    return value;
}
function updateTransition(db, current, to, patch, nowMs) {
    const values = transitionValues(current, to, patch, nowMs);
    const result = executeSqliteQuerySync(db, query(db)
        .updateTable("worker_session_placements")
        .set(values)
        .where("session_id", "=", current.sessionId)
        .where("state", "=", current.state)
        .where("transition_generation", "=", current.generation)
        .where("turn_claim_owner", "is", null));
    if (result.numAffectedRows !== 1n) {
        throw new Error(`Worker session placement ${current.sessionId} changed during transition`);
    }
    return getRequired(db, current.sessionId);
}
export function createWorkerSessionPlacementStore(options = {}) {
    const path = (options.database ?? openOpenClawStateDatabase()).path;
    const now = options.now ?? Date.now;
    const runtime = {
        path,
        instanceId: randomUUID(),
        now,
        read: () => openOpenClawStateDatabase({ path }).db,
        write: (operation) => runOpenClawStateWriteTransaction(({ db }) => operation(db), { path }),
    };
    const { read, write } = runtime;
    const workspaceResultConflicts = new Map();
    const withWorkspaceResultConflict = (record) => {
        if (!record) {
            return undefined;
        }
        const conflict = workspaceResultConflicts.get(record.sessionId);
        return conflict ? { ...record, workspaceResultConflict: conflict } : record;
    };
    const requireClaimOwner = (claim) => {
        const db = read();
        const current = find(db, required(claim.sessionId, "session id"));
        if (!current ||
            (!isCurrentPlacementTurnClaim(current, claim) && !hasCurrentWorkspaceResultClaim(db, claim))) {
            throw new Error(`Session ${claim.sessionId} workspace result conflict owner changed`);
        }
    };
    const store = {
        ...createPlacementTurnClaimOps(runtime),
        ...createPlacementPendingFailureOps(runtime),
        ...createPlacementMoveOps(runtime),
        ...createPlacementWorkspaceJournalOps(runtime),
        ...createPlacementWorkspaceResultOps(runtime),
        registerTurnClaimClosedHandler(handler) {
            return registerWorkerTurnClaimClosedHandler(path, handler);
        },
        get(sessionId) {
            return withWorkspaceResultConflict(find(read(), required(sessionId, "session id")));
        },
        getMany(sessionIds) {
            const normalizedIds = [
                ...new Set(sessionIds.map((sessionId) => required(sessionId, "session id"))),
            ];
            const records = new Map();
            const db = read();
            for (let offset = 0; offset < normalizedIds.length; offset += 250) {
                const chunk = normalizedIds.slice(offset, offset + 250);
                for (const row of executeSqliteQuerySync(db, query(db)
                    .selectFrom("worker_session_placements")
                    .selectAll()
                    .where("session_id", "in", chunk)).rows) {
                    const record = fromRow(row);
                    records.set(record.sessionId, withWorkspaceResultConflict(record));
                }
            }
            return records;
        },
        retireSessionPlacement(input) {
            const sessionId = required(input.sessionId, "session id");
            if (!RETIRABLE_PLACEMENT_STATES.includes(input.expectedState)) {
                throw new Error(`Cannot retire worker session placement from ${input.expectedState}`);
            }
            write((db) => {
                const result = executeSqliteQuerySync(db, query(db)
                    .deleteFrom("worker_session_placements")
                    .where("session_id", "=", sessionId)
                    .where("state", "=", input.expectedState)
                    .where("transition_generation", "=", input.expectedGeneration)
                    .where("turn_claim_owner", "is", null)
                    .where("turn_claim_id", "is", null)
                    .where("turn_claim_run_id", "is", null)
                    .where("turn_claim_generation", "is", null)
                    .where("turn_claim_owner_epoch", "is", null));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Worker session placement ${sessionId} changed before retirement`);
                }
            });
            workspaceResultConflicts.delete(sessionId);
        },
        recordWorkspaceResultConflict(claim, conflict) {
            requireClaimOwner(claim);
            if (!conflict) {
                workspaceResultConflicts.delete(claim.sessionId);
                return;
            }
            const paths = conflict.paths.map(exactConflictPath);
            const stagedResultRef = required(conflict.stagedResultRef, "staged result ref");
            if (paths.length === 0 ||
                !/^refs\/openclaw\/worker-results\/[A-Za-z0-9-]+$/u.test(stagedResultRef)) {
                throw new Error("Cloud workspace result conflict projection is invalid");
            }
            workspaceResultConflicts.set(claim.sessionId, projectWorkspaceResultConflict(paths, stagedResultRef, conflict.totalCount));
        },
        startDispatch(input) {
            const identity = normalizeIdentity(input);
            const executionMode = normalizeWorkerPlacementExecutionMode(input.executionMode);
            return write((db) => {
                const current = ensureLocal(db, identity, now());
                if (current.state !== "local" &&
                    current.state !== "reclaimed" &&
                    current.state !== "failed") {
                    throw new Error(`Cannot dispatch session ${identity.sessionId} from placement ${current.state}`);
                }
                const updatedAtMs = now();
                // Preserve an in-flight local claim while closing admission. Reclaimed
                // and failed placements have no live worker owner and start a fresh generation.
                const result = executeSqliteQuerySync(db, query(db)
                    .updateTable("worker_session_placements")
                    .set({
                    state: "requested",
                    execution_mode: executionMode,
                    environment_id: null,
                    transition_generation: nextGeneration(current.generation),
                    active_owner_epoch: null,
                    workspace_base_manifest_ref: null,
                    remote_workspace_dir: null,
                    worker_bundle_hash: null,
                    last_transcript_ack_cursor: null,
                    last_live_event_ack_cursor: null,
                    recovery_error: null,
                    terminal_reason: null,
                    terminal_at_ms: null,
                    updated_at_ms: updatedAtMs,
                    state_changed_at_ms: updatedAtMs,
                })
                    .where("session_id", "=", current.sessionId)
                    .where("state", "=", current.state)
                    .where("transition_generation", "=", current.generation));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Session ${identity.sessionId} placement changed during dispatch barrier`);
                }
                return getRequired(db, identity.sessionId);
            });
        },
        transition(input) {
            if (!canTransitionWorkerSessionPlacement(input.from, input.to)) {
                throw new Error(`Illegal worker session placement transition: ${input.from} -> ${input.to}`);
            }
            if (input.from === "draining" && input.to === "reconciling") {
                throw new Error("Use startReconcile after fencing the drained worker environment");
            }
            if (input.to === "failed") {
                throw new Error("Use fail to record terminal worker placement diagnostics");
            }
            const sessionId = required(input.sessionId, "session id");
            return write((db) => {
                const current = getRequired(db, sessionId);
                if (current.state !== input.from || current.generation !== input.expectedGeneration) {
                    throw new Error(`Worker session placement ${sessionId} changed: expected ${input.from}@${input.expectedGeneration}, found ${current.state}@${current.generation}`);
                }
                if (current.turnClaim) {
                    throw new Error(`Cannot transition session ${sessionId} during an active turn`);
                }
                return updateTransition(db, current, input.to, input.patch ?? {}, now());
            });
        },
        startDrain(input) {
            return write((db) => drainWorkerSessionPlacement(db, input, now()));
        },
        startWorkspaceResultDrain(claim) {
            return write((db) => {
                const current = getRequired(db, required(claim.sessionId, "session id"));
                const ownsWorkspaceResult = hasCurrentWorkspaceResultClaim(db, claim);
                const currentOwner = resolvePlacementTurnEnvironment(current, claim);
                const owner = currentOwner ??
                    (ownsWorkspaceResult &&
                        current.state === "active" &&
                        current.environmentId &&
                        current.activeOwnerEpoch !== null
                        ? {
                            environmentId: current.environmentId,
                            ownerEpoch: current.activeOwnerEpoch,
                        }
                        : undefined);
                if (current.state !== "active" || !owner || !ownsWorkspaceResult) {
                    throw new Error(`Cannot drain stale workspace result for session ${claim.sessionId}`);
                }
                return drainWorkerSessionPlacement(db, {
                    sessionId: current.sessionId,
                    environmentId: owner.environmentId,
                    ownerEpoch: owner.ownerEpoch,
                    expectedGeneration: current.generation,
                    allowPendingWorkspaceResult: true,
                }, now());
            });
        },
        startReconcile(input) {
            const sessionId = required(input.sessionId, "session id");
            const environmentId = required(input.environmentId, "environment id");
            const ownerEpoch = normalizeEpoch(input.ownerEpoch, "active owner epoch");
            const outcome = write((db) => {
                const current = getRequired(db, sessionId);
                if (current.state !== "draining" ||
                    current.generation !== input.expectedGeneration ||
                    current.environmentId !== environmentId ||
                    current.activeOwnerEpoch !== ownerEpoch) {
                    throw new Error(`Cannot reconcile stale worker placement for session ${sessionId}`);
                }
                if (hasWorkerWorkspacePendingResult(db, sessionId)) {
                    throw new Error(`Cannot reconcile session ${sessionId} with a pending cloud workspace result`);
                }
                // Clear the last claim in the same CAS that opens post-worker
                // reconciliation. Pending results block this authority fence.
                const claim = current.turnClaim;
                if (claim?.owner === "local" && input.forceLocalClaim !== true) {
                    throw new Error(`Cannot reconcile session ${sessionId} while its local turn is active`);
                }
                if (claim) {
                    assertNoRunningWorkerSessionToolOperations(db, {
                        sessionId,
                        claimId: claim.claimId,
                    });
                    clearWorkerTurnToolState(db, {
                        sessionId,
                        claimId: claim.claimId,
                    });
                }
                const values = transitionValues(current, "reconciling", {}, now());
                const update = query(db)
                    .updateTable("worker_session_placements")
                    .set(values)
                    .where("session_id", "=", sessionId)
                    .where("state", "=", "draining")
                    .where("transition_generation", "=", current.generation)
                    .where("environment_id", "=", environmentId)
                    .where("active_owner_epoch", "=", ownerEpoch);
                const guardedUpdate = claim
                    ? update
                        .where("turn_claim_owner", "=", claim.owner)
                        .where("turn_claim_id", "=", claim.claimId)
                        .where("turn_claim_run_id", "=", claim.runId)
                        .where("turn_claim_generation", "=", claim.generation)
                        .where("turn_claim_owner_epoch", claim.owner === "worker" ? "=" : "is", claim.ownerEpoch)
                    : update.where("turn_claim_owner", "is", null);
                const result = executeSqliteQuerySync(db, guardedUpdate);
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Worker session placement ${sessionId} changed during reconcile`);
                }
                return {
                    record: getRequired(db, sessionId),
                    releasedClaim: claim
                        ? {
                            sessionId,
                            claimId: claim.claimId,
                            runId: claim.runId,
                            placementGeneration: claim.generation,
                            owner: placementTurnOwner(current),
                        }
                        : undefined,
                };
            });
            if (outcome.releasedClaim) {
                signalWorkerTurnClaimClosed(path, outcome.releasedClaim);
            }
            return outcome.record;
        },
        validateWorkerOwner(input) {
            const current = find(read(), required(input.sessionId, "session id"));
            return (current?.state === "active" &&
                current.environmentId === required(input.environmentId, "environment id") &&
                current.activeOwnerEpoch === normalizeEpoch(input.ownerEpoch, "active owner epoch"));
        },
        fail(input) {
            const sessionId = required(input.sessionId, "session id");
            const recoveryError = boundedWorkerError(input.recoveryError);
            const outcome = write((db) => {
                const current = getRequired(db, sessionId);
                if (input.expectedGeneration !== undefined &&
                    current.generation !== input.expectedGeneration) {
                    throw new Error(`Worker session placement ${sessionId} changed before failure`);
                }
                if (current.state === "failed") {
                    const result = executeSqliteQuerySync(db, query(db)
                        .updateTable("worker_session_placements")
                        .set({ recovery_error: recoveryError, updated_at_ms: now() })
                        .where("session_id", "=", sessionId)
                        .where("state", "=", "failed")
                        .where("transition_generation", "=", current.generation));
                    if (result.numAffectedRows !== 1n) {
                        throw new Error(`Worker session placement ${sessionId} changed during failure update`);
                    }
                    return { record: getRequired(db, sessionId), releasedClaim: undefined };
                }
                if (!canTransitionWorkerSessionPlacement(current.state, "failed")) {
                    throw new Error(`Cannot fail worker session placement from ${current.state}`);
                }
                const localClaim = current.turnClaim?.owner === "local" ? current.turnClaim : null;
                const updatedAtMs = now();
                const result = executeSqliteQuerySync(db, query(db)
                    .updateTable("worker_session_placements")
                    .set({
                    state: "failed",
                    transition_generation: nextGeneration(current.generation),
                    recovery_error: recoveryError,
                    terminal_reason: recoveryError,
                    terminal_at_ms: updatedAtMs,
                    turn_claim_owner: localClaim ? "local" : null,
                    turn_claim_id: localClaim?.claimId ?? null,
                    turn_claim_run_id: localClaim?.runId ?? null,
                    turn_claim_generation: localClaim?.generation ?? null,
                    turn_claim_owner_epoch: null,
                    updated_at_ms: updatedAtMs,
                    state_changed_at_ms: updatedAtMs,
                })
                    .where("session_id", "=", sessionId)
                    .where("state", "=", current.state)
                    .where("transition_generation", "=", current.generation));
                if (result.numAffectedRows !== 1n) {
                    throw new Error(`Worker session placement ${sessionId} changed during failure`);
                }
                return {
                    record: getRequired(db, sessionId),
                    releasedClaim: projectWorkerSessionTurnClaim(current),
                };
            });
            if (outcome.releasedClaim) {
                signalWorkerTurnClaimClosed(path, outcome.releasedClaim);
            }
            return outcome.record;
        },
        adoptActive(input) {
            const sessionId = required(input.sessionId, "session id");
            const environmentId = required(input.environmentId, "environment id");
            const ownerEpoch = normalizeEpoch(input.ownerEpoch, "active owner epoch");
            const current = getRequired(read(), sessionId);
            if (current.state !== "active" ||
                current.environmentId !== environmentId ||
                current.activeOwnerEpoch !== ownerEpoch ||
                (input.expectedGeneration !== undefined && current.generation !== input.expectedGeneration)) {
                throw new Error(`Cannot adopt stale worker placement for session ${sessionId}`);
            }
            return current;
        },
        listForReconcile() {
            const db = read();
            return executeSqliteQuerySync(db, query(db)
                .selectFrom("worker_session_placements")
                .selectAll()
                .where("state", "not in", ["local", "reclaimed"])
                .orderBy("updated_at_ms")
                .orderBy("session_id")).rows.map((row) => withWorkspaceResultConflict(fromRow(row)));
        },
        list() {
            const db = read();
            return executeSqliteQuerySync(db, query(db).selectFrom("worker_session_placements").selectAll().orderBy("session_id")).rows.map((row) => withWorkspaceResultConflict(fromRow(row)));
        },
    };
    attachWorkerTurnExecutionIdentityStore(store, path);
    return store;
}
