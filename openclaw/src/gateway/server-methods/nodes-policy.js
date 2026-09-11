import { ErrorCodes, errorShape } from "../../../packages/gateway-protocol/src/index.js";
import { NODE_AGENT_CLI_CLAUDE_RUN_COMMAND } from "../../infra/node-commands.js";
import { ADMIN_SCOPE, PAIRING_SCOPE } from "../operator-scopes.js";
export const nodeInvokePolicy = {
    wakeThrottleMs: 15000,
    wakeNudgeThrottleMs: 10 * 60000,
    pendingActionTtlMs: 10 * 60000,
    pendingActionMaxPerNode: 64,
    canReadPendingNodePairing(client) {
        const scopes = Array.isArray(client?.connect?.scopes) ? client.connect.scopes : [];
        return scopes.includes(ADMIN_SCOPE) || scopes.includes(PAIRING_SCOPE);
    },
    clientHasOperatorAdminScope(client) {
        const scopes = Array.isArray(client?.connect?.scopes) ? client.connect.scopes : [];
        return scopes.includes(ADMIN_SCOPE);
    },
    rejectClaudeAgentRun(command, respond) {
        if (command !== NODE_AGENT_CLI_CLAUDE_RUN_COMMAND) {
            return false;
        }
        respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "node.invoke does not allow Claude agent runs; use sessions.catalog.continue", { details: { command } }));
        return true;
    },
};
