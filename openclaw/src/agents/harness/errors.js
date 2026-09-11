/**
 * Agent harness error helpers.
 *
 * Registry and runtime callers use this stable error type to distinguish missing
 * harness selection from ordinary harness execution failures.
 */
/** Error thrown when a requested harness id is not registered. */
export class MissingAgentHarnessError extends Error {
    harnessId;
    constructor(harnessId) {
        super(`Requested agent harness "${harnessId}" is not registered.`);
        this.name = "MissingAgentHarnessError";
        this.harnessId = harnessId;
    }
}
/** Returns whether an error is a missing harness error. */
export function isMissingAgentHarnessError(err) {
    return err instanceof MissingAgentHarnessError;
}
/** A harness lost ownership of the session generation before the attempt could start. */
export class AgentHarnessSessionSupersededError extends Error {
    constructor(message, options) {
        super(message, options);
        this.name = "AgentHarnessSessionSupersededError";
    }
}
/** A model-independent harness preflight failed before an attempt could start. */
export class AgentHarnessPreflightError extends Error {
    /** Opts fallback into skipping only candidates owned by the selected harness. */
    scope;
    constructor(message, options) {
        super(message, options);
        this.name = "AgentHarnessPreflightError";
        this.scope = options?.scope;
    }
}
// The host records the selected harness where the attempt runs. Plugins can opt
// into harness-local fallback, but cannot suppress candidates by naming an owner.
const agentHarnessPreflightOwners = new WeakMap();
export function recordAgentHarnessPreflightOwner(error, harnessId) {
    if (isAgentHarnessPreflightError(error) && error.scope === "harness") {
        agentHarnessPreflightOwners.set(error, harnessId);
    }
}
export function resolveAgentHarnessPreflightOwner(error) {
    return isAgentHarnessPreflightError(error) ? agentHarnessPreflightOwners.get(error) : undefined;
}
/** Returns whether fallback would only repeat the same harness preflight failure. */
export function isAgentHarnessPreflightError(err) {
    return err instanceof AgentHarnessPreflightError;
}
