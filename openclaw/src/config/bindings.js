function normalizeBindingType(binding) {
    // Missing `type` is the legacy/default route binding shape.
    return binding.type === "acp" ? "acp" : "route";
}
/** Narrows a configured binding to the channel route form. */
export function isRouteBinding(binding) {
    return normalizeBindingType(binding) === "route";
}
function isAcpBinding(binding) {
    return normalizeBindingType(binding) === "acp";
}
/** Returns the configured binding list, treating missing/non-array config as empty. */
export function listConfiguredBindings(cfg) {
    return Array.isArray(cfg.bindings) ? cfg.bindings : [];
}
/** Lists channel route bindings, including legacy bindings without an explicit type. */
export function listRouteBindings(cfg) {
    return listConfiguredBindings(cfg).filter(isRouteBinding);
}
/** Lists ACP conversation bindings only. */
export function listAcpBindings(cfg) {
    return listConfiguredBindings(cfg).filter(isAcpBinding);
}
