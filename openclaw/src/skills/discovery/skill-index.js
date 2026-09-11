// Skill index helpers map normalized skill names to loaded skill entries.
import { resolveSkillKey } from "../loading/frontmatter.js";
import { resolveSkillSource } from "../loading/source.js";
/** Normalizes a skill name to the comparable key used by filters and commands. */
export function normalizeSkillIndexName(value) {
    return value
        .trim()
        .toLowerCase()
        .replace(/[\s_/]+/g, "-")
        .replace(/[^a-z0-9-]+/g, "")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, "");
}
function isSkillRuntimeVisible(entry) {
    return entry.exposure?.includeInRuntimeRegistry ?? true;
}
export function isSkillPromptVisible(entry) {
    if (entry.exposure) {
        return entry.exposure.includeInAvailableSkillsPrompt ?? true;
    }
    if (entry.invocation) {
        return !entry.invocation.disableModelInvocation;
    }
    return !entry.skill.disableModelInvocation;
}
function isSkillUserInvocable(entry) {
    if (entry.exposure) {
        return entry.exposure.userInvocable ?? true;
    }
    if (entry.invocation) {
        return entry.invocation.userInvocable ?? true;
    }
    return true;
}
export function filterPromptVisibleSkillEntries(entries) {
    return entries.filter(isSkillPromptVisible);
}
export function filterUserInvocableSkillEntries(entries) {
    return entries.filter(isSkillUserInvocable);
}
export function buildSkillIndexEntries(entries, opts) {
    const agentSkillSet = opts?.agentSkillFilter === undefined ? undefined : new Set(opts.agentSkillFilter);
    return entries.map((entry) => createSkillIndexEntry(entry, opts, agentSkillSet));
}
function createSkillIndexEntry(entry, opts, agentSkillSet) {
    const name = entry.skill.name;
    const skillKey = resolveSkillKey(entry.skill, entry);
    const source = resolveSkillSource(entry.skill);
    return {
        entry,
        name,
        normalizedName: normalizeSkillIndexName(name),
        skillKey,
        normalizedSkillKey: normalizeSkillIndexName(skillKey),
        source,
        bundled: source === "openclaw-bundled" ||
            source === "openclaw-custodian" ||
            (source === "unknown" && opts?.bundledNames?.has(name) === true),
        agentAllowed: agentSkillSet === undefined || agentSkillSet.has(name),
        runtimeVisible: isSkillRuntimeVisible(entry),
        promptVisible: isSkillPromptVisible(entry),
        userInvocable: isSkillUserInvocable(entry),
    };
}
