// Manages exec approval policy, allowlist entries, and host targeting.
import { normalizeExecApprovalsInternal, resolveExecApprovalsDisplayPath, resolveExecApprovalsSocketPath, } from "./exec-approvals-config.js";
import { resolveExecApprovalsFromFilePrepared } from "./exec-approvals-resolver.js";
import { ensureExecApprovals, ensureExecApprovalsSnapshot, loadExecApprovals, } from "./exec-approvals-store.js";
import { expandHomePrefix } from "./home-dir.js";
export * from "./exec-approvals-analysis.js";
export * from "./exec-approvals-allowlist.js";
export * from "./exec-approvals-core.js";
export * from "./exec-approvals-generated-migration.js";
export { DEFAULT_EXEC_APPROVAL_ASK_FALLBACK, mergeExecApprovalsSocketDefaults, resolveExecApprovalsDisplayPath, resolveExecApprovalsPath, resolveExecApprovalsSocketPath, resolveExecApprovalsTranscriptPath, } from "./exec-approvals-config.js";
export { ensureExecApprovals, ensureExecApprovalsSnapshot, loadExecApprovals, loadExecApprovalsAsync, loadExecApprovalsReadOnly, readExecApprovalsSnapshot, restoreExecApprovalsSnapshot, restoreExecApprovalsSnapshotLocked, saveExecApprovals, updateExecApprovals, withAgentExecApprovalsRemoved, } from "./exec-approvals-store.js";
export function redactExecApprovals(snapshot) {
    const { raw: _raw, ...rest } = snapshot;
    const socketPath = snapshot.file.socket?.path?.trim();
    // Socket connection material is runtime-only; presentation boundaries need only its path.
    return {
        ...rest,
        file: {
            ...snapshot.file,
            socket: socketPath ? { path: socketPath } : undefined,
        },
    };
}
export function normalizeExecApprovals(file) {
    const socketPath = file.socket?.path?.trim();
    const token = file.socket?.token?.trim();
    return normalizeExecApprovalsInternal({
        ...file,
        socket: { path: socketPath, token },
    });
}
function shapeResolvedExecApprovals(params) {
    const defaultSocketPath = resolveExecApprovalsSocketPath();
    return resolveExecApprovalsFromFile({
        file: params.file,
        agentId: params.agentId,
        overrides: params.overrides,
        path: params.filePath,
        socketPath: params.socket === "persisted"
            ? expandHomePrefix(params.file.socket?.path ?? defaultSocketPath)
            : defaultSocketPath,
        token: params.socket === "persisted" ? (params.file.socket?.token ?? "") : "",
    });
}
function resolveExecApprovalsWithoutSocket(params) {
    const resolved = shapeResolvedExecApprovals({ ...params, socket: "none" });
    const noPrompt = (resolved.agent.security === "full" || resolved.agent.security === "deny") &&
        resolved.agent.ask === "off";
    return noPrompt && !params.file.socket?.token?.trim() ? resolved : null;
}
export function resolveExecApprovals(agentId, overrides) {
    const filePath = resolveExecApprovalsDisplayPath();
    if (!overrides?.requireSocket) {
        const file = loadExecApprovals();
        const resolved = resolveExecApprovalsWithoutSocket({
            file,
            filePath,
            agentId,
            overrides,
        });
        if (resolved) {
            return resolved;
        }
    }
    const file = ensureExecApprovals();
    return shapeResolvedExecApprovals({
        file,
        filePath,
        agentId,
        overrides,
        socket: "persisted",
    });
}
export async function resolveExecApprovalsLocked(agentId, overrides) {
    const filePath = resolveExecApprovalsDisplayPath();
    if (!overrides?.requireSocket) {
        const file = loadExecApprovals();
        const resolved = resolveExecApprovalsWithoutSocket({
            file,
            filePath,
            agentId,
            overrides,
        });
        if (resolved) {
            return resolved;
        }
    }
    return shapeResolvedExecApprovals({
        file: (await ensureExecApprovalsSnapshot()).file,
        filePath: resolveExecApprovalsDisplayPath(),
        agentId,
        overrides,
        socket: "persisted",
    });
}
export function resolveExecApprovalsFromFile(params) {
    const rawFile = params.file;
    const file = normalizeExecApprovals(params.file);
    return resolveExecApprovalsFromFilePrepared({
        ...params,
        rawFile,
        file,
        token: params.token ?? file.socket?.token ?? "",
    });
}
export { DEFAULT_EXEC_APPROVAL_DECISIONS, OPTIONAL_EXEC_APPROVAL_DECISIONS, } from "./exec-approvals-policy.js";
export { commandRequiresSecurityAuditSuppressionApproval, isExecApprovalDecisionAllowed, maxAsk, minSecurity, normalizeExecApprovalUnavailableDecisions, requiresExecApproval, resolveExecApprovalAllowedDecisions, resolveExecApprovalRequestAllowedDecisions, resolveExecApprovalUnavailableDecisions, } from "./exec-approvals-policy.js";
export { addAllowlistEntry, addDurableCommandApproval, createExecApprovalPolicySnapshot, hasDurableExecApproval, hasExactCommandDurableExecApproval, hasNodeCommandAllowAlwaysMarker, isExecApprovalPolicySnapshotCurrent, persistAllowAlwaysDecision, persistAllowAlwaysPatterns, resolveAllowAlwaysPatternCoverage, resolveAllowAlwaysPersistenceDecision, resolveDurableExecApprovalRequirement, } from "./exec-approvals-allow-always.js";
export { commitExecAuthorizationLocked, recordAllowlistMatchesUse, recordAllowlistUse, } from "./exec-approvals-authorization.js";
export { requestExecApprovalViaSocket } from "./exec-approvals-socket.js";
