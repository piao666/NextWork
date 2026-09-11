// One entry per configured agent, keyed by agentId. Populated by the provider
// auth warm path; consulted by hasAuthForModelProvider on every model-listing call.
let currentProviderAuthStates = null;
// Generation counter guards against an in-flight warm publishing stale state
// after a subsequent warm or clear has invalidated it.
let currentProviderAuthStateGeneration = 0;
let currentProviderAuthWarmWorker;
export function getCurrentProviderAuthStates() {
    return currentProviderAuthStates;
}
export function claimCurrentProviderAuthStateGeneration() {
    currentProviderAuthStateGeneration += 1;
    return currentProviderAuthStateGeneration;
}
export function isCurrentProviderAuthStateGeneration(generation) {
    return generation === currentProviderAuthStateGeneration;
}
export function setCurrentProviderAuthWarmWorker(handle) {
    currentProviderAuthWarmWorker = handle;
}
export function clearCurrentProviderAuthWarmWorker(handle) {
    if (currentProviderAuthWarmWorker === handle) {
        currentProviderAuthWarmWorker = undefined;
    }
}
export function cancelCurrentProviderAuthWarmWorker() {
    const current = currentProviderAuthWarmWorker;
    if (!current) {
        return;
    }
    current.cancelled = true;
    currentProviderAuthWarmWorker = undefined;
    void current.worker.terminate();
}
export function clearCurrentProviderAuthState() {
    currentProviderAuthStates = null;
    claimCurrentProviderAuthStateGeneration();
    cancelCurrentProviderAuthWarmWorker();
}
export function publishProviderAuthWarmSnapshot(snapshot) {
    currentProviderAuthStates = new Map(snapshot.agents.map((state) => [
        state.agentId,
        {
            agentId: state.agentId,
            configFingerprint: state.configFingerprint,
            providers: new Map(state.providers),
        },
    ]));
}
