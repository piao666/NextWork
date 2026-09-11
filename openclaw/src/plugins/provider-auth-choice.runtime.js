// Runtime boundary for resolving provider auth choices from plugins.
import { resolveProviderPluginChoiceCore as resolveProviderPluginChoiceImpl, runProviderModelSelectedHookCore as runProviderModelSelectedHookImpl, } from "./provider-wizard.js";
import { resolvePluginProvidersCore as resolvePluginProvidersImpl } from "./providers.runtime.js";
import { resolvePluginSetupProviderCore as resolvePluginSetupProviderImpl } from "./setup-registry.js";
/** Runtime wrapper for provider plugin wizard choice resolution. */
export function resolveProviderPluginChoice(...args) {
    return resolveProviderPluginChoiceImpl(...args);
}
/** Runtime wrapper for provider model-selected hook dispatch. */
export function runProviderModelSelectedHook(...args) {
    return runProviderModelSelectedHookImpl(...args);
}
/** Runtime wrapper for registered model provider discovery. */
export function resolvePluginProviders(...args) {
    return resolvePluginProvidersImpl(...args);
}
/** Runtime wrapper for plugin setup-provider discovery. */
export function resolvePluginSetupProvider(...args) {
    return resolvePluginSetupProviderImpl(...args);
}
