/** Provision failed after allocation and the provider could not prove cleanup completed. */
class WorkerProvisionCleanupError extends AggregateError {
    provisionError;
    cleanupError;
    code = "cleanup_indeterminate";
    leaseId;
    constructor(leaseId, provisionError, cleanupError) {
        super([provisionError, cleanupError], "Worker provision failed after allocation and cleanup is indeterminate", { cause: provisionError });
        this.provisionError = provisionError;
        this.cleanupError = cleanupError;
        this.name = "WorkerProvisionCleanupError";
        this.leaseId = leaseId.trim();
        if (!this.leaseId) {
            throw new TypeError("Worker provision cleanup lease id must be non-empty");
        }
    }
}
/** Permanent provider rejection recorded as a terminal worker failure. */
export class WorkerProviderError extends Error {
    code = "invalid_profile";
    constructor(message) {
        super(message);
        this.name = "WorkerProviderError";
    }
    static cleanupIndeterminate(leaseId, provisionError, cleanupError) {
        return new WorkerProvisionCleanupError(leaseId, provisionError, cleanupError);
    }
    static isCleanupIndeterminate(error) {
        return error instanceof WorkerProvisionCleanupError;
    }
}
