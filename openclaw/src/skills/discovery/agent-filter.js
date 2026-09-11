import { resolveAgentEntry } from "../../agents/agent-scope-config.js";
import { normalizeSkillFilter } from "./filter.js";
/**
 * Explicit per-agent skills win when present; otherwise fall back to shared defaults.
 * Unknown agent ids also fall back to defaults so legacy/unresolved callers do not widen access.
 */
export function resolveEffectiveAgentSkillFilter(cfg, agentId) {
    if (!cfg) {
        return undefined;
    }
    const agentEntry = agentId ? resolveAgentEntry(cfg, agentId) : undefined;
    if (agentEntry && Object.hasOwn(agentEntry, "skills")) {
        return normalizeSkillFilter(agentEntry.skills);
    }
    return normalizeSkillFilter(cfg.agents?.defaults?.skills);
}
export function resolveEffectiveAgentSkillsLimits(cfg, agentId) {
    if (!cfg || !agentId) {
        return undefined;
    }
    const agentEntry = resolveAgentEntry(cfg, agentId);
    if (!agentEntry || !Object.hasOwn(agentEntry, "skillsLimits")) {
        return undefined;
    }
    const { maxSkillsPromptChars } = agentEntry.skillsLimits ?? {};
    return typeof maxSkillsPromptChars === "number" ? { maxSkillsPromptChars } : undefined;
}
/** Applies a session's sparse skill overlay after agent/default allowlist resolution. */
export function isSessionSkillEnabled(skillName, baseFilter, overrides, skillKey = skillName) {
    const override = overrides && Object.hasOwn(overrides, skillKey) ? overrides[skillKey] : undefined;
    const baseAllows = baseFilter === undefined || baseFilter.includes(skillName);
    return override === true || (baseAllows && override !== false);
}
