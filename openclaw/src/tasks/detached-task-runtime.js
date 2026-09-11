// Provides the runtime adapter for detached task execution.
import { createSubsystemLogger } from "../logging/subsystem.js";
import { getRegisteredDetachedTaskLifecycleRuntime } from "./detached-task-runtime-state.js";
import { cancelTaskById as cancelDetachedTaskRunByIdInCore } from "./runtime-internal.js";
import { completeTaskRunByRunIdCore, createQueuedTaskRunCore, createRunningTaskRunCore, failTaskRunByRunIdCore, finalizeTaskRunByRunIdCore, recordTaskRunProgressByRunIdCore, setDetachedTaskDeliveryStatusByRunIdCore, startTaskRunByRunIdCore, } from "./task-executor.js";
import { findTaskByRunIdForStatus, listTasksForSessionKeyForStatus } from "./task-status-access.js";
const log = createSubsystemLogger("tasks/detached-runtime");
const DETACHED_TASK_RECOVERY_WARN_MS = 5000;
function taskMatchesFindScope(task, params) {
    return (task.runtime === params.runtime &&
        task.childSessionKey === params.sessionKey &&
        task.createdAt >= params.createdAtOrAfter &&
        (params.createdBefore === undefined || task.createdAt < params.createdBefore));
}
function taskMatchesFindIdentity(task, params) {
    return task.runtime === params.runtime && task.childSessionKey === params.sessionKey;
}
function findCoreTaskRun(params) {
    const direct = findTaskByRunIdForStatus(params.runId);
    if (direct && taskMatchesFindIdentity(direct, params)) {
        return direct;
    }
    if (params.allowSessionFallback !== true) {
        return undefined;
    }
    return listTasksForSessionKeyForStatus(params.sessionKey).find((task) => taskMatchesFindScope(task, params));
}
// Default runtime keeps detached task APIs usable before plugins install custom lifecycle hooks.
const DEFAULT_DETACHED_TASK_LIFECYCLE_RUNTIME = {
    createQueuedTaskRun: createQueuedTaskRunCore,
    createRunningTaskRun: createRunningTaskRunCore,
    startTaskRunByRunId: startTaskRunByRunIdCore,
    recordTaskRunProgressByRunId: recordTaskRunProgressByRunIdCore,
    finalizeTaskRunByRunId: finalizeTaskRunByRunIdCore,
    completeTaskRunByRunId: completeTaskRunByRunIdCore,
    failTaskRunByRunId: failTaskRunByRunIdCore,
    setDetachedTaskDeliveryStatusByRunId: setDetachedTaskDeliveryStatusByRunIdCore,
    findTaskRun: findCoreTaskRun,
    cancelDetachedTaskRunById: cancelDetachedTaskRunByIdInCore,
};
export function getDetachedTaskLifecycleRuntime() {
    return getRegisteredDetachedTaskLifecycleRuntime() ?? DEFAULT_DETACHED_TASK_LIFECYCLE_RUNTIME;
}
export function createQueuedTaskRun(...args) {
    return getDetachedTaskLifecycleRuntime().createQueuedTaskRun(...args);
}
export function createRunningTaskRun(...args) {
    return getDetachedTaskLifecycleRuntime().createRunningTaskRun(...args);
}
export function startTaskRunByRunId(...args) {
    return getDetachedTaskLifecycleRuntime().startTaskRunByRunId(...args);
}
export function recordTaskRunProgressByRunId(...args) {
    return getDetachedTaskLifecycleRuntime().recordTaskRunProgressByRunId(...args);
}
export function finalizeTaskRunByRunId(params) {
    const runtime = getDetachedTaskLifecycleRuntime();
    if (runtime.finalizeTaskRunByRunId) {
        return runtime.finalizeTaskRunByRunId(params);
    }
    if (params.status === "succeeded") {
        return runtime.completeTaskRunByRunId(params);
    }
    return runtime.failTaskRunByRunId({
        ...params,
        status: params.status,
    });
}
export function completeTaskRunByRunId(...args) {
    return getDetachedTaskLifecycleRuntime().completeTaskRunByRunId(...args);
}
export function failTaskRunByRunId(...args) {
    return getDetachedTaskLifecycleRuntime().failTaskRunByRunId(...args);
}
export function setDetachedTaskDeliveryStatusByRunId(...args) {
    return getDetachedTaskLifecycleRuntime().setDetachedTaskDeliveryStatusByRunId(...args);
}
export function findDetachedTaskRun(params) {
    const runtime = getDetachedTaskLifecycleRuntime();
    if (runtime.findTaskRun) {
        try {
            return { lookup: "available", task: runtime.findTaskRun(params) };
        }
        catch (error) {
            log.warn("Detached task lookup failed", {
                runtime: params.runtime,
                runId: params.runId,
                error,
            });
            return { lookup: "unavailable" };
        }
    }
    const coreTask = findCoreTaskRun(params);
    // Older custom runtimes may mirror records into core. When they do not, an
    // empty fallback cannot prove that the runtime-owned task is absent.
    return coreTask ? { lookup: "available", task: coreTask } : { lookup: "unavailable" };
}
export async function tryRecoverTaskBeforeMarkLost(params) {
    const hook = getDetachedTaskLifecycleRuntime().tryRecoverTaskBeforeMarkLost;
    if (!hook) {
        return { recovered: false };
    }
    const startedAt = Date.now();
    try {
        // Recovery hooks are best-effort; invalid/slow/failing hooks must not block mark-lost cleanup.
        const result = await hook(params);
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= DETACHED_TASK_RECOVERY_WARN_MS) {
            log.warn("Detached task recovery hook was slow", {
                taskId: params.taskId,
                runtime: params.runtime,
                elapsedMs,
            });
        }
        if (result && typeof result.recovered === "boolean") {
            return result;
        }
        log.warn("Detached task recovery hook returned invalid result, proceeding with markTaskLost", {
            taskId: params.taskId,
            runtime: params.runtime,
            result,
        });
        return { recovered: false };
    }
    catch (err) {
        log.warn("Detached task recovery hook threw, proceeding with markTaskLost", {
            taskId: params.taskId,
            runtime: params.runtime,
            elapsedMs: Date.now() - startedAt,
            error: err,
        });
        return { recovered: false };
    }
}
