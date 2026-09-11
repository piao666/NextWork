/**
 * Loads model catalog views for browse/search UI surfaces.
 */
import { clampTimerTimeoutMs, resolveTimerTimeoutMs, } from "@openclaw/normalization-core/number-coercion";
import { buildConfiguredModelCatalog, LEGACY_MODEL_POLICY_ALLOW_CONFIG_PATH, parseConfiguredModelVisibilityEntries, } from "./model-selection-shared.js";
/**
 * Loads the model catalog shape used by browse/list commands without letting optional
 * provider discovery stall the CLI path.
 */
const DEFAULT_MODEL_CATALOG_BROWSE_TIMEOUT_MS = 750;
/** Source-authored provider rows for inventory UIs, independent of picker allowlists. */
export function buildProviderConfigModelCatalogForBrowse(params) {
    return buildConfiguredModelCatalog(params).toSorted((a, b) => a.provider.localeCompare(b.provider) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id));
}
/** True when a browse view requires the full published catalog generation. */
export function modelCatalogBrowseRequiresFullDiscovery(params) {
    const view = params.view ?? "default";
    if (view === "all") {
        return true;
    }
    const visibility = parseConfiguredModelVisibilityEntries({
        cfg: params.cfg,
        agentId: params.agentId,
    });
    if (visibility.providerWildcards.size === 0) {
        return false;
    }
    // An explicit modelPolicy.allow provider wildcard makes model pickers,
    // configured views, and provider-config inventory resolve against the
    // discovered catalog so key-scoped runtime rows appear without an explicit
    // allowlist entry (see openclaw#115953). Legacy agents.defaults.models
    // wildcard entries keep the historical read-only default path and only
    // escalate the configured view, as before.
    if (visibility.configPath === LEGACY_MODEL_POLICY_ALLOW_CONFIG_PATH) {
        return view === "configured";
    }
    return true;
}
function resolveModelCatalogBrowseTimeoutMs(value) {
    return (clampTimerTimeoutMs(value, 1) ??
        resolveTimerTimeoutMs(DEFAULT_MODEL_CATALOG_BROWSE_TIMEOUT_MS, 1));
}
/** Loads an explicit logical/physical catalog snapshot for route-aware browse surfaces. */
export async function loadPreparedModelCatalogSnapshotForBrowse(params) {
    const view = params.view ?? "default";
    const requiresFullDiscovery = params.preparedOnly !== true &&
        (params.refresh === true ||
            modelCatalogBrowseRequiresFullDiscovery({
                cfg: params.cfg,
                agentId: params.agentId,
                view,
            }));
    // Implicit inventory reads stay bounded; explicit refreshes complete unless their caller
    // explicitly requests a full-discovery deadline.
    const shouldTimeoutFullDiscovery = params.timeoutFullDiscovery === true ||
        (params.refresh !== true &&
            requiresFullDiscovery &&
            (view === "default" || view === "provider-config"));
    const catalogPromise = params.loadCatalog({
        readOnly: !requiresFullDiscovery,
        ...(requiresFullDiscovery && params.refresh ? { refresh: true } : {}),
    });
    if ((requiresFullDiscovery || params.refresh === true) && !shouldTimeoutFullDiscovery) {
        return await catalogPromise;
    }
    let timeout;
    const timeoutMs = resolveModelCatalogBrowseTimeoutMs(params.timeoutMs);
    const catalogResult = catalogPromise.then((value) => ({ kind: "catalog", value }));
    const timeoutPromise = new Promise((resolve) => {
        timeout = globalThis.setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
        timeout.unref?.();
    });
    try {
        const result = await Promise.race([catalogResult, timeoutPromise]);
        if (result.kind === "timeout") {
            // The browse path may return partial/empty results; keep late catalog failures off stderr.
            catalogPromise.catch(() => undefined);
            params.onTimeout?.(timeoutMs);
            return { entries: [], routeVariants: [] };
        }
        return result.value;
    }
    finally {
        if (timeout) {
            globalThis.clearTimeout(timeout);
        }
    }
}
