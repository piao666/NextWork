const WORKER_SESSION_PLACEMENT_STATES = [
    "local",
    "requested",
    "provisioning",
    "syncing",
    "starting",
    "active",
    "draining",
    "reconciling",
    "reclaimed",
    "failed",
];
const WORKER_SESSION_PLACEMENT_TRANSITIONS = {
    local: ["requested", "failed"],
    requested: ["provisioning", "failed"],
    provisioning: ["syncing", "failed"],
    syncing: ["starting", "failed"],
    starting: ["active", "failed"],
    active: ["draining"],
    draining: ["reconciling"],
    reconciling: ["local", "reclaimed", "failed"],
    reclaimed: ["requested"],
    failed: ["local", "requested"],
};
export function parseWorkerSessionPlacementState(value) {
    if (WORKER_SESSION_PLACEMENT_STATES.includes(value)) {
        return value;
    }
    throw new Error(`Invalid worker session placement state: ${value}`);
}
export function canTransitionWorkerSessionPlacement(from, to) {
    return WORKER_SESSION_PLACEMENT_TRANSITIONS[from].includes(to);
}
