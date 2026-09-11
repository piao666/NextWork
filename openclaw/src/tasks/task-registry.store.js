// Stores task registry records in memory and bridges persistence runtime hooks.
import { closeTaskRegistryDatabase, deleteTaskAndDeliveryStateFromSqlite, deleteTaskDeliveryStateFromSqlite, deleteTaskRegistryRecordFromSqlite, loadTaskRegistryStateFromSqlite, listTaskRegistryRecordsByOwnerKeyFromSqlite, saveTaskRegistryStateToSqlite, upsertTaskWithDeliveryStateToSqlite, upsertTaskDeliveryStateToSqlite, upsertTaskRegistryRecordToSqlite, } from "./task-registry.store.sqlite.js";
const defaultTaskRegistryStore = {
    loadSnapshot: loadTaskRegistryStateFromSqlite,
    saveSnapshot: saveTaskRegistryStateToSqlite,
    listTasksForOwnerKey: listTaskRegistryRecordsByOwnerKeyFromSqlite,
    upsertTaskWithDeliveryState: upsertTaskWithDeliveryStateToSqlite,
    upsertTask: upsertTaskRegistryRecordToSqlite,
    deleteTaskWithDeliveryState: deleteTaskAndDeliveryStateFromSqlite,
    deleteTask: deleteTaskRegistryRecordFromSqlite,
    upsertDeliveryState: upsertTaskDeliveryStateToSqlite,
    deleteDeliveryState: deleteTaskDeliveryStateFromSqlite,
    close: closeTaskRegistryDatabase,
};
let configuredTaskRegistryStore = defaultTaskRegistryStore;
let configuredTaskRegistryObservers = null;
export function getTaskRegistryStore() {
    return configuredTaskRegistryStore;
}
export function getTaskRegistryObservers() {
    return configuredTaskRegistryObservers;
}
export function configureTaskRegistryRuntime(params) {
    if (params.store) {
        configuredTaskRegistryStore = params.store;
    }
    if ("observers" in params) {
        configuredTaskRegistryObservers = params.observers ?? null;
    }
}
export function resetTaskRegistryRuntimeForTests() {
    configuredTaskRegistryStore.close?.();
    configuredTaskRegistryStore = defaultTaskRegistryStore;
    configuredTaskRegistryObservers = null;
}
