// Object identity is the host-only channel; public payload fields and clones cannot forge it.
const hostPluginUsageIds = new WeakMap();
export function markHostPluginUsageDiagnosticEvent(event, hostPluginId) {
    const normalizedHostPluginId = hostPluginId?.trim();
    if (normalizedHostPluginId) {
        hostPluginUsageIds.set(event, normalizedHostPluginId);
    }
    return event;
}
export function consumeHostPluginUsageDiagnosticEvent(event) {
    const hostPluginId = hostPluginUsageIds.get(event);
    hostPluginUsageIds.delete(event);
    return hostPluginId;
}
