import { getActiveGatewayRootWorkCount } from "../process/gateway-work-admission.js";
import { scheduleGatewayIdleTask } from "./server-idle-task.js";
const CONTEXT_CACHE_PREWARM_START_DELAY_MS = 5000;
const CONTEXT_CACHE_PREWARM_RETRY_DELAY_MS = 250;
export function scheduleContextCachePrewarm(params) {
    let stopped = false;
    const warm = async () => {
        if (stopped) {
            return;
        }
        const { prewarmContextWindowCacheAfterReady } = await import("../agents/context.js");
        if (!stopped) {
            await prewarmContextWindowCacheAfterReady({
                config: params.getConfig(),
                isCancelled: () => stopped,
            });
        }
    };
    // Source-backed provider discovery can consume the main thread. Give
    // readiness probes and immediate client work a clean event-loop window.
    const idleTask = scheduleGatewayIdleTask({
        delayMs: CONTEXT_CACHE_PREWARM_START_DELAY_MS,
        retryDelayMs: CONTEXT_CACHE_PREWARM_RETRY_DELAY_MS,
        isClosing: () => stopped,
        isBusy: () => getActiveGatewayRootWorkCount({ excludeCurrent: true }) > 0,
        run: () => params.startupTrace
            ? params.startupTrace.measure("post-ready.context-window-cache", warm)
            : warm(),
        log: params.log,
        errorMessage: "post-ready.context-window-cache failed after gateway ready",
    });
    return {
        stop: () => {
            stopped = true;
            idleTask.stop();
        },
    };
}
