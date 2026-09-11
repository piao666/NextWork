/** Reads already-published startup facts without starting provider discovery on an RPC hot path. */
export async function readPreparedServerMethodModelCatalog(context, options) {
    try {
        return context.readPreparedGatewayModelCatalog
            ? await context.readPreparedGatewayModelCatalog(options)
            : undefined;
    }
    catch {
        // Catalog metadata decorates these responses; owner selection or lifecycle
        // races must not make the primary roster/session RPC unavailable.
        return undefined;
    }
}
