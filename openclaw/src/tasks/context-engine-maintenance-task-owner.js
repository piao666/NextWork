import { resolveGlobalSet } from "../shared/global-singleton.js";
export const CONTEXT_ENGINE_TURN_MAINTENANCE_TASK_KIND = "context_engine_turn_maintenance";
const ACTIVE_CONTEXT_ENGINE_MAINTENANCE_TASK_IDS = Symbol.for("openclaw.contextEngineMaintenanceTaskIds");
function getActiveContextEngineMaintenanceTaskIds() {
    return resolveGlobalSet(ACTIVE_CONTEXT_ENGINE_MAINTENANCE_TASK_IDS, "close-only");
}
export function isContextEngineTurnMaintenanceTask(task) {
    return task.runtime === "acp" && task.taskKind === CONTEXT_ENGINE_TURN_MAINTENANCE_TASK_KIND;
}
export function registerContextEngineMaintenanceTaskOwner(taskId) {
    const activeTaskIds = getActiveContextEngineMaintenanceTaskIds();
    activeTaskIds.add(taskId);
    return () => activeTaskIds.delete(taskId);
}
export function isContextEngineMaintenanceTaskOwnerActive(taskId) {
    return getActiveContextEngineMaintenanceTaskIds().has(taskId);
}
