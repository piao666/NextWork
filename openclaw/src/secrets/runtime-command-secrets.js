/** Resolves command-scoped secrets, including web provider override credentials. */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { cloneConfigWithResolutionFacts } from "../config/resolution-facts.js";
import { resolveSecretInputRef } from "../config/types.secrets.js";
import { resolveManifestContractOwnerPluginId } from "../plugins/plugin-registry.js";
import { analyzeCommandSecretAssignmentsFromSnapshot, } from "./command-config.js";
import { setPathExistingStrict } from "./path-utils.js";
import { resolveSecretRefValue } from "./resolve.js";
import { createResolverContext } from "./runtime-shared.js";
import { getActiveSecretsRuntimeEnvState, getActiveSecretsRuntimeSnapshotState, } from "./runtime-state.js";
import { resolveRuntimeWebTools } from "./runtime-web-tools.js";
import { assertExpectedResolvedSecretValue } from "./secret-value.js";
import { discoverConfigSecretTargetsByIds } from "./target-registry.js";
function hasProviderOverrides(overrides) {
    return (normalizeOptionalString(overrides?.webSearch) !== undefined ||
        normalizeOptionalString(overrides?.webFetch) !== undefined);
}
function applyProviderOverridesToConfig(config, overrides) {
    if (!hasProviderOverrides(overrides)) {
        return config;
    }
    const next = cloneConfigWithResolutionFacts(config);
    const tools = (next.tools ??= {});
    const web = (tools.web ??= {});
    const webSearch = normalizeOptionalString(overrides?.webSearch);
    if (webSearch) {
        const search = (web.search ??= {});
        search.provider = webSearch;
    }
    const webFetch = normalizeOptionalString(overrides?.webFetch);
    if (webFetch) {
        const fetch = (web.fetch ??= {});
        fetch.provider = webFetch;
    }
    return next;
}
function pluginIdFromRuntimeWebPath(path) {
    return /^plugins\.entries\.([^.]+)\.config\.(webSearch|webFetch)\.apiKey$/.exec(path)?.[1];
}
function isWebCommandSecretPath(path) {
    return /^plugins\.entries\.[^.]+\.config\.(webSearch|webFetch)\.apiKey$/.test(path);
}
function isProviderOverridePath(params) {
    const webSearch = normalizeOptionalString(params.providerOverrides?.webSearch);
    if (webSearch) {
        if (params.config.tools?.web?.search?.enabled === false) {
            return false;
        }
        const pluginId = pluginIdFromRuntimeWebPath(params.path);
        if (pluginId && params.path.endsWith(".config.webSearch.apiKey")) {
            return (resolveManifestContractOwnerPluginId({
                contract: "webSearchProviders",
                value: webSearch,
                origin: "bundled",
                config: params.config,
            }) === pluginId);
        }
    }
    const webFetch = normalizeOptionalString(params.providerOverrides?.webFetch);
    if (webFetch) {
        if (params.config.tools?.web?.fetch?.enabled === false) {
            return false;
        }
        const pluginId = pluginIdFromRuntimeWebPath(params.path);
        if (pluginId && params.path.endsWith(".config.webFetch.apiKey")) {
            return (resolveManifestContractOwnerPluginId({
                contract: "webFetchProviders",
                value: webFetch,
                origin: "bundled",
                config: params.config,
            }) === pluginId);
        }
    }
    return false;
}
function restoreInactiveWebCommandSecretTargets(params) {
    if (!hasProviderOverrides(params.providerOverrides)) {
        return params.inactiveRefPaths;
    }
    const inactive = new Set(params.inactiveRefPaths);
    const defaults = params.sourceConfig.secrets?.defaults;
    for (const target of discoverConfigSecretTargetsByIds(params.sourceConfig, params.targetIds)) {
        if (params.allowedPaths && !params.allowedPaths.has(target.path)) {
            continue;
        }
        if (!isWebCommandSecretPath(target.path)) {
            continue;
        }
        // Provider overrides can make a web SecretRef active for this command only. Other web refs
        // must be restored from source config so assignment analysis keeps them inactive.
        const { ref } = resolveSecretInputRef({
            value: target.value,
            refValue: target.refValue,
            defaults,
        });
        if (!ref) {
            continue;
        }
        if (params.forcedActivePaths?.has(target.path) ||
            params.optionalActivePaths?.has(target.path)) {
            continue;
        }
        if (isProviderOverridePath({
            config: params.sourceConfig,
            path: target.path,
            providerOverrides: params.providerOverrides,
        })) {
            continue;
        }
        inactive.add(target.path);
        setPathExistingStrict(params.resolvedConfig, target.pathSegments, target.value);
    }
    return [...inactive];
}
function filterInactiveRefPaths(params) {
    return params.inactiveRefPaths.filter((path) => {
        if (params.allowedPaths && !params.allowedPaths.has(path)) {
            return false;
        }
        if (params.forcedActivePaths?.has(path) || params.optionalActivePaths?.has(path)) {
            return false;
        }
        if (!hasProviderOverrides(params.providerOverrides)) {
            return true;
        }
        return !isProviderOverridePath({
            config: params.config,
            path,
            providerOverrides: params.providerOverrides,
        });
    });
}
async function resolveForcedActiveCommandSecretTargets(params) {
    const activePaths = new Set([
        ...(params.forcedActivePaths ?? []),
        ...(params.optionalActivePaths ?? []),
    ]);
    if (activePaths.size === 0) {
        return;
    }
    const context = createResolverContext({
        sourceConfig: params.sourceConfig,
        env: getActiveSecretsRuntimeEnvState(),
    });
    const defaults = params.sourceConfig.secrets?.defaults;
    for (const target of discoverConfigSecretTargetsByIds(params.sourceConfig, params.targetIds)) {
        if (params.allowedPaths && !params.allowedPaths.has(target.path)) {
            continue;
        }
        if (!activePaths.has(target.path)) {
            continue;
        }
        const { ref } = resolveSecretInputRef({
            value: target.value,
            refValue: target.refValue,
            defaults,
        });
        if (!ref) {
            continue;
        }
        try {
            const resolved = await resolveSecretRefValue(ref, {
                config: params.sourceConfig,
                env: context.env,
                cache: context.cache,
            });
            assertExpectedResolvedSecretValue({
                value: resolved,
                expected: target.entry.expectedResolvedValue,
                errorMessage: target.entry.expectedResolvedValue === "string"
                    ? `${target.path} resolved to a non-string or empty value.`
                    : `${target.path} resolved to an unsupported value type.`,
            });
            setPathExistingStrict(params.resolvedConfig, target.pathSegments, resolved);
        }
        catch {
            // Leave unresolved; the CLI can still attempt local fallback for incomplete gateway snapshots.
        }
    }
}
/**
 * Resolves command-scoped SecretRef assignments from the active runtime snapshot.
 * Provider overrides are evaluated against cloned snapshot config.
 */
/** Resolves command secret assignments from the active prepared runtime snapshot. */
export function resolveCommandSecretsFromActiveRuntimeSnapshot(params) {
    const activeSnapshot = getActiveSecretsRuntimeSnapshotState();
    if (!activeSnapshot) {
        throw new Error("Secrets runtime snapshot is not active.");
    }
    if (params.targetIds.size === 0) {
        return Promise.resolve({ assignments: [], diagnostics: [], inactiveRefPaths: [] });
    }
    return resolveCommandSecretsFromSnapshot({
        activeSnapshot,
        commandName: params.commandName,
        targetIds: params.targetIds,
        allowedPaths: params.allowedPaths,
        forcedActivePaths: params.forcedActivePaths,
        optionalActivePaths: params.optionalActivePaths,
        providerOverrides: params.providerOverrides,
    });
}
async function resolveCommandSecretsFromSnapshot(params) {
    const hasOverrides = hasProviderOverrides(params.providerOverrides);
    const sourceConfig = applyProviderOverridesToConfig(params.activeSnapshot.sourceConfig, params.providerOverrides);
    const resolvedConfig = applyProviderOverridesToConfig(params.activeSnapshot.config, params.providerOverrides);
    const context = hasOverrides
        ? createResolverContext({
            sourceConfig,
            env: getActiveSecretsRuntimeEnvState(),
        })
        : undefined;
    if (context) {
        await resolveRuntimeWebTools({
            sourceConfig,
            resolvedConfig,
            context,
        });
    }
    await resolveForcedActiveCommandSecretTargets({
        sourceConfig,
        resolvedConfig,
        targetIds: params.targetIds,
        allowedPaths: params.allowedPaths,
        forcedActivePaths: params.forcedActivePaths,
        optionalActivePaths: params.optionalActivePaths,
    });
    const warningSource = context?.warnings ?? params.activeSnapshot.warnings;
    let inactiveRefPaths = filterInactiveRefPaths({
        config: sourceConfig,
        providerOverrides: params.providerOverrides,
        allowedPaths: params.allowedPaths,
        forcedActivePaths: params.forcedActivePaths,
        optionalActivePaths: params.optionalActivePaths,
        inactiveRefPaths: [
            ...new Set(warningSource
                .filter((warning) => warning.code === "SECRETS_REF_IGNORED_INACTIVE_SURFACE")
                .map((warning) => warning.path)),
        ],
    });
    inactiveRefPaths = restoreInactiveWebCommandSecretTargets({
        sourceConfig,
        resolvedConfig,
        targetIds: params.targetIds,
        inactiveRefPaths,
        providerOverrides: params.providerOverrides,
        allowedPaths: params.allowedPaths,
        forcedActivePaths: params.forcedActivePaths,
        optionalActivePaths: params.optionalActivePaths,
    });
    let analyzed = analyzeCommandSecretAssignmentsFromSnapshot({
        sourceConfig,
        resolvedConfig,
        targetIds: params.targetIds,
        inactiveRefPaths: new Set(inactiveRefPaths),
        ...(params.allowedPaths ? { allowedPaths: params.allowedPaths } : {}),
    });
    if (hasOverrides) {
        const impliedInactivePaths = analyzed.unresolved
            .filter((entry) => isWebCommandSecretPath(entry.path))
            .filter((entry) => !isProviderOverridePath({
            config: sourceConfig,
            path: entry.path,
            providerOverrides: params.providerOverrides,
        }))
            .map((entry) => entry.path);
        if (impliedInactivePaths.length > 0) {
            inactiveRefPaths = uniqueStrings([...inactiveRefPaths, ...impliedInactivePaths]);
            analyzed = analyzeCommandSecretAssignmentsFromSnapshot({
                sourceConfig,
                resolvedConfig,
                targetIds: params.targetIds,
                inactiveRefPaths: new Set(inactiveRefPaths),
                ...(params.allowedPaths ? { allowedPaths: params.allowedPaths } : {}),
            });
        }
    }
    const optionalActiveUnresolvedPaths = analyzed.unresolved
        .filter((entry) => params.optionalActivePaths?.has(entry.path))
        .map((entry) => entry.path);
    if (optionalActiveUnresolvedPaths.length > 0) {
        inactiveRefPaths = uniqueStrings([...inactiveRefPaths, ...optionalActiveUnresolvedPaths]);
        analyzed = analyzeCommandSecretAssignmentsFromSnapshot({
            sourceConfig,
            resolvedConfig,
            targetIds: params.targetIds,
            inactiveRefPaths: new Set(inactiveRefPaths),
            ...(params.allowedPaths ? { allowedPaths: params.allowedPaths } : {}),
        });
    }
    return {
        // A runtime snapshot can be authoritative for only part of a command's target set.
        // Preserve those values so the caller falls back locally only for unresolved paths.
        assignments: analyzed.assignments,
        diagnostics: analyzed.diagnostics,
        inactiveRefPaths,
    };
}
