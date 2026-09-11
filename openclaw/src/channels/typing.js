// Typing indicator lifecycle controller for reply dispatchers.
import { parseFiniteNumber, resolveTimerTimeoutMs, } from "@openclaw/normalization-core/number-coercion";
import { createTypingKeepaliveLoop } from "./typing-lifecycle.js";
import { createTypingStartGuard } from "./typing-start-guard.js";
const DEFAULT_MAX_CONSECUTIVE_TYPING_FAILURES = 2;
function resolvePositiveIntegerOption(value, fallback) {
    const parsed = parseFiniteNumber(value);
    return parsed === undefined || parsed <= 0 ? fallback : Math.max(1, Math.floor(parsed));
}
function resolveKeepaliveIntervalMs(value) {
    return resolveTimerTimeoutMs(value, 3000, 0);
}
function resolveDurationMsOption(value, fallback) {
    return resolveTimerTimeoutMs(value, fallback, 0);
}
export function createTypingCallbacks(params) {
    const stop = params.stop;
    const keepaliveIntervalMs = resolveKeepaliveIntervalMs(params.keepaliveIntervalMs);
    const maxConsecutiveFailures = resolvePositiveIntegerOption(params.maxConsecutiveFailures, DEFAULT_MAX_CONSECUTIVE_TYPING_FAILURES);
    const maxDurationMs = resolveDurationMsOption(params.maxDurationMs, 60000);
    let stopSent = false;
    let closed = false;
    let ttlTimer;
    const startGuard = createTypingStartGuard({
        isSealed: () => closed,
        onStartError: params.onStartError,
        maxConsecutiveFailures,
        onTrip: () => {
            keepaliveLoop.stop();
        },
    });
    // Explicit refreshes and keepalive ticks share this gate so one stalled
    // provider request cannot fan out into unbounded concurrent starts.
    let startInFlight;
    const fireStart = async () => {
        const pending = (startInFlight ??= startGuard.run(() => params.start()));
        try {
            await pending;
        }
        finally {
            if (startInFlight === pending) {
                startInFlight = undefined;
            }
        }
    };
    const keepaliveLoop = createTypingKeepaliveLoop({
        intervalMs: keepaliveIntervalMs,
        onTick: fireStart,
    });
    const startTtlTimer = () => {
        if (maxDurationMs <= 0) {
            return;
        }
        clearTtlTimer();
        ttlTimer = setTimeout(() => {
            if (!closed) {
                console.warn(`[typing] TTL exceeded (${maxDurationMs}ms), auto-stopping typing indicator`);
                fireStop();
            }
        }, maxDurationMs);
        ttlTimer.unref?.();
    };
    const clearTtlTimer = () => {
        if (ttlTimer) {
            clearTimeout(ttlTimer);
            ttlTimer = undefined;
        }
    };
    const onReplyStart = async () => {
        if (closed) {
            return;
        }
        stopSent = false;
        startGuard.reset();
        clearTtlTimer();
        const startPromise = fireStart();
        void startPromise.then(() => {
            if (closed || startGuard.isTripped()) {
                return;
            }
            // Core can refresh an active reply independently of this channel loop.
            // Restarting the interval here shifts its deadline and can outlive a
            // provider's visible typing window between consecutive renewals.
            keepaliveLoop.start();
            startTtlTimer();
        });
        await Promise.resolve();
    };
    const fireStop = () => {
        closed = true;
        keepaliveLoop.stop();
        clearTtlTimer();
        if (!stop || stopSent) {
            return;
        }
        stopSent = true;
        void stop().catch((err) => (params.onStopError ?? params.onStartError)(err));
    };
    return { onReplyStart, onIdle: fireStop, onCleanup: fireStop };
}
