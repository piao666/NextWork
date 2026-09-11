import { createArtifactTransferService, } from "./artifact-transfer-service.js";
import { workerBootstrapOperationTimeoutMs } from "./bootstrap.js";
export function createNodeWorkerBundleTransferService(options = {}) {
    const transfer = createArtifactTransferService(options);
    return {
        ...transfer,
        prepare(params) {
            // The caller closes over this exact node proof; copied node IDs are not authority.
            const { token } = transfer.prepare({
                ...params,
                artifactKey: params.artifact.bundleHash,
                ttlMs: workerBootstrapOperationTimeoutMs(params.artifact),
            });
            return {
                token,
                input: {
                    gatewayNamespace: params.gatewayNamespace,
                    ...(params.bundlePrewarm ? { bundlePrewarm: params.bundlePrewarm } : {}),
                    build: {
                        bundleHash: params.artifact.bundleHash,
                        openclawVersion: params.artifact.openclawVersion,
                        protocolFeatures: [...params.artifact.protocolFeatures],
                    },
                    archive: {
                        token,
                        sha256: params.artifact.tarballSha256,
                        bytes: params.artifact.tarballBytes,
                    },
                },
            };
        },
        authorize(params) {
            return transfer.authorize({ token: params.token, artifactKey: params.bundleHash });
        },
    };
}
