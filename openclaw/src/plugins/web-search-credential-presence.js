// Checks web-search credential presence from config and plugin metadata.
import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { loadManifestMetadataSnapshot } from "./manifest-contract-eligibility.js";
function hasConfiguredCredentialValue(value) {
    if (typeof value === "string") {
        return value.trim().length > 0;
    }
    return value !== undefined && value !== null;
}
function hasConfiguredSearchCredentialCandidate(searchConfig) {
    const record = asOptionalObjectRecord(searchConfig);
    if (!record) {
        return false;
    }
    return Object.entries(record).some(([key, value]) => key !== "enabled" && hasConfiguredCredentialValue(value));
}
function hasConfiguredPluginWebSearchCandidate(config) {
    const entries = asOptionalObjectRecord(config.plugins?.entries);
    if (!entries) {
        return false;
    }
    return Object.values(entries).some((entry) => {
        const pluginConfig = asOptionalObjectRecord(entry)?.config;
        return hasConfiguredSearchCredentialCandidate(asOptionalObjectRecord(pluginConfig)?.webSearch);
    });
}
function hasManifestWebSearchEnvCredentialCandidate(params) {
    const env = params.env;
    if (!env) {
        return false;
    }
    return loadManifestMetadataSnapshot({
        config: params.config,
        env,
    }).plugins.some((plugin) => {
        if (params.origin && plugin.origin !== params.origin) {
            return false;
        }
        if ((plugin.contracts?.webSearchProviders?.length ?? 0) === 0) {
            return false;
        }
        const envVars = (plugin.setup?.providers ?? []).flatMap((provider) => provider.envVars ?? []);
        return envVars.some((envVar) => hasConfiguredCredentialValue(env[envVar]));
    });
}
export function hasConfiguredWebSearchCredential(params) {
    const searchConfig = params.searchConfig ??
        params.config.tools?.web?.search;
    return (hasConfiguredSearchCredentialCandidate(searchConfig) ||
        hasConfiguredPluginWebSearchCandidate(params.config) ||
        hasManifestWebSearchEnvCredentialCandidate({
            config: params.config,
            env: params.env,
            origin: params.origin,
        }));
}
