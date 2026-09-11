import { validateAndSanitizeRemoteModelCatalogBundle, } from "@openclaw/model-catalog-core";
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { compareOpenClawVersions } from "../config/version.js";
import { VERSION } from "../version.js";
import { bundledCatalogGeneratedAt } from "./bundled-catalog-stamp.js";
import { isRemoteModelCatalogRefreshEnabled, resolveRemoteCatalogUrl } from "./remote-config.js";
import { readRemoteModelCatalog } from "./remote-store.js";
let cachedOverlay;
let readBundledGeneratedAt = bundledCatalogGeneratedAt;
let readStoredCatalog = readRemoteModelCatalog;
function isCompatible(bundle) {
    if (!bundle.minVersion) {
        return true;
    }
    const comparison = compareOpenClawVersions(VERSION, bundle.minVersion);
    return comparison !== null && comparison >= 0;
}
function getActiveRemoteModelCatalog(config) {
    if (!isRemoteModelCatalogRefreshEnabled(config)) {
        return undefined;
    }
    try {
        const sourceUrl = resolveRemoteCatalogUrl(config);
        if (cachedOverlay?.sourceUrl === sourceUrl) {
            return cachedOverlay.value ?? undefined;
        }
        const bundledGeneratedAt = readBundledGeneratedAt();
        if (bundledGeneratedAt === undefined) {
            cachedOverlay = { sourceUrl, value: null };
            return undefined;
        }
        const stored = readStoredCatalog();
        if (!stored || stored.source_url !== sourceUrl) {
            cachedOverlay = { sourceUrl, value: null };
            return undefined;
        }
        const bundle = validateAndSanitizeRemoteModelCatalogBundle(JSON.parse(stored.bundle_json));
        if (bundle.generatedAt <= bundledGeneratedAt || !isCompatible(bundle)) {
            cachedOverlay = { sourceUrl, value: null };
            return undefined;
        }
        const value = {
            providers: bundle.providers,
            ...(bundle.pricing ? { pricing: bundle.pricing } : {}),
        };
        cachedOverlay = { sourceUrl, value };
        return value;
    }
    catch {
        cachedOverlay = undefined;
        return undefined;
    }
}
export function getRemoteModelCatalogProviderOverlay(config, provider) {
    const providerId = normalizeProviderId(provider);
    return providerId ? getActiveRemoteModelCatalog(config)?.providers[providerId] : undefined;
}
export function getRemoteModelCatalogPricing(config) {
    return getActiveRemoteModelCatalog(config)?.pricing;
}
function resetRemoteModelCatalogOverlayForTest() {
    cachedOverlay = undefined;
}
function setRemoteModelCatalogOverlaySourcesForTest(sources) {
    cachedOverlay = undefined;
    readBundledGeneratedAt = sources?.bundledGeneratedAt ?? bundledCatalogGeneratedAt;
    readStoredCatalog = sources?.readStoredCatalog ?? readRemoteModelCatalog;
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.remoteModelCatalogOverlayTestApi")] = {
        resetRemoteModelCatalogOverlayForTest,
        setRemoteModelCatalogOverlaySourcesForTest,
    };
}
