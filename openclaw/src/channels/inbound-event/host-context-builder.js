import { isPromiseLike } from "@openclaw/normalization-core/promise-like";
import { bindHostChannelContextAdmissionEvidence, prepareHostChannelContextAdmissionEvidence, } from "../message-access/admission-evidence.js";
import { bindChannelParticipantInput } from "../message-access/participant-input.js";
/** Wrap the ordinary builder with the private bundled-channel evidence binding. */
export function createHostChannelInboundEventContextBuilder(buildContext, owner) {
    return (params) => {
        const preparation = prepareHostChannelContextAdmissionEvidence({
            owner,
            channelId: params.channel,
            accountId: params.accountId,
            ingress: params.channelIngress,
            rawPrincipalRef: params.sender.id,
            contextParams: params,
        });
        const result = buildContext(params);
        const bindEvidence = (built) => {
            if (owner?.channelId === params.channel && owner.isLive()) {
                bindChannelParticipantInput({
                    context: built,
                    channelId: params.channel,
                    ingress: params.channelIngress,
                    owner,
                    binding: {
                        agentId: params.route.agentId,
                        sessionKey: params.route.dispatchSessionKey ?? params.route.routeSessionKey,
                        nativeChannelId: params.reply.nativeChannelId ?? params.conversation.nativeChannelId,
                        messageId: params.messageId,
                        inboundEventKind: params.message.inboundEventKind ?? "user_request",
                    },
                });
            }
            bindHostChannelContextAdmissionEvidence({
                context: built,
                preparation,
            });
            return built;
        };
        return isPromiseLike(result) ? result.then(bindEvidence) : bindEvidence(result);
    };
}
