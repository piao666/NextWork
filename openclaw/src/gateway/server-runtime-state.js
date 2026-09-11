import { WebSocketServer } from "ws";
import { resolveSandboxHostPort } from "../agents/sandbox-host.js";
import { isCoreCanvasHostEnabled } from "../canvas/config.js";
import { resolveCanvasNodeCapability } from "../canvas/constants.js";
import { createGatewayUnattributableProxyReporter, } from "./ingress-attribution.js";
import { createSandboxHostHttpServer } from "./mcp-app-sandbox-http.js";
import { isLoopbackHost, resolveGatewayListenHosts } from "./net.js";
import { createGatewayPortalService } from "./portals/portal-service.js";
import { MAX_PREAUTH_PAYLOAD_BYTES } from "./server-constants.js";
import { attachGatewayUpgradeHandler, createGatewayHttpServer } from "./server-http.js";
import { listenGatewayHttpServer } from "./server/http-listen.js";
import { runWithGatewayHttpWorkAdmission } from "./server/http-work-admission.js";
import { isPluginAuthenticatedRoutePath, shouldEnforceGatewayAuthForPluginPath, } from "./server/plugins-http/route-auth.js";
import { findMatchingPluginNodeCapabilityRoute } from "./server/plugins-http/route-capability.js";
import { findMatchingPluginHttpRoutes } from "./server/plugins-http/route-match.js";
import { createPreauthConnectionBudget, } from "./server/preauth-connection-budget.js";
const loadGatewayPluginsHttpModule = async () => await import("./server/plugins-http.js");
function hasMatchingGatewayPluginRoute(registry, pathContext, requiresUpgrade) {
    if (!pathContext) {
        return (registry.httpRoutes ?? []).length > 0;
    }
    const matchingRoutes = findMatchingPluginHttpRoutes(registry, pathContext);
    return requiresUpgrade
        ? matchingRoutes.some((route) => typeof route.handleUpgrade === "function")
        : matchingRoutes.length > 0;
}
/** Creates the HTTP/WebSocket transport for one gateway start. */
export async function createGatewayHttpTransport(params) {
    const loadRuntimeConfig = params.getRuntimeConfig ?? (() => params.cfg);
    const resolvePluginRouteRegistry = () => params.getPluginRouteRegistry?.() ?? params.pluginRegistry;
    let loadedHooksRequestHandler = null;
    let loadedHookDispatcher;
    const getHookDispatcher = async () => {
        const { createGatewayHookDispatcher } = await import("./server/hooks.js");
        return (loadedHookDispatcher ??= createGatewayHookDispatcher({
            deps: params.deps,
            logHooks: params.logHooks,
            ...(params.getGatewayRequestContext
                ? { resolveGatewayContext: params.getGatewayRequestContext }
                : {}),
        }));
    };
    const handleHooksRequest = async (req, res) => {
        const hooksConfig = params.hooksConfig();
        if (!hooksConfig) {
            return false;
        }
        const url = new URL(req.url ?? "/", "http://localhost");
        const basePath = hooksConfig.basePath;
        if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
            return false;
        }
        return await runWithGatewayHttpWorkAdmission(res, async () => {
            if (!loadedHooksRequestHandler) {
                // Hooks are cold for most gateway starts; create the handler only after a request
                // matches the configured base path so startup avoids importing hook runtime code.
                const { createGatewayHooksRequestHandler } = await import("./server/hooks.js");
                loadedHooksRequestHandler = createGatewayHooksRequestHandler({
                    deps: params.deps,
                    dispatcher: await getHookDispatcher(),
                    getHooksConfig: params.hooksConfig,
                    getClientIpConfig: params.getHookClientIpConfig,
                    bindHost: params.bindHost,
                    port: params.port,
                    logHooks: params.logHooks,
                    ...(params.getGatewayRequestContext
                        ? { resolveGatewayContext: params.getGatewayRequestContext }
                        : {}),
                });
            }
            return await loadedHooksRequestHandler(req, res);
        });
    };
    const handleMcpOAuthCallbackRequest = async (req, res) => {
        const { handleMcpOAuthCallback } = await import("./mcp-oauth-callback.js");
        return await handleMcpOAuthCallback(req, res, {
            config: loadRuntimeConfig(),
            log: params.log,
        });
    };
    let loadedPluginRequestHandler = null;
    let loadedPluginUpgradeHandler = null;
    const handlePluginRequest = async (req, res, pathContext, dispatchContext) => {
        if (loadedPluginRequestHandler) {
            return await loadedPluginRequestHandler(req, res, pathContext, dispatchContext);
        }
        const registry = resolvePluginRouteRegistry();
        if (!hasMatchingGatewayPluginRoute(registry, pathContext, false)) {
            return false;
        }
        // Keep unrelated core HTTP paths cold; the loaded handler still owns dynamic registry lookup.
        const { createGatewayPluginRequestHandler } = await loadGatewayPluginsHttpModule();
        loadedPluginRequestHandler = createGatewayPluginRequestHandler({
            registry: params.pluginRegistry,
            getRouteRegistry: resolvePluginRouteRegistry,
            log: params.logPlugins,
            getGatewayRequestContext: params.getGatewayRequestContext,
        });
        return await loadedPluginRequestHandler(req, res, pathContext, dispatchContext);
    };
    const handlePluginUpgrade = async (req, socket, head, pathContext, dispatchContext) => {
        if (loadedPluginUpgradeHandler) {
            return await loadedPluginUpgradeHandler(req, socket, head, pathContext, dispatchContext);
        }
        const registry = resolvePluginRouteRegistry();
        if (!hasMatchingGatewayPluginRoute(registry, pathContext, true)) {
            return false;
        }
        // Keep core WebSocket upgrades cold while plugin upgrades follow the current route registry.
        const { createGatewayPluginUpgradeHandler } = await loadGatewayPluginsHttpModule();
        loadedPluginUpgradeHandler = createGatewayPluginUpgradeHandler({
            registry: params.pluginRegistry,
            getRouteRegistry: resolvePluginRouteRegistry,
            log: params.logPlugins,
            getGatewayRequestContext: params.getGatewayRequestContext,
        });
        return await loadedPluginUpgradeHandler(req, socket, head, pathContext, dispatchContext);
    };
    const shouldEnforcePluginGatewayAuth = (pathContext) => {
        return shouldEnforceGatewayAuthForPluginPath(resolvePluginRouteRegistry(), pathContext);
    };
    const isPluginAuthenticatedRoute = (pathContext) => {
        return isPluginAuthenticatedRoutePath(resolvePluginRouteRegistry(), pathContext);
    };
    const resolvePluginNodeCapabilityRoute = (pathContext) => {
        const coreCanvasCapability = isCoreCanvasHostEnabled(loadRuntimeConfig())
            ? resolveCanvasNodeCapability(pathContext.candidates)
            : undefined;
        if (coreCanvasCapability) {
            return coreCanvasCapability;
        }
        // Plugin capability routes follow the current root registry so auth and dispatch agree.
        return findMatchingPluginNodeCapabilityRoute(resolvePluginRouteRegistry(), pathContext)
            ?.nodeCapability;
    };
    const managedTailscaleMode = params.tailscaleMode && params.tailscaleMode !== "off" ? params.tailscaleMode : undefined;
    const bindHosts = await resolveGatewayListenHosts(params.bindHost);
    if (!isLoopbackHost(params.bindHost)) {
        params.log.warn("⚠️  Gateway is binding to a non-loopback address. " +
            "Ensure authentication is configured before exposing to public networks.");
    }
    if (params.cfg.gateway?.controlUi?.dangerouslyAllowHostHeaderOriginFallback === true) {
        params.log.warn("⚠️  gateway.controlUi.dangerouslyAllowHostHeaderOriginFallback=true is enabled. " +
            "Host-header origin fallback weakens origin checks and should only be used as break-glass.");
    }
    // Create WebSocketServer first (with noServer: true) so we can attach upgrade handlers
    // before HTTP servers start listening. This prevents a race condition where connections
    // arrive before the upgrade handler is attached, which causes silent 1006 errors.
    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_PREAUTH_PAYLOAD_BYTES,
    });
    const preauthConnectionBudget = createPreauthConnectionBudget();
    const httpServers = [];
    const gatewayHttpServers = [];
    const httpBindHosts = [];
    const portalService = createGatewayPortalService({
        httpBindHosts,
        httpServers,
        ...(params.gatewayTls?.enabled ? { tlsOptions: params.gatewayTls.tlsOptions } : {}),
    });
    const reportUnattributableProxy = createGatewayUnattributableProxyReporter(params.log);
    const createGatewayListener = (ingressTransport, tlsOptions) => {
        const httpServer = createGatewayHttpServer({
            clients: params.clients,
            controlUiEnabled: params.controlUiEnabled,
            controlUiBasePath: params.controlUiBasePath,
            controlUiRoot: params.controlUiRoot,
            openAiChatCompletionsEnabled: params.openAiChatCompletionsEnabled,
            openAiChatCompletionsConfig: params.openAiChatCompletionsConfig,
            openResponsesEnabled: params.openResponsesEnabled,
            openResponsesConfig: params.openResponsesConfig,
            strictTransportSecurityHeader: params.strictTransportSecurityHeader,
            handleWatchNodeRequest: params.handleWatchNodeRequest,
            handleHooksRequest,
            handleMcpOAuthCallbackRequest,
            handlePluginRequest,
            shouldEnforcePluginGatewayAuth,
            isPluginAuthenticatedRoute,
            resolvePluginNodeCapabilityRoute,
            resolvedAuth: params.resolvedAuth,
            getResolvedAuth: params.getResolvedAuth,
            rateLimiter: params.rateLimiter,
            joinRateLimiter: params.joinRateLimiter,
            handleNodeWorkerBundleTransferRequest: params.handleNodeWorkerBundleTransferRequest,
            handleWorkerBootstrapArtifactTransferRequest: params.handleWorkerBootstrapArtifactTransferRequest,
            handleNodeWorkspaceTransferRequest: params.handleNodeWorkspaceTransferRequest,
            getReadiness: params.getReadiness,
            getStartup: params.getStartup,
            getRuntimeConfig: loadRuntimeConfig,
            getGatewayRequestContext: params.getGatewayRequestContext,
            isStartupPluginRuntimeReady: params.isStartupPluginRuntimeReady,
            isTerminalEnabled: params.isTerminalEnabled,
            tlsOptions,
            ingressTransport,
            reportUnattributableProxy,
        });
        attachGatewayUpgradeHandler({
            httpServer,
            wss,
            handlePluginUpgrade,
            shouldEnforcePluginGatewayAuth,
            isPluginAuthenticatedRoute,
            resolvePluginNodeCapabilityRoute,
            clients: params.clients,
            preauthConnectionBudget,
            resolvedAuth: params.resolvedAuth,
            getResolvedAuth: params.getResolvedAuth,
            rateLimiter: params.rateLimiter,
            publicRateLimiter: params.joinRateLimiter,
            workerIngressEnabled: params.workerIngressEnabled,
            log: params.log,
            desktopSessionRegistry: params.desktopSessionRegistry,
            nodeDesktopStreamBroker: params.nodeDesktopStreamBroker,
            getGatewayRequestContext: params.getGatewayRequestContext,
            isStartupPending: params.isStartupPending,
            ingressTransport,
            reportUnattributableProxy,
        });
        return httpServer;
    };
    for (const _ of bindHosts) {
        const httpServer = createGatewayListener({ kind: "ordinary" }, params.gatewayTls?.enabled ? params.gatewayTls.tlsOptions : undefined);
        gatewayHttpServers.push(httpServer);
        httpServers.push(httpServer);
    }
    const tailscaleHttpServer = managedTailscaleMode
        ? createGatewayListener({ kind: "managed-tailscale", mode: managedTailscaleMode }, undefined)
        : undefined;
    if (tailscaleHttpServer) {
        // Register before bind so partial startup failures close the private ingress.
        httpServers.push(tailscaleHttpServer);
    }
    let tailscaleIngressEndpoint;
    const httpServer = gatewayHttpServers[0];
    if (!httpServer) {
        throw new Error("Gateway HTTP server failed to start");
    }
    let mcpAppSandboxPort;
    let sandboxHostStartPromise = null;
    let startListeningPromise = null;
    let startListeningComplete = false;
    const startSandboxHost = async () => {
        if (sandboxHostStartPromise) {
            return await sandboxHostStartPromise;
        }
        // MCP Apps retain their eager startup path. Board-only gateways defer the
        // second listener until an admitted HTML widget actually needs isolation.
        sandboxHostStartPromise = (async () => {
            if (httpBindHosts.length === 0) {
                throw new Error("Gateway listener must start before the sandbox host");
            }
            const sandboxPort = resolveSandboxHostPort(params.port, params.cfg.mcp?.apps?.sandboxPort);
            const sandboxServers = bindHosts.map(() => createSandboxHostHttpServer(params.gatewayTls?.enabled ? params.gatewayTls.tlsOptions : undefined));
            // Register before binding so normal runtime cleanup closes a partially
            // started multi-host listener after any later bind failure.
            httpServers.push(...sandboxServers);
            try {
                for (const host of httpBindHosts) {
                    const index = bindHosts.indexOf(host);
                    const server = sandboxServers[index];
                    if (!server) {
                        throw new Error(`Missing sandbox host HTTP server for bind host ${host}`);
                    }
                    await listenGatewayHttpServer({
                        httpServer: server,
                        bindHost: host,
                        port: sandboxPort,
                        retryEaddrinuse: false,
                        serviceName: "MCP App sandbox",
                        endpointScheme: params.gatewayTls?.enabled ? "https" : "http",
                    });
                }
            }
            catch (error) {
                await Promise.all(sandboxServers.map((server) => new Promise((resolve) => {
                    if (!server.listening) {
                        resolve();
                        return;
                    }
                    server.close(() => resolve());
                })));
                for (const server of sandboxServers) {
                    const index = httpServers.indexOf(server);
                    if (index >= 0) {
                        httpServers.splice(index, 1);
                    }
                }
                throw error;
            }
            mcpAppSandboxPort = sandboxPort;
            return sandboxPort;
        })();
        const startAttempt = sandboxHostStartPromise;
        void startAttempt.catch(() => {
            // Lazy startup failures are recoverable: the next admitted widget may
            // retry after an occupied port or other transient bind error clears.
            if (sandboxHostStartPromise === startAttempt) {
                sandboxHostStartPromise = null;
            }
        });
        return await startAttempt;
    };
    const ensureSandboxHostPort = async () => {
        if (!startListeningComplete) {
            if (!startListeningPromise) {
                throw new Error("Gateway listener must start before the sandbox host");
            }
            // Gateway sockets begin accepting independently. Wait for every bind
            // host before freezing the shared sandbox listener set.
            await startListeningPromise;
        }
        return await startSandboxHost();
    };
    const startListening = async () => {
        if (startListeningPromise) {
            await startListeningPromise;
            return;
        }
        // Listening is idempotent for callers racing startup. A failure is terminal for this runtime
        // state; the startup owner tears down every partially bound HTTP/WS server before retrying.
        startListeningPromise = (async () => {
            if (tailscaleHttpServer) {
                await listenGatewayHttpServer({
                    httpServer: tailscaleHttpServer,
                    bindHost: "127.0.0.1",
                    port: 0,
                    retryEaddrinuse: false,
                    serviceName: "Tailscale gateway ingress",
                });
                const address = tailscaleHttpServer.address();
                if (!address || typeof address === "string") {
                    throw new Error("Tailscale gateway ingress failed to resolve its loopback port");
                }
                tailscaleIngressEndpoint = { host: "127.0.0.1", port: address.port };
                // Publish the private target before ordinary ingress can accept requests.
                await params.prepareManagedTailscaleIngress?.(tailscaleIngressEndpoint);
            }
            const requiredAlias = params.bindHost !== "127.0.0.1" && bindHosts.includes("127.0.0.1")
                ? "127.0.0.1"
                : undefined;
            // Claim the trusted local endpoint before exposing the selected interface. This prevents
            // another loopback listener from receiving credentials while startup is still resolving.
            const listenOrder = requiredAlias
                ? [requiredAlias, ...bindHosts.filter((host) => host !== requiredAlias)]
                : bindHosts;
            const boundHosts = new Set();
            for (const host of listenOrder) {
                const index = bindHosts.indexOf(host);
                const server = gatewayHttpServers[index];
                if (!server) {
                    throw new Error(`Missing gateway HTTP server for bind host ${host}`);
                }
                // Specific IPv4 modes rely on this canonical local endpoint for authenticated
                // helpers. A collision must fail startup instead of sending credentials to it.
                const requiredLoopbackAlias = host === requiredAlias;
                try {
                    await listenGatewayHttpServer({
                        httpServer: server,
                        bindHost: host,
                        port: params.port,
                        retryEaddrinuse: !requiredLoopbackAlias,
                    });
                    boundHosts.add(host);
                }
                catch (err) {
                    if (host === bindHosts[0] || requiredLoopbackAlias) {
                        throw err;
                    }
                    params.log.warn(`gateway: failed to bind loopback alias ${host}:${params.port} (${String(err)})`);
                }
            }
            httpBindHosts.push(...bindHosts.filter((host) => boundHosts.has(host)));
            if (httpBindHosts.length === 0) {
                throw new Error("Gateway HTTP server failed to start");
            }
            if (params.cfg.mcp?.apps?.enabled === true) {
                await startSandboxHost();
            }
            startListeningComplete = true;
        })();
        await startListeningPromise;
    };
    return {
        httpServer,
        httpServers,
        httpBindHosts,
        startListening,
        wss,
        preauthConnectionBudget,
        portalService,
        getTailscaleIngressEndpoint: () => tailscaleIngressEndpoint,
        getMcpAppSandboxPort: () => mcpAppSandboxPort,
        ensureSandboxHostPort,
        dispatchHookAgentTurn: async (pluginId, hookParams) => await (await getHookDispatcher()).dispatchHookAgentTurn(hookParams, pluginId),
    };
}
