export const GATEWAY_AGENT_MEDIA_MIGRATION_REQUIRED_REASON = "gateway.agent_media_migration_required";
export class OpenClawAgentDatabaseMediaMigrationRequiredError extends Error {
    pathname;
    schemaVersion;
    code = GATEWAY_AGENT_MEDIA_MIGRATION_REQUIRED_REASON;
    constructor(pathname, schemaVersion) {
        super(`OpenClaw agent database ${pathname} uses schema version ${schemaVersion}; run openclaw doctor --fix to migrate persisted media before using it.`);
        this.pathname = pathname;
        this.schemaVersion = schemaVersion;
        this.name = "OpenClawAgentDatabaseMediaMigrationRequiredError";
    }
}
const AGENT_MEDIA_MIGRATION_REQUIRED_MESSAGE = /^OpenClaw agent database (.+) uses schema version (\d+); run openclaw doctor --fix to migrate persisted media before using it\.$/u;
function parseAgentMediaMigrationRequiredMessage(message) {
    if (typeof message !== "string") {
        return undefined;
    }
    const match = AGENT_MEDIA_MIGRATION_REQUIRED_MESSAGE.exec(message);
    const pathname = match?.[1];
    const rawSchemaVersion = match?.[2];
    if (!pathname || !rawSchemaVersion) {
        return undefined;
    }
    const schemaVersion = Number(rawSchemaVersion);
    if (!Number.isSafeInteger(schemaVersion)) {
        return undefined;
    }
    return new OpenClawAgentDatabaseMediaMigrationRequiredError(pathname, schemaVersion);
}
export function findOpenClawAgentDatabaseMediaMigrationRequiredError(error) {
    let current = error;
    const seen = new Set();
    while (current && typeof current === "object" && !seen.has(current)) {
        if (current instanceof OpenClawAgentDatabaseMediaMigrationRequiredError) {
            return current;
        }
        const errorLike = current;
        const parsed = parseAgentMediaMigrationRequiredMessage(errorLike.message);
        if (parsed) {
            return parsed;
        }
        seen.add(current);
        current = errorLike.cause;
    }
    return undefined;
}
export function formatLegacyAgentMediaMigrationRequiredMessage(pathname, schemaVersion) {
    return new OpenClawAgentDatabaseMediaMigrationRequiredError(pathname, schemaVersion).message;
}
