/**
 * Turn-level ACP workspace provisioning resolution (#92015).
 *
 * Resolves the provisioning mode for one concrete invocation by using the
 * invocation's own cwd — the live session's ACP meta cwd first, then the
 * configured ACP binding that owns the session key — instead of an agent-wide
 * binding scan, so mixed-binding agents and workspace-equal cwds keep standard
 * bootstrap behavior.
 */
import { resolveAcpSessionCwd } from "@openclaw/acp-core/runtime/session-identifiers";
import { isImplicitAcpWorkspaceCandidate, resolveAgentWorkspaceProvisioning, } from "./agent-scope-config.js";
export async function resolveAcpAgentWorkspaceProvisioningForTurn(params) {
    if (!isImplicitAcpWorkspaceCandidate(params.cfg, params.agentId)) {
        return "standard";
    }
    const invocation = params.workspaceDir ? { workspaceDir: params.workspaceDir } : undefined;
    if (params.cwd) {
        return resolveAgentWorkspaceProvisioning(params.cfg, params.agentId, {
            ...invocation,
            cwd: params.cwd,
        });
    }
    // A live ACP session carries this invocation's effective cwd.
    const metaCwd = resolveAcpSessionCwd(params.sessionEntry?.acp);
    if (metaCwd) {
        return resolveAgentWorkspaceProvisioning(params.cfg, params.agentId, {
            ...invocation,
            cwd: metaCwd,
        });
    }
    // Configured conversation bindings are conversation-scoped: resolve the one
    // binding that owns this session key rather than scanning every binding.
    if (params.sessionKey) {
        const { resolveConfiguredAcpBindingSpecBySessionKey } = await import("../acp/persistent-bindings.resolve.js");
        const bindingCwd = resolveConfiguredAcpBindingSpecBySessionKey({
            cfg: params.cfg,
            sessionKey: params.sessionKey,
        })?.cwd;
        if (bindingCwd) {
            return resolveAgentWorkspaceProvisioning(params.cfg, params.agentId, {
                ...invocation,
                cwd: bindingCwd,
            });
        }
    }
    // No invocation cwd known: the agent-global runtime acp.cwd default (if any)
    // still applies; otherwise the run falls back to the workspace as cwd.
    return resolveAgentWorkspaceProvisioning(params.cfg, params.agentId, invocation);
}
