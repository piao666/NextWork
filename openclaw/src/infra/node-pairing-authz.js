// Maps node pairing command declarations to required operator scopes.
import { NODE_EXEC_APPROVALS_COMMANDS, NODE_SYSTEM_RUN_COMMANDS, isAdminOnlyNodeInvokeCommand, } from "./node-commands.js";
const OPERATOR_PAIRING_SCOPE = "operator.pairing";
const OPERATOR_WRITE_SCOPE = "operator.write";
const OPERATOR_ADMIN_SCOPE = "operator.admin";
function isAdminPairApprovalCommand(command) {
    return (isAdminOnlyNodeInvokeCommand(command) ||
        NODE_SYSTEM_RUN_COMMANDS.some((allowed) => allowed === command) ||
        NODE_EXEC_APPROVALS_COMMANDS.some((allowed) => allowed === command));
}
/** Map declared node commands to the least operator scopes needed for approval. */
export function resolveNodePairApprovalScopes(commands) {
    const normalized = Array.isArray(commands)
        ? commands.filter((command) => typeof command === "string")
        : [];
    if (normalized.some(isAdminPairApprovalCommand)) {
        return [OPERATOR_PAIRING_SCOPE, OPERATOR_ADMIN_SCOPE];
    }
    if (normalized.length > 0) {
        return [OPERATOR_PAIRING_SCOPE, OPERATOR_WRITE_SCOPE];
    }
    return [OPERATOR_PAIRING_SCOPE];
}
