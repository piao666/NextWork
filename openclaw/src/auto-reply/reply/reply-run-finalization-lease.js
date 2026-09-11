import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
const REPLY_RUN_FINALIZATION_SETTLE_TIMEOUT_MS = 60000;
export function formatReplyOperationResult(result) {
    if (!result) {
        return "none";
    }
    return "code" in result ? `${result.kind}:${result.code}` : result.kind;
}
const activeLeases = new Set();
const activeSettleTimers = new Set();
const leasesByOwner = new WeakMap();
export function createReplyRunSettleTimer(params) {
    let timer;
    const settleTimer = {
        clear() {
            if (timer) {
                clearTimeout(timer);
                timer = undefined;
            }
            activeSettleTimers.delete(settleTimer);
        },
        renew(timeoutMs) {
            settleTimer.clear();
            timer = setTimeout(() => {
                timer = undefined;
                activeSettleTimers.delete(settleTimer);
                if (params.canExpire()) {
                    params.onExpire();
                }
            }, resolveTimerTimeoutMs(timeoutMs, REPLY_RUN_FINALIZATION_SETTLE_TIMEOUT_MS, 1));
            timer.unref?.();
            activeSettleTimers.add(settleTimer);
        },
        scheduleOnce(timeoutMs) {
            if (!timer) {
                settleTimer.renew(timeoutMs);
            }
        },
    };
    return settleTimer;
}
export function createReplyRunFinalizationLease(params) {
    let finalizing = false;
    let defaultDeadlineMs = 0;
    const workDeadlinesMs = new Map();
    const settleTimer = createReplyRunSettleTimer({
        canExpire: () => finalizing && params.canExpire(),
        onExpire: params.onExpire,
    });
    const schedule = () => {
        const workDeadlineMs = Math.max(0, ...workDeadlinesMs.values());
        const deadlineMs = Math.max(defaultDeadlineMs, workDeadlineMs);
        settleTimer.renew(Math.max(1, deadlineMs - Date.now()));
    };
    const recordActivity = () => {
        params.onActivity();
        if (finalizing) {
            defaultDeadlineMs = Date.now() + REPLY_RUN_FINALIZATION_SETTLE_TIMEOUT_MS;
            params.onFinalizationProgress();
            schedule();
        }
    };
    const lease = {
        begin() {
            if (!params.canExpire()) {
                return;
            }
            finalizing = true;
            activeLeases.add(lease);
            recordActivity();
        },
        beginWork(timeoutMs) {
            const workId = Symbol("reply-finalization-work");
            workDeadlinesMs.set(workId, Date.now() + resolveTimerTimeoutMs(timeoutMs, REPLY_RUN_FINALIZATION_SETTLE_TIMEOUT_MS, 1));
            recordActivity();
            let active = true;
            return () => {
                if (!active) {
                    return;
                }
                active = false;
                workDeadlinesMs.delete(workId);
                if (finalizing) {
                    schedule();
                }
            };
        },
        clear() {
            finalizing = false;
            defaultDeadlineMs = 0;
            workDeadlinesMs.clear();
            settleTimer.clear();
            activeLeases.delete(lease);
            leasesByOwner.delete(params.owner);
        },
        recordActivity,
    };
    leasesByOwner.set(params.owner, lease);
    return lease;
}
export function beginReplyOperationFinalizationWork(owner, timeoutMs) {
    return leasesByOwner.get(owner)?.beginWork(timeoutMs) ?? (() => undefined);
}
export function resetReplyRunSettleTimersForTesting() {
    for (const lease of activeLeases) {
        lease.clear();
    }
    activeLeases.clear();
    for (const timer of activeSettleTimers) {
        timer.clear();
    }
    activeSettleTimers.clear();
}
