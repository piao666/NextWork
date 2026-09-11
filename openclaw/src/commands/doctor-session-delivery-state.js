import { rewriteDoctorSessionEntries, scanDoctorSessionEntriesTolerant, } from "../config/sessions/session-accessor.js";
import { stripRuntimeOnlySessionSkillsFields } from "../config/sessions/store-entry-shape.js";
import { normalizeLegacySessionEntryDelivery } from "../infra/state-migrations.legacy-session-store.js";
import { closeOpenClawAgentDatabaseByPath, isOpenClawAgentDatabaseOpen, } from "../state/openclaw-agent-db.js";
import { runDoctorAgentDatabaseOperation } from "./doctor-agent-database-operation.js";
import { listExistingAgentDatabaseTargets } from "./doctor-session-sqlite-readers.js";
/** Scan or rewrite legacy delivery fields inside existing session row JSON. */
export function repairCanonicalSessionDeliveryStates(params) {
    return repairCanonicalSessionEntries({
        ...params,
        transform: normalizeLegacySessionEntryDelivery,
        updateDeliveryProjection: true,
    });
}
/** Removes runtime-only skill catalogs from previously persisted session rows. */
export function repairCanonicalSessionResolvedSkills(params) {
    return repairCanonicalSessionEntries({
        ...params,
        transform: stripRuntimeOnlySessionSkillsFields,
        updateDeliveryProjection: false,
    });
}
export function repairCanonicalSessionEntries(params) {
    const targets = listExistingAgentDatabaseTargets(params.cfg, params.env);
    let found = 0;
    let repaired = 0;
    for (const target of targets) {
        const sessionKeys = [];
        const operation = runDoctorAgentDatabaseOperation({
            agentId: target.agentId,
            path: target.sqlitePath,
            run: () => {
                scanDoctorSessionEntriesTolerant({ agentId: target.agentId, env: params.env, storePath: target.storePath }, ({ entry, recoveredFromProjections, sessionKey }) => {
                    if (!recoveredFromProjections &&
                        params.transform(entry, sessionKey, "scan") !== entry) {
                        sessionKeys.push(sessionKey);
                    }
                });
                return sessionKeys.length;
            },
        });
        if (!operation.ok) {
            continue;
        }
        found += operation.value;
        if (!params.apply || operation.value === 0) {
            continue;
        }
        const wasOpen = isOpenClawAgentDatabaseOpen(target.sqlitePath);
        try {
            repaired += rewriteDoctorSessionEntries({
                scope: { agentId: target.agentId, env: params.env, storePath: target.storePath },
                sessionKeys,
                transform: (entry, sessionKey) => params.transform(entry, sessionKey, "repair"),
                updateDeliveryProjection: params.updateDeliveryProjection,
            });
        }
        finally {
            if (!wasOpen) {
                closeOpenClawAgentDatabaseByPath(target.sqlitePath);
            }
        }
    }
    return { found, repaired, scannedStores: targets.length };
}
