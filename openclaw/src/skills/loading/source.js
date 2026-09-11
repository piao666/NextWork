// Skill source helpers normalize source metadata for loaded skill records.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
/** Returns the stable source label attached to a loaded skill. */
export function resolveSkillSource(skill) {
    const compatSkill = skill;
    const canonical = normalizeOptionalString(compatSkill.source) ?? "";
    if (canonical) {
        return canonical;
    }
    const legacy = normalizeOptionalString(compatSkill.sourceInfo?.source) ?? "";
    return legacy || "unknown";
}
export function resolveSkillTelemetrySourceValue(value) {
    const source = normalizeOptionalString(value) ?? "";
    if (source === "bundled" || source === "openclaw-bundled" || source === "openclaw-custodian") {
        return "bundled";
    }
    if (source === "workspace" ||
        source === "openclaw-workspace" ||
        source === "openclaw-managed" ||
        source === "openclaw-extra" ||
        source === "agents-skills-personal" ||
        source === "agents-skills-project") {
        return "workspace";
    }
    return "unknown";
}
export function resolveSkillTelemetrySource(skill) {
    return resolveSkillTelemetrySourceValue(resolveSkillSource(skill));
}
