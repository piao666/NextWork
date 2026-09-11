/** Max time allowed for plugin host cleanup hooks before failing shutdown. */
const PLUGIN_HOST_CLEANUP_TIMEOUT_MS = 5000;
/** Runs plugin host cleanup with a bounded timeout and clears the timer afterward. */
export async function withPluginHostCleanupTimeout(hookId, cleanup) {
    let timeout;
    try {
        return await Promise.race([
            Promise.resolve().then(cleanup),
            new Promise((_, reject) => {
                timeout = setTimeout(() => {
                    reject(new Error(`plugin host cleanup timed out: ${hookId}`));
                }, PLUGIN_HOST_CLEANUP_TIMEOUT_MS);
                timeout.unref?.();
            }),
        ]);
    }
    finally {
        if (timeout) {
            clearTimeout(timeout);
        }
    }
}
