import { createArtifactTransferService, } from "./artifact-transfer-service.js";
const BOOTSTRAP_TRANSFER_TTL_MS = 10 * 60000;
export function createWorkerBootstrapArtifactTransferService(options = {}) {
    const transfer = createArtifactTransferService(options);
    return {
        ...transfer,
        prepare(params) {
            return transfer.prepare({
                ...params,
                artifactKey: params.artifact.tarballSha256,
                ttlMs: BOOTSTRAP_TRANSFER_TTL_MS,
            });
        },
    };
}
