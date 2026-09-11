import { normalizeWorkerProviderIds } from "./worker-provider-id.js";
export function collectConfiguredWorkerProviderIds(config) {
    return normalizeWorkerProviderIds(Object.values(config.cloudWorkers?.profiles ?? {}).map((profile) => profile.provider));
}
