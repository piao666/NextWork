import { attachGatewayWsConnectionHandler, } from "./server/ws-connection.js";
/** Attaches websocket handlers for an already-created gateway request context. */
export function attachGatewayWsHandlers(params) {
    attachGatewayWsConnectionHandler({
        wss: params.wss,
        clients: params.clients,
        bootId: params.bootId,
        preauthConnectionBudget: params.preauthConnectionBudget,
        port: params.port,
        gatewayHost: params.gatewayHost,
        pluginSurfaceScheme: params.pluginSurfaceScheme,
        getPluginNodeCapabilities: params.getPluginNodeCapabilities,
        getResolvedAuth: params.getResolvedAuth,
        getRequiredSharedGatewaySessionGeneration: params.getRequiredSharedGatewaySessionGeneration,
        rateLimiter: params.rateLimiter,
        browserRateLimiter: params.browserRateLimiter,
        nodeReapprovalCoordinator: params.nodeReapprovalCoordinator,
        preauthHandshakeTimeoutMs: params.preauthHandshakeTimeoutMs,
        isStartupPending: params.isStartupPending,
        isPendingWorkerNodeSetup: params.isPendingWorkerNodeSetup,
        gatewayMethods: params.gatewayMethods,
        events: params.events,
        refreshHealthSnapshot: params.context.refreshHealthSnapshot,
        logGateway: params.logGateway,
        logHealth: params.logHealth,
        logWsControl: params.logWsControl,
        extraHandlers: params.extraHandlers,
        getMethodRegistry: params.getMethodRegistry,
        ...(params.workerConnectionService
            ? { workerConnectionService: params.workerConnectionService }
            : {}),
        broadcast: params.broadcast,
        buildRequestContext: () => params.context,
    });
}
