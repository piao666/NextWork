import { getActivePluginRegistry, getPluginRegistrationContext, requireActivePluginRegistry, } from "./runtime.js";
function listActiveRegistrations() {
    return getActivePluginRegistry()?.legacyInternalHooks ?? [];
}
export function listLegacyPluginInternalHooks(event) {
    return listActiveRegistrations()
        .filter((registration) => registration.event === event)
        .map((registration) => registration.handler);
}
export function listLegacyPluginInternalHookEventKeys() {
    return [...new Set(listActiveRegistrations().map((registration) => registration.event))];
}
export function clearLegacyPluginInternalHooks() {
    const context = getPluginRegistrationContext();
    (context?.registry ?? requireActivePluginRegistry()).legacyInternalHooks.length = 0;
}
