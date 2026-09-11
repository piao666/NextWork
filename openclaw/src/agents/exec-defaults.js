import { loadExecApprovals, maxAsk, minSecurity, normalizeExecTarget, resolveExecApprovalsFromFile, resolveExecModeFromPolicy, resolveExecModePolicy, } from "../infra/exec-approvals.js";
import { applyExecPolicyLayer } from "../infra/exec-policy.js";
import { resolveAgentConfig, resolveSessionAgentId } from "./agent-scope.js";
import { isRequestedExecTargetAllowed, resolveExecTarget } from "./bash-tools.exec-runtime.js";
import { resolveSandboxRuntimeStatus } from "./sandbox/runtime-status.js";
import { resolveSessionPermissionExecPolicy } from "./session-permission-exec-mode.js";
// Gather the shared config state once so exec resolution applies one
// agent/global/session precedence order.
function resolveExecConfigState(params) {
    const cfg = params.cfg ?? {};
    const resolvedAgentId = params.scope?.kind === "defaults"
        ? undefined
        : (params.agentId ??
            resolveSessionAgentId({
                sessionKey: params.sessionKey,
                config: cfg,
            }));
    const globalExec = cfg.tools?.exec;
    const agentExec = resolvedAgentId
        ? resolveAgentConfig(cfg, resolvedAgentId)?.tools?.exec
        : undefined;
    const host = params.execOverrides?.host ??
        normalizeExecTarget(params.sessionEntry?.execHost) ??
        agentExec?.host ??
        globalExec?.host ??
        "auto";
    return {
        cfg,
        host,
        agentId: resolvedAgentId,
        agentExec,
        globalExec,
    };
}
/** Resolves whether node exec is usable and any effective node binding. */
export function resolveNodeExecEligibility(params) {
    const defaults = resolveExecDefaults(params);
    const systemRunDenied = params.cfg?.gateway?.nodes?.commands?.deny?.some((command) => command.trim() === "system.run");
    return {
        canExec: defaults.canRequestNode && defaults.security !== "deny" && !systemRunDenied,
        ...(defaults.node ? { node: defaults.node } : {}),
    };
}
/** Resolves effective exec host, mode, approval policy, and node availability. */
export function resolveExecDefaults(params) {
    const { cfg, host, agentId: resolvedAgentId, agentExec, globalExec, } = resolveExecConfigState(params);
    const sandboxRuntime = params.sessionKey
        ? resolveSandboxRuntimeStatus({ cfg, sessionKey: params.sessionKey })
        : undefined;
    const sandboxRequired = params.sessionEntry?.sandbox === "required" || sandboxRuntime?.sandboxRequired === true;
    const sandboxAvailable = params.sandboxAvailable ?? sandboxRuntime?.sandboxed ?? false;
    const resolved = resolveExecTarget({
        configuredTarget: host,
        elevatedRequested: params.elevatedRequested === true && !sandboxRequired,
        sandboxAvailable,
        sandboxRequired,
    });
    const defaultSecurity = resolved.effectiveHost === "sandbox" ? "deny" : "full";
    const sessionPermissionPolicy = params.sessionEntry?.permissionMode
        ? resolveSessionPermissionExecPolicy({ mode: params.sessionEntry.permissionMode }, params.execOverrides)
        : undefined;
    // Full sessions bypass host floors only while effective security remains full;
    // ask-only tightening still applies without restoring those floors.
    const bypassHostApprovalFloors = params.sessionEntry?.permissionMode === "full" && sessionPermissionPolicy?.security === "full";
    const approvalDefaults = resolved.effectiveHost === "sandbox" || bypassHostApprovalFloors
        ? undefined
        : resolveExecApprovalsFromFile({
            file: params.execApprovals ?? loadExecApprovals(),
            agentId: resolvedAgentId,
            overrides: {
                security: defaultSecurity,
                ask: "off",
            },
        }).agent;
    const layeredPolicy = sessionPermissionPolicy ??
        applyExecPolicyLayer(applyExecPolicyLayer(applyExecPolicyLayer({
            security: approvalDefaults?.security ?? defaultSecurity,
            ask: approvalDefaults?.ask ?? "off",
        }, globalExec), agentExec), params.execOverrides);
    const modePolicy = resolveExecModePolicy(layeredPolicy);
    // Approval files bound every policy source except explicit admin-only full sessions.
    const security = approvalDefaults?.security !== undefined
        ? minSecurity(modePolicy.security, approvalDefaults.security)
        : modePolicy.security;
    const ask = approvalDefaults?.ask !== undefined
        ? maxAsk(modePolicy.ask, approvalDefaults.ask)
        : modePolicy.ask;
    const mode = security === modePolicy.security && ask === modePolicy.ask
        ? modePolicy.mode
        : resolveExecModeFromPolicy({ security, ask });
    return {
        host: resolved.configuredTarget,
        effectiveHost: resolved.effectiveHost,
        mode,
        security,
        ask,
        node: params.execOverrides?.node ??
            params.sessionEntry?.execNode ??
            agentExec?.node ??
            globalExec?.node,
        canRequestNode: isRequestedExecTargetAllowed({
            configuredTarget: resolved.configuredTarget,
            requestedTarget: "node",
            sandboxAvailable,
        }),
    };
}
