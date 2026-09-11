import { DEFAULT_MODEL, DEFAULT_PROVIDER } from "../../../agents/defaults.js";
import { parseModelRef } from "../../../agents/model-selection-normalize.js";
import { resolveAgentModelPrimaryValue } from "../../../config/model-input.js";
export function resolveDoctorPrimaryModelRef(cfg, agentModel) {
    const raw = resolveAgentModelPrimaryValue(agentModel) ??
        resolveAgentModelPrimaryValue(cfg.agents?.defaults?.model) ??
        DEFAULT_MODEL;
    return (parseModelRef(raw, DEFAULT_PROVIDER, { allowPluginNormalization: false }) ?? {
        provider: DEFAULT_PROVIDER,
        model: DEFAULT_MODEL,
    });
}
