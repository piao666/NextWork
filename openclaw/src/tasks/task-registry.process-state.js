const TASK_REGISTRY_PROCESS_STATE_KEY = Symbol.for("openclaw.taskRegistry.state");
/** Returns the singleton in-process task registry state. */
export function getTaskRegistryProcessState() {
    const globalState = globalThis;
    globalState[TASK_REGISTRY_PROCESS_STATE_KEY] ??= {
        tasks: new Map(),
        taskDeliveryStates: new Map(),
        taskIdsByRunId: new Map(),
        taskIdsByOwnerKey: new Map(),
        taskIdsByParentFlowId: new Map(),
        taskIdsByRelatedSessionKey: new Map(),
        tasksWithPendingDelivery: new Set(),
        taskActivityByTaskId: new Map(),
    };
    return globalState[TASK_REGISTRY_PROCESS_STATE_KEY];
}
