import { ErrorCodes, errorShape, } from "../../../packages/gateway-protocol/src/index.js";
import { allowProcessHomeFallback, createSessionCatalogRequestNodeSnapshot, listSessionCatalogProvider, } from "./session-catalog-provider-access.js";
import { isSessionCatalogThreadVisible } from "./session-catalog-visibility.js";
export async function authorizeSessionCatalogThread(params) {
    const allowHomeFallback = allowProcessHomeFallback(params.context.logGateway);
    const visible = await isSessionCatalogThreadVisible({
        access: params.access,
        allowProcessHomeFallback: allowHomeFallback,
        client: params.client,
        getConfig: () => params.context.getRuntimeConfig(),
        fallbackAgentId: params.agentId,
        hostId: params.request.hostId,
        list: (request) => listSessionCatalogProvider(params.provider, { ...request, agentId: params.agentId }),
        listNodes: createSessionCatalogRequestNodeSnapshot(),
        ...(params.request.sourceHomeId ? { sourceHomeId: params.request.sourceHomeId } : {}),
        threadId: params.request.threadId,
    });
    if (visible) {
        return { allowProcessHomeFallback: allowHomeFallback };
    }
    params.respond(false, undefined, errorShape(ErrorCodes.FORBIDDEN, "session catalog thread is not visible to this caller"));
    return null;
}
