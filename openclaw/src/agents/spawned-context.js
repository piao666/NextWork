/**
 * Spawned run metadata helpers.
 *
 * Projects tool runtime context into persisted lineage, group routing, workspace, and inherited policy metadata.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeAgentId, parseAgentSessionKey } from "../routing/session-key.js";
import { resolveAgentWorkspaceDir } from "./agent-scope.js";
/** Normalize optional spawn metadata fields from persisted or tool-provided input. */
export function normalizeSpawnedRunMetadata(value) {
    return {
        spawnedBy: normalizeOptionalString(value?.spawnedBy),
        groupId: normalizeOptionalString(value?.groupId),
        groupChannel: normalizeOptionalString(value?.groupChannel),
        groupSpace: normalizeOptionalString(value?.groupSpace),
        workspaceDir: normalizeOptionalString(value?.workspaceDir),
    };
}
/** Project tool runtime context down to the persisted spawned-run metadata shape. */
export function mapToolContextToSpawnedRunMetadata(value) {
    return {
        groupId: normalizeOptionalString(value?.agentGroupId),
        groupChannel: normalizeOptionalString(value?.agentGroupChannel),
        groupSpace: normalizeOptionalString(value?.agentGroupSpace),
        workspaceDir: normalizeOptionalString(value?.workspaceDir),
    };
}
/** Resolve which workspace a spawned run should inherit. */
export function resolveSpawnedWorkspaceInheritance(params) {
    const explicit = normalizeOptionalString(params.explicitWorkspaceDir);
    if (explicit) {
        return explicit;
    }
    // For cross-agent spawns, use the target agent's workspace instead of the requester's.
    const agentId = params.targetAgentId ??
        (params.requesterSessionKey
            ? parseAgentSessionKey(params.requesterSessionKey)?.agentId
            : undefined);
    return agentId ? resolveAgentWorkspaceDir(params.config, normalizeAgentId(agentId)) : undefined;
}
/** Resolve the persisted workspace used when a session re-enters an agent runtime. */
export function resolveIngressWorkspaceOverrideForSessionRun(metadata) {
    const normalized = normalizeSpawnedRunMetadata(metadata);
    if (normalized.spawnedBy) {
        return normalized.workspaceDir;
    }
    // Dashboard worktree sessions are not subagents, so their managed cwd is
    // also the workspace that sandbox setup must mount on every later turn.
    return normalizeOptionalString(metadata?.cwd);
}
