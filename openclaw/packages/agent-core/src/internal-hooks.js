const beforeToolBatchByAgent = new WeakMap();
const toolBatchLifecycleByResult = new WeakMap();
const syncSteeringGetterByCallback = new WeakMap();
const toolExecutionPreparerByTool = new WeakMap();
const toolResultAcknowledgementByValue = new WeakMap();
/** Install OpenClaw-owned loop control without adding a plugin-facing Agent option. */
export function setInternalBeforeToolBatch(agent, hook) {
    if (hook) {
        beforeToolBatchByAgent.set(agent, hook);
    }
    else {
        beforeToolBatchByAgent.delete(agent);
    }
}
export function getInternalBeforeToolBatch(agent) {
    return beforeToolBatchByAgent.get(agent);
}
/** Attach scheduler lifecycle ownership without widening the public admission result. */
export function attachInternalToolBatchLifecycle(result, lifecycle) {
    toolBatchLifecycleByResult.set(result, lifecycle);
    return result;
}
export function takeInternalToolBatchLifecycle(result) {
    const lifecycle = toolBatchLifecycleByResult.get(result);
    toolBatchLifecycleByResult.delete(result);
    return lifecycle;
}
/** Attach Agent-owned synchronous draining to the exact public async callback identity. */
export function attachInternalSyncSteeringGetter(callback, syncGetter) {
    syncSteeringGetterByCallback.set(callback, syncGetter);
    return callback;
}
export function getInternalSyncSteeringGetter(callback) {
    return syncSteeringGetterByCallback.get(callback);
}
/** Attach OpenClaw-owned two-phase execution without changing the public AgentTool shape. */
export function attachInternalToolExecutionPreparer(tool, preparer) {
    toolExecutionPreparerByTool.set(tool, preparer);
    return tool;
}
export function getInternalToolExecutionPreparer(tool) {
    return toolExecutionPreparerByTool.get(tool);
}
/** Preserve private execution ownership when an adapter replaces a tool object. */
export function copyInternalToolExecutionPreparer(source, target) {
    const preparer = toolExecutionPreparerByTool.get(source);
    if (preparer) {
        toolExecutionPreparerByTool.set(target, preparer);
    }
    return target;
}
/** Keep a destructive tool-side commit behind the result persistence boundary. */
export function attachInternalToolResultAcknowledgement(value, acknowledge) {
    toolResultAcknowledgementByValue.set(value, acknowledge);
    return value;
}
/** Carry private commit ownership through result transforms and message construction. */
export function copyInternalToolResultAcknowledgement(source, target) {
    const acknowledge = toolResultAcknowledgementByValue.get(source);
    if (acknowledge) {
        toolResultAcknowledgementByValue.set(target, acknowledge);
    }
    return target;
}
/** Commit one tool result after its owning message has attached. */
export function acknowledgeInternalToolResult(value) {
    const acknowledge = toolResultAcknowledgementByValue.get(value);
    if (!acknowledge) {
        return;
    }
    toolResultAcknowledgementByValue.delete(value);
    acknowledge();
}
