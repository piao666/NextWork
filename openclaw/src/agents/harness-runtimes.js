/**
 * Collects configured native harness runtime ids from model provider config.
 */
import { listModelRefsFromConfigValue } from "@openclaw/model-catalog-core/configured-model-refs";
import { parseModelCatalogRef } from "@openclaw/model-catalog-core/model-catalog-refs";
import { isRecord } from "../utils.js";
import { OPENCLAW_AGENT_RUNTIME_ID, isDefaultAgentRuntimeId, normalizeOptionalAgentRuntimeId, } from "./agent-runtime-id.js";
import { listAgentEntries } from "./agent-scope-config.js";
import { resolveAgentHarnessPolicy } from "./harness/policy.js";
// Harness runtime discovery feeds plugin preloading/setup. Only plugin runtimes
// are selectable here; built-in OpenClaw/default runtime ids are excluded.
function normalizeConfiguredRuntimeId(value) {
    return normalizeOptionalAgentRuntimeId(value);
}
function isSelectablePluginRuntime(runtime) {
    return (Boolean(runtime) &&
        !isDefaultAgentRuntimeId(runtime) &&
        normalizeOptionalAgentRuntimeId(runtime) !== OPENCLAW_AGENT_RUNTIME_ID);
}
// Parses provider/model refs used in config maps before asking harness policy
// which runtime owns that provider/model pair.
function parseConfiguredModelRef(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    return parseModelCatalogRef(value) ?? undefined;
}
export function resolveConfiguredModelHarnessRuntime(params) {
    const parsed = parseConfiguredModelRef(params.modelRef);
    if (!parsed) {
        return undefined;
    }
    const policy = resolveAgentHarnessPolicy({
        config: params.config,
        provider: parsed.provider,
        modelId: parsed.modelId,
        agentId: params.agentId,
    });
    if (!params.includeImplicitRuntimePreferences && policy.runtimeSource === "implicit") {
        return undefined;
    }
    const runtime = normalizeConfiguredRuntimeId(policy.runtime);
    return isSelectablePluginRuntime(runtime) ? runtime : undefined;
}
function pushConfiguredModelRuntimeIds(config, runtimes) {
    for (const providerConfig of Object.values(config.models?.providers ?? {})) {
        const providerRuntime = normalizeConfiguredRuntimeId(providerConfig?.agentRuntime?.id);
        if (isSelectablePluginRuntime(providerRuntime)) {
            runtimes.add(providerRuntime);
        }
        for (const modelConfig of providerConfig?.models ?? []) {
            const modelRuntime = normalizeConfiguredRuntimeId(modelConfig?.agentRuntime?.id);
            if (isSelectablePluginRuntime(modelRuntime)) {
                runtimes.add(modelRuntime);
            }
        }
    }
    const pushModelMapRuntimeIds = (models) => {
        if (!isRecord(models)) {
            return;
        }
        for (const entry of Object.values(models)) {
            if (!isRecord(entry)) {
                continue;
            }
            const runtime = normalizeConfiguredRuntimeId(isRecord(entry.agentRuntime) ? entry.agentRuntime.id : undefined);
            if (isSelectablePluginRuntime(runtime)) {
                runtimes.add(runtime);
            }
        }
    };
    pushModelMapRuntimeIds(config.agents?.defaults?.models);
    const agents = listAgentEntries(config);
    for (const agent of agents) {
        pushModelMapRuntimeIds(isRecord(agent) ? agent.models : undefined);
    }
}
function pushConfiguredAgentModelRuntimeIds(config, runtimes, includeImplicitRuntimePreferences) {
    const pushModelRefs = (modelRefs, agentId) => {
        for (const modelRef of modelRefs) {
            const runtime = resolveConfiguredModelHarnessRuntime({
                config,
                includeImplicitRuntimePreferences,
                modelRef,
                agentId,
            });
            if (runtime) {
                runtimes.add(runtime);
            }
        }
    };
    const pushModelMapRefs = (models, agentId) => {
        if (!isRecord(models)) {
            return;
        }
        pushModelRefs(Object.keys(models), agentId);
    };
    const defaultsModel = config.agents?.defaults?.model;
    pushModelRefs(listModelRefsFromConfigValue(defaultsModel));
    pushModelMapRefs(config.agents?.defaults?.models);
    for (const agent of listAgentEntries(config)) {
        if (!isRecord(agent)) {
            continue;
        }
        const agentId = typeof agent.id === "string" ? agent.id : undefined;
        pushModelRefs(listModelRefsFromConfigValue(agent.model ?? defaultsModel), agentId);
        pushModelMapRefs(agent.models, agentId);
    }
}
/** Lists configured plugin harness runtime ids referenced by agent/model config. */
export function collectConfiguredAgentHarnessRuntimes(config, options = {}) {
    const runtimes = new Set();
    const includeImplicitRuntimePreferences = options.includeImplicitRuntimePreferences ?? true;
    pushConfiguredModelRuntimeIds(config, runtimes);
    pushConfiguredAgentModelRuntimeIds(config, runtimes, includeImplicitRuntimePreferences);
    return [...runtimes].toSorted((left, right) => left.localeCompare(right));
}
