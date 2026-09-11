// Tool invocation methods adapt gateway-visible tools to RPC callers with
// protocol-shaped success, approval-required, validation, and error payloads.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { ErrorCodes, errorShape, validateToolsInvokeParams, } from "../../../packages/gateway-protocol/src/index.js";
import { resolveGatewayConversationReadOrigin } from "../conversation-read-origin.js";
import { invokeGatewayTool } from "../tools-invoke-shared.js";
import { assertValidParams } from "./validation.js";
/**
 * RPC adapter for invoking gateway-visible tools from connected clients.
 */
function resolveRpcErrorCode(params) {
    if (params.requiresApproval) {
        return "requires_approval";
    }
    switch (params.type) {
        case "invalid_request":
            return "validation_error";
        case "not_found":
            return "not_found";
        case "tool_call_blocked":
            return "forbidden";
        case "tool_error":
            return "internal_error";
    }
    return "internal_error";
}
/** Handles `tools.invoke` with protocol-shaped success and failure payloads. */
export const toolsInvokeHandlers = {
    "tools.invoke": async ({ params, respond, context, client }) => {
        if (!assertValidParams(params, validateToolsInvokeParams, "tools.invoke", respond)) {
            return;
        }
        const requestedToolName = normalizeOptionalString(params.name);
        if (!requestedToolName) {
            respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "invalid tools.invoke params: name required"));
            return;
        }
        const outcome = await invokeGatewayTool({
            cfg: context.getRuntimeConfig(),
            input: params,
            authenticatedUserProfile: client?.authenticatedUserProfile,
            operatorRoleActor: client?.internal?.operatorRoleActor,
            operatorScopes: client?.connect.scopes,
            senderIsOwner: client?.connect?.scopes?.includes("operator.admin"),
            clientCaps: client?.connect?.caps,
            conversationReadOrigin: resolveGatewayConversationReadOrigin({
                client,
                requestedOrigin: params.conversationReadOrigin,
            }),
            toolCallIdPrefix: "rpc",
            approvalMode: params.confirm === true ? "request" : "report",
        });
        if (outcome.ok) {
            const payload = {
                ok: true,
                toolName: outcome.toolName,
                output: outcome.result,
                source: outcome.source,
            };
            respond(true, payload, undefined);
            return;
        }
        const payload = {
            ok: false,
            toolName: outcome.toolName || requestedToolName,
            ...(outcome.error.requiresApproval ? { requiresApproval: true } : {}),
            error: {
                code: resolveRpcErrorCode(outcome.error),
                message: outcome.error.message,
            },
        };
        respond(true, payload, undefined);
    },
};
