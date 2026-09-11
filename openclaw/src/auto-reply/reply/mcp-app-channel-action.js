import { materializeMcpAppChannelPresentation } from "../../gateway/mcp-app-channel-action.js";
import { isReplyPayloadTerminalContent } from "../reply-payload.js";
function isEligibleTerminalPayload(payload) {
    return Boolean(payload.text?.trim() && payload.isError !== true && isReplyPayloadTerminalContent(payload));
}
/** Attach one late-minted portable action to the final visible channel reply. */
export function attachMcpAppChannelAction(params) {
    if (!params.channel || params.channel === "webchat" || !params.sessionKey || !params.view) {
        return params.payloads;
    }
    const index = params.payloads.findLastIndex(isEligibleTerminalPayload);
    if (index < 0) {
        return params.payloads;
    }
    const presentation = materializeMcpAppChannelPresentation({
        sessionKey: params.sessionKey,
        view: params.view,
    });
    if (!presentation) {
        return params.payloads;
    }
    const payloads = params.payloads.slice();
    const payload = payloads[index];
    payloads[index] = {
        ...payload,
        presentation: payload.presentation
            ? {
                ...payload.presentation,
                blocks: [...payload.presentation.blocks, ...presentation.blocks],
            }
            : presentation,
    };
    return payloads;
}
