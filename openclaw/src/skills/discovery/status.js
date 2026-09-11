// Skill discovery status helpers summarize installed, workspace, and bundled skills.
import path from "node:path";
import { evaluateEntryRequirementsForCurrentPlatform } from "../../shared/entry-status.js";
import { CONFIG_DIR } from "../../utils.js";
import { readClawHubSkillsLockfileStatusSync, resolveClawHubSkillStatusLinkSync, resolveLocalSkillCardStatusSync, } from "../lifecycle/clawhub.js";
import { resolveBundledSkillsContext } from "../loading/bundled-context.js";
import { hasBinary, isBundledSkillAllowed, isSkillEnvRequirementSatisfied, isSkillConfigPathTruthy, resolveBundledAllowlist, resolveSkillConfig, resolveSkillsInstallPreferences, } from "../loading/config.js";
import { loadWorkspaceSkills } from "../loading/workspace-skill-loader.js";
import { mergeRemoteNodeSkillEntries } from "../runtime/remote-skills.js";
import { resolveEffectiveAgentSkillFilter } from "./agent-filter.js";
import { buildSkillIndexEntries, normalizeSkillIndexName, } from "./skill-index.js";
export function resolveSkillStatusEntry(skills, requestedName) {
    const raw = requestedName.trim();
    if (!raw) {
        return null;
    }
    const lower = raw.toLowerCase();
    const normalized = normalizeSkillIndexName(raw);
    let caseInsensitiveMatch = null;
    let caseInsensitiveMatches = 0;
    let normalizedMatch = null;
    let normalizedMatches = 0;
    for (const skill of skills) {
        if (skill.name === raw || skill.skillKey === raw) {
            return skill;
        }
        const nameLower = skill.name.toLowerCase();
        const keyLower = skill.skillKey.toLowerCase();
        if (nameLower === lower || keyLower === lower) {
            caseInsensitiveMatch = skill;
            caseInsensitiveMatches += 1;
            continue;
        }
        if (normalized &&
            (normalizeSkillIndexName(skill.name) === normalized ||
                normalizeSkillIndexName(skill.skillKey) === normalized)) {
            normalizedMatch = skill;
            normalizedMatches += 1;
        }
    }
    if (caseInsensitiveMatches > 1) {
        return null;
    }
    if (caseInsensitiveMatches === 1) {
        return caseInsensitiveMatch;
    }
    if (normalizedMatches === 1) {
        return normalizedMatch;
    }
    return null;
}
function selectPreferredInstallSpec(install, prefs) {
    if (install.length === 0) {
        return undefined;
    }
    const indexed = install.map((spec, index) => ({ spec, index }));
    const findKind = (kind) => indexed.find((item) => item.spec.kind === kind);
    const brewSpec = findKind("brew");
    const nodeSpec = findKind("node");
    const goSpec = findKind("go");
    const uvSpec = findKind("uv");
    const downloadSpec = findKind("download");
    const brewAvailable = hasBinary("brew");
    // Table-driven preference chain; first match wins.
    const pickers = [
        () => (prefs.preferBrew && brewAvailable ? brewSpec : undefined),
        () => uvSpec,
        () => nodeSpec,
        // Only prefer brew when available to avoid guaranteed failure on Linux/Docker.
        () => (brewAvailable ? brewSpec : undefined),
        () => goSpec,
        // Prefer download over an unavailable brew spec.
        () => downloadSpec,
        // Last resort: surface descriptive brew-missing error instead of "no installer found".
        () => brewSpec,
        () => indexed[0],
    ];
    for (const pick of pickers) {
        const selected = pick();
        if (selected) {
            return selected;
        }
    }
    return undefined;
}
function normalizeInstallOptions(entry, prefs) {
    // If the skill is explicitly OS-scoped, don't surface install actions on unsupported platforms.
    // (Installers run locally; remote OS eligibility is handled separately.)
    const requiredOs = entry.metadata?.os ?? [];
    if (requiredOs.length > 0 && !requiredOs.includes(process.platform)) {
        return [];
    }
    const install = entry.metadata?.install ?? [];
    if (install.length === 0) {
        return [];
    }
    const platform = process.platform;
    const filtered = install.filter((spec) => {
        const osList = spec.os ?? [];
        return osList.length === 0 || osList.includes(platform);
    });
    if (filtered.length === 0) {
        return [];
    }
    const toOption = (spec, index) => {
        const id = (spec.id ?? `${spec.kind}-${index}`).trim();
        const bins = spec.bins ?? [];
        let label = (spec.label ?? "").trim();
        if (spec.kind === "node" && spec.package) {
            label = `Install ${spec.package} (${prefs.nodeManager})`;
        }
        if (!label) {
            if (spec.kind === "brew" && spec.formula) {
                label = `Install ${spec.formula} (brew)`;
            }
            else if (spec.kind === "node" && spec.package) {
                label = `Install ${spec.package} (${prefs.nodeManager})`;
            }
            else if (spec.kind === "go" && spec.module) {
                label = `Install ${spec.module} (go)`;
            }
            else if (spec.kind === "uv" && spec.package) {
                label = `Install ${spec.package} (uv)`;
            }
            else if (spec.kind === "download" && spec.url) {
                const url = spec.url.trim();
                const last = url.split("/").pop();
                label = `Download ${last && last.length > 0 ? last : url}`;
            }
            else {
                label = "Run installer";
            }
        }
        return { id, kind: spec.kind, label, bins };
    };
    const allDownloads = filtered.every((spec) => spec.kind === "download");
    if (allDownloads) {
        return filtered.map((spec, index) => toOption(spec, index));
    }
    const preferred = selectPreferredInstallSpec(filtered, prefs);
    if (!preferred) {
        return [];
    }
    return [toOption(preferred.spec, preferred.index)];
}
function buildSkillStatus(indexed, context) {
    const entry = indexed.entry;
    const skillKey = indexed.skillKey;
    const { config, prefs, eligibility, allowBundled, agentSkillFilter, workspaceDir } = context;
    const skillConfig = resolveSkillConfig(config, skillKey);
    const disabled = skillConfig?.enabled === false;
    const blockedByAllowlist = !isBundledSkillAllowed(entry, allowBundled);
    const blockedByAgentFilter = agentSkillFilter !== undefined && !indexed.agentAllowed;
    const always = entry.metadata?.always === true;
    const isEnvSatisfied = (envName) => isSkillEnvRequirementSatisfied({
        envName,
        skillConfig,
        primaryEnv: entry.metadata?.primaryEnv,
    });
    const isConfigSatisfied = (pathStr) => isSkillConfigPathTruthy(config, pathStr);
    const skillSource = indexed.source;
    const bundled = indexed.bundled;
    const { emoji, homepage, required, missing, requirementsSatisfied, configChecks } = evaluateEntryRequirementsForCurrentPlatform({
        always,
        entry,
        hasLocalBin: hasBinary,
        remote: eligibility?.remote,
        isEnvSatisfied,
        isConfigSatisfied,
    });
    const eligible = !disabled && !blockedByAllowlist && requirementsSatisfied;
    // Resolve platform incompatibility through the shared requirement evaluator's
    // `missing.os` (which already accounts for remote macOS node eligibility)
    // rather than a local-only process.platform check, so a macOS-only skill a
    // remote node can satisfy is not flagged incompatible.
    const platformIncompatible = missing.os.length > 0;
    const availableToAgent = eligible && !blockedByAgentFilter;
    const userInvocable = indexed.userInvocable;
    // Source ownership survives canonicalization of symlinked managed installs.
    const isGlobalManagedSkill = !bundled && skillSource === "openclaw-managed";
    const clawhub = workspaceDir && !bundled
        ? resolveClawHubSkillStatusLinkSync({
            workspaceDir: isGlobalManagedSkill
                ? path.dirname(path.resolve(context.managedSkillsDir))
                : workspaceDir,
            skillDir: entry.skill.baseDir,
            skillKey,
            lockRead: isGlobalManagedSkill ? context.managedLockRead : context.clawhubLockRead,
            lockfileScope: isGlobalManagedSkill ? "managed" : "workspace",
        })
        : undefined;
    const skillCard = resolveLocalSkillCardStatusSync(entry.skill.baseDir);
    return {
        name: entry.skill.name,
        description: entry.skill.description,
        source: skillSource,
        bundled,
        filePath: entry.skill.filePath,
        baseDir: entry.skill.baseDir,
        skillKey,
        primaryEnv: entry.metadata?.primaryEnv,
        emoji,
        homepage,
        always,
        disabled,
        blockedByAllowlist,
        blockedByAgentFilter,
        eligible,
        platformIncompatible,
        modelVisible: availableToAgent && indexed.promptVisible,
        userInvocable,
        commandVisible: availableToAgent && userInvocable,
        requirements: required,
        missing,
        configChecks,
        install: normalizeInstallOptions(entry, prefs),
        ...(clawhub ? { clawhub } : {}),
        ...(skillCard ? { skillCard } : {}),
    };
}
export function buildWorkspaceSkillStatus(workspaceDir, opts) {
    const managedSkillsDir = opts?.managedSkillsDir ?? path.join(CONFIG_DIR, "skills");
    const bundledContext = resolveBundledSkillsContext();
    const agentSkillFilter = opts?.agentId
        ? resolveEffectiveAgentSkillFilter(opts.config, opts.agentId)
        : undefined;
    // Status reports every skill (disabled/ineligible included) with flags, so
    // the loader must stay unfiltered; node-hosted skills merge in separately.
    const skillEntries = mergeRemoteNodeSkillEntries(opts?.entries ??
        loadWorkspaceSkills(workspaceDir, {
            config: opts?.config,
            // agentId scopes custodian-source discovery only; the "ignore" mode
            // keeps the entry list unfiltered per the invariant above.
            agentId: opts?.agentId,
            agentSkillFilter: "ignore",
            managedSkillsDir,
            bundledSkillsDir: bundledContext.dir,
        }), {
        canExec: opts?.eligibility?.nodeSkills?.canExec,
        node: opts?.eligibility?.nodeSkills?.node,
    });
    const prefs = resolveSkillsInstallPreferences(opts?.config);
    const allowBundled = resolveBundledAllowlist(opts?.config);
    const clawhubLockRead = readClawHubSkillsLockfileStatusSync(workspaceDir);
    // Global installs are tracked beside managedSkillsDir, never by fallback.
    const managedParentDir = path.dirname(path.resolve(managedSkillsDir));
    const managedLockRead = managedParentDir === path.resolve(workspaceDir)
        ? clawhubLockRead
        : readClawHubSkillsLockfileStatusSync(managedParentDir);
    const skillIndexEntries = buildSkillIndexEntries(skillEntries, {
        bundledNames: bundledContext.names,
        agentSkillFilter,
    });
    return {
        workspaceDir,
        managedSkillsDir,
        agentId: opts?.agentId,
        agentSkillFilter,
        skills: skillIndexEntries.map((entry) => buildSkillStatus(entry, {
            config: opts?.config,
            prefs,
            eligibility: opts?.eligibility,
            allowBundled,
            agentSkillFilter,
            workspaceDir,
            clawhubLockRead,
            managedSkillsDir,
            managedLockRead,
        })),
    };
}
