import { AUTO_AGENT_RUNTIME_ID, normalizeOptionalAgentRuntimeId, } from "../agent-runtime-id.js";
import { resolveModelRuntimePolicy } from "../model-runtime-policy.js";
import { resolveOpenAIImplicitAgentRuntime } from "../openai-routing.js";
/** Resolves model/provider/runtime config into the canonical harness runtime id. */
export function resolveAgentHarnessPolicy(params) {
    const configured = resolveModelRuntimePolicy({
        config: params.config,
        provider: params.provider,
        modelId: params.modelId,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
    });
    const configuredRuntime = normalizeOptionalAgentRuntimeId(configured.policy?.id);
    const runtime = configuredRuntime && configuredRuntime !== "default"
        ? configuredRuntime
        : AUTO_AGENT_RUNTIME_ID;
    const runtimeSource = runtime === AUTO_AGENT_RUNTIME_ID ? "implicit" : (configured.source ?? "implicit");
    if (runtime !== "auto") {
        return {
            runtime,
            runtimeSource,
            ...(configured.forcedByEnvironment ? { forcedByEnvironment: true } : {}),
        };
    }
    const openAIImplicitRuntime = resolveOpenAIImplicitAgentRuntime({
        provider: params.provider,
        modelId: params.modelId,
        api: params.modelApi,
        baseUrl: params.modelBaseUrl,
        config: params.config,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        env: params.env,
        requestTransportOverrides: params.requestTransportOverrides,
    });
    if (openAIImplicitRuntime) {
        return { runtime: openAIImplicitRuntime, runtimeSource };
    }
    return {
        runtime,
        runtimeSource,
    };
}
