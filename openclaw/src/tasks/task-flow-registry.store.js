// Stores managed task-flow records in memory and notifies registry observers.
import { closeTaskFlowRegistryDatabase, deleteTaskFlowRegistryRecordFromSqlite, loadTaskFlowRegistryStateFromSqlite, saveTaskFlowRegistryStateToSqlite, upsertTaskFlowRegistryRecordToSqlite, } from "./task-flow-registry.store.sqlite.js";
const defaultFlowRegistryStore = {
    loadSnapshot: loadTaskFlowRegistryStateFromSqlite,
    saveSnapshot: saveTaskFlowRegistryStateToSqlite,
    upsertFlow: upsertTaskFlowRegistryRecordToSqlite,
    deleteFlow: deleteTaskFlowRegistryRecordFromSqlite,
    close: closeTaskFlowRegistryDatabase,
};
let configuredFlowRegistryStore = defaultFlowRegistryStore;
let configuredFlowRegistryObservers = null;
export function getTaskFlowRegistryStore() {
    return configuredFlowRegistryStore;
}
export function getTaskFlowRegistryObservers() {
    return configuredFlowRegistryObservers;
}
function configureTaskFlowRegistryRuntime(params) {
    if (params.store) {
        configuredFlowRegistryStore = params.store;
    }
    if ("observers" in params) {
        configuredFlowRegistryObservers = params.observers ?? null;
    }
}
export function resetTaskFlowRegistryRuntimeForTests() {
    configuredFlowRegistryStore.close?.();
    configuredFlowRegistryStore = defaultFlowRegistryStore;
    configuredFlowRegistryObservers = null;
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.taskFlowRegistryStoreTestApi")] = { configureTaskFlowRegistryRuntime };
}
