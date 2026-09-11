import { formatErrorMessage } from "../infra/errors.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "../infra/kysely-sync.js";
import { openOpenClawStateDatabase, runOpenClawStateWriteTransaction, } from "../state/openclaw-state-db.js";
import { OpenClawStateOwnershipError } from "../state/openclaw-state-ownership.js";
function resolveConfigHealthStateEnv(deps) {
    if (deps.env.OPENCLAW_HOME || deps.env.HOME || deps.env.USERPROFILE || deps.env.PREFIX) {
        return deps.env;
    }
    return { ...deps.env, HOME: deps.homedir() };
}
function parseConfigHealthFingerprint(value) {
    if (!value) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === "object" ? parsed : undefined;
    }
    catch {
        return undefined;
    }
}
function stringifyConfigHealthFingerprint(value) {
    return value ? JSON.stringify(value) : null;
}
export function readConfigHealthStateFromStore(deps) {
    try {
        const database = openOpenClawStateDatabase({ env: resolveConfigHealthStateEnv(deps) });
        const healthDb = getNodeSqliteKysely(database.db);
        const rows = executeSqliteQuerySync(database.db, healthDb
            .selectFrom("config_health_entries")
            .select([
            "config_path",
            "last_known_good_json",
            "last_promoted_good_json",
            "last_observed_suspicious_signature",
        ])
            .orderBy("config_path", "asc")).rows;
        return {
            entries: Object.fromEntries(rows.map((row) => [
                row.config_path,
                {
                    lastKnownGood: parseConfigHealthFingerprint(row.last_known_good_json),
                    lastPromotedGood: parseConfigHealthFingerprint(row.last_promoted_good_json),
                    lastObservedSuspiciousSignature: row.last_observed_suspicious_signature,
                },
            ])),
        };
    }
    catch (error) {
        if (error instanceof OpenClawStateOwnershipError) {
            throw error;
        }
        return {};
    }
}
export function writeConfigHealthStateToStore(deps, state) {
    try {
        const entries = Object.entries(state.entries ?? {});
        if (entries.length === 0) {
            return;
        }
        const updatedAtMs = Date.now();
        runOpenClawStateWriteTransaction(({ db }) => {
            const healthDb = getNodeSqliteKysely(db);
            executeSqliteQuerySync(db, healthDb
                .insertInto("config_health_entries")
                .values(entries.map(([configPath, entry]) => ({
                config_path: configPath,
                last_known_good_json: stringifyConfigHealthFingerprint(entry.lastKnownGood),
                last_promoted_good_json: stringifyConfigHealthFingerprint(entry.lastPromotedGood),
                last_observed_suspicious_signature: entry.lastObservedSuspiciousSignature ?? null,
                updated_at_ms: updatedAtMs,
            })))
                .onConflict((conflict) => conflict.column("config_path").doUpdateSet({
                last_known_good_json: (eb) => eb.ref("excluded.last_known_good_json"),
                last_promoted_good_json: (eb) => eb.ref("excluded.last_promoted_good_json"),
                last_observed_suspicious_signature: (eb) => eb.ref("excluded.last_observed_suspicious_signature"),
                updated_at_ms: (eb) => eb.ref("excluded.updated_at_ms"),
            })));
        }, { env: resolveConfigHealthStateEnv(deps) });
    }
    catch (error) {
        if (error instanceof OpenClawStateOwnershipError) {
            throw error;
        }
        deps.logger.warn(`Config health-state write failed: ${formatErrorMessage(error)}`);
    }
}
