// Proves when a new state root cannot contain legacy state migration work.
import fs from "node:fs";
import path from "node:path";
import { isRecord, isStringRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveConfigPath, resolveLegacyStateDirs, resolveStateDir, } from "../../../config/paths.js";
import { resolveEffectiveHomeDir } from "../../../infra/home-dir.js";
import { tryReadJsonSync } from "../../../infra/json-files.js";
import { inspectBundledPluginStartupMetadata, inspectPluginStartupMetadata, } from "../../../plugins/bundled-plugin-startup-metadata.js";
import { discoverConfiguredPluginLoadPaths } from "../../../plugins/discovery.js";
import { loadPluginManifestRegistryCore } from "../../../plugins/manifest-registry.js";
import { configMayRequireStartupPluginConvergence } from "./startup-plugin-convergence-plan.js";
const STATEFUL_CONFIG_KEYS = new Set([
    "accessGroups",
    "acp",
    "approvals",
    "audio",
    "bindings",
    "broadcast",
    "channels",
    "cloudWorkers",
    "commitments",
    "cron",
    "discovery",
    "env",
    "marketplaces",
    "mcp",
    "media",
    "memory",
    "messages",
    "nodeHost",
    "proxy",
    "secrets",
    "session",
    "surfaces",
    "talk",
    "tools",
    "transcripts",
    "web",
]);
// Canonical internal entries have no legacy machine state to import. Keep every
// older or external hook shape on Doctor's full migration path.
function hasOnlyMigrationSafeInternalHooks(config) {
    const hooks = config.hooks;
    if (hooks === undefined) {
        return true;
    }
    if (!isRecord(hooks) || Object.keys(hooks).some((key) => key !== "internal")) {
        return false;
    }
    const internal = hooks.internal;
    if (internal === undefined) {
        return true;
    }
    if (!isRecord(internal) ||
        Object.keys(internal).some((key) => !["enabled", "entries"].includes(key)) ||
        (internal.enabled !== undefined && typeof internal.enabled !== "boolean")) {
        return false;
    }
    if (internal.entries === undefined) {
        return true;
    }
    if (!isRecord(internal.entries)) {
        return false;
    }
    return Object.values(internal.entries).every((entry) => {
        if (!isRecord(entry)) {
            return false;
        }
        if (entry.enabled !== undefined && typeof entry.enabled !== "boolean") {
            return false;
        }
        if (entry.env === undefined) {
            return true;
        }
        return isStringRecord(entry.env);
    });
}
function containsObjectKey(value, targetKey) {
    if (Array.isArray(value)) {
        return value.some((entry) => containsObjectKey(entry, targetKey));
    }
    if (!isRecord(value)) {
        return false;
    }
    return (Object.hasOwn(value, targetKey) ||
        Object.values(value).some((entry) => containsObjectKey(entry, targetKey)));
}
function hasOnlyMigrationSafePluginEntries(config, env) {
    const plugins = config.plugins;
    if (!isRecord(plugins)) {
        return plugins === undefined;
    }
    if (Object.keys(plugins).some((key) => !["enabled", "entries", "allow", "deny", "load"].includes(key))) {
        return false;
    }
    if (plugins.load !== undefined) {
        if (!isRecord(plugins.load) ||
            Object.keys(plugins.load).some((key) => key !== "paths") ||
            !Array.isArray(plugins.load.paths) ||
            !plugins.load.paths.every((entry) => typeof entry === "string" && entry.trim().length > 0)) {
            return false;
        }
        if (plugins.load.paths.length > 0) {
            const discovery = discoverConfiguredPluginLoadPaths({
                loadPaths: plugins.load.paths,
                env,
            });
            if (discovery.candidates.length === 0) {
                return false;
            }
            // Discovery alone cannot prove host compatibility or rule out a fallback
            // doctor owner; use the same candidate acceptance as normal plugin startup.
            const registry = loadPluginManifestRegistryCore({
                config: config,
                discovery,
                env,
                installRecords: {},
            });
            if (registry.diagnostics.length > 0 ||
                registry.plugins.length !== discovery.candidates.length) {
                return false;
            }
            for (const plugin of registry.plugins) {
                const metadata = inspectPluginStartupMetadata({
                    pluginId: plugin.id,
                    rootDir: plugin.rootDir,
                });
                if (!metadata || metadata.hasDoctorContract) {
                    return false;
                }
            }
        }
    }
    if (!isRecord(plugins.entries)) {
        return plugins.entries === undefined;
    }
    return Object.entries(plugins.entries).every(([pluginId, entry]) => {
        if (!isRecord(entry)) {
            return false;
        }
        if (entry.enabled === false) {
            return true;
        }
        if (entry.config !== undefined) {
            return false;
        }
        const metadata = inspectBundledPluginStartupMetadata({ pluginId, env });
        return Boolean(metadata && !metadata.hasDoctorContract);
    });
}
function configIsPristineCoreStateSafe(config) {
    if ([...STATEFUL_CONFIG_KEYS].some((key) => Object.hasOwn(config, key))) {
        return false;
    }
    if (!hasOnlyMigrationSafeInternalHooks(config)) {
        return false;
    }
    if (containsObjectKey(config.agents, "memorySearch")) {
        return false;
    }
    return true;
}
/** Revalidates the authored config after startup recovery without rereading physical state. */
export function planPristineStartupConfigMigrations(config, env = process.env) {
    if (!isRecord(config) || containsObjectKey(config, "$include")) {
        return { skipAllStateMigrations: false, skipCoreStateMigrations: false };
    }
    const skipCoreStateMigrations = configIsPristineCoreStateSafe(config);
    return {
        skipAllStateMigrations: skipCoreStateMigrations && configIsPristineStateSafe(config, env),
        skipCoreStateMigrations,
    };
}
function configIsPristineStateSafe(config, env) {
    if (!configIsPristineCoreStateSafe(config)) {
        return false;
    }
    if (!hasOnlyMigrationSafePluginEntries(config, env)) {
        return false;
    }
    return !configMayRequireStartupPluginConvergence({
        config: config,
        env,
    });
}
function stateDirHasOnlyConfig(stateDir, configPath) {
    let entries;
    try {
        entries = fs.readdirSync(stateDir, { withFileTypes: true });
    }
    catch (error) {
        return error.code === "ENOENT";
    }
    const resolvedConfigPath = path.resolve(configPath);
    return entries.every((entry) => path.resolve(stateDir, entry.name) === resolvedConfigPath);
}
/**
 * A missing/empty state root plus migration-free bundled config has no legacy data to migrate.
 * Keep ambiguity on the full migration path; this shortcut only accepts a proven new install.
 */
export function canSkipPristineStartupStateMigrations(env = process.env) {
    return planPristineStartupStateMigrations(env).skipAllStateMigrations;
}
/** Separates provably absent core state from plugin-owned migration work. */
export function planPristineStartupStateMigrations(env = process.env) {
    const stateDir = resolveStateDir(env);
    const configPath = resolveConfigPath(env, stateDir);
    if (!stateDirHasOnlyConfig(stateDir, configPath)) {
        return { skipAllStateMigrations: false, skipCoreStateMigrations: false };
    }
    const homeDir = resolveEffectiveHomeDir(env);
    if (!homeDir) {
        return { skipAllStateMigrations: false, skipCoreStateMigrations: false };
    }
    const explicitStateDir = env.OPENCLAW_STATE_DIR?.trim();
    const legacyStateAbsent = Boolean(explicitStateDir) ||
        resolveLegacyStateDirs(() => homeDir).every((legacyDir) => {
            if (path.resolve(legacyDir) === path.resolve(stateDir)) {
                return false;
            }
            return !fs.existsSync(legacyDir);
        });
    if (!legacyStateAbsent) {
        return { skipAllStateMigrations: false, skipCoreStateMigrations: false };
    }
    const config = fs.existsSync(configPath) ? tryReadJsonSync(configPath) : {};
    const configPlan = planPristineStartupConfigMigrations(config, env);
    return {
        skipAllStateMigrations: configPlan.skipAllStateMigrations,
        skipCoreStateMigrations: configPlan.skipCoreStateMigrations,
    };
}
