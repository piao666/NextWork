const PLUGIN_API_METHOD_POLICIES = {
    clearRunContext: { phase: "runtime", lateCallable: true },
    emitAgentEvent: { phase: "runtime", lateCallable: true },
    enqueueNextTurnInjection: { phase: "runtime", lateCallable: true },
    getRunContext: { phase: "runtime", lateCallable: true },
    sendSessionAttachment: { phase: "runtime", lateCallable: true },
    scheduleSessionTurn: { phase: "runtime", lateCallable: true },
    setRunContext: { phase: "runtime", lateCallable: true },
    unscheduleSessionTurnsByTag: { phase: "runtime", lateCallable: true },
};
/** Returns lifecycle policy for one plugin API method name. */
function getPluginApiMethodLifecyclePolicy(methodName) {
    return PLUGIN_API_METHOD_POLICIES[methodName];
}
/** True when a plugin API method remains callable after registration. */
export function isLateCallablePluginApiMethod(methodName) {
    return getPluginApiMethodLifecyclePolicy(methodName)?.lateCallable === true;
}
