/**
 * Runtime bridge for provider-owned model id normalization hooks. Source and
 * built artifacts can resolve different extensions, so this module probes both
 * once and caches the result.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Built code loads .js while source/test paths may still resolve .ts. Try both
// once, then cache the absence to avoid repeated require work on hot paths.
const PROVIDER_RUNTIME_CANDIDATES = [
    "../plugins/provider-runtime.js",
    "../plugins/provider-runtime.ts",
];
let providerRuntimeModule;
let providerRuntimeLoadAttempted = false;
function loadProviderRuntime() {
    if (providerRuntimeModule) {
        return providerRuntimeModule;
    }
    if (providerRuntimeLoadAttempted) {
        return null;
    }
    providerRuntimeLoadAttempted = true;
    for (const candidate of PROVIDER_RUNTIME_CANDIDATES) {
        try {
            providerRuntimeModule = require(candidate);
            return providerRuntimeModule;
        }
        catch {
            // Try source/runtime candidates in order.
        }
    }
    return null;
}
/** Normalizes provider model ids through plugin runtime hooks when available. */
export function normalizeProviderModelIdWithRuntime(params) {
    return loadProviderRuntime()?.normalizeProviderModelIdWithPlugin(params);
}
