// Skill chat command discovery loads chat commands contributed by active skills.
import fs from "node:fs";
import { normalizeLowercaseStringOrEmpty, normalizeOptionalLowercaseString, } from "@openclaw/normalization-core/string-coerce";
import { listAgentIds, resolveAgentWorkspaceDir } from "../../agents/agent-scope.js";
import { resolveNodeExecEligibility, } from "../../agents/exec-defaults.js";
import { logVerbose } from "../../globals.js";
import { loadWorkspaceSkills } from "../loading/workspace-skill-loader.js";
import { getRemoteSkillEligibility } from "../runtime/remote.js";
import { resolveEffectiveAgentSkillFilter } from "./agent-filter.js";
import { listReservedChatSlashCommandNames } from "./chat-command-invocation.js";
import { buildWorkspaceSkillCommandSpecs } from "./command-specs.js";
export { expandBundleCommandPromptTemplate, expandExplicitSkillReferences, hasSkillReferenceCandidate, listReservedChatSlashCommandNames, resolveSkillCommandInvocation, } from "./chat-command-invocation.js";
export function listSkillCommandsForWorkspace(params) {
    const nodeSkills = resolveNodeExecEligibility({
        cfg: params.cfg,
        agentId: params.agentId,
        sessionEntry: params.sessionEntry,
        sessionKey: params.sessionKey,
        execOverrides: params.execOverrides,
    });
    const eligibility = {
        nodeSkills,
        remote: getRemoteSkillEligibility({ advertiseExecNode: nodeSkills.canExec }),
    };
    const entries = params.includeAllowlistHidden
        ? loadWorkspaceSkills(params.workspaceDir, {
            config: params.cfg,
            eligibility,
            pluginMetadataSnapshot: params.pluginMetadataSnapshot,
        })
        : undefined;
    return buildWorkspaceSkillCommandSpecs(params.workspaceDir, {
        config: params.cfg,
        agentId: params.agentId,
        skillFilter: params.skillFilter,
        includeAllowlistHidden: params.includeAllowlistHidden,
        eligibility,
        pluginMetadataSnapshot: params.pluginMetadataSnapshot,
        ...(entries ? { entries } : {}),
        reservedNames: listReservedChatSlashCommandNames(),
    });
}
function dedupeBySkillName(commands) {
    const seen = new Set();
    const out = [];
    for (const cmd of commands) {
        const key = normalizeOptionalLowercaseString(cmd.skillName);
        if (key && seen.has(key)) {
            continue;
        }
        if (key) {
            seen.add(key);
        }
        out.push(cmd);
    }
    return out;
}
export function listSkillCommandsForAgents(params) {
    const agentIds = params.agentIds ?? listAgentIds(params.cfg);
    const used = listReservedChatSlashCommandNames();
    const entries = [];
    const hasSingleAgentContext = agentIds.length === 1;
    const workspaceAgents = [];
    for (const agentId of agentIds) {
        const workspaceDir = resolveAgentWorkspaceDir(params.cfg, agentId);
        if (!fs.existsSync(workspaceDir)) {
            logVerbose(`Skipping agent "${agentId}": workspace does not exist: ${workspaceDir}`);
            continue;
        }
        try {
            fs.realpathSync(workspaceDir);
        }
        catch {
            logVerbose(`Skipping agent "${agentId}": cannot resolve workspace: ${workspaceDir}`);
            continue;
        }
        workspaceAgents.push({
            agentId,
            workspaceDir,
            skillFilter: resolveEffectiveAgentSkillFilter(params.cfg, agentId),
        });
    }
    for (const { agentId, workspaceDir, skillFilter } of workspaceAgents) {
        const nodeSkills = resolveNodeExecEligibility({
            cfg: params.cfg,
            agentId,
            ...(hasSingleAgentContext
                ? {
                    sessionEntry: params.sessionEntry,
                    sessionKey: params.sessionKey,
                    execOverrides: params.execOverrides,
                }
                : {}),
        });
        const commands = buildWorkspaceSkillCommandSpecs(workspaceDir, {
            config: params.cfg,
            agentId,
            skillFilter,
            eligibility: {
                nodeSkills,
                remote: getRemoteSkillEligibility({
                    advertiseExecNode: nodeSkills.canExec,
                }),
            },
            reservedNames: used,
        });
        for (const command of commands) {
            used.add(normalizeLowercaseStringOrEmpty(command.name));
            entries.push(command);
        }
    }
    return dedupeBySkillName(entries).toSorted((left, right) => left.skillName.localeCompare(right.skillName, "en"));
}
