// Normalizes origin route fields from inbound messages and provider context.
import { normalizeMessageChannel } from "../../utils/message-channel.js";
/** Resolves the original message provider before reply redirection. */
export function resolveOriginMessageProvider(params) {
    return (normalizeMessageChannel(params.originatingChannel) ?? normalizeMessageChannel(params.provider));
}
