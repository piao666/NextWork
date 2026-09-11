// Skill loading config helpers resolve configured skill sources and enablement.
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, } from "@openclaw/normalization-core/string-coerce";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import { hasConfiguredSecretInput } from "../../config/types.secrets.js";
import { findActiveDegradedSecretOwner, listActiveDegradedSecretOwners, } from "../../secrets/runtime-degraded-state.js";
import { evaluateRuntimeEligibility, hasBinary, isConfigPathTruthyWithDefaults, } from "../../shared/config-eval.js";
import { resolveSkillKey } from "./frontmatter.js";
import { resolveSkillSource } from "./source.js";
const DEFAULT_CONFIG_VALUES = {
    "browser.enabled": true,
    "browser.evaluateEnabled": true,
};
/** Platform helpers re-exported for skill loading callers and tests. */
export { hasBinary };
export function resolveSkillsInstallPreferences(config) {
    const raw = config?.skills?.install;
    const preferBrew = raw?.preferBrew ?? true;
    const manager = normalizeLowercaseStringOrEmpty(normalizeOptionalString(raw?.nodeManager));
    const nodeManager = manager === "pnpm" || manager === "yarn" || manager === "bun" || manager === "npm"
        ? manager
        : "npm";
    return { preferBrew, nodeManager };
}
export function isSkillConfigPathTruthy(config, pathStr) {
    return isConfigPathTruthyWithDefaults(config, pathStr, DEFAULT_CONFIG_VALUES);
}
export function resolveSkillConfig(config, skillKey) {
    const skills = config?.skills?.entries;
    if (!skills || typeof skills !== "object") {
        return undefined;
    }
    const entry = skills[skillKey];
    if (!entry || typeof entry !== "object") {
        return undefined;
    }
    return entry;
}
/** Returns whether cold startup isolated this exact skill's configured secret. */
export function isSkillSecretOwnerUnavailable(skillKey) {
    return Boolean(findActiveDegradedSecretOwner("capability", `skill:${skillKey}`));
}
/** Returns whether cold startup isolated any configured skill secret. */
export function hasUnavailableSkillSecretOwners() {
    return listActiveDegradedSecretOwners().some((owner) => owner.degradationState !== "stale" &&
        owner.ownerKind === "capability" &&
        owner.ownerId.startsWith("skill:"));
}
export function isSkillEnvRequirementSatisfied(params) {
    const { envName, skillConfig, primaryEnv } = params;
    return (normalizeOptionalString(process.env[envName]) !== undefined ||
        normalizeOptionalString(skillConfig?.env?.[envName]) !== undefined ||
        (primaryEnv === envName && hasConfiguredSecretInput(skillConfig?.apiKey)));
}
function normalizeAllowlist(input) {
    if (!input) {
        return undefined;
    }
    if (!Array.isArray(input)) {
        return undefined;
    }
    const normalized = normalizeStringEntries(input);
    return normalized.length > 0 ? new Set(normalized) : undefined;
}
const BUNDLED_SOURCES = new Set(["openclaw-bundled", "openclaw-custodian"]);
function isBundledSkill(entry) {
    return BUNDLED_SOURCES.has(resolveSkillSource(entry.skill));
}
export function resolveBundledAllowlist(config) {
    return normalizeAllowlist(config?.skills?.allowBundled);
}
export function isBundledSkillAllowed(entry, allowlist) {
    if (!allowlist || allowlist.size === 0) {
        return true;
    }
    if (!isBundledSkill(entry)) {
        return true;
    }
    const key = resolveSkillKey(entry.skill, entry);
    return allowlist.has(key) || allowlist.has(entry.skill.name);
}
export function shouldIncludeSkill(params) {
    const { entry, config, bundledAllowlist, eligibility } = params;
    const skillKey = resolveSkillKey(entry.skill, entry);
    const skillConfig = resolveSkillConfig(config, skillKey);
    if (skillConfig?.enabled === false) {
        return false;
    }
    if (isSkillSecretOwnerUnavailable(skillKey)) {
        return false;
    }
    if (!isBundledSkillAllowed(entry, bundledAllowlist)) {
        return false;
    }
    return evaluateRuntimeEligibility({
        os: entry.metadata?.os,
        remotePlatforms: eligibility?.remote?.platforms,
        always: entry.metadata?.always,
        requires: entry.metadata?.requires,
        hasBin: hasBinary,
        hasRemoteBin: eligibility?.remote?.hasBin,
        hasAnyRemoteBin: eligibility?.remote?.hasAnyBin,
        hasEnv: (envName) => isSkillEnvRequirementSatisfied({
            envName,
            skillConfig,
            primaryEnv: entry.metadata?.primaryEnv,
        }),
        isConfigPathTruthy: (configPath) => isSkillConfigPathTruthy(config, configPath),
    });
}
