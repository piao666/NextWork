// Applies legacy config rules during load-time compatibility checks.
import { LEGACY_CONFIG_MIGRATION_RULES as LEGACY_CONFIG_RULES } from "../commands/doctor/shared/legacy-config-migrations.js";
export { migratePersistedImplicitMainRoster } from "./legacy.roster.js";
export { migrateLegacyContextBudgetConfig } from "./legacy.context-budget.js";
// Legacy checks use raw dotted paths so doctor can report exact config keys.
function getPathValue(root, path) {
    let cursor = root;
    for (const key of path) {
        if (!cursor || typeof cursor !== "object") {
            return undefined;
        }
        cursor = cursor[key];
    }
    return cursor;
}
/** Finds legacy config issues using built-in rules plus optional caller rules. */
export function findLegacyConfigIssues(raw, sourceRaw, extraRules = [], _touchedPaths) {
    if (!raw || typeof raw !== "object") {
        return [];
    }
    const root = raw;
    const sourceRoot = sourceRaw && typeof sourceRaw === "object" ? sourceRaw : root;
    const issues = [];
    for (const rule of [...LEGACY_CONFIG_RULES, ...extraRules]) {
        const cursor = getPathValue(root, rule.path);
        if (cursor !== undefined && (!rule.match || rule.match(cursor, root))) {
            if (rule.requireSourceLiteral) {
                const sourceCursor = getPathValue(sourceRoot, rule.path);
                if (sourceCursor === undefined) {
                    continue;
                }
                if (rule.match && !rule.match(sourceCursor, sourceRoot)) {
                    continue;
                }
            }
            issues.push({ path: rule.path.join("."), message: rule.message });
        }
    }
    return issues;
}
