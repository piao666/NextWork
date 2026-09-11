/** Creates a cancellable keepalive loop for channel typing indicators. */
export function createTypingKeepaliveLoop(params) {
    let timer;
    let tickInFlight = false;
    const tick = async () => {
        if (tickInFlight) {
            return;
        }
        // Avoid overlapping typing updates when a channel API call stalls past the interval.
        tickInFlight = true;
        try {
            await params.onTick();
        }
        finally {
            tickInFlight = false;
        }
    };
    const start = () => {
        if (params.intervalMs <= 0 || timer) {
            return;
        }
        timer = setInterval(() => {
            void tick();
        }, params.intervalMs);
        timer.unref?.();
    };
    const stop = () => {
        if (!timer) {
            return;
        }
        clearInterval(timer);
        timer = undefined;
        tickInFlight = false;
    };
    const isRunning = () => timer !== undefined;
    return {
        tick,
        start,
        stop,
        isRunning,
    };
}
