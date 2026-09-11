// Lifecycle-owned freshness exception: only the bounded active foreign-receipt
// set is rechecked, every two seconds, until exact receipt identity retires.
const CRON_FOREIGN_RECEIPT_RECHECK_MS = 2000;
const monitors = new WeakMap();
function monitor(state) {
    let current = monitors.get(state);
    if (!current) {
        current = { byJobId: new Map(), timer: null };
        monitors.set(state, current);
    }
    return current;
}
function arm(state) {
    const current = monitor(state);
    const reconcile = current.reconcile;
    if (state.stopped || current.timer || current.byJobId.size === 0 || !reconcile) {
        return;
    }
    current.timer = setTimeout(() => {
        current.timer = null;
        void reconcile()
            .catch((error) => {
            state.deps.log.warn({ err: String(error) }, "cron: foreign receipt reconciliation failed");
        })
            .finally(() => arm(state));
    }, CRON_FOREIGN_RECEIPT_RECHECK_MS);
    current.timer.unref?.();
}
export function configureForeignReceiptMonitor(state, reconcile) {
    monitor(state).reconcile = reconcile;
    arm(state);
}
export function enrollForeignReceipt(state, receipt) {
    monitor(state).byJobId.set(receipt.jobId, receipt);
    arm(state);
}
export function listForeignReceipts(state) {
    return [...monitor(state).byJobId.values()].toSorted((left, right) => left.jobId.localeCompare(right.jobId));
}
export function removeForeignReceipt(state, jobId) {
    monitor(state).byJobId.delete(jobId);
}
export function stopForeignReceiptMonitor(state) {
    const current = monitor(state);
    if (current.timer) {
        clearTimeout(current.timer);
        current.timer = null;
    }
    current.byJobId.clear();
    current.reconcile = undefined;
}
export function resumeForeignReceiptMonitor(state) {
    arm(state);
}
