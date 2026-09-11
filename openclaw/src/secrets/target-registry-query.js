import { formatConcreteConfigPath } from "../shared/dot-path.js";
import { loadChannelSecretContractApi } from "./channel-contract-api.js";
import { getPath } from "./path-utils.js";
import { buildSecretTargetRegistryFromPlugins, getCoreSecretTargetRegistry, getSecretTargetRegistry, } from "./target-registry-data.js";
import { compileTargetRegistryEntry, expandPathTokens, materializePathTokens, matchPathTokens, } from "./target-registry-pattern.js";
let compiledSecretTargetRegistryState = null;
let compiledCoreOpenClawTargetState = null;
let compiledCoreAuthProfileTargetState = null;
// Channel contract entries are process-stable; plugin install/reload is the owner of freshness.
const compiledChannelOpenClawTargets = new Map();
function buildTargetTypeIndex(compiledSecretTargetRegistry) {
    const byType = new Map();
    const append = (type, entry) => {
        const existing = byType.get(type);
        if (existing) {
            existing.push(entry);
            return;
        }
        byType.set(type, [entry]);
    };
    for (const entry of compiledSecretTargetRegistry) {
        append(entry.targetType, entry);
        for (const alias of entry.targetTypeAliases ?? []) {
            append(alias, entry);
        }
    }
    return byType;
}
function buildConfigTargetIdIndex(entries) {
    const byId = new Map();
    for (const entry of entries) {
        const existing = byId.get(entry.id);
        if (existing) {
            existing.push(entry);
            continue;
        }
        byId.set(entry.id, [entry]);
    }
    return byId;
}
function compileSecretTargetRegistryState(registry) {
    const compiledSecretTargetRegistry = registry.map(compileTargetRegistryEntry);
    const openClawCompiledSecretTargets = compiledSecretTargetRegistry.filter((entry) => entry.configFile === "openclaw.json");
    const authProfilesCompiledSecretTargets = compiledSecretTargetRegistry.filter((entry) => entry.configFile === "auth-profile-store");
    return {
        authProfilesCompiledSecretTargets,
        authProfilesTargetsById: buildConfigTargetIdIndex(authProfilesCompiledSecretTargets),
        compiledSecretTargetRegistry,
        knownTargetIds: new Set(compiledSecretTargetRegistry.map((entry) => entry.id)),
        openClawCompiledSecretTargets,
        openClawTargetsById: buildConfigTargetIdIndex(openClawCompiledSecretTargets),
        targetsByType: buildTargetTypeIndex(compiledSecretTargetRegistry),
    };
}
function getCompiledSecretTargetRegistryState() {
    if (compiledSecretTargetRegistryState) {
        return compiledSecretTargetRegistryState;
    }
    compiledSecretTargetRegistryState = compileSecretTargetRegistryState(getSecretTargetRegistry());
    return compiledSecretTargetRegistryState;
}
function getConfiguredSecretTargetRegistryState(config, env, manifestRegistry) {
    return compileSecretTargetRegistryState(manifestRegistry
        ? buildSecretTargetRegistryFromPlugins(manifestRegistry.plugins)
        : getSecretTargetRegistry({ config, env }));
}
function getCompiledCoreOpenClawTargetState() {
    if (compiledCoreOpenClawTargetState) {
        return compiledCoreOpenClawTargetState;
    }
    const compiledCoreSecretTargets = getCoreSecretTargetRegistry().map(compileTargetRegistryEntry);
    const openClawCompiledSecretTargets = compiledCoreSecretTargets.filter((entry) => entry.configFile === "openclaw.json");
    compiledCoreOpenClawTargetState = {
        knownTargetIds: new Set(compiledCoreSecretTargets.map((entry) => entry.id)),
        openClawCompiledSecretTargets,
        openClawTargetsById: buildConfigTargetIdIndex(openClawCompiledSecretTargets),
        planTargetsByType: buildTargetTypeIndex(compiledCoreSecretTargets),
    };
    return compiledCoreOpenClawTargetState;
}
function getCompiledCoreAuthProfileTargetState() {
    if (compiledCoreAuthProfileTargetState) {
        return compiledCoreAuthProfileTargetState;
    }
    const entries = getCoreSecretTargetRegistry()
        .filter((entry) => entry.configFile === "auth-profile-store")
        .map(compileTargetRegistryEntry);
    compiledCoreAuthProfileTargetState = {
        entries,
        entriesById: buildConfigTargetIdIndex(entries),
    };
    return compiledCoreAuthProfileTargetState;
}
function getCompiledChannelOpenClawTargets(channelId) {
    const normalizedChannelId = channelId.trim();
    if (!normalizedChannelId ||
        normalizedChannelId === "." ||
        normalizedChannelId === ".." ||
        /[\\/:]/.test(normalizedChannelId)) {
        return null;
    }
    if (compiledChannelOpenClawTargets.has(normalizedChannelId)) {
        return compiledChannelOpenClawTargets.get(normalizedChannelId) ?? null;
    }
    const compiledEntries = loadChannelSecretContractApi({
        channelId: normalizedChannelId,
        config: {},
        env: process.env,
    })
        ?.secretTargetRegistryEntries?.filter((entry) => entry.configFile === "openclaw.json")
        .map(compileTargetRegistryEntry) ?? null;
    compiledChannelOpenClawTargets.set(normalizedChannelId, compiledEntries);
    return compiledEntries;
}
function normalizeAllowedTargetIds(targetIds) {
    if (targetIds === undefined) {
        return null;
    }
    return new Set(Array.from(targetIds)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0));
}
function configHasPluginEntries(config) {
    return Boolean(config.plugins?.entries && Object.keys(config.plugins.entries).length > 0);
}
function getConfiguredChannelOpenClawTargets(config, env) {
    const entries = [];
    for (const channelId of Object.keys(config.channels ?? {})) {
        if (channelId === "defaults" || channelId === "modelByChannel" || channelId === "tools") {
            continue;
        }
        const contract = loadChannelSecretContractApi({
            channelId,
            config,
            env,
            bundledOnly: true,
        });
        if (!contract) {
            // External/custom channels may have multiple manifest owners. Only the full registry can
            // prove their target set is complete; a config-scoped first-contract lookup cannot.
            return null;
        }
        entries.push(...(contract.secretTargetRegistryEntries
            ?.filter((entry) => entry.configFile === "openclaw.json")
            .map(compileTargetRegistryEntry) ?? []));
    }
    return entries;
}
function resolveDiscoveryEntries(params) {
    if (params.allowedTargetIds === null) {
        return params.defaultEntries;
    }
    return Array.from(params.allowedTargetIds).flatMap((targetId) => params.entriesById.get(targetId) ?? []);
}
function discoverSecretTargetsFromEntries(source, discoveryEntries) {
    const formatDiscoveredPath = (segments) => formatConcreteConfigPath(segments, source);
    const out = [];
    const seen = new Set();
    for (const entry of discoveryEntries) {
        const expanded = expandPathTokens(source, entry.pathTokens);
        for (const match of expanded) {
            const resolved = toResolvedPlanTarget(entry, match.captures);
            if (!resolved) {
                continue;
            }
            const key = JSON.stringify([entry.id, ...resolved.pathTokens]);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            const refValue = resolved.refPathSegments
                ? getPath(source, resolved.refPathSegments)
                : undefined;
            out.push({
                entry,
                path: formatDiscoveredPath(match.segments),
                pathSegments: resolved.pathSegments,
                ...(resolved.refPathSegments
                    ? {
                        refPathSegments: resolved.refPathSegments,
                        refPath: formatDiscoveredPath(resolved.refPathTokens ?? resolved.refPathSegments),
                    }
                    : {}),
                value: match.value,
                ...(resolved.providerId ? { providerId: resolved.providerId } : {}),
                ...(resolved.accountId ? { accountId: resolved.accountId } : {}),
                ...(resolved.refPathSegments ? { refValue } : {}),
            });
        }
    }
    return out;
}
function toResolvedPlanTarget(entry, captures) {
    const pathTokens = materializePathTokens(entry.pathTokens, captures);
    if (!pathTokens) {
        return null;
    }
    const pathSegments = pathTokens.map(String);
    const providerId = entry.providerIdPathSegmentIndex !== undefined
        ? pathSegments[entry.providerIdPathSegmentIndex]
        : undefined;
    const accountId = entry.accountIdPathSegmentIndex !== undefined
        ? pathSegments[entry.accountIdPathSegmentIndex]
        : undefined;
    const refPathTokens = entry.refPathTokens
        ? materializePathTokens(entry.refPathTokens, captures)
        : undefined;
    if (entry.refPathTokens && !refPathTokens) {
        return null;
    }
    return {
        entry,
        pathSegments,
        pathTokens,
        ...(refPathTokens ? { refPathTokens, refPathSegments: refPathTokens.map(String) } : {}),
        ...(providerId ? { providerId } : {}),
        ...(accountId ? { accountId } : {}),
    };
}
/**
 * Lists the full secrets target registry in public, serializable form.
 */
/** Lists all configured secret target registry entries. */
export function listSecretTargetRegistryEntries() {
    return getCompiledSecretTargetRegistryState().compiledSecretTargetRegistry.map((entry) => Object.assign({ id: entry.id, targetType: entry.targetType }, entry.targetTypeAliases ? { targetTypeAliases: [...entry.targetTypeAliases] } : {}, { configFile: entry.configFile, pathPattern: entry.pathPattern }, entry.pathPatternSegments ? { pathPatternSegments: [...entry.pathPatternSegments] } : {}, entry.refPathPattern ? { refPathPattern: entry.refPathPattern } : {}, {
        secretShape: entry.secretShape,
        expectedResolvedValue: entry.expectedResolvedValue,
        includeInPlan: entry.includeInPlan,
        includeInConfigure: entry.includeInConfigure,
        includeInAudit: entry.includeInAudit,
    }, entry.providerIdPathSegmentIndex !== undefined
        ? { providerIdPathSegmentIndex: entry.providerIdPathSegmentIndex }
        : {}, entry.accountIdPathSegmentIndex !== undefined
        ? { accountIdPathSegmentIndex: entry.accountIdPathSegmentIndex }
        : {}, entry.authProfileType ? { authProfileType: entry.authProfileType } : {}, entry.trackProviderShadowing ? { trackProviderShadowing: true } : {}));
}
/**
 * Narrows unknown input to a target id currently present in the compiled registry.
 */
export function isKnownSecretTargetId(value) {
    return (typeof value === "string" && getCompiledSecretTargetRegistryState().knownTargetIds.has(value));
}
/** Checks the static core registry without materializing plugin/channel contracts. */
export function isKnownCoreSecretTargetId(value) {
    return (typeof value === "string" && getCompiledCoreOpenClawTargetState().knownTargetIds.has(value));
}
/**
 * Resolves a secrets apply-plan target against registered target type and path patterns.
 */
export function resolvePlanTargetAgainstRegistry(candidate) {
    const coreEntries = getCompiledCoreOpenClawTargetState().planTargetsByType.get(candidate.type);
    if (coreEntries) {
        return resolvePlanTargetAgainstEntries(candidate, coreEntries);
    }
    const explicitChannelId = candidate.pathSegments[0] === "channels" ? (candidate.pathSegments[1]?.trim() ?? "") : "";
    if (explicitChannelId) {
        if (/[\\/:]/.test(explicitChannelId)) {
            return null;
        }
        const channelEntries = getCompiledChannelOpenClawTargets(explicitChannelId) ?? [];
        const channelTypeEntries = buildTargetTypeIndex(channelEntries).get(candidate.type);
        if (channelTypeEntries) {
            return resolvePlanTargetAgainstEntries(candidate, channelTypeEntries);
        }
    }
    const entries = getCompiledSecretTargetRegistryState().targetsByType.get(candidate.type);
    return resolvePlanTargetAgainstEntries(candidate, entries);
}
function resolvePlanTargetAgainstEntries(candidate, entries) {
    if (!entries || entries.length === 0) {
        return null;
    }
    const pathTokens = candidate.pathTokens ?? candidate.pathSegments;
    for (const entry of entries) {
        if (!entry.includeInPlan) {
            continue;
        }
        const matched = matchPathTokens(pathTokens, entry.pathTokens, {
            allowLegacyArrayString: candidate.allowLegacyArrayString,
        });
        if (!matched) {
            continue;
        }
        const resolved = toResolvedPlanTarget(entry, matched.captures);
        if (!resolved) {
            continue;
        }
        if (candidate.providerId && candidate.providerId.trim().length > 0) {
            if (!resolved.providerId || resolved.providerId !== candidate.providerId) {
                continue;
            }
        }
        if (candidate.accountId && candidate.accountId.trim().length > 0) {
            if (!resolved.accountId || resolved.accountId !== candidate.accountId) {
                continue;
            }
        }
        return resolved;
    }
    return null;
}
/**
 * Resolves a plan-capable secret target by owning config document and concrete path.
 */
export function resolveSecretPlanTargetByPathCore(params) {
    if (params.configFile === "openclaw.json") {
        return resolveConfigSecretTargetByPath(params.pathSegments, params.pathTokens);
    }
    const pathTokens = params.pathTokens ?? params.pathSegments;
    for (const entry of getCompiledSecretTargetRegistryState().authProfilesCompiledSecretTargets) {
        if (!entry.includeInPlan) {
            continue;
        }
        const matched = matchPathTokens(pathTokens, entry.pathTokens);
        if (!matched) {
            continue;
        }
        const resolved = toResolvedPlanTarget(entry, matched.captures);
        if (resolved) {
            return resolved;
        }
    }
    return null;
}
/**
 * Resolves an openclaw.json config path to the matching plan-capable secrets target.
 */
export function resolveConfigSecretTargetByPath(pathSegments, pathTokens = pathSegments) {
    for (const entry of getCompiledCoreOpenClawTargetState().openClawCompiledSecretTargets) {
        if (!entry.includeInPlan) {
            continue;
        }
        const matched = matchPathTokens(pathTokens, entry.pathTokens);
        if (!matched) {
            continue;
        }
        const resolved = toResolvedPlanTarget(entry, matched.captures);
        if (!resolved) {
            continue;
        }
        return resolved;
    }
    const explicitChannelId = pathSegments[0] === "channels" ? (pathSegments[1]?.trim() ?? "") : "";
    const explicitChannelEntries = explicitChannelId
        ? getCompiledChannelOpenClawTargets(explicitChannelId)
        : null;
    // Channel-owned contracts get first chance for explicit channel paths before bundled defaults.
    for (const entry of explicitChannelEntries ?? []) {
        if (!entry.includeInPlan) {
            continue;
        }
        const matched = matchPathTokens(pathTokens, entry.pathTokens);
        if (!matched) {
            continue;
        }
        const resolved = toResolvedPlanTarget(entry, matched.captures);
        if (!resolved) {
            continue;
        }
        return resolved;
    }
    for (const entry of getCompiledSecretTargetRegistryState().openClawCompiledSecretTargets) {
        if (!entry.includeInPlan) {
            continue;
        }
        const matched = matchPathTokens(pathTokens, entry.pathTokens);
        if (!matched) {
            continue;
        }
        const resolved = toResolvedPlanTarget(entry, matched.captures);
        if (!resolved) {
            continue;
        }
        return resolved;
    }
    return null;
}
/** Discovers configured secret-bearing values in openclaw.json. */
export function discoverConfigSecretTargets(config, options = {}) {
    return discoverConfigSecretTargetsByIds(config, undefined, options);
}
/**
 * Discovers configured openclaw.json targets, optionally limited to selected registry ids.
 */
export function discoverConfigSecretTargetsByIds(config, targetIds, options = {}) {
    const env = options.env ?? process.env;
    const allowedTargetIds = normalizeAllowedTargetIds(targetIds);
    const coreState = getCompiledCoreOpenClawTargetState();
    const hasOnlyCoreTargetIds = allowedTargetIds !== null &&
        Array.from(allowedTargetIds).every((targetId) => coreState.knownTargetIds.has(targetId));
    const configuredChannelEntries = !options.manifestRegistry && !hasOnlyCoreTargetIds && !configHasPluginEntries(config)
        ? getConfiguredChannelOpenClawTargets(config, env)
        : null;
    const configuredEntries = hasOnlyCoreTargetIds
        ? coreState.openClawCompiledSecretTargets
        : configuredChannelEntries
            ? [...coreState.openClawCompiledSecretTargets, ...configuredChannelEntries]
            : null;
    const configuredEntriesById = configuredEntries
        ? buildConfigTargetIdIndex(configuredEntries)
        : null;
    const canUseConfiguredEntries = configuredEntries !== null &&
        (allowedTargetIds === null ||
            Array.from(allowedTargetIds).every((targetId) => configuredEntriesById?.has(targetId)));
    const registryState = canUseConfiguredEntries
        ? null
        : getConfiguredSecretTargetRegistryState(config, env, options.manifestRegistry);
    const discoveryEntries = resolveDiscoveryEntries({
        allowedTargetIds,
        defaultEntries: configuredEntries ?? registryState?.openClawCompiledSecretTargets ?? [],
        entriesById: configuredEntriesById ?? registryState?.openClawTargetsById ?? new Map(),
    });
    return discoverSecretTargetsFromEntries(config, discoveryEntries);
}
/**
 * Discovers secret-bearing values in auth-profiles.json store objects.
 */
export function discoverAuthProfileSecretTargets(store, targetIds) {
    const allowedTargetIds = normalizeAllowedTargetIds(targetIds);
    const registryState = getCompiledCoreAuthProfileTargetState();
    const discoveryEntries = resolveDiscoveryEntries({
        allowedTargetIds,
        defaultEntries: registryState.entries,
        entriesById: registryState.entriesById,
    });
    return discoverSecretTargetsFromEntries(store, discoveryEntries);
}
/**
 * Lists auth-profile target entries that participate in plaintext/unresolved-ref audit.
 */
export function listAuthProfileSecretTargetEntries() {
    return getCoreSecretTargetRegistry().filter((entry) => entry.configFile === "auth-profile-store" && entry.includeInAudit);
}
