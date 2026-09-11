import { normalizeLegacyBrowserConfig, normalizeLegacyMistralModelDefaults, normalizeLegacyOpenAIModelProviderApi, normalizeLegacyOllamaNativeNumCtxParams, normalizeLegacyRuntimeModelRefs, normalizeLegacyNanoBananaSkill, normalizeLegacyTalkConfig, seedMissingDefaultAccountsFromSingleAccountBase, } from "./legacy-config-core-normalizers.js";
import { migrateLegacyWebFetchConfig, migrateLegacyWebSearchConfig, migrateLegacyXSearchConfig, } from "./legacy-web-tools-migrate.js";
/** Run common compatibility migrations before caller-specific setup/channel passes. */
export function normalizeBaseCompatibilityConfigValues(cfg, changes, afterBrowser, blockedModelIdentities) {
    let next = seedMissingDefaultAccountsFromSingleAccountBase(cfg, changes);
    next = normalizeLegacyBrowserConfig(next, changes);
    next = afterBrowser ? afterBrowser(next) : next;
    for (const migrate of [
        migrateLegacyWebSearchConfig,
        migrateLegacyWebFetchConfig,
        migrateLegacyXSearchConfig,
    ]) {
        const migrated = migrate(next);
        if (migrated.changes.length === 0) {
            continue;
        }
        next = migrated.config;
        changes.push(...migrated.changes);
    }
    next = normalizeLegacyNanoBananaSkill(next, changes);
    next = normalizeLegacyTalkConfig(next, changes);
    next = normalizeLegacyOpenAIModelProviderApi(next, changes);
    next = normalizeLegacyRuntimeModelRefs(next, changes, blockedModelIdentities);
    next = normalizeLegacyOllamaNativeNumCtxParams(next, changes);
    return normalizeLegacyMistralModelDefaults(next, changes);
}
