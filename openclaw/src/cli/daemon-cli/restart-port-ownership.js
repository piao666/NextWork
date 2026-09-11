export function hasListenerAttributionGap(portUsage) {
    // lsof/netstat may report a busy port without a PID; keep that distinct from a free port.
    if (portUsage.status !== "busy" || portUsage.listeners.length > 0) {
        return false;
    }
    if (portUsage.errors?.length) {
        return true;
    }
    return portUsage.hints.some((hint) => hint.includes("process details are unavailable"));
}
export function listenerOwnedByRuntimePid(params) {
    return params.listener.pid === params.runtimePid || params.listener.ppid === params.runtimePid;
}
export function allListenersOwnedByRuntimePid(listeners, runtimePid) {
    return (listeners.length > 0 &&
        listeners.every((listener) => listenerOwnedByRuntimePid({ listener, runtimePid })));
}
