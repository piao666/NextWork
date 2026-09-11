/** Cleans up embedded attempt subscription resources. */
import { log } from "../logger.js";
import { resolveEmbeddedAbortSettleTimeoutMs } from "./attempt-finalize.js";
/** Shared timeout for waiting on aborted model/prompt cleanup before releasing resources. */
const EMBEDDED_ABORT_SETTLE_TIMEOUT_MS = resolveEmbeddedAbortSettleTimeoutMs();
export async function waitForEmbeddedAbortSettle(params) {
    if (!params.promise) {
        return;
    }
    const reason = params.reason ?? "embedded";
    let timeout;
    // Abort settlement is advisory cleanup; timeout or errors are logged but do
    // not block disposing attempt-owned resources.
    const outcome = await Promise.race([
        params.promise
            .then(() => "settled")
            .catch((err) => {
            log.warn(`${reason} abort settle failed: runId=${params.runId} sessionId=${params.sessionId} err=${String(err)}`);
            return "errored";
        }),
        new Promise((resolve) => {
            timeout = setTimeout(() => resolve("timed_out"), EMBEDDED_ABORT_SETTLE_TIMEOUT_MS);
        }),
    ]);
    if (timeout) {
        clearTimeout(timeout);
    }
    if (outcome === "timed_out") {
        log.warn(`${reason} abort settle timed out: runId=${params.runId} sessionId=${params.sessionId} timeoutMs=${EMBEDDED_ABORT_SETTLE_TIMEOUT_MS}`);
    }
}
/**
 * Tears down per-attempt resources after the transcript lifecycle has drained:
 * remove guards, settle aborted prompts, flush tool results, then dispose runtimes.
 */
export async function cleanupEmbeddedAttemptResources(params) {
    try {
        params.removeToolResultContextGuard?.();
    }
    catch {
        /* best-effort */
    }
    if (params.aborted && params.abortSettlePromise) {
        await waitForEmbeddedAbortSettle({
            promise: params.abortSettlePromise,
            runId: params.runId ?? "unknown",
            sessionId: params.sessionId ?? "unknown",
        });
    }
    try {
        await params.flushPendingToolResultsAfterIdle({
            agent: params.session?.agent,
            sessionManager: params.sessionManager,
            ...(params.aborted ? { timeoutMs: 0 } : {}),
        });
    }
    catch {
        /* best-effort */
    }
    try {
        params.session?.dispose();
    }
    catch {
        /* best-effort */
    }
    try {
        await params.bundleMcpRuntime?.dispose();
    }
    catch {
        /* best-effort */
    }
    try {
        await params.bundleLspRuntime?.dispose();
    }
    catch {
        /* best-effort */
    }
}
