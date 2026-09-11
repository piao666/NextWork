import { OPENCLAW_AGENT_RUNTIME_ID } from "../../agent-runtime-id.js";
import { resolveAuthoredModelContextTokens } from "../../context-resolution.js";
import { selectAgentHarness, selectAgentHarnessForPreparedModelProviders, } from "../../harness/selection.js";
import { resolveAgentHarnessPreparedAuthSupport, resolveAgentHarnessPreparedRouteSupport, } from "../../harness/support.js";
import { resolveContextConfigProviderForRuntime } from "../../openai-routing.js";
import { resolveEmbeddedRuntimeModelPolicy } from "./setup.js";
export function resolveEmbeddedRunEffectiveModel(params) {
    const contextConfigProvider = resolveContextConfigProviderForRuntime({
        provider: params.modelConfigProvider,
        runtimeId: params.agentHarnessId,
        config: params.runParams.config,
    });
    const resolved = resolveEmbeddedRuntimeModelPolicy({
        cfg: params.runParams.config,
        provider: params.provider,
        contextConfigProvider,
        modelId: params.modelId,
        runtimeModel: params.runtimeModel,
        nativeModelOwned: params.nativeModelOwned,
        ...(params.runParams.contextWindow ? { contextWindow: params.runParams.contextWindow } : {}),
    });
    const authoredContextTokenCap = params.agentHarnessId === OPENCLAW_AGENT_RUNTIME_ID
        ? undefined
        : resolveAuthoredModelContextTokens({
            cfg: params.runParams.config,
            provider: contextConfigProvider,
            model: params.modelId,
        });
    return {
        ...resolved,
        ...(authoredContextTokenCap === undefined ? {} : { authoredContextTokenCap }),
    };
}
function buildHarnessModelProvider(params) {
    const route = params.plan?.modelRoute;
    const routeSupport = resolveAgentHarnessPreparedRouteSupport(params.plan);
    const requestTransportOverrides = params.requestStreamTransportOverrides ?? routeSupport.requestTransportOverrides;
    return {
        api: route?.api ?? params.model.api,
        baseUrl: route?.baseUrl ?? params.model.baseUrl,
        ...(requestTransportOverrides ? { requestTransportOverrides } : {}),
        ...(routeSupport.runtimePolicy ? { runtimePolicy: routeSupport.runtimePolicy } : {}),
        ...(params.plan
            ? {
                preparedAuth: resolveAgentHarnessPreparedAuthSupport({
                    plan: params.plan,
                    ...(params.preparedAuthAttempt?.kind === "profile" ||
                        params.preparedAuthAttempt?.kind === "direct"
                        ? { source: params.preparedAuthAttempt.kind }
                        : {}),
                }),
            }
            : {}),
    };
}
function assertPinnedHarness(nativeModelOwnedHarnessId, selected, subject) {
    if (nativeModelOwnedHarnessId && selected.id !== nativeModelOwnedHarnessId) {
        throw new Error(`${subject} changed the session-pinned agent harness from "${nativeModelOwnedHarnessId}" to "${selected.id}".`);
    }
}
export function selectEmbeddedRunHarness(params) {
    const selected = selectAgentHarness({
        provider: params.provider,
        modelId: params.modelId,
        modelProvider: buildHarnessModelProvider(params),
        config: params.runParams.config,
        agentId: params.runParams.agentId,
        sessionKey: params.runParams.sessionKey,
        agentHarnessId: params.runParams.agentHarnessId,
        agentHarnessRuntimeOverride: params.runParams.agentHarnessRuntimeOverride,
    });
    assertPinnedHarness(params.nativeModelOwnedHarnessId, selected, "Prepared model route");
    return selected;
}
export function selectEmbeddedRunHarnessForPreparedAttempts(params) {
    const selected = selectAgentHarnessForPreparedModelProviders({
        provider: params.provider,
        modelId: params.modelId,
        modelProviders: params.attempts.map((attempt) => {
            const route = attempt.plan.modelRoute;
            const model = route
                ? { ...params.model, api: route.api, baseUrl: route.baseUrl }
                : params.model;
            return buildHarnessModelProvider({
                ...params,
                model,
                plan: attempt.plan,
                preparedAuthAttempt: attempt,
            });
        }),
        config: params.runParams.config,
        agentId: params.runParams.agentId,
        sessionKey: params.runParams.sessionKey,
        agentHarnessId: params.runParams.agentHarnessId,
        agentHarnessRuntimeOverride: params.runParams.agentHarnessRuntimeOverride,
    });
    assertPinnedHarness(params.nativeModelOwnedHarnessId, selected, "Prepared auth routes");
    return selected;
}
