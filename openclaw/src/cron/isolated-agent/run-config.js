import { getRuntimeConfigSnapshot, getRuntimeConfigSourceSnapshot, selectApplicableRuntimeConfig, } from "../../config/config.js";
/** Selects the active reloadable config when it descends from the cron caller's snapshot. */
export function resolveCronActiveRuntimeConfig(cfg) {
    const runtimeConfig = getRuntimeConfigSnapshot();
    const runtimeSourceConfig = getRuntimeConfigSourceSnapshot();
    if (!runtimeConfig || !runtimeSourceConfig) {
        return cfg;
    }
    return (selectApplicableRuntimeConfig({ inputConfig: cfg, runtimeConfig, runtimeSourceConfig }) ?? cfg);
}
function extractCronAgentDefaultsOverride(agentConfigOverride) {
    const { model: overrideModel, sandbox: _agentSandboxOverride, memory: _agentMemoryOverride, ...agentOverrideRest } = agentConfigOverride ?? {};
    return {
        overrideModel,
        definedOverrides: Object.fromEntries(Object.entries(agentOverrideRest).filter(([, value]) => value !== undefined)),
    };
}
function mergeCronAgentModelOverride(params) {
    const nextDefaults = { ...params.defaults };
    const existingModel = nextDefaults.model && typeof nextDefaults.model === "object" ? nextDefaults.model : {};
    if (typeof params.overrideModel === "string") {
        nextDefaults.model = { ...existingModel, primary: params.overrideModel };
    }
    else if (params.overrideModel) {
        nextDefaults.model = { ...existingModel, ...params.overrideModel };
    }
    return nextDefaults;
}
/** Selects the active runtime snapshot before deriving isolated cron agent defaults. */
export function resolveCronAgentConfig(params) {
    const runtimeConfig = resolveCronActiveRuntimeConfig(params.config);
    const { overrideModel, definedOverrides } = extractCronAgentDefaultsOverride(params.agentConfigOverride);
    // Keep nested configs owned by agent-aware resolvers out of this flattened snapshot.
    // Copying partial sandbox or memory objects into defaults destroys their global fields.
    const agentDefaults = mergeCronAgentModelOverride({
        defaults: Object.assign({}, runtimeConfig.agents?.defaults, definedOverrides),
        overrideModel,
    });
    return {
        runtimeConfig,
        agentDefaults,
        cfgWithAgentDefaults: {
            ...runtimeConfig,
            agents: Object.assign({}, runtimeConfig.agents, { defaults: agentDefaults }),
        },
    };
}
