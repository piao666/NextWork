const scheduledToolProjectionCapabilities = new WeakMap();
export function registerAgentHarnessScheduledToolProjectionCapability(params) {
    scheduledToolProjectionCapabilities.set(params.hostCapabilities, Object.freeze({ ownerPluginId: params.ownerPluginId, create: params.create }));
}
/** Resolves a private issuer only for the exact authoritative plugin owner. */
export function resolveAgentHarnessScheduledToolProjectionCapability(params) {
    const capability = scheduledToolProjectionCapabilities.get(params.hostCapabilities);
    return capability?.ownerPluginId === params.ownerPluginId ? capability.create : undefined;
}
