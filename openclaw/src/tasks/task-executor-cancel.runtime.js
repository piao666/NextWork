import { formatErrorMessage } from "../infra/errors.js";
import { getRegisteredDetachedTaskLifecycleRuntime } from "./detached-task-runtime-state.js";
import { assertTaskCancellationReadyById, cancelTaskById, getTaskById, } from "./runtime-internal.js";
export async function cancelDetachedTaskRunByIdCore(params) {
    const task = getTaskById(params.taskId);
    const registeredRuntime = getRegisteredDetachedTaskLifecycleRuntime();
    if (!task) {
        if (registeredRuntime) {
            const cancelled = await registeredRuntime.cancelDetachedTaskRunById(params);
            if (cancelled.found) {
                return cancelled;
            }
        }
        return cancelTaskById(params);
    }
    try {
        assertTaskCancellationReadyById(task.taskId);
    }
    catch (error) {
        return {
            found: true,
            cancelled: false,
            reason: formatErrorMessage(error),
            task,
        };
    }
    if (registeredRuntime) {
        const cancelled = await registeredRuntime.cancelDetachedTaskRunById(params);
        if (cancelled.found) {
            return cancelled;
        }
    }
    return cancelTaskById(params);
}
