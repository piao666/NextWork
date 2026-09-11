import { stableStringify } from "@openclaw/normalization-core";
const LEGACY_CLAW_INSTALL_RECORD_SCHEMA_VERSION = "openclaw.clawInstallRecord.v1";
export const CLAW_INSTALL_RECORD_SCHEMA_VERSION = "openclaw.clawInstallRecord.v2";
export function parseClawInstallRecordSchemaVersion(value) {
    if (value === LEGACY_CLAW_INSTALL_RECORD_SCHEMA_VERSION ||
        value === CLAW_INSTALL_RECORD_SCHEMA_VERSION) {
        return value;
    }
    throw new Error(`Unsupported Claw install record schema ${JSON.stringify(value)}.`);
}
export function upgradeClawInstallSchema(db, agentId, record, expectedRecord, replacement) {
    if (!expectedRecord || stableStringify(record) !== stableStringify(expectedRecord)) {
        throw new Error(`Legacy Claw install record for agent ${JSON.stringify(agentId)} is not an exact resumable attempt.`);
    }
    db /* sqlite-allow-raw: exact legacy retry atomically replaces the consent-bound plan identity. */
        .prepare(`UPDATE claw_installs
          SET schema_version = ?, plan_integrity = ?, agent_config_digest = ?
        WHERE agent_id = ?`)
        .run(CLAW_INSTALL_RECORD_SCHEMA_VERSION, replacement?.planIntegrity ?? record.planIntegrity, replacement?.agentConfigDigest ?? record.agentConfigDigest, agentId);
    return {
        ...record,
        ...replacement,
        schemaVersion: CLAW_INSTALL_RECORD_SCHEMA_VERSION,
    };
}
