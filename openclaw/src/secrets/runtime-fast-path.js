/** Detects when secrets runtime preparation can safely use a fast path. */
import { existsSync } from "node:fs";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { listAgentIds, resolveAgentDir } from "../agents/agent-scope-config.js";
import { resolveSharedAuthStorePath } from "../agents/auth-profiles/path-resolve.js";
import { getRuntimeAuthProfileStoreCredentialsRevision, prepareRuntimeAuthProfileStoreSnapshots, } from "../agents/auth-profiles/runtime-snapshots.js";
import { resolveAuthProfileDatabasePath } from "../agents/auth-profiles/sqlite.js";
import { resolveLegacyInheritedAuthAgentDir } from "../agents/legacy-inherited-auth-dir.js";
import { cloneConfigWithResolutionFacts } from "../config/resolution-facts.js";
import { resolveUserPath } from "../utils.js";
import { hasCredentialBearingObjectValue, hasSecretRefCandidate } from "./runtime-secret-scan.js";
const RUNTIME_PATH_ENV_KEYS = [
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "OPENCLAW_HOME",
    "OPENCLAW_STATE_DIR",
    "OPENCLAW_CONFIG_PATH",
    "OPENCLAW_AGENT_DIR",
];
/**
 * Merges caller env with process path env needed for config and agent-dir resolution.
 */
export function mergeSecretsRuntimeEnv(env) {
    const merged = { ...(env ?? process.env) };
    for (const key of RUNTIME_PATH_ENV_KEYS) {
        if (merged[key] !== undefined) {
            continue;
        }
        // Tests often pass narrow env objects; path resolution still needs host path variables.
        const processValue = process.env[key];
        if (processValue !== undefined) {
            merged[key] = processValue;
        }
    }
    return merged;
}
/**
 * Collects default and named agent directories that may contain auth profile stores.
 */
export function collectCandidateAgentDirs(config, env = process.env) {
    const dirs = new Set();
    dirs.add(resolveUserPath(resolveAgentDir(config, "main", env), env));
    dirs.add(resolveUserPath(resolveLegacyInheritedAuthAgentDir(config, env), env));
    for (const agentId of listAgentIds(config)) {
        dirs.add(resolveUserPath(resolveAgentDir(config, agentId, env), env));
    }
    return [...dirs];
}
/**
 * Combines explicit refresh agent dirs with config-derived dirs for runtime refresh.
 */
export function resolveRefreshAgentDirs(config, context) {
    const configDerived = collectCandidateAgentDirs(config, context.env);
    if (!context.explicitAgentDirs || context.explicitAgentDirs.length === 0) {
        return configDerived;
    }
    return uniqueStrings([...context.explicitAgentDirs, ...configDerived]);
}
function resolveCandidateAgentDirs(params) {
    return params.agentDirs?.length
        ? uniqueStrings(params.agentDirs.map((entry) => resolveUserPath(entry, params.env)))
        : collectCandidateAgentDirs(params.config, params.env);
}
function hasCandidateAuthProfileStoreSource(agentDir) {
    return existsSync(resolveAuthProfileDatabasePath(agentDir));
}
/**
 * Returns whether canonical auth-profile databases exist for candidate agent dirs.
 */
function hasCandidateAuthProfileStoreSources(params) {
    const candidateDirs = resolveCandidateAgentDirs(params);
    return (candidateDirs.some((agentDir) => hasCandidateAuthProfileStoreSource(agentDir)) ||
        existsSync(resolveSharedAuthStorePath(params.env)));
}
/**
 * Creates empty web-tool metadata for snapshots that do not need secret resolution.
 */
export function createEmptyRuntimeWebToolsMetadata() {
    return {
        search: {
            providerSource: "none",
            diagnostics: [],
        },
        fetch: {
            providerSource: "none",
            diagnostics: [],
        },
        diagnostics: [],
    };
}
function hasActiveRuntimeWebFetchProviderSurface(fetch, defaults) {
    if (!fetch || typeof fetch !== "object" || Array.isArray(fetch)) {
        return false;
    }
    const fetchConfig = fetch;
    if (fetchConfig.enabled === false) {
        return false;
    }
    if (typeof fetchConfig.provider === "string" && fetchConfig.provider.trim()) {
        return true;
    }
    return hasCredentialBearingObjectValue(fetchConfig, defaults);
}
function hasRuntimeWebToolConfigSurface(config) {
    const web = config.tools?.web;
    const defaults = config.secrets?.defaults;
    const fetchExplicitlyDisabled = web &&
        typeof web === "object" &&
        !Array.isArray(web) &&
        typeof web.fetch === "object" &&
        web.fetch?.enabled === false;
    if (web && typeof web === "object" && !Array.isArray(web)) {
        const webRecord = web;
        if ("search" in webRecord) {
            return true;
        }
        if ("fetch" in webRecord &&
            hasActiveRuntimeWebFetchProviderSurface(webRecord.fetch, defaults)) {
            return true;
        }
    }
    const entries = config.plugins?.entries;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
        return false;
    }
    return Object.values(entries).some((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return false;
        }
        const pluginConfig = entry.config;
        return (pluginConfig !== null &&
            typeof pluginConfig === "object" &&
            !Array.isArray(pluginConfig) &&
            ("webSearch" in pluginConfig || (!fetchExplicitlyDisabled && "webFetch" in pluginConfig)));
    });
}
/**
 * Returns whether a snapshot can skip full SecretRef/web-tool resolution.
 */
/** Returns whether current config/auth/plugin state allows skipping full secret preparation. */
export function canUseSecretsRuntimeFastPath(params) {
    if (hasRuntimeWebToolConfigSurface(params.sourceConfig)) {
        return false;
    }
    const defaults = params.sourceConfig.secrets?.defaults;
    if (hasSecretRefCandidate(params.sourceConfig, defaults)) {
        return false;
    }
    return !params.authStores.some((entry) => hasSecretRefCandidate(entry.store, defaults));
}
/**
 * Prepares a runtime snapshot without resolving refs when config and auth stores contain none.
 */
export function prepareSecretsRuntimeFastPathSnapshot(params) {
    const runtimeEnv = mergeSecretsRuntimeEnv(params.env);
    const authStoreCredentialsRevision = getRuntimeAuthProfileStoreCredentialsRevision();
    const sourceConfig = cloneConfigWithResolutionFacts(params.config);
    const resolvedConfig = cloneConfigWithResolutionFacts(params.config);
    const includeAuthStoreRefs = params.includeAuthStoreRefs ?? true;
    const candidateDirs = resolveCandidateAgentDirs({
        config: resolvedConfig,
        env: runtimeEnv,
        agentDirs: params.agentDirs,
    });
    let authStores = [];
    if (includeAuthStoreRefs) {
        if (!params.loadAuthStore) {
            if (hasCandidateAuthProfileStoreSources({
                config: resolvedConfig,
                env: runtimeEnv,
                agentDirs: candidateDirs,
            })) {
                return null;
            }
            authStores = candidateDirs.map((agentDir) => ({
                agentDir,
                store: { version: 1, profiles: {} },
            }));
        }
        else {
            const loadAuthStore = params.loadAuthStore;
            authStores = candidateDirs.map((agentDir) => ({
                agentDir,
                store: structuredClone(loadAuthStore(agentDir)),
            }));
        }
    }
    if (!canUseSecretsRuntimeFastPath({ sourceConfig, authStores })) {
        return null;
    }
    const snapshot = {
        sourceConfig,
        config: resolvedConfig,
        authStores: prepareRuntimeAuthProfileStoreSnapshots(authStores, runtimeEnv),
        authStoreCredentialsRevision,
        warnings: [],
        degradedOwners: [],
        secretOwners: [],
        webTools: createEmptyRuntimeWebToolsMetadata(),
    };
    return {
        snapshot,
        usesAuthStoreFallback: !params.loadAuthStore,
        refreshContext: {
            env: runtimeEnv,
            explicitAgentDirs: params.agentDirs?.length ? [...candidateDirs] : null,
            includeAuthStoreRefs,
            loadablePluginOrigins: params.loadablePluginOrigins ?? new Map(),
            ...(params.manifestRegistry ? { manifestRegistry: params.manifestRegistry } : {}),
            ...(params.loadAuthStore ? { loadAuthStore: params.loadAuthStore } : {}),
        },
    };
}
