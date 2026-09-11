export const NODE_WORKSPACE_TRANSFER_PATH = "/__openclaw__/worker-transfer/v1";
export const NODE_WORKSPACE_TRANSFER_ERROR_CODE = "WORKSPACE_TRANSFER_FAILED";
export class NodeWorkerWorkspaceTransferError extends Error {
    code = NODE_WORKSPACE_TRANSFER_ERROR_CODE;
    constructor(message, options) {
        super(message, options);
        this.name = "NodeWorkerWorkspaceTransferError";
    }
}
function nodeWorkspaceTransferEnvironmentPath(environmentId) {
    return `${NODE_WORKSPACE_TRANSFER_PATH}/environments/${encodeURIComponent(environmentId)}`;
}
export function nodeWorkspaceTransferManifestPath(environmentId, manifestRef) {
    return `${nodeWorkspaceTransferEnvironmentPath(environmentId)}/snapshots/${manifestRef.slice("sha256:".length)}/manifest`;
}
export function nodeWorkspaceTransferPackPath(environmentId, manifestRef) {
    return `${nodeWorkspaceTransferEnvironmentPath(environmentId)}/snapshots/${manifestRef.slice("sha256:".length)}/pack`;
}
export function nodeWorkspaceTransferBlobPath(environmentId, sha256) {
    return `${nodeWorkspaceTransferEnvironmentPath(environmentId)}/blobs/${sha256}`;
}
export function nodeWorkspaceTransferReconcilePath(environmentId, baseManifestRef) {
    return `${nodeWorkspaceTransferEnvironmentPath(environmentId)}/reconciliations/${baseManifestRef.slice("sha256:".length)}`;
}
