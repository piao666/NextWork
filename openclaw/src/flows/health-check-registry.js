// Process-local registry populated by core and plugin doctor checks.
const REGISTRY = new Map();
/** Raised when two checks claim the same stable health-check id. */
export class HealthCheckRegistrationError extends Error {
    checkId;
    code = "OC_DOCTOR_DUPLICATE_CHECK";
    constructor(checkId) {
        super(`health check already registered: ${checkId}`);
        this.checkId = checkId;
        this.name = "HealthCheckRegistrationError";
    }
}
/** Registers one health check for doctor lint/fix execution. */
export function registerHealthCheck(check) {
    if (REGISTRY.has(check.id)) {
        throw new HealthCheckRegistrationError(check.id);
    }
    REGISTRY.set(check.id, check);
}
/** Returns registered checks in insertion order for deterministic doctor output. */
export function listHealthChecks() {
    return [...REGISTRY.values()];
}
/** Returns registered extension checks after rejecting any reserved core doctor id claims. */
export function listExtensionHealthChecksForDoctor(coreChecks) {
    const coreIds = new Set(coreChecks.map((check) => check.id));
    const registeredChecks = listHealthChecks();
    for (const check of registeredChecks) {
        if (check.id.startsWith("core/doctor/") || coreIds.has(check.id)) {
            throw new HealthCheckRegistrationError(check.id);
        }
    }
    return registeredChecks.filter((check) => check.kind !== "core");
}
/** Looks up a registered health check by its stable id. */
export function getHealthCheck(id) {
    return REGISTRY.get(id);
}
/** Clears the process-local registry for isolated tests. */
export function clearHealthChecksForTest() {
    REGISTRY.clear();
}
