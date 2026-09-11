import { validateConfigObjectWithPlugins } from "../../../config/validation.js";
import { applyLegacyDoctorMigrations } from "./legacy-config-compat.js";
/** Apply legacy migrations and validate the resulting OpenClaw config shape when possible. */
export function migrateLegacyConfig(raw, context) {
    const { next, changes } = applyLegacyDoctorMigrations(raw, context);
    if (!next) {
        return { config: null, changes: [] };
    }
    const resolvedCandidate = context
        ? (applyLegacyDoctorMigrations(context.resolvedRaw, context).next ?? context.resolvedRaw)
        : next;
    const validated = validateConfigObjectWithPlugins(resolvedCandidate);
    if (!validated.ok) {
        changes.push("Migration applied; other validation issues remain — run doctor to review.");
        return { config: next, changes, partiallyValid: true };
    }
    return { config: validated.config, sourceConfig: next, changes };
}
