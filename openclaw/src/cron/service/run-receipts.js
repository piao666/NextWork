import { resolveCronJobEffectiveAgentId } from "../agent-id.js";
import { activateCronRunReceiptInDatabase, adjudicateActiveCronRunReceiptInDatabase, assertCronRunReceiptCurrent, assertCronRunReceiptCurrentInDatabase, assertCronRunReceiptOwnedInDatabase, claimCronRunReceiptInDatabase, CronRunReceiptRevisionError, finishCronRunReceipt, finishCronRunReceiptInDatabase, isCronRunReceiptSettlementPending, prepareCronRunReceiptAdjudication, prepareCronRunReceiptClaim, trackCronRunReceiptSettlement, } from "../store/run-receipt-store.js";
function currentDefaultAgentId(state) {
    return state.deps.resolveDefaultAgentId?.() ?? state.deps.defaultAgentId;
}
function resolveCronRunReceiptAgentId(state, job) {
    return resolveCronJobEffectiveAgentId(job, currentDefaultAgentId(state));
}
function resolveAgentId(state) {
    return (job) => resolveCronRunReceiptAgentId(state, job);
}
export function prepareServiceCronRunReceiptClaim(params) {
    return prepareCronRunReceiptClaim({
        storePath: params.state.deps.storePath,
        job: params.job,
        agentId: resolveCronRunReceiptAgentId(params.state, params.job),
        startedAtMs: params.startedAtMs,
        requestRunId: params.requestRunId,
    });
}
export function claimServiceCronRunReceiptInDatabase(state, database, prepared) {
    return claimCronRunReceiptInDatabase({
        database,
        prepared,
        resolveAgentId: resolveAgentId(state),
    });
}
export function activateServiceCronRunReceiptInDatabase(state, database, handle, startedAtMs) {
    return activateCronRunReceiptInDatabase({
        database,
        handle,
        startedAtMs,
        resolveAgentId: resolveAgentId(state),
    });
}
export function cronRunReceiptOwnerMutationHooks(params) {
    const prepared = prepareCronRunReceiptAdjudication({
        storePath: params.state.deps.storePath,
        jobId: params.jobId,
        nowMs: params.state.deps.nowMs(),
    });
    return {
        beforeWrite: (database) => {
            // Admission and owner mutation share SQLite's write order: whichever
            // commits first fences the other, closing the pre-dispatch side-effect gap.
            adjudicateActiveCronRunReceiptInDatabase({
                database,
                jobId: params.jobId,
                prepared,
                finishedAtMs: params.state.deps.nowMs(),
            });
        },
    };
}
export function assertServiceCronRunReceiptCurrent(state, handle) {
    assertCronRunReceiptCurrent({
        handle,
        resolveAgentId: resolveAgentId(state),
        isAgentAvailable: state.deps.isAgentAvailable,
    });
}
export function resolveCronRunReceiptTerminalStatus(status, triggerFired) {
    if (status === "ok") {
        return triggerFired === false ? "skipped" : "ok";
    }
    return status === "skipped" ? "skipped" : "error";
}
function logReceiptFinishError(state, handle, error) {
    state.deps.log.warn({ jobId: handle.jobId, err: String(error) }, "cron: failed to finalize run receipt after execution settlement");
}
function finishReceiptAfterCommit(state, terminal) {
    try {
        finishCronRunReceipt(terminal);
    }
    catch (error) {
        logReceiptFinishError(state, terminal.handle, error);
    }
}
export function trackServiceCronRunReceiptSettlement(params) {
    trackCronRunReceiptSettlement({
        handle: params.handle,
        settlement: params.settlement,
        onFinishError: (error) => logReceiptFinishError(params.state, params.handle, error),
    });
}
export function cronRunReceiptPersistHooks(params) {
    const terminal = params.terminal
        ? {
            handle: params.handle,
            status: resolveCronRunReceiptTerminalStatus(params.terminal.status, params.terminal.triggerFired),
            finishedAtMs: params.terminal.finishedAtMs,
            error: params.terminal.error,
        }
        : undefined;
    const deferTerminal = terminal && isCronRunReceiptSettlementPending(params.handle);
    return {
        beforeWrite: (database) => {
            const unavailableError = `cron job agent is unavailable: ${params.handle.agentId}`;
            const recordsUnavailableGuard = terminal?.status === "error" && params.terminal?.disposition === "owner-unavailable";
            if (params.state.deps.isAgentAvailable?.(params.handle.agentId) === false &&
                !recordsUnavailableGuard) {
                throw new CronRunReceiptRevisionError(params.handle.receiptId, unavailableError, "owner-unavailable");
            }
            if (params.allowMissingJob) {
                assertCronRunReceiptOwnedInDatabase({ database, handle: params.handle });
            }
            else {
                assertCronRunReceiptCurrentInDatabase({
                    database,
                    handle: params.handle,
                    resolveAgentId: resolveAgentId(params.state),
                });
            }
        },
        ...(terminal && !deferTerminal
            ? {
                afterWrite: (database) => {
                    finishCronRunReceiptInDatabase({
                        database,
                        ...terminal,
                    });
                },
            }
            : {}),
        ...(terminal && deferTerminal
            ? { afterCommit: () => finishReceiptAfterCommit(params.state, terminal) }
            : {}),
    };
}
export function cronRunReceiptSupersedeHooks(params) {
    const terminal = {
        handle: params.handle,
        status: "superseded",
        finishedAtMs: params.finishedAtMs,
        error: params.error,
    };
    if (isCronRunReceiptSettlementPending(params.handle)) {
        return { afterCommit: () => finishReceiptAfterCommit(params.state, terminal) };
    }
    return {
        afterWrite: (database) => {
            finishCronRunReceiptInDatabase({
                database,
                ...terminal,
            });
        },
    };
}
export function supersedeServiceCronRunReceipt(handle, finishedAtMs, error) {
    finishCronRunReceipt({
        handle,
        status: "superseded",
        finishedAtMs,
        error,
    });
}
