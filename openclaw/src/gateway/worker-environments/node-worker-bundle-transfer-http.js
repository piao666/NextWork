import { NODE_WORKER_BUNDLE_TRANSFER_PATH } from "../../worker/node-bundle-install-protocol.js";
import { classifyNodeWorkerBundleTransferPath } from "../gateway-http-route-contracts.js";
import { createArtifactTransferHttpCallback, handleArtifactTransferHttpRequest, } from "./artifact-transfer-http.js";
export function handleNodeWorkerBundleTransferHttpRequest(params) {
    const callback = params.callback;
    return handleArtifactTransferHttpRequest({
        ...params,
        classifyPath: classifyNodeWorkerBundleTransferPath,
        routePrefix: `${NODE_WORKER_BUNDLE_TRANSFER_PATH}/bundles/`,
        callback: callback
            ? ({ artifactKey, ...request }) => callback({ ...request, bundleHash: artifactKey })
            : undefined,
    });
}
export function createNodeWorkerBundleTransferHttpCallback(service) {
    const callback = createArtifactTransferHttpCallback({
        ...service,
        authorize: ({ token, artifactKey }) => service.authorize({ token, bundleHash: artifactKey }),
    });
    return ({ bundleHash, ...request }) => callback({ ...request, artifactKey: bundleHash });
}
