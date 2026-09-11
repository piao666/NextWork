/** Deterministic lookup helpers for plugin-registered cloud-worker providers. */
import { normalizeCapabilityProviderId } from "./provider-registry-shared.js";
/** Validates the provider methods, normalized id, and manifest ownership contract. */
export function validateWorkerProviderContract(provider, declaredIds) {
    const missingMethod = ["resolveAllocation", "provision", "inspect", "destroy"].find((method) => typeof provider[method] !== "function");
    if (missingMethod) {
        return { ok: false, message: `worker provider registration missing method: ${missingMethod}` };
    }
    if (provider.renew !== undefined && typeof provider.renew !== "function") {
        return { ok: false, message: "worker provider registration renew must be a function" };
    }
    if (provider.listMachineOptions !== undefined &&
        typeof provider.listMachineOptions !== "function") {
        return {
            ok: false,
            message: "worker provider registration listMachineOptions must be a function",
        };
    }
    if (provider.provisionBeforeInstallation !== undefined &&
        typeof provider.provisionBeforeInstallation !== "boolean") {
        return {
            ok: false,
            message: "worker provider registration provisionBeforeInstallation must be a boolean",
        };
    }
    const executionModes = provider.supportedExecutionModes;
    const validExecutionModes = Array.isArray(executionModes) &&
        ((executionModes.length === 1 &&
            (executionModes[0] === "worker-turn" || executionModes[0] === "remote-exec")) ||
            (executionModes.length === 2 &&
                executionModes[0] === "worker-turn" &&
                executionModes[1] === "remote-exec"));
    if (executionModes !== undefined && !validExecutionModes) {
        return {
            ok: false,
            message: "worker provider registration supportedExecutionModes must contain one current mode or both current modes in canonical order",
        };
    }
    if (provider.resolveSshIdentity !== undefined &&
        typeof provider.resolveSshIdentity !== "function") {
        return {
            ok: false,
            message: "worker provider registration resolveSshIdentity must be a function",
        };
    }
    const id = normalizeCapabilityProviderId(provider.id);
    if (!id) {
        return { ok: false, message: "worker provider registration missing valid id" };
    }
    const declared = declaredIds.some((candidate) => normalizeCapabilityProviderId(candidate) === id);
    return declared
        ? { ok: true, id }
        : { ok: false, message: `plugin must declare contracts.workerProviders for provider: ${id}` };
}
/** Resolves one provider by its normalized manifest capability id. */
export function resolveWorkerProvider(registry, providerId) {
    const normalizedId = normalizeCapabilityProviderId(providerId);
    return normalizedId ? registry.workerProviders.get(normalizedId)?.provider : undefined;
}
