/**
 * Shared token/cost formatting and pricing lookup helpers for CLI, TUI, gateway, and status output.
 * Keep this module synchronous; request paths call it while rendering usage summaries.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { listAgentEntries, resolveAgentDir, tryResolveDefaultAgentId, } from "../agents/agent-scope-config.js";
import { modelKey, normalizeModelRef, normalizeProviderId } from "../agents/model-selection.js";
import { resolveStateDir } from "../config/paths.js";
import { tryReadJsonSync } from "../infra/json-files.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { modelCatalogPricingFingerprint, resolveCatalogModelPricing, resolveHostedModelPricing, } from "../model-catalog/pricing.js";
import { normalizeModelCostConfig, normalizeResolvedPricing, } from "./usage-format-pricing.js";
export { formatTokenCount } from "./token-format.js";
const EMPTY_PROVIDER_COST_INDEX = new Map();
const MODELS_JSON_COST_CACHE_LIMIT = 128;
const MODEL_KEY_CACHE_LIMIT = 4096;
let modelsJsonCostCacheByAgentDir = new Map();
let providerCostIndexByConfig = new WeakMap();
let modelKeyCache = new Map();
let sortedPricingTiersByInput = new WeakMap();
/** Formats a USD amount for usage summaries, keeping tiny costs visible. */
export function formatUsd(value) {
    if (value === undefined || !Number.isFinite(value)) {
        return undefined;
    }
    if (value >= 0.01) {
        return `$${value.toFixed(2)}`;
    }
    return `$${value.toFixed(4)}`;
}
function toResolvedModelKey(params) {
    const cacheKey = [
        "resolved",
        params.allowPluginNormalization === false ? "raw" : "default",
        params.provider ?? "",
        params.model ?? "",
    ].join("\0");
    if (modelKeyCache.has(cacheKey)) {
        return modelKeyCache.get(cacheKey) ?? null;
    }
    const provider = normalizeOptionalString(params.provider);
    const model = normalizeOptionalString(params.model);
    if (!provider || !model) {
        cacheModelKey(cacheKey, null);
        return null;
    }
    const normalized = normalizeModelRef(provider, model, {
        allowManifestNormalization: params.allowPluginNormalization === false ? false : undefined,
        allowPluginNormalization: params.allowPluginNormalization,
    });
    const key = modelKey(normalized.provider, normalized.model);
    cacheModelKey(cacheKey, key);
    return key;
}
function toDirectModelKey(params) {
    const cacheKey = ["direct", params.provider ?? "", params.model ?? ""].join("\0");
    if (modelKeyCache.has(cacheKey)) {
        return modelKeyCache.get(cacheKey) ?? null;
    }
    const provider = normalizeProviderId(normalizeOptionalString(params.provider) ?? "");
    const model = normalizeOptionalString(params.model);
    if (!provider || !model) {
        cacheModelKey(cacheKey, null);
        return null;
    }
    const key = modelKey(provider, model);
    cacheModelKey(cacheKey, key);
    return key;
}
function cacheModelKey(cacheKey, key) {
    if (modelKeyCache.size >= MODEL_KEY_CACHE_LIMIT) {
        modelKeyCache.clear();
    }
    modelKeyCache.set(cacheKey, key);
}
function shouldUseNormalizedCostLookup(params) {
    const provider = normalizeProviderId(normalizeOptionalString(params.provider) ?? "");
    const model = normalizeOptionalString(params.model) ?? "";
    if (!provider || !model) {
        return false;
    }
    return provider === "anthropic" || provider === "openrouter" || provider === "vercel-ai-gateway";
}
function isRawModelCostConfig(value) {
    return value !== null && typeof value === "object";
}
function buildProviderCostStructureFingerprint(providers) {
    if (!providers) {
        return "";
    }
    return Object.entries(providers)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .flatMap(([providerKey, providerConfig]) => (providerConfig?.models ?? []).map((model) => `${providerKey}\0${model.id}\0${isRawModelCostConfig(model.cost) ? "cost" : "metadata"}`))
        .join("\0");
}
function buildProviderCostIndexBundle(providers, options) {
    const entries = new Map();
    const sources = new Map();
    const structureFingerprint = buildProviderCostStructureFingerprint(providers);
    if (!providers) {
        return { entries, sources, structureFingerprint };
    }
    for (const [providerKey, providerConfig] of Object.entries(providers)) {
        const normalizedProvider = normalizeProviderId(providerKey);
        for (const model of providerConfig?.models ?? []) {
            const normalized = normalizeModelRef(normalizedProvider, model.id, {
                allowManifestNormalization: options?.allowManifestNormalization ??
                    (options?.allowPluginNormalization === false ? false : undefined),
                allowPluginNormalization: options?.allowPluginNormalization,
            });
            const key = modelKey(normalized.provider, normalized.model);
            if (!isRawModelCostConfig(model.cost)) {
                continue;
            }
            const rawCost = model.cost;
            entries.set(key, normalizeModelCostConfig(rawCost));
            sources.set(key, {
                fingerprint: buildModelCostFingerprint(rawCost),
                model,
                providerKey,
                rawCost,
            });
        }
    }
    return { entries, sources, structureFingerprint };
}
function buildProviderCostIndex(providers, options) {
    return buildProviderCostIndexBundle(providers, options).entries;
}
function getProviderCostIndex(providers, options) {
    if (!providers) {
        return EMPTY_PROVIDER_COST_INDEX;
    }
    const isRawLookup = options?.allowPluginNormalization === false &&
        (options.allowManifestNormalization === false ||
            options.allowManifestNormalization === undefined);
    const isDefaultNormalizedLookup = options?.allowPluginNormalization !== false &&
        options?.allowManifestNormalization === undefined;
    if (!isRawLookup && !isDefaultNormalizedLookup) {
        return buildProviderCostIndex(providers, options);
    }
    let cache = providerCostIndexByConfig.get(providers);
    if (!cache) {
        cache = {};
        providerCostIndexByConfig.set(providers, cache);
    }
    if (isRawLookup) {
        cache.rawEntries ??= buildProviderCostIndexBundle(providers, {
            allowManifestNormalization: false,
            allowPluginNormalization: false,
        });
        const rawOptions = {
            allowManifestNormalization: false,
            allowPluginNormalization: false,
        };
        if (refreshProviderCostIndexMutations(cache.rawEntries, providers, rawOptions) === "rebuild") {
            cache.rawEntries = buildProviderCostIndexBundle(providers, rawOptions);
        }
        if (cache.rawEntries.structureFingerprint !== buildProviderCostStructureFingerprint(providers)) {
            cache.rawEntries = buildProviderCostIndexBundle(providers, rawOptions);
        }
        return cache.rawEntries.entries;
    }
    cache.normalizedEntries ??= buildProviderCostIndexBundle(providers);
    if (refreshProviderCostIndexMutations(cache.normalizedEntries, providers) === "rebuild") {
        cache.normalizedEntries = buildProviderCostIndexBundle(providers);
    }
    if (cache.normalizedEntries.structureFingerprint !==
        buildProviderCostStructureFingerprint(providers)) {
        cache.normalizedEntries = buildProviderCostIndexBundle(providers);
    }
    return cache.normalizedEntries.entries;
}
function loadModelsJsonCostIndex(options) {
    const useRawEntries = options?.allowPluginNormalization === false;
    const agentDir = options?.agentDir;
    if (!agentDir) {
        return EMPTY_PROVIDER_COST_INDEX;
    }
    const modelsPath = path.join(agentDir, "models.json");
    try {
        let modelsJsonCostCache = modelsJsonCostCacheByAgentDir.get(agentDir);
        if (!modelsJsonCostCache) {
            const parsed = tryReadJsonSync(modelsPath);
            if (!parsed) {
                return EMPTY_PROVIDER_COST_INDEX;
            }
            modelsJsonCostCache = {
                path: modelsPath,
                providers: parsed?.providers,
                normalizedEntries: null,
                rawEntries: null,
            };
            pruneMapToMaxSize(modelsJsonCostCacheByAgentDir, MODELS_JSON_COST_CACHE_LIMIT - 1);
            modelsJsonCostCacheByAgentDir.set(agentDir, modelsJsonCostCache);
        }
        if (useRawEntries) {
            modelsJsonCostCache.rawEntries ??= getProviderCostIndex(modelsJsonCostCache.providers, {
                allowPluginNormalization: false,
            });
            return modelsJsonCostCache.rawEntries;
        }
        modelsJsonCostCache.normalizedEntries ??= getProviderCostIndex(modelsJsonCostCache.providers);
        return modelsJsonCostCache.normalizedEntries;
    }
    catch {
        return EMPTY_PROVIDER_COST_INDEX;
    }
}
function resolveCostAgentDir(config, agentDir) {
    if (agentDir) {
        return agentDir;
    }
    if (config && listAgentEntries(config).length > 0) {
        const defaultAgentId = tryResolveDefaultAgentId(config);
        return defaultAgentId ? resolveAgentDir(config, defaultAgentId) : undefined;
    }
    // Config-less and pricing-only lookups are shipped APIs for the historical
    // main models.json. Full runtime configs resolve their roster default above.
    return path.join(resolveStateDir(), "agents", "main", "agent");
}
function findConfiguredProviderCost(params) {
    const key = toResolvedModelKey(params);
    if (!key) {
        return undefined;
    }
    return getProviderCostFromIndex(params.config?.models?.providers, key, {
        allowPluginNormalization: params.allowPluginNormalization,
    });
}
function stableCostFingerprintValue(value) {
    if (typeof value === "number") {
        return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
    }
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map((entry) => stableCostFingerprintValue(entry)).join(",")}]`;
    }
    const record = value;
    return `{${Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .toSorted()
        .map((key) => `${JSON.stringify(key)}:${stableCostFingerprintValue(record[key])}`)
        .join(",")}}`;
}
function buildModelCostFingerprint(cost) {
    const tierFingerprint = Array.isArray(cost.tieredPricing)
        ? cost.tieredPricing.flatMap((tier) => {
            const range = Array.isArray(tier.range) ? tier.range : [];
            return [tier.input, tier.output, tier.cacheRead, tier.cacheWrite, ...range];
        })
        : [];
    return [cost.input, cost.output, cost.cacheRead, cost.cacheWrite, ...tierFingerprint].join("|");
}
function isProviderCostSourceCurrent(providers, source, key, options) {
    const providerConfig = providers[source.providerKey];
    if (!providerConfig?.models?.includes(source.model)) {
        return false;
    }
    const normalized = normalizeModelRef(normalizeProviderId(source.providerKey), source.model.id, {
        allowManifestNormalization: options?.allowManifestNormalization ??
            (options?.allowPluginNormalization === false ? false : undefined),
        allowPluginNormalization: options?.allowPluginNormalization,
    });
    return modelKey(normalized.provider, normalized.model) === key;
}
function refreshProviderCostIndexEntry(index, key, providers, options) {
    const source = index.sources.get(key);
    if (!source) {
        return "current";
    }
    if (providers && !isProviderCostSourceCurrent(providers, source, key, options)) {
        return "rebuild";
    }
    if (!isRawModelCostConfig(source.model.cost)) {
        return "rebuild";
    }
    if (source.model.cost !== source.rawCost) {
        source.rawCost = source.model.cost;
    }
    const fingerprint = buildModelCostFingerprint(source.rawCost);
    if (source.fingerprint === fingerprint) {
        return "current";
    }
    source.fingerprint = fingerprint;
    index.entries.set(key, normalizeModelCostConfig(source.rawCost));
    return "current";
}
function refreshProviderCostIndexMutations(index, providers, options) {
    for (const key of index.sources.keys()) {
        if (refreshProviderCostIndexEntry(index, key, providers, options) === "rebuild") {
            return "rebuild";
        }
    }
    return "current";
}
function hasProviderCostSourceForKey(providers, key, options) {
    for (const [providerKey, providerConfig] of Object.entries(providers)) {
        const normalizedProvider = normalizeProviderId(providerKey);
        for (const model of providerConfig?.models ?? []) {
            if (!isRawModelCostConfig(model.cost)) {
                continue;
            }
            const normalized = normalizeModelRef(normalizedProvider, model.id, {
                allowManifestNormalization: options?.allowManifestNormalization ??
                    (options?.allowPluginNormalization === false ? false : undefined),
                allowPluginNormalization: options?.allowPluginNormalization,
            });
            if (modelKey(normalized.provider, normalized.model) === key) {
                return true;
            }
        }
    }
    return false;
}
function getProviderCostFromIndex(providers, key, options) {
    if (!providers) {
        return undefined;
    }
    const isRawLookup = options?.allowPluginNormalization === false &&
        (options.allowManifestNormalization === false ||
            options.allowManifestNormalization === undefined);
    const isDefaultNormalizedLookup = options?.allowPluginNormalization !== false &&
        options?.allowManifestNormalization === undefined;
    if (!isRawLookup && !isDefaultNormalizedLookup) {
        return buildProviderCostIndex(providers, options).get(key);
    }
    let cache = providerCostIndexByConfig.get(providers);
    if (!cache) {
        cache = {};
        providerCostIndexByConfig.set(providers, cache);
    }
    const index = isRawLookup
        ? (cache.rawEntries ??= buildProviderCostIndexBundle(providers, {
            allowManifestNormalization: false,
            allowPluginNormalization: false,
        }))
        : (cache.normalizedEntries ??= buildProviderCostIndexBundle(providers));
    const sourceMissingWithStructuralChange = !index.sources.has(key) &&
        index.structureFingerprint !== buildProviderCostStructureFingerprint(providers);
    const sourceMissingWithNewCost = !index.sources.has(key) && hasProviderCostSourceForKey(providers, key, options);
    if (refreshProviderCostIndexEntry(index, key, providers, options) === "rebuild" ||
        sourceMissingWithStructuralChange ||
        sourceMissingWithNewCost) {
        const rebuilt = buildProviderCostIndexBundle(providers, isRawLookup
            ? {
                allowManifestNormalization: false,
                allowPluginNormalization: false,
            }
            : undefined);
        if (isRawLookup) {
            cache.rawEntries = rebuilt;
        }
        else {
            cache.normalizedEntries = rebuilt;
        }
        return rebuilt.entries.get(key);
    }
    return index.entries.get(key);
}
function serializeCostIndex(entries) {
    return Array.from(entries.entries()).toSorted(([a], [b]) => a.localeCompare(b));
}
/**
 * Fingerprints all model-pricing sources that can affect usage cost estimates.
 * Consumers cache this value to know when resolved cost entries need recomputation.
 */
export function resolveModelCostConfigFingerprint(config, agentDir) {
    const resolvedAgentDir = resolveCostAgentDir(config, agentDir);
    const serialized = stableCostFingerprintValue({
        configuredRaw: serializeCostIndex(getProviderCostIndex(config?.models?.providers, { allowPluginNormalization: false })),
        configuredNormalized: serializeCostIndex(getProviderCostIndex(config?.models?.providers)),
        modelsJsonRaw: serializeCostIndex(loadModelsJsonCostIndex({
            agentDir: resolvedAgentDir,
            allowPluginNormalization: false,
        })),
        modelsJsonNormalized: serializeCostIndex(loadModelsJsonCostIndex({ agentDir: resolvedAgentDir })),
        catalogPricing: modelCatalogPricingFingerprint(config),
    });
    return createHash("sha256").update(serialized).digest("hex");
}
/**
 * Resolves pricing for a provider/model pair from local models.json, configured models, then gateway cache.
 * Direct keys win before plugin normalization so configured pricing does not trigger provider discovery.
 */
export function resolveModelCostConfig(params) {
    const rawKey = toDirectModelKey(params);
    if (!rawKey) {
        return undefined;
    }
    const agentDir = resolveCostAgentDir(params.config, params.agentDir);
    // Favor direct configured keys first so local pricing/status lookups stay
    // synchronous and do not drag plugin/provider discovery into the hot path.
    const rawModelsJsonCost = loadModelsJsonCostIndex({
        agentDir,
        allowPluginNormalization: false,
    }).get(rawKey);
    if (rawModelsJsonCost) {
        return rawModelsJsonCost;
    }
    const rawConfiguredCost = findConfiguredProviderCost({
        ...params,
        allowPluginNormalization: false,
    });
    if (rawConfiguredCost) {
        return rawConfiguredCost;
    }
    if (params.allowPluginNormalization === false) {
        return undefined;
    }
    if (shouldUseNormalizedCostLookup(params)) {
        const key = toResolvedModelKey(params);
        if (key && key !== rawKey) {
            const modelsJsonCost = loadModelsJsonCostIndex({ agentDir }).get(key);
            if (modelsJsonCost) {
                return modelsJsonCost;
            }
            const configuredCost = findConfiguredProviderCost(params);
            if (configuredCost) {
                return configuredCost;
            }
        }
    }
    const catalogPricing = resolveCatalogModelPricing({
        config: params.config,
        provider: params.provider ?? "",
        model: params.model ?? "",
    });
    if (catalogPricing) {
        return normalizeResolvedPricing(catalogPricing);
    }
    const hostedPricing = resolveHostedModelPricing({
        config: params.config,
        provider: params.provider ?? "",
        model: params.model ?? "",
    });
    return hostedPricing ? normalizeResolvedPricing(hostedPricing) : undefined;
}
const toNumber = (value) => typeof value === "number" && Number.isFinite(value) ? value : 0;
function selectPricingTier(tiers, input) {
    const sortedTiers = getSortedPricingTiers(tiers);
    if (sortedTiers.length === 0) {
        return undefined;
    }
    if (input <= 0) {
        return sortedTiers[0];
    }
    for (const tier of sortedTiers) {
        const [start, end] = tier.range;
        if (input >= start && input < end) {
            return tier;
        }
    }
    for (let index = sortedTiers.length - 1; index >= 0; index -= 1) {
        const tier = expectDefined(sortedTiers[index], "sorted tiers entry at index");
        if (input >= tier.range[0]) {
            return tier;
        }
    }
    return sortedTiers[0];
}
function getSortedPricingTiers(tiers) {
    const cached = sortedPricingTiersByInput.get(tiers);
    if (cached) {
        return cached;
    }
    const sorted = tiers.toSorted((a, b) => a.range[0] - b.range[0]);
    sortedPricingTiersByInput.set(tiers, sorted);
    return sorted;
}
function computeTieredCost(tiers, input, output, cacheRead, cacheWrite) {
    const tier = selectPricingTier(tiers, input);
    if (!tier) {
        return 0;
    }
    return (input * tier.input +
        output * tier.output +
        cacheRead * tier.cacheRead +
        cacheWrite * tier.cacheWrite);
}
/**
 * Estimates USD usage cost from normalized token totals.
 * Tiered pricing selects one whole-request tier by input size; it does not blend tiers.
 */
export function estimateUsageCost(params) {
    const usage = params.usage;
    const cost = params.cost;
    if (!usage || !cost) {
        return undefined;
    }
    const input = toNumber(usage.input);
    const output = toNumber(usage.output);
    const cacheRead = toNumber(usage.cacheRead);
    const cacheWrite = toNumber(usage.cacheWrite);
    let total;
    if (cost.tieredPricing && cost.tieredPricing.length > 0) {
        total = computeTieredCost(cost.tieredPricing, input, output, cacheRead, cacheWrite);
    }
    else {
        total =
            input * cost.input +
                output * cost.output +
                cacheRead * cost.cacheRead +
                cacheWrite * cost.cacheWrite;
    }
    if (!Number.isFinite(total)) {
        return undefined;
    }
    return total / 1000000;
}
export function resetUsageFormatCachesForTest() {
    modelsJsonCostCacheByAgentDir = new Map();
    providerCostIndexByConfig = new WeakMap();
    modelKeyCache = new Map();
    sortedPricingTiersByInput = new WeakMap();
}
