const TRANSITIONS = {
    requested: ["provisioning", "failed"],
    provisioning: ["bootstrapping", "ready", "draining", "failed"],
    bootstrapping: ["ready", "draining", "orphaned"],
    ready: ["bootstrapping", "attached", "idle", "draining", "orphaned"],
    attached: ["idle", "draining", "orphaned"],
    idle: ["bootstrapping", "attached", "draining", "orphaned"],
    draining: ["destroying", "orphaned"],
    destroying: ["destroyed", "failed", "orphaned"],
    destroyed: [],
    failed: [],
    orphaned: [],
};
export function parseWorkerEnvironmentState(value) {
    if (typeof value !== "string" || !Object.hasOwn(TRANSITIONS, value)) {
        throw new Error(`Invalid persisted worker environment state: ${String(value)}`);
    }
    return value;
}
export function canTransitionWorkerEnvironment(from, to) {
    return TRANSITIONS[from].some((candidate) => candidate === to);
}
export function workerEnvironmentStateRequiresLease(state) {
    return state !== "requested" && state !== "provisioning" && state !== "failed";
}
