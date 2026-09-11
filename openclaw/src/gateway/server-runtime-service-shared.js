/** Creates a heartbeat runner placeholder for minimal/test gateway service state. */
export function createNoopHeartbeatRunner() {
    return {
        stop: () => { },
        updateConfig: (_cfg) => { },
    };
}
