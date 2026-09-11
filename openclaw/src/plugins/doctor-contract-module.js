import { coerceDoctorSessionRouteStateOwners } from "./doctor-session-route-state-owner-types.js";
function coerceLegacyConfigRules(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter((entry) => {
        if (!entry || typeof entry !== "object") {
            return false;
        }
        const candidate = entry;
        return Array.isArray(candidate.path) && typeof candidate.message === "string";
    });
}
function coerceNormalizeCompatibilityConfig(value) {
    return typeof value === "function" ? value : undefined;
}
function coerceSessionStoreAgentIdsResolver(value) {
    return typeof value === "function"
        ? value
        : undefined;
}
function isPluginDoctorStateMigration(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return (typeof candidate.id === "string" &&
        candidate.id.trim().length > 0 &&
        typeof candidate.label === "string" &&
        candidate.label.trim().length > 0 &&
        typeof candidate.detectLegacyState === "function" &&
        typeof candidate.migrateLegacyState === "function");
}
function coercePluginDoctorStateMigrations(value) {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter(isPluginDoctorStateMigration).map((migration) => ({
        id: migration.id.trim(),
        label: migration.label.trim(),
        doctorOnly: migration.doctorOnly === true ? true : undefined,
        phase: migration.phase === "after-session-repair" ? migration.phase : undefined,
        detectLegacyState: migration.detectLegacyState,
        migrateLegacyState: migration.migrateLegacyState,
    }));
}
/** Coerce a loaded doctor contract once for both registry use and declaration validation. */
export function coercePluginDoctorContractModule(mod) {
    const defaultExport = mod.default;
    const rules = coerceLegacyConfigRules(defaultExport?.legacyConfigRules ?? mod.legacyConfigRules);
    const normalizeCompatibilityConfig = coerceNormalizeCompatibilityConfig(mod.normalizeCompatibilityConfig ?? defaultExport?.normalizeCompatibilityConfig);
    const resolveSessionStoreAgentIds = coerceSessionStoreAgentIdsResolver(mod.resolveSessionStoreAgentIds ?? defaultExport?.resolveSessionStoreAgentIds);
    const sessionRouteStateOwners = coerceDoctorSessionRouteStateOwners(mod.sessionRouteStateOwners ?? defaultExport?.sessionRouteStateOwners);
    const stateMigrations = coercePluginDoctorStateMigrations(mod.stateMigrations ?? defaultExport?.stateMigrations);
    const summary = {
        configRepair: rules.length > 0 || Boolean(normalizeCompatibilityConfig),
        resolveSessionStoreAgentIds: Boolean(resolveSessionStoreAgentIds),
        sessionRouteStateOwners: sessionRouteStateOwners.length > 0,
        stateMigrations: stateMigrations.length > 0,
    };
    return {
        rules,
        normalizeCompatibilityConfig,
        resolveSessionStoreAgentIds,
        sessionRouteStateOwners,
        stateMigrations,
        summary,
    };
}
