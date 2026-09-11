const privateAccessByLoader = new WeakMap();
/** Keeps prepared auth and metadata behind the Gateway-owned loader boundary. */
export function registerGatewayModelCatalogPrivateAccess(loader, access) {
    privateAccessByLoader.set(loader, access);
}
function requirePrivateAccess(context) {
    const access = privateAccessByLoader.get(context.loadGatewayModelCatalogSnapshot);
    if (!access) {
        throw new Error("Gateway model catalog loader omitted prepared owner access");
    }
    return access;
}
export async function loadDeferredCatalog(context, agentId, options) {
    return await requirePrivateAccess(context).loadDeferred({ agentId, ...options });
}
export async function readPreparedCatalog(context, agentId) {
    return await requirePrivateAccess(context).readPrepared({ agentId });
}
