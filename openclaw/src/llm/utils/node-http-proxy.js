import { createFixedNodeProxyAgentPair, resolveEnvNodeProxyUrlForTarget, } from "../../infra/net/node-proxy-agent.js";
/** Builds fixed HTTP and HTTPS proxy agents for a target URL, when env proxy config applies. */
export function createHttpProxyAgentsForTarget(targetUrl) {
    const proxyUrl = resolveEnvNodeProxyUrlForTarget(targetUrl);
    if (!proxyUrl) {
        return undefined;
    }
    return createFixedNodeProxyAgentPair(proxyUrl);
}
