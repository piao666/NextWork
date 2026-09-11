/** Lightweight runtime availability shared by execution and next-turn projections. */
import { isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId } from "../agent-runtime-id.js";
import { resolveAgentHarnessPolicy } from "./policy.js";
import { getRegisteredAgentHarness } from "./registry.js";
import { buildAgentHarnessSupportContext } from "./support.js";
export function resolveAvailableAgentHarnessPolicy(params) {
    return resolveAgentHarnessAvailabilityDecision(params).policy;
}
export function resolveAgentHarnessAvailabilityDecision(params) {
    const configured = resolveAgentHarnessPolicy({
        ...params,
        modelApi: params.modelProvider?.api ?? params.modelApi,
        modelBaseUrl: params.modelProvider?.baseUrl ?? params.modelBaseUrl,
        requestTransportOverrides: params.modelProvider?.requestTransportOverrides ?? params.requestTransportOverrides,
    });
    const pinnedHarnessId = normalizeOptionalAgentRuntimeId(params.agentHarnessId);
    const runtimeOverride = pinnedHarnessId ?? normalizeOptionalAgentRuntimeId(params.agentHarnessRuntimeOverride);
    const policy = runtimeOverride && !isDefaultAgentRuntimeId(runtimeOverride)
        ? { ...configured, runtime: runtimeOverride, runtimeSource: "model" }
        : configured;
    const implicit = policy.runtime === "codex" && policy.runtimeSource === "implicit";
    if (policy.runtime === "auto" || policy.runtime === "openclaw") {
        return { kind: "available", policy };
    }
    const registered = getRegisteredAgentHarness(policy.runtime);
    if (!registered) {
        return implicit && params.mode !== "projection"
            ? { kind: "implicit-unavailable", policy: { ...policy, runtime: "openclaw" } }
            : { kind: "available", policy };
    }
    // A pinned native transcript owns early selection. Final prepared routes must
    // revalidate that owner; historical producer metadata is not a next-turn pin.
    if (pinnedHarnessId === policy.runtime && !params.preparedModelProvider) {
        return { kind: "available", policy };
    }
    const provider = params.provider?.trim() ?? "";
    if (params.provider === undefined) {
        return { kind: "available", policy };
    }
    const support = registered.harness.supports(buildAgentHarnessSupportContext({
        ...params,
        provider,
        requestedRuntime: policy.runtime,
        providerOwnership: params.resolveProviderOwnership?.(),
    }));
    if (!support.supported && !policy.forcedByEnvironment) {
        if (implicit || support.fallbackRuntime === "openclaw") {
            return {
                kind: implicit ? "implicit-unsupported" : "declared-fallback",
                policy: { ...policy, runtime: "openclaw" },
                support,
            };
        }
    }
    return { kind: "available", policy, support };
}
