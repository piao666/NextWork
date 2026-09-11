// Runs plugin hooks before outbound reply payloads are sent.
import { getGlobalHookRunner } from "../../plugins/hook-runner-global.js";
import { copyReplyPayloadMetadata } from "../reply-payload.js";
/** Runs plugin hooks that may rewrite or cancel an outbound reply payload. */
export async function runReplyPayloadSendingHook(params) {
    const hookRunner = getGlobalHookRunner();
    if (!hookRunner?.hasHooks("reply_payload_sending")) {
        return params.payload;
    }
    const result = await hookRunner.runReplyPayloadSending({
        payload: params.payload,
        kind: params.kind,
        channel: params.channel,
        sessionKey: params.sessionKey,
        runId: params.runId,
        usageState: params.usageState,
    }, params.context);
    if (result?.cancel) {
        return null;
    }
    const payload = result?.payload ?? params.payload;
    return copyReplyPayloadMetadata(params.payload, payload);
}
