import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { sha256HexPrefixCore } from "../../infra/crypto-digest.js";
import { listenGatewayHttpServer } from "../server/http-listen.js";
import { handlePortalProxyRequest, handlePortalProxyUpgrade, } from "./portal-http-proxy.js";
const PORTAL_PORT_ALLOCATION_ATTEMPTS = 10;
function removeServers(shared, owned) {
    for (const server of owned) {
        const index = shared.indexOf(server);
        if (index >= 0) {
            shared.splice(index, 1);
        }
    }
}
async function closeServers(servers) {
    await Promise.all(servers.map((server) => new Promise((resolve) => {
        if (!server.listening) {
            resolve();
            return;
        }
        server.close(() => resolve());
        server.closeAllConnections();
    })));
}
function formatPortalHost(host) {
    const openableHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
    return openableHost.includes(":") ? `[${openableHost}]` : openableHost;
}
/** Creates the gateway-lifetime registry and per-portal transport listeners. */
export function createGatewayPortalService(params) {
    const entries = new Map();
    const operations = new Map();
    let closed = false;
    const summarize = (portal) => {
        const host = params.httpBindHosts[0];
        if (!host) {
            throw new Error("Gateway listener must start before opening a portal");
        }
        const scheme = params.tlsOptions ? "https" : "http";
        const tokenQuery = `openclaw_portal=${portal.token}`;
        const publicUrl = `${scheme}://${formatPortalHost(host)}:${portal.listenPort}${portal.path ?? "/"}`;
        const openableUrl = new URL(publicUrl);
        openableUrl.searchParams.set("openclaw_portal", portal.token);
        return {
            id: portal.id,
            title: portal.title,
            port: portal.target.kind === "local" ? portal.target.port : portal.target.remotePort,
            listenPort: portal.listenPort,
            tokenQuery,
            url: openableUrl.toString(),
            publicUrl,
            ...(portal.path ? { path: portal.path } : {}),
            ...(portal.description ? { description: portal.description } : {}),
            ...(portal.origin ? { origin: portal.origin } : {}),
            createdAtMs: portal.createdAtMs,
        };
    };
    const serialize = async (id, operation) => {
        const previous = operations.get(id) ?? Promise.resolve();
        const result = previous.then(operation, operation);
        const completion = result.then(() => undefined, () => undefined);
        operations.set(id, completion);
        try {
            return await result;
        }
        finally {
            if (operations.get(id) === completion) {
                operations.delete(id);
            }
        }
    };
    const closeEntry = async (id) => {
        const runtime = entries.get(id);
        if (!runtime) {
            return;
        }
        // Remove authority before asynchronous teardown so no request can rediscover a closing portal.
        entries.delete(id);
        removeServers(params.httpServers, runtime.servers);
        for (const socket of runtime.upgradedSockets) {
            socket.destroy();
        }
        runtime.upgradedSockets.clear();
        await closeServers(runtime.servers);
        await runtime.onClose?.();
    };
    const summarizeEntries = (selected) => Array.from(selected, ({ portal }) => summarize(portal)).toSorted((left, right) => left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id));
    return {
        open: async (input) => {
            const target = input.target ?? { kind: "local", port: input.targetPort };
            const targetPort = target.kind === "local" ? target.port : target.remotePort;
            const id = target.kind === "local"
                ? `p${targetPort}`
                : `p${targetPort}-worker-${sha256HexPrefixCore(target.environmentId, 32)}-${target.ownerEpoch}`;
            return await serialize(id, async () => {
                let releaseTarget = input.onClose;
                try {
                    if (closed) {
                        throw new Error("portals unavailable");
                    }
                    input.assertCurrent?.();
                    const existing = entries.get(id);
                    if (existing) {
                        existing.portal.title = input.title?.trim() || existing.portal.title;
                        if (input.description !== undefined) {
                            existing.portal.description = input.description;
                        }
                        if (input.path !== undefined) {
                            existing.portal.path = input.path;
                        }
                        if (input.origin !== undefined) {
                            existing.portal.origin = input.origin;
                        }
                        return summarize(existing.portal);
                    }
                    if (params.httpBindHosts.length === 0) {
                        throw new Error("Gateway listener must start before opening a portal");
                    }
                    const portal = {
                        id,
                        title: input.title?.trim() || `Port ${targetPort}`,
                        ...(input.description ? { description: input.description } : {}),
                        ...(input.path ? { path: input.path } : {}),
                        ...(input.origin ? { origin: input.origin } : {}),
                        target,
                        token: randomBytes(32).toString("hex"),
                        cookieNamespace: randomBytes(16).toString("hex"),
                        listenPort: 0,
                        createdAtMs: Date.now(),
                    };
                    const upgradedSockets = new Set();
                    const handler = (req, res) => handlePortalProxyRequest({ req, res, target: portal, tls: Boolean(params.tlsOptions) });
                    const servers = params.httpBindHosts.map(() => params.tlsOptions
                        ? createHttpsServer(params.tlsOptions, handler)
                        : createHttpServer(handler));
                    for (const server of servers) {
                        server.on("upgrade", (req, socket, head) => handlePortalProxyUpgrade({ req, socket, head, target: portal, upgradedSockets }));
                    }
                    // Registration precedes every bind so whole-gateway cleanup owns partial startup.
                    params.httpServers.push(...servers);
                    try {
                        const primaryServer = servers[0];
                        const primaryHost = params.httpBindHosts[0];
                        if (!primaryServer || !primaryHost) {
                            throw new Error("Missing primary portal HTTP server");
                        }
                        for (let attempt = 0; attempt < PORTAL_PORT_ALLOCATION_ATTEMPTS; attempt += 1) {
                            await listenGatewayHttpServer({
                                httpServer: primaryServer,
                                bindHost: primaryHost,
                                port: 0,
                                retryEaddrinuse: false,
                                serviceName: "portal",
                                endpointScheme: params.tlsOptions ? "https" : "http",
                            });
                            const address = primaryServer.address();
                            if (!address || typeof address === "string") {
                                throw new Error("Portal listener failed to resolve its port");
                            }
                            if (target.kind === "worker" || address.port !== targetPort) {
                                portal.listenPort = address.port;
                                break;
                            }
                            // A proxy cannot share its target port: it would dial itself and fail auth.
                            await closeServers([primaryServer]);
                        }
                        if (portal.listenPort === 0) {
                            throw new Error(`Portal listener repeatedly allocated target port ${targetPort}`);
                        }
                        for (const [index, host] of params.httpBindHosts.entries()) {
                            if (index === 0) {
                                continue;
                            }
                            const server = servers[index];
                            if (!server) {
                                throw new Error(`Missing portal HTTP server for bind host ${host}`);
                            }
                            await listenGatewayHttpServer({
                                httpServer: server,
                                bindHost: host,
                                port: portal.listenPort,
                                retryEaddrinuse: false,
                                serviceName: "portal",
                                endpointScheme: params.tlsOptions ? "https" : "http",
                            });
                        }
                        // A queued successor must not discover a portal created by a now-revoked turn.
                        input.assertCurrent?.();
                    }
                    catch (error) {
                        removeServers(params.httpServers, servers);
                        await closeServers(servers);
                        throw error;
                    }
                    entries.set(id, {
                        portal,
                        servers,
                        upgradedSockets,
                        ...(input.onClose ? { onClose: input.onClose } : {}),
                    });
                    releaseTarget = undefined;
                    return summarize(portal);
                }
                finally {
                    await releaseTarget?.();
                }
            });
        },
        list: () => summarizeEntries(entries.values()),
        listWorkerPortals: (environmentId, ownerEpoch) => summarizeEntries([...entries.values()].filter(({ portal }) => portal.target.kind === "worker" &&
            portal.target.environmentId === environmentId &&
            portal.target.ownerEpoch === ownerEpoch)),
        close: async (id, assertCurrent) => {
            await serialize(id, () => {
                assertCurrent?.();
                return closeEntry(id);
            });
        },
        closeWorkerPortals: async (environmentId, ownerEpoch) => {
            const environmentSuffix = `-worker-${sha256HexPrefixCore(environmentId, 32)}-`;
            // Include in-flight opens so teardown fences a listener still awaiting its bind.
            const ids = [...new Set([...entries.keys(), ...operations.keys()])].filter((id) => {
                const separator = id.indexOf(environmentSuffix);
                return (separator >= 0 &&
                    (ownerEpoch === undefined ||
                        id.slice(separator + environmentSuffix.length) === String(ownerEpoch)));
            });
            await Promise.all(ids.map((id) => serialize(id, () => closeEntry(id))));
        },
        closeAll: async () => {
            closed = true;
            const ids = new Set([...entries.keys(), ...operations.keys()]);
            await Promise.all([...ids].map((id) => serialize(id, () => closeEntry(id))));
        },
    };
}
