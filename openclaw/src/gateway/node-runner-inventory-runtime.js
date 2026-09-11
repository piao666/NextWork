import { GATEWAY_CLIENT_IDS } from "../../packages/gateway-protocol/src/client-info.js";
import { NODE_RUNNER_UPDATE_REQUIRED_ISSUE, NODE_WORKER_SUPERVISOR_PROTOCOL_FEATURE, } from "../infra/node-runner-inventory.js";
/** Both first-party hosts run the shared node runtime without changing client identity. */
export function isNodeWorkerHostClientId(clientId) {
    return clientId === GATEWAY_CLIENT_IDS.NODE_HOST || clientId === GATEWAY_CLIENT_IDS.MACOS_APP;
}
export function sameBundleStatusObservation(left, right) {
    return (left?.bundleHash === right?.bundleHash &&
        left?.status.status === right?.status.status &&
        (left?.status.status !== "installed" ||
            (right?.status.status === "installed" && left.status.version === right.status.version)));
}
export function createNodeRunnerStatePublisher(getNode, runnerInventoryByConn) {
    // Availability is an edge over the last published proof, not an inventory mutation alias.
    const availableNodeIds = new Set();
    let listener = (_nodeId, _change) => { };
    const hasCurrent = (nodeId) => {
        const node = getNode(nodeId);
        return Boolean(node &&
            node.client.invalidated !== true &&
            resolveNodeWorkerSupervisorProof(node, runnerInventoryByConn));
    };
    return {
        hasCurrent,
        reconcile: (nodeId, inventoryChanged) => {
            const available = hasCurrent(nodeId);
            const availabilityChanged = availableNodeIds.has(nodeId) !== available;
            if (available) {
                availableNodeIds.add(nodeId);
            }
            else {
                availableNodeIds.delete(nodeId);
            }
            if (inventoryChanged || availabilityChanged) {
                listener(nodeId, { inventoryChanged, availabilityChanged });
            }
        },
        setListener: (next) => {
            listener = next;
        },
    };
}
export function sameNodeWorkerHostDeclaration(left, right) {
    return (left?.enabled === right?.enabled &&
        (left?.enabled !== true ||
            (right?.enabled === true &&
                left.capacity.total === right.capacity.total &&
                left.capacity.available === right.capacity.available &&
                left.bundlePrewarm === right.bundlePrewarm &&
                left.bundleRetention === right.bundleRetention &&
                left.bundleStatus === right.bundleStatus &&
                left.portalStream === right.portalStream &&
                left.environmentSession === right.environmentSession)));
}
export function resolveNodeWorkerSupervisorProof(node, runnerInventoryByConn) {
    const declaration = runnerInventoryByConn.get(node.connId);
    if (!declaration ||
        !node.pairingIdentity ||
        !node.pairingGeneration ||
        !isNodeWorkerHostClientId(node.clientId) ||
        node.clientMode !== "node" ||
        declaration.nodeId !== node.nodeId ||
        declaration.pairingIdentity !== node.pairingIdentity ||
        declaration.pairingGeneration !== node.pairingGeneration ||
        declaration.clientId !== node.clientId ||
        declaration.clientMode !== node.clientMode ||
        !declaration.protocolFeatures.includes(NODE_WORKER_SUPERVISOR_PROTOCOL_FEATURE) ||
        declaration.workerHost?.enabled !== true) {
        return undefined;
    }
    return {
        nodeId: node.nodeId,
        connId: node.connId,
        pairingIdentity: node.pairingIdentity,
        pairingGeneration: node.pairingGeneration,
        clientId: node.clientId,
        clientMode: "node",
        protocolFeature: NODE_WORKER_SUPERVISOR_PROTOCOL_FEATURE,
        workerHost: {
            ...declaration.workerHost,
            capacity: { ...declaration.workerHost.capacity },
        },
        commands: [...node.commands],
    };
}
export function resolveNodeRunnerInventoryIssue(node, runnerInventoryByConn) {
    const declaration = runnerInventoryByConn.get(node.connId);
    return declaration &&
        node.client.invalidated !== true &&
        declaration.nodeId === node.nodeId &&
        declaration.pairingIdentity === node.pairingIdentity &&
        declaration.pairingGeneration !== undefined &&
        declaration.pairingGeneration === node.pairingGeneration &&
        isNodeWorkerHostClientId(node.clientId) &&
        declaration.clientId === node.clientId &&
        node.clientMode === "node" &&
        declaration.clientMode === "node" &&
        declaration.protocolFeatures.length === 1 &&
        declaration.protocolFeatures[0] !== NODE_WORKER_SUPERVISOR_PROTOCOL_FEATURE
        ? NODE_RUNNER_UPDATE_REQUIRED_ISSUE
        : undefined;
}
