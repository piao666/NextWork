import { normalizeCapabilityProviderId } from "./provider-registry-shared.js";
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
export function normalizeWorkerProviderIds(providerIds) {
    const normalized = providerIds
        .map(normalizeCapabilityProviderId)
        .filter((id) => id !== undefined);
    return [...new Set(normalized)].toSorted(compareText);
}
