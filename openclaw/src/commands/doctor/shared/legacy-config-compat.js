import { applyChannelDoctorCompatibilityMigrations } from "./channel-legacy-config-migrate.js";
import { LEGACY_CONFIG_MIGRATIONS } from "./legacy-config-migrations.js";
/** Apply all legacy doctor migrations to raw config, returning null when nothing changed. */
export function applyLegacyDoctorMigrations(raw, context, options) {
    if (!raw || typeof raw !== "object") {
        return { next: null, changes: [] };
    }
    const original = raw;
    const next = structuredClone(original);
    const changes = [];
    for (const migration of LEGACY_CONFIG_MIGRATIONS) {
        migration.apply(next, changes, context);
    }
    const compat = applyChannelDoctorCompatibilityMigrations(next, {
        pluginContracts: options?.pluginContracts !== false,
    });
    changes.push(...compat.changes);
    if (changes.length === 0) {
        return { next: null, changes: [] };
    }
    return { next: compat.next, changes };
}
