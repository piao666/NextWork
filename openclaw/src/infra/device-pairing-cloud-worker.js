import { ensureWorkerEnvironmentNodeEnrollmentSchema } from "../state/openclaw-state-db-schema-additive.js";
import { executeSqliteQuerySync, executeSqliteQueryTakeFirstSync, getNodeSqliteKysely, } from "./kysely-sync.js";
/** Bind one environment-owned setup completion inside the pairing transaction. */
export function bindCloudWorkerSetupCompletion(params) {
    ensureWorkerEnvironmentNodeEnrollmentSchema(params.db);
    const kysely = getNodeSqliteKysely(params.db);
    const environment = executeSqliteQueryTakeFirstSync(params.db, kysely
        .selectFrom("worker_environments")
        .select([
        "environment_id",
        "state",
        "destroy_requested_at_ms",
        "node_device_id",
        "updated_at_ms",
    ])
        .where("node_setup_id", "=", params.completion.setupId));
    if (!environment) {
        throw new Error("Cloud worker setup completion has no owning environment");
    }
    const isFirstProvisioningDevice = environment.state === "provisioning" && environment.node_device_id === null;
    const isSameLiveDevice = environment.node_device_id === params.completion.deviceId &&
        ["provisioning", "bootstrapping", "ready", "idle", "attached"].includes(environment.state);
    if (environment.destroy_requested_at_ms !== null ||
        (!isFirstProvisioningDevice && !isSameLiveDevice)) {
        throw new Error("Cloud worker setup completion owner is no longer pending");
    }
    executeSqliteQuerySync(params.db, kysely
        .updateTable("worker_environments")
        .set({
        node_device_id: params.completion.deviceId,
        updated_at_ms: Math.max(environment.updated_at_ms, params.completion.completedAtMs),
    })
        .where("environment_id", "=", environment.environment_id));
}
