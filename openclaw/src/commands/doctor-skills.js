/** Doctor checks and repair prompts for unavailable configured skills. */
import { existsSync } from "node:fs";
import { note } from "../../packages/terminal-core/src/note.js";
import { listAgentIds, resolveAgentWorkspaceDir } from "../agents/agent-scope.js";
import { formatCliCommand } from "../cli/command-format.js";
import { buildWorkspaceSkillStatus } from "../skills/discovery/status.js";
import { detectGhConfigDirMismatch, formatGhConfigDirMismatchHint, } from "../skills/lifecycle/gh-config-discovery.js";
import { collectUnavailableAgentSkills, disableUnavailableSkillsInConfig, } from "./doctor-skills-core.js";
function defaultGhConfigDiscoveryInput() {
    return {
        platform: process.platform,
        env: process.env,
        fileExists: (absolutePath) => existsSync(absolutePath),
    };
}
/** Builds a GitHub CLI config-dir hint for eligible GitHub skill setups. */
function describeGhConfigDirHint(skills) {
    return describeGhConfigDirHintFromDiscovery(skills, defaultGhConfigDiscoveryInput());
}
/** Builds a GitHub CLI config-dir hint from injected discovery inputs for tests. */
function describeGhConfigDirHintFromDiscovery(skills, discoveryInput) {
    const githubSkill = skills.find((skill) => skill.name === "github");
    if (!githubSkill) {
        return [];
    }
    if (!githubSkill.eligible ||
        githubSkill.blockedByAgentFilter ||
        githubSkill.disabled ||
        githubSkill.blockedByAllowlist) {
        return [];
    }
    const result = detectGhConfigDirMismatch(discoveryInput);
    if (result.kind !== "mismatch") {
        return [];
    }
    return formatGhConfigDirMismatchHint(result);
}
/** Formats doctor note lines for skills that are allowed but unavailable. */
function formatUnavailableSkillDoctorLines(skills, includeDisableHint = true) {
    const count = skills.length;
    const lines = [
        `${count} allowed skill${count === 1 ? " is" : "s are"} not usable in this environment (missing binaries, env vars, or config).`,
        `- ${skills
            .map((skill) => skill.name)
            .toSorted((a, b) => a.localeCompare(b))
            .join(", ")}`,
    ];
    if (includeDisableHint) {
        lines.push(`Disable unused skills: ${formatCliCommand("openclaw doctor --fix")}`);
    }
    lines.push(`Inspect details: ${formatCliCommand("openclaw skills check --agent <id>")} or ${formatCliCommand("openclaw skills info <name> --agent <id>")}`);
    return lines;
}
function collectFleetUnavailableSkills(reports) {
    const healthyKeys = new Set(reports.flatMap(({ skills }) => skills
        .filter((skill) => skill.eligible && !skill.blockedByAgentFilter)
        .map((skill) => skill.skillKey)));
    const candidates = new Map();
    for (const skill of reports.flatMap(({ unavailable }) => unavailable)) {
        if (!healthyKeys.has(skill.skillKey)) {
            candidates.set(skill.skillKey, skill);
        }
    }
    return [...candidates.values()];
}
/** Checks every agent's skill readiness and disables only fleet-wide unavailable skills. */
export async function maybeRepairSkillReadiness(params) {
    const agentIds = listAgentIds(params.cfg);
    const scopes = agentIds.map((agentId) => ({
        agentId,
        workspaceDir: resolveAgentWorkspaceDir(params.cfg, agentId),
    }));
    const reports = scopes.map(({ agentId, workspaceDir }) => {
        const buildReport = () => {
            const report = buildWorkspaceSkillStatus(workspaceDir, {
                config: params.cfg,
                agentId,
            });
            return { agentId, report, unavailable: collectUnavailableAgentSkills(report) };
        };
        return params.runWithPluginMetadataSnapshot
            ? params.runWithPluginMetadataSnapshot({ config: params.cfg, workspaceDir }, buildReport)
            : buildReport();
    });
    const fleetUnavailable = collectFleetUnavailableSkills(reports.map(({ report, unavailable: unavailableForAgent }) => ({
        skills: report.skills,
        unavailable: unavailableForAgent,
    })));
    const globallyUnavailableKeys = new Set(fleetUnavailable.map((skill) => skill.skillKey));
    for (const { agentId, report, unavailable: unavailableForAgent } of reports) {
        const prefix = agentIds.length > 1 ? `Agent "${agentId}":\n` : "";
        const githubHint = describeGhConfigDirHint(report.skills);
        if (githubHint.length > 0) {
            note(`${prefix}${githubHint.join("\n")}`, "GitHub CLI");
        }
        if (unavailableForAgent.length > 0) {
            const includesGlobalCandidate = unavailableForAgent.some((skill) => globallyUnavailableKeys.has(skill.skillKey));
            note(`${prefix}${formatUnavailableSkillDoctorLines(unavailableForAgent, includesGlobalCandidate).join("\n")}`, "Skills");
        }
    }
    if (fleetUnavailable.length === 0) {
        return params.cfg;
    }
    const shouldDisable = await params.prompter.confirmAutoFix({
        message: agentIds.length === 1
            ? `Disable ${fleetUnavailable.length} unavailable skill${fleetUnavailable.length === 1 ? "" : "s"} in config?`
            : `Disable ${fleetUnavailable.length} skill${fleetUnavailable.length === 1 ? "" : "s"} unavailable to every configured agent?`,
        initialValue: false,
    });
    if (!shouldDisable) {
        return params.cfg;
    }
    const next = disableUnavailableSkillsInConfig(params.cfg, fleetUnavailable);
    note(fleetUnavailable.map((skill) => `- Disabled ${skill.name}`).join("\n"), "Doctor changes");
    return next;
}
