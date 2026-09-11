import { resolveExecPolicyForMode, } from "../infra/exec-approvals-core.js";
import { maxAsk, minSecurity } from "../infra/exec-approvals-policy.js";
const EXEC_MODE_BY_PERMISSION_MODE = {
    "read-only": "deny",
    guarded: "ask",
    workspace: "auto",
    full: "full",
};
export const SESSION_PERMISSION_BY_EXEC_MODE = {
    deny: "read-only",
    allowlist: "guarded",
    ask: "guarded",
    auto: "workspace",
    full: "full",
};
export function resolveSessionPermissionCoreToolPolicy(policy) {
    const workspaceOnly = policy.mode !== "full";
    return {
        workspaceOnly,
        readOnly: policy.mode === "read-only",
        applyPatchWorkspaceOnly: workspaceOnly,
        execMode: EXEC_MODE_BY_PERMISSION_MODE[policy.mode],
        bypassHostApprovalFloors: policy.mode === "full",
    };
}
export function resolveSessionPermissionExecMode(policy) {
    return resolveSessionPermissionCoreToolPolicy(policy).execMode;
}
export function resolveSessionPermissionExecPolicy(policy, overrides) {
    const mode = resolveSessionPermissionExecMode(policy);
    const base = resolveExecPolicyForMode(mode);
    const override = overrides?.mode ? resolveExecPolicyForMode(overrides.mode) : base;
    // Overrides may tighten a session mode, never loosen it. Dispatch can echo
    // the session mode alongside explicit security/ask, so clamp both inputs.
    const security = minSecurity(base.security, minSecurity(override.security, overrides?.security ?? "full"));
    const ask = maxAsk(base.ask, maxAsk(override.ask, overrides?.ask ?? "off"));
    // Retaining a changed mode would make downstream normalization erase the tightening.
    return { mode: security === base.security && ask === base.ask ? mode : undefined, security, ask };
}
