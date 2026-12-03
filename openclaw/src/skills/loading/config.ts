// Skill loading config helpers resolve configured skill sources and enablement.
import {
  normalizeLowercaseStringOrEmpty,
  normalizeOptionalString,
} from "@openclaw/normalization-core/string-coerce";
import { normalizeStringEntries } from "@openclaw/normalization-core/string-normalization";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { hasConfiguredSecretInput } from "../../config/types.secrets.js";
import type { SkillConfig } from "../../config/types.skills.js";
import {
  findActiveDegradedSecretOwner,
  listActiveDegradedSecretOwners,
} from "../../secrets/runtime-degraded-state.js";
import {
  evaluateRuntimeEligibility,
  hasBinary,
  isConfigPathTruthyWithDefaults,
} from "../../shared/config-eval.js";
import type { SkillEligibilityContext, SkillEntry, SkillsInstallPreferences } from "../types.js";
import { resolveSkillKey } from "./frontmatter.js";
import { resolveSkillSource } from "./source.js";

const DEFAULT_CONFIG_VALUES: Record<string, boolean> = {
  "browser.enabled": true,
  "browser.evaluateEnabled": true,
};

/** Platform helpers re-exported for skill loading callers and tests. */
export { hasBinary };

export function resolveSkillsInstallPreferences(config?: OpenClawConfig): SkillsInstallPreferences {
  const raw = config?.skills?.install;
  const preferBrew = raw?.preferBrew ?? true;
  const manager = normalizeLowercaseStringOrEmpty(normalizeOptionalString(raw?.nodeManager));
  const nodeManager: SkillsInstallPreferences["nodeManager"] =
    manager === "pnpm" || manager === "yarn" || manager === "bun" || manager === "npm"
      ? manager
      : "npm";
  return { preferBrew, nodeManager };
}

export function isSkillConfigPathTruthy(
  config: OpenClawConfig | undefined,
  pathStr: string,
): boolean {
  return isConfigPathTruthyWithDefaults(config, pathStr, DEFAULT_CONFIG_VALUES);
}

export function resolveSkillConfig(
  config: OpenClawConfig | undefined,
  skillKey: string,
): SkillConfig | undefined {
  const skills = config?.skills?.entries;
  if (!skills || typeof skills !== "object") {
    return undefined;
  }
  const entry = (skills as Record<string, SkillConfig | undefined>)[skillKey];
  if (!entry || typeof entry !== "object") {
    return undefined;
  }
  return entry;
}

/** Returns whether cold startup isolated this exact skill's configured secret. */
export function isSkillSecretOwnerUnavailable(skillKey: string): boolean {
  return Boolean(findActiveDegradedSecretOwner("capability", `skill:${skillKey}`));
}

/** Returns whether cold startup isolated any configured skill secret. */
export function hasUnavailableSkillSecretOwners(): boolean {
  return listActiveDegradedSecretOwners().some(
    (owner) =>
      owner.degradationState !== "stale" &&
      owner.ownerKind === "capability" &&
      owner.ownerId.startsWith("skill:"),
  );
}

export function isSkillEnvRequirementSatisfied(params: {
  envName: string;
  skillConfig?: SkillConfig;
  primaryEnv?: string;
}): boolean {
  const { envName, skillConfig, primaryEnv } = params;
  return (
    normalizeOptionalString(process.env[envName]) !== undefined ||
    normalizeOptionalString(skillConfig?.env?.[envName]) !== undefined ||
    (primaryEnv === envName && hasConfiguredSecretInput(skillConfig?.apiKey))
  );
}

function normalizeAllowlist(input: unknown): ReadonlySet<string> | undefined {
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

function isBundledSkill(entry: SkillEntry): boolean {
  return BUNDLED_SOURCES.has(resolveSkillSource(entry.skill));
}

export function resolveBundledAllowlist(config?: OpenClawConfig): ReadonlySet<string> | undefined {
  return normalizeAllowlist(config?.skills?.allowBundled);
}

export function isBundledSkillAllowed(entry: SkillEntry, allowlist?: ReadonlySet<string>): boolean {
  if (!allowlist || allowlist.size === 0) {
    return true;
  }
  if (!isBundledSkill(entry)) {
    return true;
  }
  const key = resolveSkillKey(entry.skill, entry);
  return allowlist.has(key) || allowlist.has(entry.skill.name);
}

export function shouldIncludeSkill(params: {
  entry: SkillEntry;
  config?: OpenClawConfig;
  bundledAllowlist: ReadonlySet<string> | undefined;
  eligibility?: SkillEligibilityContext;
  /** Precomputed PATH probe signature so a fleet pass stats PATH once, not per skill. */
  pathProbeSignature?: string;
}): boolean {
  const { entry, config, bundledAllowlist, eligibility, pathProbeSignature } = params;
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
    hasBin: pathProbeSignature
      ? (bin: string) => hasBinary(bin, pathProbeSignature)
      : hasBinary,
    hasRemoteBin: eligibility?.remote?.hasBin,
    hasAnyRemoteBin: eligibility?.remote?.hasAnyBin,
    hasEnv: (envName) =>
      isSkillEnvRequirementSatisfied({
        envName,
        skillConfig,
        primaryEnv: entry.metadata?.primaryEnv,
      }),
    isConfigPathTruthy: (configPath) => isSkillConfigPathTruthy(config, configPath),
  });
}

/**
 * 1201（诗词技能不进快照定位）：说出 `shouldIncludeSkill` 会把这条技能拦下的**原因**。
 *
 * 纯诊断，不改任何判定 —— 与 `shouldIncludeSkill` 同条件、同顺序；放进来只为让
 * 「具名请求过滤成空」那一刻能看见是哪一道闸。返回 `included` 表示四道闸都过了。
 * 只产出短标签与元数据摘要，不含路径与技能正文。
 */
export function explainSkillExclusion(params: {
  entry: SkillEntry;
  config?: OpenClawConfig;
  bundledAllowlist: ReadonlySet<string> | undefined;
  eligibility?: SkillEligibilityContext;
  pathProbeSignature?: string;
}): string {
  const { entry, config, bundledAllowlist, eligibility, pathProbeSignature } = params;
  const skillKey = resolveSkillKey(entry.skill, entry);
  const skillConfig = resolveSkillConfig(config, skillKey);

  if (skillConfig?.enabled === false) {
    return "config-disabled";
  }
  if (isSkillSecretOwnerUnavailable(skillKey)) {
    return "secret-owner-unavailable";
  }
  if (!isBundledSkillAllowed(entry, bundledAllowlist)) {
    return `bundled-not-allowed(source=${resolveSkillSource(entry.skill)})`;
  }
  const eligible = evaluateRuntimeEligibility({
    os: entry.metadata?.os,
    remotePlatforms: eligibility?.remote?.platforms,
    always: entry.metadata?.always,
    requires: entry.metadata?.requires,
    hasBin: pathProbeSignature
      ? (bin: string) => hasBinary(bin, pathProbeSignature)
      : hasBinary,
    hasRemoteBin: eligibility?.remote?.hasBin,
    hasAnyRemoteBin: eligibility?.remote?.hasAnyRemoteBin,
    hasEnv: (envName) =>
      isSkillEnvRequirementSatisfied({
        envName,
        skillConfig,
        primaryEnv: entry.metadata?.primaryEnv,
      }),
    isConfigPathTruthy: (configPath) => isSkillConfigPathTruthy(config, configPath),
  });
  if (eligible) {
    return "included";
  }
  // 运行环境判定没过：把元数据声明与二进制探测结果一并给出，足够看出缺的是哪一项。
  const requires = entry.metadata?.requires;
  const missingBins = (requires?.bins ?? []).filter(
    (bin) =>
      !(pathProbeSignature ? hasBinary(bin, pathProbeSignature) : hasBinary(bin)),
  );
  return (
    `runtime-eligibility(os=${entry.metadata?.os ?? "-"},always=${entry.metadata?.always ?? "-"},` +
    `requires=${JSON.stringify(requires ?? null)},missingBins=[${missingBins.join(",")}])`
  );
}
