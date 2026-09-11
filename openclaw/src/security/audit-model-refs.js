import { listAgentEntries } from "../agents/agent-scope-config.js";
// Audits configured model references for risky provider or model choices.
import { DEFAULT_PROVIDER } from "../agents/defaults.js";
import { modelKey } from "../agents/model-ref-shared.js";
import { buildModelAliasIndex, resolveModelRefFromString, } from "../agents/model-selection-shared.js";
import { resolveAgentModelFallbackValues, resolveAgentModelPrimaryValue, } from "../config/model-input.js";
function resolveAuditModelId(cfg, raw, aliasIndex) {
    // Audit runs before provider/plugin runtime loading, so only config-defined aliases
    // are normalized here; unresolved values are still reported with their original text.
    const resolved = resolveModelRefFromString({
        cfg,
        raw,
        defaultProvider: DEFAULT_PROVIDER,
        aliasIndex,
        allowPluginNormalization: false,
    })?.ref;
    return resolved ? modelKey(resolved.provider, resolved.model) : raw;
}
function addModelRef(params) {
    if (typeof params.raw !== "string") {
        return;
    }
    const raw = params.raw.trim();
    if (!raw) {
        return;
    }
    params.out.push({
        id: resolveAuditModelId(params.cfg, raw, params.aliasIndex),
        source: params.source,
    });
}
/**
 * Collect every configured primary and fallback model that security audits should classify.
 * Agent-specific refs keep source labels precise so findings point at the risky override.
 */
export function collectAuditModelRefs(cfg) {
    const aliasIndex = buildModelAliasIndex({
        cfg,
        defaultProvider: DEFAULT_PROVIDER,
        allowPluginNormalization: false,
    });
    const out = [];
    const add = (raw, source) => addModelRef({ out, cfg, aliasIndex, raw, source });
    add(resolveAgentModelPrimaryValue(cfg.agents?.defaults?.model), "agents.defaults.model.primary");
    for (const fallback of resolveAgentModelFallbackValues(cfg.agents?.defaults?.model)) {
        add(fallback, "agents.defaults.model.fallbacks");
    }
    add(resolveAgentModelPrimaryValue(cfg.agents?.defaults?.imageModel), "agents.defaults.imageModel.primary");
    for (const fallback of resolveAgentModelFallbackValues(cfg.agents?.defaults?.imageModel)) {
        add(fallback, "agents.defaults.imageModel.fallbacks");
    }
    for (const agent of listAgentEntries(cfg)) {
        if (!agent || typeof agent !== "object") {
            continue;
        }
        const id = typeof agent.id === "string" ? agent.id : "";
        const model = agent.model;
        if (typeof model === "string") {
            add(model, `agents.entries.${id}.model`);
        }
        else if (model && typeof model === "object") {
            add(model.primary, `agents.entries.${id}.model.primary`);
            const fallbacks = model.fallbacks;
            if (Array.isArray(fallbacks)) {
                for (const fallback of fallbacks) {
                    add(fallback, `agents.entries.${id}.model.fallbacks`);
                }
            }
        }
    }
    return out;
}
