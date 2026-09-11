// Detects node-only hosts for status output.
// On these machines the local gateway daemon is absent by design, but the node service may point at a remote gateway.
import { DEFAULT_GATEWAY_PORT } from "../config/paths.js";
import { loadNodeHostConfigReadOnly } from "../node-host/config.js";
function resolveNodeGatewayTarget(gateway) {
    return gateway?.host
        ? `${gateway.host}:${gateway.port ?? DEFAULT_GATEWAY_PORT}`
        : "(gateway address unknown)";
}
function hasRunningRuntime(runtime) {
    return runtime?.status === "running" || typeof runtime?.pid === "number";
}
function isNodeServiceActive(node) {
    if (node.installed !== true) {
        return false;
    }
    if (node.externallyManaged === true) {
        // Externally managed node services can be healthy even without local launchd/systemd loaded state.
        return true;
    }
    if (node.loadState?.status === "loaded") {
        return true;
    }
    return hasRunningRuntime(node.runtime);
}
/** Returns node-only gateway context when node is active and the local gateway is intentionally absent. */
export async function resolveNodeOnlyGatewayInfo(params) {
    if (params.daemon.installed !== false || !isNodeServiceActive(params.node)) {
        return null;
    }
    const gatewayTarget = resolveNodeGatewayTarget((await loadNodeHostConfigReadOnly())?.gateway);
    return {
        gatewayTarget,
        gatewayValue: `node → ${gatewayTarget} · no local gateway`,
        connectionDetails: [
            "Node-only mode detected",
            "Local gateway: not expected on this machine",
            `Remote gateway target: ${gatewayTarget}`,
            "Inspect the remote gateway host for live channel and health details.",
        ].join("\n"),
    };
}
