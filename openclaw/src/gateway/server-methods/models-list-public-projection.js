import { asPositiveSafeInteger as resolvePositiveSafeInteger } from "@openclaw/normalization-core/number-coercion";
import { resolveAgentHarnessPolicy } from "../../agents/harness/policy.js";
import { projectWorkerPlacementAgentRuntime } from "../worker-environments/placement-session-runtime.js";
/** Keeps concrete route, auth, cost, and provider parameters out of public model rows. */
export function buildPublicModelProjection(entry) {
    const contextWindow = resolvePositiveSafeInteger(entry.contextWindow);
    return {
        id: entry.id,
        name: entry.name,
        provider: entry.provider,
        ...(entry.alias ? { alias: entry.alias } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(entry.contextWindows ? { contextWindows: entry.contextWindows } : {}),
        ...(entry.contextWindowDefault ? { contextWindowDefault: entry.contextWindowDefault } : {}),
        ...(typeof entry.reasoning === "boolean" ? { reasoning: entry.reasoning } : {}),
        ...(typeof entry.compat?.supportsTools === "boolean"
            ? { supportsTools: entry.compat.supportsTools }
            : {}),
    };
}
export function projectProviderCatalogOutcomes(outcomes) {
    return outcomes?.map(({ provider, profileId, status }) => ({
        provider,
        ...(profileId ? { profileId } : {}),
        status,
    }));
}
export function resolveModelChoiceAgentRuntime(params) {
    const harnessPolicy = resolveAgentHarnessPolicy({
        provider: params.entry.provider,
        modelId: params.entry.id,
        modelApi: params.entry.api,
        modelBaseUrl: params.entry.baseUrl,
        config: params.cfg,
        agentId: params.agentId,
    });
    if (harnessPolicy.runtime === "auto") {
        return undefined;
    }
    return projectWorkerPlacementAgentRuntime({
        id: harnessPolicy.runtime,
        source: harnessPolicy.runtimeSource ?? "implicit",
    });
}
