/**
 * Waits for tool-result streams to become idle before flushing output.
 */
import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
const DEFAULT_WAIT_FOR_IDLE_TIMEOUT_MS = 30000;
async function waitForAgentIdleBestEffort(agent, timeoutMs) {
    const waitForIdle = agent?.waitForIdle;
    if (typeof waitForIdle !== "function") {
        return false;
    }
    const resolvedTimeoutMs = resolveTimerTimeoutMs(timeoutMs, DEFAULT_WAIT_FOR_IDLE_TIMEOUT_MS);
    const idleResolved = Symbol("idle");
    const idleTimedOut = Symbol("timeout");
    let timeoutHandle;
    try {
        const outcome = await Promise.race([
            waitForIdle.call(agent).then(() => idleResolved),
            new Promise((resolve) => {
                timeoutHandle = setTimeout(() => resolve(idleTimedOut), resolvedTimeoutMs);
                timeoutHandle.unref?.();
            }),
        ]);
        return outcome === idleTimedOut;
    }
    catch {
        // Best-effort during cleanup.
        return false;
    }
    finally {
        if (timeoutHandle) {
            clearTimeout(timeoutHandle);
        }
    }
}
export async function flushPendingToolResultsAfterIdle(opts) {
    const isImmediateTimeout = opts.timeoutMs !== undefined && opts.timeoutMs <= 0;
    if (!isImmediateTimeout) {
        await waitForAgentIdleBestEffort(opts.agent, opts.timeoutMs ?? DEFAULT_WAIT_FOR_IDLE_TIMEOUT_MS);
    }
    opts.sessionManager?.flushPendingToolResults?.();
}
