/** Raised when a config write loses an optimistic snapshot race. */
export class ConfigMutationConflictError extends Error {
    retryable;
    constructor(message, params = {}) {
        super(message);
        this.name = "ConfigMutationConflictError";
        this.retryable = params.retryable ?? true;
    }
}
