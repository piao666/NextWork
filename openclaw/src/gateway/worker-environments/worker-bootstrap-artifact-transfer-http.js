import { classifyWorkerBootstrapArtifactTransferPath, WORKER_BOOTSTRAP_ARTIFACT_TRANSFER_PATH, } from "../gateway-http-route-contracts.js";
import { createArtifactTransferHttpCallback, handleArtifactTransferHttpRequest, } from "./artifact-transfer-http.js";
export function handleWorkerBootstrapArtifactTransferHttpRequest(params) {
    const callback = params.callback;
    return handleArtifactTransferHttpRequest({
        ...params,
        classifyPath: classifyWorkerBootstrapArtifactTransferPath,
        routePrefix: `${WORKER_BOOTSTRAP_ARTIFACT_TRANSFER_PATH}/artifacts/`,
        callback: callback
            ? ({ artifactKey, ...request }) => callback({ ...request, artifactSha256: artifactKey })
            : undefined,
    });
}
export function createWorkerBootstrapArtifactTransferHttpCallback(service) {
    const callback = createArtifactTransferHttpCallback(service);
    return ({ artifactSha256, ...request }) => callback({ ...request, artifactKey: artifactSha256 });
}
