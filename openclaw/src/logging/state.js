const LOGGING_STATE_KEY = Symbol.for("openclaw.loggingState");
export const APPLIED_LOGGING_CONFIG_UNOWNED = "unowned";
function createUnownedAppliedLoggingConfig() {
    return APPLIED_LOGGING_CONFIG_UNOWNED;
}
function createLoggingState() {
    return {
        generation: 0,
        appliedConfig: createUnownedAppliedLoggingConfig(),
        cachedLogger: null,
        cachedSettings: null,
        cachedConsoleSettings: null,
        overrideSettings: null,
        invalidEnvLogLevelValue: null,
        consolePatched: false,
        forceConsoleToStderr: false,
        earlyConsoleRoutingRestore: null,
        consoleTimestampPrefix: false,
        consoleSubsystemFilter: null,
        streamErrorHandlersInstalled: false,
        rawConsole: null,
    };
}
const globalStore = globalThis;
// Test runners can reload modules without creating a new process. Keep one
// state object so overrides and caches remain coherent across those copies.
export const loggingState = globalStore[LOGGING_STATE_KEY] ?? createLoggingState();
if (!Object.hasOwn(loggingState, "appliedConfig")) {
    loggingState.appliedConfig = APPLIED_LOGGING_CONFIG_UNOWNED;
}
globalStore[LOGGING_STATE_KEY] = loggingState;
