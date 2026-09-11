/** Non-blocking process-owned queue for audit metadata persistence. */
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { resolveStateDir } from "../config/paths.js";
import { redactSensitiveText } from "../logging/redact.js";
import { OPENCLAW_SQLITE_BUSY_TIMEOUT_MS, runWithOpenClawStateBusyTimeout, } from "../state/openclaw-state-db.js";
import { isOpenClawStateWriteContentionError } from "../state/openclaw-state-ownership.js";
import { pruneExpiredAuditEvents, recordAuditEvent } from "./audit-event-store.js";
import { isOutboundMessageProgressInput } from "./audit-event-types.js";
import { pruneExpiredExecutionDecisionFacts, recordExecutionDecisionFact, } from "./execution-decision-facts.js";
import { parseExecutionDecisionWork, processExecutionDecisionWork, } from "./execution-decision-work.js";
import { processExecutionIdentityAdmissionWork, pruneExpiredExecutionIdentityContexts, } from "./execution-identity-context.js";
import { pruneExpiredOutboundMessageProgress, recordOutboundMessageProgress, } from "./message-delivery-progress-store.js";
const MAX_PENDING_AUDIT_EVENTS = 4096;
const AUDIT_MAINTENANCE_INTERVAL_MS = 60 * 60000;
const AUDIT_LOCK_RETRY_DELAY_MS = 25;
const AUDIT_LOCK_RETRY_MAX_DELAY_MS = 1000;
const AUDIT_LOCK_CONTENTION_REPORT_MS = 1000;
const AUDIT_WRITER_SHUTDOWN_TIMEOUT_MS = OPENCLAW_SQLITE_BUSY_TIMEOUT_MS + 5000;
function formatAuditWriterError(error) {
    return truncateUtf16Safe(redactSensitiveText(error instanceof Error ? error.message : String(error), { mode: "tools" }), 512);
}
function executionIdentityFailureMessage(error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("audit identity key is missing") ||
        message.includes("audit identity key is corrupt")) {
        return "audit execution identity key unavailable";
    }
    if (message.includes("execution identity context conflict")) {
        return "audit execution identity context conflict";
    }
    if (message.includes("execution identity recovery evidence unavailable")) {
        return "audit execution identity recovery evidence unavailable";
    }
    if (message.includes("admission envelope") ||
        message.includes("admission work") ||
        message.includes("admission token")) {
        return "audit execution identity envelope rejected";
    }
    return "audit execution identity persistence failed";
}
/** Start one bounded queue; retain the owner environment or claimed state rejects its writes. */
export function createAuditEventWriter(options = {}) {
    const database = {
        env: { ...process.env, OPENCLAW_STATE_DIR: options.stateDir ?? resolveStateDir(process.env) },
    };
    const maxPending = Math.max(1, Math.floor(options.maxPending ?? MAX_PENDING_AUDIT_EVENTS));
    const queue = [];
    let stopped = false;
    let unavailable = false;
    let maintenancePending = true;
    let readyPending = true;
    let scheduled;
    let retryTimer;
    let lockRetryAttempt = 0;
    let lockContentionDelayMs = 0;
    let lockContentionReported = false;
    let resolveReady;
    const ready = new Promise((resolve) => {
        resolveReady = resolve;
    });
    let stopPromise;
    let resolveStop;
    let stopTimer;
    const fail = (error) => {
        options.onError?.(formatAuditWriterError(error));
    };
    const reportContention = (message) => {
        options.onContention?.(formatAuditWriterError(message));
    };
    const runWithoutBusyWait = (operation) => runWithOpenClawStateBusyTimeout(() => operation(), database, 0);
    const observeLockContention = () => {
        lockRetryAttempt += 1;
    };
    const resetLockContention = () => {
        lockRetryAttempt = 0;
        lockContentionDelayMs = 0;
        lockContentionReported = false;
    };
    const reportMaintenance = () => {
        let more = false;
        for (const maintenance of [
            () => pruneExpiredAuditEvents({ database }),
            () => pruneExpiredExecutionIdentityContexts({ database }),
            () => pruneExpiredExecutionDecisionFacts({ database }),
            () => pruneExpiredOutboundMessageProgress({ database }),
        ]) {
            try {
                more = runWithoutBusyWait(maintenance) > 0 || more;
            }
            catch (error) {
                if (isOpenClawStateWriteContentionError(error)) {
                    observeLockContention();
                    return "retry";
                }
                fail(error);
            }
        }
        return more ? "more" : "settled";
    };
    const processRequest = (request) => {
        try {
            runWithoutBusyWait(() => {
                if (request.type === "record-event") {
                    if (isOutboundMessageProgressInput(request.input)) {
                        recordOutboundMessageProgress(request.input, database);
                    }
                    else {
                        recordAuditEvent(request.input, database);
                    }
                    return;
                }
                if (request.type === "record-execution-identity") {
                    processExecutionIdentityAdmissionWork(request.work, database);
                    return;
                }
                if (request.type === "record-execution-decision-work") {
                    processExecutionDecisionWork(request.work, database);
                    return;
                }
                recordExecutionDecisionFact(request.receipt, database);
            });
            return "settled";
        }
        catch (error) {
            if (isOpenClawStateWriteContentionError(error)) {
                observeLockContention();
                return "retry";
            }
            resetLockContention();
            if (request.type === "record-execution-identity") {
                fail(executionIdentityFailureMessage(error));
            }
            else if (request.type === "record-execution-decision" ||
                request.type === "record-execution-decision-work") {
                fail("audit execution decision rejected");
            }
            else {
                fail(error);
            }
            return "settled";
        }
    };
    const finishStop = () => {
        if (stopTimer) {
            clearTimeout(stopTimer);
            stopTimer = undefined;
        }
        const finish = resolveStop;
        resolveStop = undefined;
        finish?.();
    };
    const schedule = () => {
        if (retryTimer) {
            if (stopped) {
                retryTimer.ref?.();
            }
            return;
        }
        if (scheduled) {
            if (stopped) {
                scheduled.ref?.();
            }
            return;
        }
        scheduled = setImmediate(drainOne);
        if (!stopped) {
            scheduled.unref?.();
        }
    };
    const scheduleRetry = () => {
        const delayMs = Math.min(AUDIT_LOCK_RETRY_MAX_DELAY_MS, AUDIT_LOCK_RETRY_DELAY_MS * 2 ** Math.min(6, Math.max(0, lockRetryAttempt - 1)));
        lockContentionDelayMs += delayMs;
        if (!lockContentionReported && lockContentionDelayMs >= AUDIT_LOCK_CONTENTION_REPORT_MS) {
            lockContentionReported = true;
            reportContention("audit event persistence delayed by SQLite lock contention");
        }
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            drainOne();
        }, delayMs);
        if (!stopped) {
            retryTimer.unref?.();
        }
    };
    function drainOne() {
        scheduled = undefined;
        if (maintenancePending) {
            const maintenance = reportMaintenance();
            if (readyPending) {
                readyPending = false;
                resolveReady();
            }
            if (maintenance === "retry") {
                scheduleRetry();
                return;
            }
            maintenancePending = maintenance === "more";
            resetLockContention();
        }
        const request = queue.shift();
        if (request && processRequest(request) === "retry") {
            queue.unshift(request);
            scheduleRetry();
            return;
        }
        if (request) {
            resetLockContention();
        }
        if (queue.length > 0 || maintenancePending) {
            schedule();
            return;
        }
        if (stopped) {
            finishStop();
        }
    }
    const maintenanceTimer = setInterval(() => {
        maintenancePending = true;
        schedule();
    }, AUDIT_MAINTENANCE_INTERVAL_MS);
    maintenanceTimer.unref?.();
    schedule();
    const enqueue = (message) => {
        if (stopped || unavailable || queue.length >= maxPending) {
            if (!stopped) {
                fail(unavailable
                    ? "audit event writer is unavailable; dropping metadata"
                    : `audit event queue is full (${maxPending}); dropping metadata`);
            }
            return false;
        }
        try {
            const boundedMessage = message.type === "record-execution-decision-work"
                ? { ...message, work: parseExecutionDecisionWork(message.work) }
                : message;
            // Preserve the former Worker boundary's clone and prototype-stripping contract.
            queue.push(structuredClone(boundedMessage));
            schedule();
            return true;
        }
        catch (error) {
            if (message.type !== "record-event") {
                fail(message.type === "record-execution-identity"
                    ? "audit execution identity envelope could not be queued"
                    : "audit execution decision receipt could not be queued");
            }
            else {
                unavailable = true;
                fail(error);
            }
            return false;
        }
    };
    return {
        ready,
        record: (input) => enqueue({ type: "record-event", input }),
        recordExecutionIdentity: (work) => enqueue({ type: "record-execution-identity", work }),
        recordExecutionDecision: (receipt) => enqueue({ type: "record-execution-decision", receipt }),
        recordExecutionDecisionWork: (work) => enqueue({ type: "record-execution-decision-work", work }),
        stop: () => {
            if (stopPromise) {
                return stopPromise;
            }
            stopped = true;
            clearInterval(maintenanceTimer);
            maintenancePending = true;
            stopPromise = new Promise((resolve) => {
                resolveStop = resolve;
                stopTimer = setTimeout(() => {
                    queue.length = 0;
                    if (scheduled) {
                        clearImmediate(scheduled);
                        scheduled = undefined;
                    }
                    if (retryTimer) {
                        clearTimeout(retryTimer);
                        retryTimer = undefined;
                    }
                    fail("audit event writer shutdown timed out; pending metadata may be lost");
                    finishStop();
                }, AUDIT_WRITER_SHUTDOWN_TIMEOUT_MS);
                stopTimer.unref?.();
                schedule();
            });
            return stopPromise;
        },
    };
}
