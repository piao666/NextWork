// Maintains interactive plugin registry entries discovered from manifests.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { normalizePluginInteractiveNamespace, resolvePluginInteractiveMatch, toPluginInteractiveRegistryKey, validatePluginInteractiveNamespace, } from "./interactive-shared.js";
import { clearPluginInteractiveHandlersState } from "./interactive-state.js";
import { getActivePluginChannelRegistry, getPluginRegistrationContext, requireActivePluginChannelRegistry, resolveDirectPluginRegistrationOwner, } from "./runtime.js";
const getInteractiveHandlers = () => getActivePluginChannelRegistry()?.interactiveHandlers ?? [];
function requireInteractiveRegistrationRegistry() {
    return getPluginRegistrationContext()?.registry ?? requireActivePluginChannelRegistry();
}
function asInteractiveHandlerLookup(registrations) {
    return {
        get: (key) => registrations.find((entry) => toPluginInteractiveRegistryKey(entry.channel, entry.namespace) === key),
    };
}
/** Resolves a channel payload to a registered plugin interactive namespace handler. */
export function resolvePluginInteractiveNamespaceMatch(channel, data) {
    return resolvePluginInteractiveMatch({
        interactiveHandlers: asInteractiveHandlerLookup(getInteractiveHandlers()),
        channel,
        data,
    });
}
/** Resolves a handler from registry-owned registrations without changing global state. */
export function resolvePluginInteractiveRegistrationsMatch(registrations, channel, data) {
    return resolvePluginInteractiveMatch({
        interactiveHandlers: asInteractiveHandlerLookup(registrations),
        channel,
        data,
    });
}
/** Registers one plugin interactive namespace for a channel. */
function registerPluginInteractiveHandlerWithOptions(registrations, pluginId, registration, opts) {
    const namespace = normalizePluginInteractiveNamespace(registration.namespace);
    const validationError = validatePluginInteractiveNamespace(namespace);
    if (validationError) {
        return { ok: false, error: validationError };
    }
    const key = toPluginInteractiveRegistryKey(registration.channel, namespace);
    const existing = registrations.find((entry) => toPluginInteractiveRegistryKey(entry.channel, entry.namespace) === key);
    if (existing) {
        return {
            ok: false,
            error: `Interactive handler namespace "${namespace}" already registered by plugin "${existing.pluginId}"`,
        };
    }
    registrations.push({
        ...registration,
        namespace,
        channel: normalizeOptionalLowercaseString(registration.channel) ?? "",
        pluginId,
        pluginName: opts?.pluginName,
        pluginRoot: opts?.pluginRoot,
    });
    return { ok: true };
}
/** Registers one process-global interactive handler. */
export function registerPluginInteractiveHandler(pluginId, registration, opts) {
    return registerPluginInteractiveHandlerWithOptions(requireInteractiveRegistrationRegistry().interactiveHandlers, resolveDirectPluginRegistrationOwner(pluginId) ?? pluginId, registration, opts);
}
/** Registers one handler whose lifetime follows its owning plugin registry. */
export function registerPluginInteractiveHandlerInRegistry(registry, pluginId, registration, opts) {
    return registerPluginInteractiveHandlerWithOptions(registry.interactiveHandlers, pluginId, registration, opts);
}
/** Registers one compatibility handler in the currently selected channel registry. */
export function registerRegistryPluginInteractiveHandler(pluginId, registration, opts) {
    return registerPluginInteractiveHandlerWithOptions(requireInteractiveRegistrationRegistry().interactiveHandlers, resolveDirectPluginRegistrationOwner(pluginId) ?? pluginId, registration, opts);
}
/** Clears all active plugin interactive handlers. */
export function clearPluginInteractiveHandlers() {
    requireActivePluginChannelRegistry().interactiveHandlers.length = 0;
    clearPluginInteractiveHandlersState();
}
