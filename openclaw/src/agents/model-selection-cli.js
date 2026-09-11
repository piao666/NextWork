import { resolveRuntimeCliBackends } from "../plugins/cli-backends.runtime.js";
import { resolvePluginSetupCliBackendDescriptor, resolvePluginSetupCliBackendIds, } from "../plugins/setup-registry.runtime.js";
import { normalizeProviderId } from "./model-ref-shared.js";
/** Prepare one CLI-provider lookup for request paths that classify multiple models. */
export function prepareCliProviderClassifier(cfg) {
    const providers = new Set([
        ...resolveRuntimeCliBackends().map((backend) => backend.id),
        ...resolvePluginSetupCliBackendIds({ config: cfg }),
    ].map(normalizeProviderId));
    return (provider) => providers.has(normalizeProviderId(provider));
}
/** Return true when a provider id resolves to a configured or plugin CLI backend. */
export function isCliProvider(provider, cfg) {
    const normalized = normalizeProviderId(provider);
    const cliBackends = resolveRuntimeCliBackends();
    if (cliBackends.some((backend) => normalizeProviderId(backend.id) === normalized)) {
        return true;
    }
    if (resolvePluginSetupCliBackendDescriptor({ backend: normalized, config: cfg })) {
        return true;
    }
    return false;
}
