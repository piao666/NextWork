import fs from "node:fs";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { shortenHomePath } from "../../utils.js";
import { listLegacyAuthProfileSources, resolveLegacyAuthProfileSourceCandidates, } from "./legacy-source-files.js";
import { resolveSharedAuthStorePath } from "./path-resolve.js";
import { resolveSharedMainAuthAgentDir } from "./shared-main-dir.js";
import { inspectPersistedAuthProfileStoreRaw, inspectPersistedSharedAuthProfileStoreRaw, resolveAuthProfileDatabasePath, } from "./sqlite.js";
export { listLegacyAuthProfileArchives, listLegacyAuthProfileSources, resolveLegacyOAuthPath, } from "./legacy-source-files.js";
const AUTH_PROFILE_MIGRATION_REQUIRED_CODE = "AUTH_PROFILE_MIGRATION_REQUIRED";
const AUTH_PROFILE_MIGRATION_COMMAND = "openclaw doctor --fix";
const log = createSubsystemLogger("auth-profiles/persistence");
function isCredentialSource(source) {
    return source.kind !== "auth-state";
}
function resolveAuthProfileOwnerPath(agentDir, env) {
    return agentDir ? resolveAuthProfileDatabasePath(agentDir) : resolveSharedAuthStorePath(env);
}
export function hasLegacyAuthProfileCredentialSource(agentDir) {
    return listLegacyAuthProfileSources({ agentDir }).some(isCredentialSource);
}
/**
 * True when the canonical SQLite store already holds credentials for this owner.
 * A retired JSON file sitting next to a populated store is leftover bytes Doctor
 * has not archived yet, not unmigrated credentials: failing runtime closed there
 * would strand a working store over a file nothing reads.
 */
function hasMigratedAuthProfileCredentials(agentDir, env) {
    let inspection;
    try {
        inspection =
            !agentDir && env
                ? inspectPersistedSharedAuthProfileStoreRaw(env)
                : inspectPersistedAuthProfileStoreRaw(agentDir);
    }
    catch {
        // An unreadable store is handled by its own canonical error; treat it as
        // "cannot serve credentials" so the legacy source stays fail-closed.
        return false;
    }
    if (inspection.status !== "readable") {
        return false;
    }
    const profiles = isRecord(inspection.raw) ? inspection.raw.profiles : undefined;
    return isRecord(profiles) && Object.keys(profiles).length > 0;
}
function listStartupLegacyAuthProfileSources(params) {
    const sharedMainDir = resolveSharedMainAuthAgentDir(params.env);
    return [...new Set([...params.agentDirs, sharedMainDir])].map((agentDir) => {
        const sources = listLegacyAuthProfileSources({ agentDir, env: params.env });
        const credentialSources = sources.filter(isCredentialSource);
        return {
            agentDir,
            sources,
            unmigratedCredentialSources: credentialSources.length > 0 && hasMigratedAuthProfileCredentials(agentDir)
                ? []
                : credentialSources,
        };
    });
}
export function hasLegacyAuthProfileSourcesForStartup(params) {
    let detected = false;
    for (const { agentDir, sources, unmigratedCredentialSources, } of listStartupLegacyAuthProfileSources(params)) {
        detected ||= sources.length > 0;
        if (unmigratedCredentialSources.length > 0) {
            markAuthProfileMigrationRequired(agentDir, new AuthProfileMigrationRequiredError({ agentDir, sources: unmigratedCredentialSources }));
        }
    }
    return detected;
}
export class AuthProfileMigrationRequiredError extends Error {
    code = AUTH_PROFILE_MIGRATION_REQUIRED_CODE;
    action = AUTH_PROFILE_MIGRATION_COMMAND;
    ownerId;
    sourceKinds;
    constructor(params) {
        const ownerId = shortenHomePath(params.databasePath ?? resolveAuthProfileOwnerPath(params.agentDir, params.env));
        const sourceKinds = [...new Set(params.sources.map((source) => source.kind))].toSorted();
        super(`Auth profile store ${ownerId} requires legacy credential migration; run ${AUTH_PROFILE_MIGRATION_COMMAND}.`);
        this.name = "AuthProfileMigrationRequiredError";
        this.ownerId = ownerId;
        this.sourceKinds = sourceKinds;
    }
}
export class AuthProfileStoreUnreadableError extends Error {
    code = "AUTH_PROFILE_STORE_UNREADABLE";
    action = AUTH_PROFILE_MIGRATION_COMMAND;
    constructor(databasePath) {
        super(`Auth profile store ${shortenHomePath(databasePath)} is unreadable; run ${AUTH_PROFILE_MIGRATION_COMMAND}.`);
        this.name = "AuthProfileStoreUnreadableError";
    }
}
const migrationRequiredByDatabase = new Map();
const warnedLegacySourceDatabases = new Set();
export function warnLegacyAuthProfileSourcesIgnored(params) {
    if (params.sources.length === 0) {
        return;
    }
    const databasePath = params.databasePath ?? resolveAuthProfileOwnerPath(params.agentDir, params.env);
    if (warnedLegacySourceDatabases.has(databasePath)) {
        return;
    }
    warnedLegacySourceDatabases.add(databasePath);
    log.warn("retired auth profile files are ignored by runtime; run Doctor to archive them", {
        code: AUTH_PROFILE_MIGRATION_REQUIRED_CODE,
        ownerId: shortenHomePath(databasePath),
        sourceKinds: [...new Set(params.sources.map((source) => source.kind))].toSorted(),
        action: AUTH_PROFILE_MIGRATION_COMMAND,
    });
}
export function markAuthProfileMigrationRequired(agentDir, error, env) {
    const databasePath = resolveAuthProfileOwnerPath(agentDir, env);
    migrationRequiredByDatabase.set(databasePath, error);
}
export function clearAuthProfileMigrationRequired(agentDir, env) {
    const databasePath = resolveAuthProfileOwnerPath(agentDir, env);
    migrationRequiredByDatabase.delete(databasePath);
}
/** Publication must honor a recorded refusal without rediscovering an ambient owner. */
export function assertAuthProfileMigrationStateAtDatabasePath(databasePath) {
    const error = migrationRequiredByDatabase.get(databasePath);
    if (error) {
        // The activated secrets snapshot for this owner is empty. Only an explicit
        // lifecycle clear/reload may remove the error and publish migrated SQLite rows.
        throw error;
    }
}
export function assertAuthProfileMigrationCandidates(params) {
    assertAuthProfileMigrationStateAtDatabasePath(params.databasePath);
    // Older shipped processes and restores can recreate these three fixed files
    // after startup, so this credential boundary deliberately rechecks their names.
    const sources = params.candidates.filter((source) => isCredentialSource(source) && fs.existsSync(source.path));
    if (sources.length === 0) {
        return;
    }
    // The store read only happens once a retired file actually exists, so the
    // healthy majority keeps the plain name check on this hot path.
    if (params.hasCredentials()) {
        warnLegacyAuthProfileSourcesIgnored({ databasePath: params.databasePath, sources });
        return;
    }
    const migrationError = new AuthProfileMigrationRequiredError({
        databasePath: params.databasePath,
        sources,
    });
    migrationRequiredByDatabase.set(params.databasePath, migrationError);
    throw migrationError;
}
export function assertAuthProfileMigrationReady(agentDir, env) {
    assertAuthProfileMigrationCandidates({
        databasePath: resolveAuthProfileOwnerPath(agentDir, env),
        candidates: resolveLegacyAuthProfileSourceCandidates({ agentDir, env }),
        hasCredentials: () => hasMigratedAuthProfileCredentials(agentDir, env),
    });
}
export function clearAuthProfileMigrationDiagnostics() {
    migrationRequiredByDatabase.clear();
    warnedLegacySourceDatabases.clear();
}
