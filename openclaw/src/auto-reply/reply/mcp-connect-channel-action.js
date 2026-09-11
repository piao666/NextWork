import { isReplyPayloadTerminalContent } from "../reply-payload.js";
function isEligibleTerminalPayload(payload) {
    return Boolean(payload.text?.trim() && payload.isError !== true && isReplyPayloadTerminalContent(payload));
}
export function attachMcpConnectChannelAction(params) {
    if (!params.action) {
        return params.payloads;
    }
    const index = params.payloads.findLastIndex(isEligibleTerminalPayload);
    if (index < 0) {
        return params.payloads;
    }
    const block = {
        type: "buttons",
        buttons: [
            {
                label: `Connect ${params.action.serverName}`,
                action: { type: "url", url: params.action.authorizationUrl },
            },
        ],
    };
    const payloads = params.payloads.slice();
    const payload = payloads[index];
    payloads[index] = {
        ...payload,
        presentation: payload.presentation
            ? { ...payload.presentation, blocks: [...payload.presentation.blocks, block] }
            : { blocks: [block] },
    };
    return payloads;
}
